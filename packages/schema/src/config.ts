import { z } from "zod";
import { DEFAULT_MODEL_ID, isRoutableModelId } from "./models";

export const TENANT_DEFAULT = "default";

const modelId = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .refine(isRoutableModelId, "Use @cf/<author>/<model>, <author>/<model> or dynamic/<route>");

/**
 * Everything that changes how an agent behaves. Stored as JSON in
 * agent_versions.config; each save is a new immutable version.
 */
export const AgentConfig = z.object({
  systemPrompt: z.string().max(100_000).default(""),
  model: modelId.default(DEFAULT_MODEL_ID),
  /** Tried in order if the primary fails before producing output. */
  fallbackModels: z.array(modelId).max(3).default([]),
  temperature: z.number().min(0).max(2).default(0.7),
  maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
  /** Upper bound on model/tool round-trips per turn. */
  maxSteps: z.number().int().min(1).max(50).default(8),
  reasoningEffort: z.enum(["low", "medium", "high"]).nullable().optional(),
  /** Built-in tools, each backed by a Cloudflare primitive. */
  builtins: z
    .object({
      webSearch: z.boolean().default(false),
      urlFetch: z.boolean().default(false),
      codeExecution: z.boolean().default(false),
      knowledgeSearch: z.boolean().default(false),
    })
    .default({ webSearch: false, urlFetch: false, codeExecution: false, knowledgeSearch: false }),
  /** Custom function tools (ids from the tools table). */
  toolIds: z.array(z.string()).default([]),
  /** MCP connections; `tools: null` exposes every tool the server lists. */
  mcp: z
    .array(z.object({ connectionId: z.string(), tools: z.array(z.string()).nullable().default(null) }))
    .default([]),
  /** Tool names (any kind) that pause for a human to approve before running. */
  approvalRequired: z.array(z.string()).default([]),
  /**
   * Which hosts the agent's tools may reach (custom tools, fetch_url, MCP servers).
   * "open" allows any public host. In "allowlist" mode, entries are exact hosts
   * ("api.github.com") or wildcards ("*.example.com" matches subdomains only).
   */
  egress: z
    .object({
      mode: z.enum(["open", "allowlist"]).default("open"),
      hosts: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(200).default([]),
    })
    .default({ mode: "open", hosts: [] }),
});
export type AgentConfig = z.infer<typeof AgentConfig>;

export const slugSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "lowercase letters, numbers and single dashes");

export const CreateAgentInput = z.object({
  name: z.string().trim().min(1).max(120),
  slug: slugSchema.optional(),
  description: z.string().max(2000).default(""),
  config: AgentConfig.partial().default({}),
});
export type CreateAgentInput = z.infer<typeof CreateAgentInput>;

export const UpdateAgentInput = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).optional(),
});

export const SaveVersionInput = z.object({
  config: AgentConfig,
  note: z.string().max(500).default(""),
});

export const PublishInput = z.object({ versionId: z.string().min(1) });

// ---- API response shapes (shared by studio worker and UI) ----

export interface AgentSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  latestVersionId: string | null;
  publishedVersionId: string | null;
  latestVersion: number | null;
  publishedVersion: number | null;
  model: string | null;
  updatedAt: number;
}

export interface AgentVersion {
  id: string;
  agentId: string;
  version: number;
  config: AgentConfig;
  note: string;
  createdAt: number;
}

export interface AgentDetail extends AgentSummary {
  config: AgentConfig;
  versions: Omit<AgentVersion, "config">[];
}

/** State the runtime agent syncs to connected clients for one session. */
export interface SessionState {
  agentId: string | null;
  versionId: string | null;
  version: number | null;
  model: string | null;
}

// ---- Durable Object instance naming ----
// One ConfigAgent instance per chat session: "<agentId>__<sessionId>".

const SEP = "__";

export function sessionInstanceName(agentId: string, sessionId: string): string {
  return `${agentId}${SEP}${sessionId}`;
}

export function parseSessionInstanceName(name: string): { agentId: string; sessionId: string } | null {
  const i = name.indexOf(SEP);
  if (i <= 0 || i + SEP.length >= name.length) return null;
  return { agentId: name.slice(0, i), sessionId: name.slice(i + SEP.length) };
}
