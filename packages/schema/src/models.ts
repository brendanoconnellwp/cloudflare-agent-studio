/**
 * Model catalog for the studio's model dropdown.
 *
 * Every id is passed straight to `createAI(...)(id)` from `agents/models/ai-sdk`,
 * which routes it through AI Gateway:
 *   - `@cf/...`          → Workers AI (billed to the install's Cloudflare account)
 *   - `<author>/<model>` → AI Gateway catalog (Unified Billing or a BYOK key on the gateway)
 *   - `dynamic/<route>`  → an AI Gateway dynamic route
 *
 * The Workers AI ids below are taken from the installed @cloudflare/workers-types
 * catalog and the agents package's curated list. Prices are USD per million tokens
 * where we have checked them; undefined means "not checked", not "free".
 * The list is a convenience, not an allowlist: the editor also accepts any custom id.
 */

export type ModelProvider = "workers-ai" | "gateway-catalog";

export interface ModelInfo {
  id: string;
  label: string;
  provider: ModelProvider;
  family: string;
  /** Supports tool/function calling. Needed for Phase 2 tools. */
  tools: boolean;
  contextWindow?: number;
  inputPerM?: number;
  outputPerM?: number;
  note?: string;
}

export const DEFAULT_MODEL_ID = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

export const MODELS: readonly ModelInfo[] = [
  // DeepSeek
  {
    id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017",
    label: "DeepSeek V4.1 Flash",
    provider: "workers-ai",
    family: "DeepSeek",
    tools: true,
    contextWindow: 1_048_576,
    inputPerM: 0.3,
    outputPerM: 1.2,
    note: "Default. Cheap, 1M context, function calling, reasoning.",
  },
  {
    id: "@cf/deepseek-ai/deepseek-v4-flash-0731",
    label: "DeepSeek V4 Flash",
    provider: "workers-ai",
    family: "DeepSeek",
    tools: true,
  },
  {
    id: "@cf/deepseek-ai/deepseek-v4-pro-0813",
    label: "DeepSeek V4 Pro",
    provider: "workers-ai",
    family: "DeepSeek",
    tools: true,
    note: "Larger, slower, more capable.",
  },
  // Other open models on Workers AI
  {
    id: "@cf/zai-org/glm-4.7-flash",
    label: "GLM 4.7 Flash",
    provider: "workers-ai",
    family: "GLM",
    tools: true,
    note: "Cloudflare's suggested default for chat agents.",
  },
  { id: "@cf/zai-org/glm-5.3", label: "GLM 5.3", provider: "workers-ai", family: "GLM", tools: true },
  { id: "@cf/moonshotai/kimi-k2.6", label: "Kimi K2.6", provider: "workers-ai", family: "Kimi", tools: true },
  { id: "@cf/openai/gpt-oss-120b", label: "gpt-oss 120B", provider: "workers-ai", family: "gpt-oss", tools: true },
  { id: "@cf/openai/gpt-oss-20b", label: "gpt-oss 20B", provider: "workers-ai", family: "gpt-oss", tools: true },
  { id: "@cf/qwen/qwen3-30b-a3b-fp8", label: "Qwen3 30B A3B", provider: "workers-ai", family: "Qwen", tools: true },
  {
    id: "@cf/meta/llama-4-scout-17b-16e-instruct",
    label: "Llama 4 Scout 17B",
    provider: "workers-ai",
    family: "Llama",
    tools: true,
  },
  {
    id: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    label: "Llama 3.3 70B (fast)",
    provider: "workers-ai",
    family: "Llama",
    tools: true,
  },
  {
    id: "@cf/mistralai/mistral-small-3.1-24b-instruct",
    label: "Mistral Small 3.1 24B",
    provider: "workers-ai",
    family: "Mistral",
    tools: true,
  },
  // Frontier models via the AI Gateway catalog (Unified Billing or BYOK on the gateway).
  // Catalog spelling can differ from the vendor's; these follow the agents package docs.
  {
    id: "anthropic/claude-opus-4.8",
    label: "Claude Opus 4.8",
    provider: "gateway-catalog",
    family: "Anthropic",
    tools: true,
    note: "Needs Unified Billing credits or an Anthropic key stored on the gateway.",
  },
  {
    id: "openai/gpt-5.5",
    label: "GPT-5.5",
    provider: "gateway-catalog",
    family: "OpenAI",
    tools: true,
    note: "Needs Unified Billing credits or an OpenAI key stored on the gateway.",
  },
] as const;

export function findModel(id: string): ModelInfo | undefined {
  return MODELS.find((m) => m.id === id);
}

/** Shape check only: what `createAI` can route. */
export function isRoutableModelId(id: string): boolean {
  return /^@cf\/[\w.-]+\/[\w.:-]+$/.test(id) || /^[\w.-]+\/[\w.:-]+$/.test(id);
}
