import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import {
  db,
  parseSessionInstanceName,
  runsDb,
  triggersDb,
  type AgentVersion,
  type RunSource,
  type SessionState,
  type TriggerRunResult,
} from "@agent-studio/schema";
import { createAI, type CloudflareLanguageModelId as ModelId } from "agents/models/ai-sdk";
import { convertToModelMessages, stepCountIs, streamText, type UIMessage } from "ai";
import { buildTools } from "./tools";

/** Who started a turn. Set by headless callers; chat turns from the studio default to "playground". */
export interface RunMeta {
  runId: string;
  source: RunSource;
  triggerId: string | null;
}

const PENDING_RUN_KEY = "pendingRun";

function messageText(m: UIMessage | undefined): string {
  if (!m) return "";
  return m.parts
    .map((p) => (p.type === "text" ? p.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

const lastByRole = (messages: readonly UIMessage[], role: UIMessage["role"]) => [...messages].reverse().find((m) => m.role === role);

/**
 * One generic agent class for every agent in the studio.
 *
 * Each Durable Object instance is one chat session, named "<agentId>__<sessionId>".
 * On its first turn a session pins a config version (the one the caller asked
 * for, else the published one, else the latest) and keeps it for its lifetime,
 * so editing an agent never changes a conversation that is already running.
 *
 * Every turn is recorded in the runs table, whether it came from the studio
 * playground or a trigger (cron, webhook, email, queue) via runHeadless().
 */
export class ConfigAgent extends AIChatAgent<Env, SessionState> {
  initialState: SessionState = { agentId: null, versionId: null, version: null, model: null };

  // Conversation history is persisted by AIChatAgent; this caps storage, not model context.
  maxPersistedMessages = 500;

  #pinned: AgentVersion | null = null;
  /** Meta for the next turn started by saveMessages(); consumed by onChatMessage. */
  #nextRun: RunMeta | null = null;

  async onChatMessage(_onFinish: unknown, options?: OnChatMessageOptions): Promise<Response> {
    const session = parseSessionInstanceName(this.name);
    if (!session) throw new Error(`Invalid session instance name: ${this.name}`);
    const tenant = this.env.TENANT_ID;

    const version = await this.#resolveVersion(session.agentId, options?.body);
    const config = version.config;

    // An approval resumes the run that paused for it; anything else is a new run.
    const pending = options?.continuation ? await this.ctx.storage.get<RunMeta>(PENDING_RUN_KEY) : undefined;
    const meta: RunMeta = pending ?? this.#nextRun ?? { runId: crypto.randomUUID(), source: "playground", triggerId: null };
    this.#nextRun = null;
    await this.ctx.storage.delete(PENDING_RUN_KEY);
    await runsDb.startRun(this.env.DB, tenant, {
      id: meta.runId,
      agentId: session.agentId,
      versionId: version.id,
      version: version.version,
      sessionId: session.sessionId,
      source: meta.source,
      triggerId: meta.triggerId,
      input: messageText(lastByRole(this.messages, "user")),
      model: config.model,
    });
    const fail = (status: "error" | "aborted", error: unknown) =>
      runsDb.finishRun(this.env.DB, tenant, meta.runId, {
        status,
        error: error instanceof Error ? error.message : error ? String(error) : null,
      });

    try {
      const ai = createAI({
        binding: this.env.AI,
        id: this.env.AI_GATEWAY_ID,
        // Chat turns are effectively never cache hits, and a shared cache can
        // leak answers across tenants in hosted mode.
        skipCache: true,
        // Lands on every AI Gateway log line: cost per agent, version, session and run.
        metadata: {
          tenant,
          agent: session.agentId,
          version: version.version,
          session: session.sessionId,
          run: meta.runId,
          source: meta.source,
        },
      });

      const model = ai(config.model as ModelId, {
        fallback: config.fallbackModels as ModelId[],
        ...(config.reasoningEffort !== undefined ? { reasoningEffort: config.reasoningEffort } : {}),
      });

      const { tools, manifest, warnings } = await buildTools(
        { env: this.env, agentId: session.agentId, sessionName: this.name },
        config,
      );
      if (warnings.length) console.warn("tool warnings", { agent: session.agentId, warnings });
      const system = [
        config.systemPrompt,
        manifest.length ? `## Tools available to you\n${manifest.join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const result = streamText({
        model,
        system: system || undefined,
        messages: await convertToModelMessages(this.messages),
        temperature: config.temperature,
        maxOutputTokens: config.maxOutputTokens,
        tools,
        stopWhen: stepCountIs(config.maxSteps),
        abortSignal: options?.abortSignal,
        onFinish: async (e) => {
          const waiting = e.stoppedBy === "approval";
          await runsDb.finishRun(this.env.DB, tenant, meta.runId, {
            status: waiting ? "waiting_approval" : "completed",
            output: e.steps
              .map((s) => s.text.trim())
              .filter(Boolean)
              .join("\n\n"),
            model: e.model?.modelId ?? config.model,
            inputTokens: e.totalUsage.inputTokens ?? 0,
            outputTokens: e.totalUsage.outputTokens ?? 0,
            steps: e.steps.length,
            toolCalls: e.steps.flatMap((s) => s.toolCalls.map((c) => c.toolName)),
          });
          if (waiting) await this.ctx.storage.put(PENDING_RUN_KEY, meta);
        },
        onError: async ({ error }) => {
          console.error("agent turn failed", { agent: session.agentId, run: meta.runId, error });
          await fail("error", error);
        },
        onAbort: async () => {
          await fail("aborted", null);
        },
      });

      return result.toUIMessageStreamResponse({
        onError: (error) => (error instanceof Error ? error.message : "The model call failed."),
      });
    } catch (e) {
      await fail("error", e);
      throw e;
    }
  }

  /**
   * Run one turn with no browser attached (triggers). Appends `input` as a user
   * message, waits for the reply, and returns the agent's final text.
   */
  async runHeadless(input: string, meta: RunMeta): Promise<TriggerRunResult> {
    const session = parseSessionInstanceName(this.name);
    const sessionId = session?.sessionId ?? this.name;
    let result: TriggerRunResult;

    if (!(await this.waitUntilStable({ timeout: 60_000 }))) {
      result = {
        runId: meta.runId,
        sessionId,
        status: "skipped",
        error: "This conversation is waiting for a tool approval. Approve or deny it in the studio first.",
      };
    } else {
      const message: UIMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text: input }] };
      const res = await this.saveMessages((messages) => {
        this.#nextRun = meta;
        return [...messages, message];
      });
      const run = await runsDb.getRun(this.env.DB, this.env.TENANT_ID, meta.runId);
      const status =
        res.status === "completed"
          ? run?.status === "waiting_approval" || run?.status === "error"
            ? run.status
            : "completed"
          : res.status;
      result = {
        runId: meta.runId,
        sessionId,
        status,
        output: messageText(lastByRole(this.messages, "assistant")),
        error: res.error ?? run?.error ?? undefined,
      };
    }

    if (meta.triggerId) {
      await triggersDb.recordTriggerResult(this.env.DB, this.env.TENANT_ID, meta.triggerId, result.status, result.error);
    }
    return result;
  }

  /** Fire-and-forget variant: durable, runs from the DO's own queue after this returns. */
  async enqueueHeadless(input: string, meta: RunMeta): Promise<void> {
    await this.queue("processQueuedRun", { input, meta });
  }

  async processQueuedRun(payload: { input: string; meta: RunMeta }): Promise<void> {
    await this.runHeadless(payload.input, payload.meta);
  }

  /** Full conversation for the run detail view. */
  async getTranscript(): Promise<UIMessage[]> {
    return [...this.messages];
  }

  async #resolveVersion(agentId: string, body: Record<string, unknown> | undefined): Promise<AgentVersion> {
    const tenant = this.env.TENANT_ID;

    // Already pinned: reuse (from memory, or from synced state after hibernation).
    if (this.#pinned) return this.#pinned;
    if (this.state.versionId) {
      const v = await db.getVersion(this.env.DB, tenant, agentId, this.state.versionId);
      if (v) return (this.#pinned = v);
    }

    // First turn. The studio passes the version under test; the runtime is only
    // reachable through the studio (behind Cloudflare Access), and the version
    // must belong to this agent and tenant, so trusting the id is safe here.
    const requested = typeof body?.versionId === "string" ? body.versionId : null;
    const v = requested
      ? await db.getVersion(this.env.DB, tenant, agentId, requested)
      : await db.getDefaultVersion(this.env.DB, tenant, agentId);
    if (!v) throw new Error(requested ? "That agent version does not exist." : "Agent not found.");

    this.#pinned = v;
    this.setState({ agentId, versionId: v.id, version: v.version, model: v.config.model });
    return v;
  }
}
