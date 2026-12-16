import type {
  AgentConfig,
  AgentDetail,
  AgentSummary,
  AgentVersion,
  Connection,
  ConnectionInput,
  CustomTool,
  KnowledgeFile,
  ModelInfo,
  McpToolInfo,
  SecretSummary,
  ToolCallResult,
  DraftToolResult,
  ToolInput,
  AgentBundle,
  ImportResult,
  Run,
  RunStats,
  Trigger,
  TriggerInput,
  TriggerRunResult,
} from "@agent-studio/schema";
import type { UIMessage } from "ai";

export interface HealthCheck {
  id: string;
  label: string;
  ok: boolean;
  level: "required" | "warn";
  detail: string;
  fix?: string;
}

export interface RunQuery {
  agent?: string;
  trigger?: string;
  source?: string;
  status?: string;
  before?: number;
  limit?: number;
}

const qs = (q: object) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "" && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** Fired on window when the API says the session is missing or expired. */
export const AUTH_REQUIRED_EVENT = "studio:auth-required";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData;
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: isForm ? init?.headers : { "content-type": "application/json", ...init?.headers },
  });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: { message: string; path: unknown[] }[] };
  if (res.status === 401 && "auth" in data) {
    window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT, { detail: (data as { auth: string }).auth }));
  }
  if (!res.ok) {
    const detail = data.issues?.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new Error(detail || data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export type McpConnectResult =
  | { state: "ready"; tools: McpToolInfo[] }
  | { state: "authorizing"; authUrl: string }
  | { state: "failed"; error: string };

export const api = {
  models: () => request<{ models: ModelInfo[]; defaultModel: string }>("/models"),

  listAgents: () => request<{ agents: AgentSummary[] }>("/agents"),
  getAgent: (id: string) => request<{ agent: AgentDetail }>(`/agents/${id}`),
  createAgent: (input: { name: string; description?: string; config?: Partial<AgentConfig> }) =>
    request<{ agent: AgentDetail }>("/agents", json("POST", input)),
  updateAgent: (id: string, patch: { name?: string; description?: string }) =>
    request<{ agent: AgentDetail }>(`/agents/${id}`, json("PATCH", patch)),
  archiveAgent: (id: string) => request<void>(`/agents/${id}`, { method: "DELETE" }),
  saveVersion: (id: string, config: AgentConfig, note = "") =>
    request<{ saved: { id: string; version: number; created: boolean }; agent: AgentDetail }>(
      `/agents/${id}/versions`,
      json("POST", { config, note }),
    ),
  getVersion: (id: string, versionId: string) => request<{ version: AgentVersion }>(`/agents/${id}/versions/${versionId}`),
  publish: (id: string, versionId: string) => request<{ agent: AgentDetail }>(`/agents/${id}/publish`, json("POST", { versionId })),

  listTools: () => request<{ tools: CustomTool[] }>("/tools"),
  createTool: (input: ToolInput) => request<{ tool: CustomTool }>("/tools", json("POST", input)),
  updateTool: (id: string, input: ToolInput) => request<{ tool: CustomTool }>(`/tools/${id}`, json("PUT", input)),
  deleteTool: (id: string) => request<void>(`/tools/${id}`, { method: "DELETE" }),
  testTool: (id: string, args: Record<string, unknown>) => request<{ result: ToolCallResult }>(`/tools/${id}/test`, json("POST", { args })),
  testDraftTool: (tool: ToolInput, args: Record<string, unknown>) => request<{ result: ToolCallResult }>("/tools/test-draft", json("POST", { tool, args })),
  draftTool: (req: string, docsUrl?: string) => request<{ draft: DraftToolResult }>("/tools/draft", json("POST", { request: req, docsUrl })),

  listSecrets: () => request<{ secrets: SecretSummary[] }>("/secrets"),
  putSecret: (name: string, value: string) => request<{ ok: true }>("/secrets", json("PUT", { name, value })),
  deleteSecret: (name: string) => request<void>(`/secrets/${encodeURIComponent(name)}`, { method: "DELETE" }),

  listConnections: () => request<{ connections: Connection[] }>("/connections"),
  createConnection: (input: ConnectionInput) =>
    request<{ connection: Connection; result: McpConnectResult }>("/connections", json("POST", input)),
  connect: (id: string) => request<{ connection: Connection; result: McpConnectResult }>(`/connections/${id}/connect`, { method: "POST" }),
  refreshConnection: (id: string) =>
    request<{ connection: Connection; result: McpConnectResult }>(`/connections/${id}/refresh`, { method: "POST" }),
  deleteConnection: (id: string) => request<void>(`/connections/${id}`, { method: "DELETE" }),

  listFiles: (agentId: string) => request<{ files: KnowledgeFile[] }>(`/agents/${agentId}/files`),
  uploadFile: (agentId: string, file: File) => {
    const body = new FormData();
    body.set("file", file);
    return request<{ id: string; status: string; error: string | null }>(`/agents/${agentId}/files`, { method: "POST", body });
  },
  deleteFile: (agentId: string, fileId: string) => request<void>(`/agents/${agentId}/files/${fileId}`, { method: "DELETE" }),

  listTriggers: (agentId: string) => request<{ triggers: Trigger[] }>(`/agents/${agentId}/triggers`),
  createTrigger: (agentId: string, input: TriggerInput) =>
    request<{ trigger: Trigger; token?: string }>(`/agents/${agentId}/triggers`, json("POST", input)),
  updateTrigger: (id: string, input: TriggerInput) => request<{ trigger: Trigger }>(`/triggers/${id}`, json("PUT", input)),
  deleteTrigger: (id: string) => request<void>(`/triggers/${id}`, { method: "DELETE" }),
  rotateTrigger: (id: string) => request<{ token: string }>(`/triggers/${id}/rotate`, { method: "POST" }),
  runTrigger: (id: string, vars?: Record<string, unknown>) =>
    request<{ result: TriggerRunResult }>(`/triggers/${id}/run`, json("POST", { vars })),

  listRuns: (q: RunQuery = {}) => request<{ runs: Run[] }>(`/runs${qs(q)}`),
  runStats: (days = 7, agent?: string) => request<{ stats: RunStats }>(`/runs/stats${qs({ days, agent })}`),
  getRun: (id: string) => request<{ run: Run }>(`/runs/${id}`),
  runTranscript: (id: string) => request<{ messages: UIMessage[] }>(`/runs/${id}/transcript`),

  health: () => request<{ checks: HealthCheck[]; origin: string }>("/setup/health"),
  tick: () => request<{ fired: string[] }>("/setup/tick", { method: "POST" }),

  exportAgent: (id: string) => request<AgentBundle>(`/agents/${id}/export`),
  importAgent: (bundle: unknown) => request<ImportResult>("/agents/import", json("POST", bundle)),
};
