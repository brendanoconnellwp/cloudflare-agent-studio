/**
 * Portable agent bundle: everything needed to recreate an agent in another
 * install (or to generate standalone code from it). Secret values never leave
 * the install; the bundle lists the secret names it needs instead.
 */
import { z } from "zod";
import { AgentConfig } from "./config";
import { ConnectionInput, ToolInput } from "./tools";
import { TriggerInput } from "./triggers";

export const BUNDLE_FORMAT = "agent-studio.agent/v1";

export const AgentBundle = z.object({
  format: z.literal(BUNDLE_FORMAT),
  exportedAt: z.string(),
  agent: z.object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().optional(),
    description: z.string().max(2000).default(""),
  }),
  /** toolIds and mcp[].connectionId refer to the `ref` fields below, not to database ids. */
  config: AgentConfig,
  tools: z.array(ToolInput.extend({ ref: z.string() })).default([]),
  connections: z.array(ConnectionInput.extend({ ref: z.string() })).default([]),
  triggers: z.array(TriggerInput).default([]),
  secretsNeeded: z.array(z.string()).default([]),
});
export type AgentBundle = z.infer<typeof AgentBundle>;

export interface ImportResult {
  agentId: string;
  /** Plain-language notes: tools reused, apps to connect, secrets to set, triggers left off. */
  notes: string[];
}
