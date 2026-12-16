import {
  renderPrompt,
  sessionInstanceName,
  triggerSessionId,
  triggersDb,
  type RunSource,
  type Trigger,
  type TriggerRunResult,
} from "@agent-studio/schema";
import { getAgentByName } from "agents";
import { EmailMessage } from "cloudflare:email";
import { createMimeMessage } from "mimetext";
import PostalMime from "postal-mime";

export interface FireOptions {
  /** Wait for the agent's answer (webhook sync mode, email, "Run now"). */
  wait: boolean;
  /** Groups runs into one conversation for per-sender sessions (email). */
  sessionKey?: string;
}

/** Renders the trigger's prompt and runs it in the right session. */
export async function fireTrigger(
  env: Env,
  trigger: Trigger,
  vars: Record<string, unknown>,
  opts: FireOptions,
): Promise<TriggerRunResult> {
  const prompt = (trigger.config as { prompt: string }).prompt;
  const input = renderPrompt(prompt, {
    now: new Date().toISOString(),
    trigger: { id: trigger.id, name: trigger.name, kind: trigger.kind },
    ...vars,
  });
  const sessionId = await triggerSessionId(trigger, opts.sessionKey);
  const meta = { runId: crypto.randomUUID(), source: trigger.kind as RunSource, triggerId: trigger.id };
  const stub = await getAgentByName(env.ConfigAgent, sessionInstanceName(trigger.agentId, sessionId));

  if (!opts.wait) {
    await stub.enqueueHeadless(input, meta);
    await triggersDb.recordTriggerResult(env.DB, env.TENANT_ID, trigger.id, "queued");
    return { runId: meta.runId, sessionId, status: "queued" };
  }
  return stub.runHeadless(input, meta);
}

/** Cron: fire every enabled schedule that is due. Safe to call concurrently. */
export async function runDueTriggers(env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<{ fired: string[] }> {
  const due = await triggersDb.dueCronTriggers(env.DB, env.TENANT_ID);
  const fired: string[] = [];
  for (const t of due) {
    if (!(await triggersDb.claimCronRun(env.DB, env.TENANT_ID, t))) continue;
    fired.push(t.id);
    const p = fireTrigger(env, t, {}, { wait: false }).catch((e) =>
      triggersDb.recordTriggerResult(env.DB, env.TENANT_ID, t.id, "error", e instanceof Error ? e.message : String(e)),
    );
    if (ctx) ctx.waitUntil(p);
    else await p;
  }
  return { fired };
}

/** Queue consumer: messages look like { "trigger": "<trigger id>", "data": { ... } }. */
export async function handleQueueBatch(env: Env, batch: MessageBatch<unknown>): Promise<void> {
  for (const msg of batch.messages) {
    const body = (msg.body ?? {}) as { trigger?: unknown; data?: unknown };
    const id = typeof body.trigger === "string" ? body.trigger : null;
    const t = id ? await triggersDb.getTrigger(env.DB, env.TENANT_ID, id) : null;
    if (!t || t.kind !== "queue" || !t.enabled) {
      console.warn("queue message ignored: no enabled queue trigger", { trigger: id });
      msg.ack();
      continue;
    }
    try {
      const data = body.data ?? body;
      await fireTrigger(env, t, { body: data, json: data }, { wait: false });
      msg.ack();
    } catch (e) {
      console.error("queue trigger failed", { trigger: id, error: e });
      msg.retry();
    }
  }
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Email Routing: route an address to this Worker and add an email trigger for it. */
export async function handleEmail(env: Env, message: ForwardableEmailMessage): Promise<void> {
  const trigger = await triggersDb.findEmailTrigger(env.DB, env.TENANT_ID, message.to);
  if (!trigger) {
    message.setReject("No agent is set up for this address.");
    return;
  }
  const parsed = await PostalMime.parse(await new Response(message.raw).arrayBuffer());
  const subject = parsed.subject ?? "";
  const text = (parsed.text || (parsed.html ? htmlToText(parsed.html) : "")).slice(0, 20_000);
  const res = await fireTrigger(
    env,
    trigger,
    { from: message.from, to: message.to, subject, text, date: parsed.date ?? "" },
    { wait: true, sessionKey: message.from },
  );

  const cfg = trigger.config as { reply?: boolean };
  if (!cfg.reply || res.status !== "completed" || !res.output) return;

  const reply = createMimeMessage();
  reply.setSender({ name: trigger.name, addr: message.to });
  reply.setRecipient(message.from);
  reply.setSubject(/^re:/i.test(subject) ? subject : `Re: ${subject}`);
  if (parsed.messageId) {
    reply.setHeader("In-Reply-To", parsed.messageId);
    reply.setHeader("References", parsed.messageId);
  }
  reply.addMessage({ contentType: "text/plain", data: res.output });
  await message.reply(new EmailMessage(message.to, message.from, reply.asRaw()));
}
