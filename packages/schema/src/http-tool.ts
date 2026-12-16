/**
 * Generic executor for custom HTTP function tools. Shared by the runtime
 * (agent turns) and the studio ("Test call" button). Pattern adapted from
 * Hare's custom-tool-executor (MIT): templating, SSRF guard, response shaping.
 */
import { readSecrets } from "./secrets";
import type { HttpToolConfig, ToolCallResult } from "./tools";

const PLACEHOLDER = /\{\{\s*(args|secret)\.([A-Za-z0-9_.\-]+)\s*\}\}/g;
const MAX_BODY_CHARS = 50_000;

/** Secret names a config references, so they can be fetched in one query. */
export function referencedSecrets(config: HttpToolConfig): string[] {
  const text = [config.url, config.bodyTemplate ?? "", ...config.headers.map((h) => h.value)].join("\n");
  return [...text.matchAll(PLACEHOLDER)].filter((m) => m[1] === "secret").map((m) => m[2]!);
}

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

type Encode = (s: string) => string;

function render(template: string, args: Record<string, unknown>, secrets: Map<string, string>, encode: Encode): string {
  return template.replace(PLACEHOLDER, (_m, kind: string, path: string) => {
    if (kind === "secret") {
      const v = secrets.get(path);
      if (v === undefined) throw new Error(`Secret ${path} is not set.`);
      return encode(v);
    }
    const v = getPath(args, path);
    if (v === undefined || v === null) return "";
    return encode(typeof v === "string" ? v : JSON.stringify(v));
  });
}

/**
 * Body templates are JSON. A placeholder that is a whole JSON string value,
 * like "{{args.labels}}", becomes the raw JSON value (arrays, numbers, null),
 * not a quoted string.
 */
const BODY_TOKEN = /"\{\{\s*args\.([A-Za-z0-9_.\-]+)\s*\}\}"|\{\{\s*(args|secret)\.([A-Za-z0-9_.\-]+)\s*\}\}/g;
// Single pass, so a value inserted from args is never itself expanded (no {{secret.*}} injection via arguments).
function renderJsonBody(template: string, args: Record<string, unknown>, secrets: Map<string, string>): string {
  return template.replace(BODY_TOKEN, (_m, wholePath: string | undefined, kind: string, path: string) => {
    if (wholePath !== undefined) return JSON.stringify(getPath(args, wholePath) ?? null);
    if (kind === "secret") {
      const v = secrets.get(path);
      if (v === undefined) throw new Error(`Secret ${path} is not set.`);
      return jsonString(v);
    }
    const v = getPath(args, path);
    return v === undefined || v === null ? "" : jsonString(typeof v === "string" ? v : JSON.stringify(v));
  });
}

const identity: Encode = (s) => s;
const jsonString: Encode = (s) => JSON.stringify(s).slice(1, -1);

/**
 * Blocks requests to private, loopback, link-local and metadata addresses by
 * literal host. (DNS rebinding is out of scope; Workers can't reach private
 * networks without Tunnel/VPC bindings anyway.)
 */
export function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`Invalid URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http(s) URLs are allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const blocked =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^0\./.test(host) ||
    host === "::1" ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe80:/.test(host);
  if (blocked) throw new Error(`Requests to ${host} are not allowed.`);
  return url;
}

export interface EgressPolicy {
  mode: "open" | "allowlist";
  hosts: string[];
}

/** True when `host` matches an allowlist entry: exact, or "*.domain" for any subdomain. */
export function hostAllowed(host: string, policy: EgressPolicy | undefined): boolean {
  if (!policy || policy.mode === "open") return true;
  const h = host.toLowerCase().replace(/\.$/, "");
  return policy.hosts.some((entry) => {
    const e = entry.toLowerCase().trim().replace(/\.$/, "");
    if (e.startsWith("*.")) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e;
  });
}

/** Throws a readable error when the agent's egress policy blocks `url`. */
export function assertEgress(url: string | URL, policy: EgressPolicy | undefined): void {
  const host = (typeof url === "string" ? new URL(url) : url).hostname;
  if (!hostAllowed(host, policy)) {
    throw new Error(`Blocked by this agent's network allowlist: ${host} is not on the list.`);
  }
}

export async function executeHttpTool(
  opts: { db: D1Database; secretsKey: string | undefined; tenantId: string; egress?: EgressPolicy },
  config: HttpToolConfig,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  const started = Date.now();
  try {
    const secrets = await readSecrets(opts.db, opts.secretsKey, opts.tenantId, referencedSecrets(config));
    const url = assertPublicUrl(render(config.url, args, secrets, encodeURIComponent));
    assertEgress(url, opts.egress);

    const headers = new Headers({ "user-agent": "agent-studio/1.0" });
    for (const h of config.headers) headers.set(h.name, render(h.value, args, secrets, identity));

    let body: string | undefined;
    const hasBody = config.method !== "GET" && config.method !== "DELETE";
    if (config.bodyTemplate) {
      body = renderJsonBody(config.bodyTemplate, args, secrets);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    } else if (hasBody) {
      body = JSON.stringify(args);
      headers.set("content-type", "application/json");
    } else {
      // Args not consumed by the URL template go on the query string.
      const usedInUrl = new Set([...config.url.matchAll(PLACEHOLDER)].filter((m) => m[1] === "args").map((m) => m[2]!.split(".")[0]));
      for (const [k, v] of Object.entries(args)) {
        if (!usedInUrl.has(k) && v !== undefined && v !== null) {
          url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
        }
      }
    }

    const res = await fetch(url, {
      method: config.method,
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    const text = await res.text();
    let parsed: unknown = text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}… [truncated]` : text;
    if ((res.headers.get("content-type") ?? "").includes("json")) {
      try {
        parsed = JSON.parse(text);
      } catch {
        // keep text
      }
    }
    return { ok: res.ok, status: res.status, durationMs: Date.now() - started, body: parsed };
  } catch (e) {
    return { ok: false, durationMs: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
  }
}
