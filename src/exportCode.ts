/**
 * "Export as code": turns an agent bundle into a standalone Cloudflare Agents SDK
 * project, the escape hatch for when a client wants to own the code outright.
 * The output is a plain Worker: one AIChatAgent class with the prompt, model and
 * custom tools baked in, plus schedule and webhook entry points for its triggers.
 */
import type { AgentBundle } from "@agent-studio/schema";
import { strToU8, zipSync } from "fflate";

const json = (v: unknown) => JSON.stringify(v, null, 2);
const ident = (s: string) => s.replace(/[^A-Za-z0-9_]/g, "_").replace(/^(\d)/, "_$1");
const pascal = (s: string) =>
  s
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("") || "MyAgent";

export function generateProject(b: AgentBundle): Record<string, string> {
  const slug = (b.agent.slug ?? b.agent.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
  const cls = pascal(b.agent.name).replace(/^(\d)/, "A$1");
  const crons = b.triggers.filter((t) => t.kind === "cron" && t.enabled !== false);
  const hooks = b.triggers.filter((t) => t.kind === "webhook");
  const c = b.config;

  const toolCode = b.tools
    .filter((t) => c.toolIds.includes(t.ref))
    .map(
      (t) => `    ${ident(t.name)}: tool({
      description: ${JSON.stringify(t.description)},
      inputSchema: jsonSchema(${json(t.inputSchema).replace(/\n/g, "\n      ")}),
      execute: (args) => callHttp(this.env, ${json(t.config).replace(/\n/g, "\n        ")}, args as Record<string, unknown>),
    }),`,
    )
    .join("\n");

  const builtins: string[] = [];
  if (c.builtins.webSearch) builtins.push(`    web_search: webSearchTool({ binding: this.env.AI }),`);
  if (c.builtins.urlFetch) builtins.push(`    fetch_url: webFetchTool({ binding: this.env.AI }),`);
  const todo: string[] = [];
  if (c.builtins.codeExecution) todo.push("Code execution was on in the studio: add a Sandbox container (see @cloudflare/sandbox).");
  if (c.builtins.knowledgeSearch) todo.push("Knowledge search was on: create an AI Search instance, bind it, and add a search tool.");
  for (const conn of b.connections) todo.push(`App "${conn.name}" (MCP ${conn.url}): connect it with this.addMcpServer() in onStart and spread this.mcp.getAITools() into tools.`);
  if (c.approvalRequired.length) todo.push(`These tools needed approval in the studio: ${c.approvalRequired.join(", ")}. Add needsApproval: true to them.`);
  if (c.egress.mode === "allowlist") todo.push(`The studio limited network access to: ${c.egress.hosts.join(", ")}. callHttp() enforces the same list.`);

  const secrets = [...b.secretsNeeded, ...(hooks.length ? ["WEBHOOK_TOKEN"] : [])];
  const secretDecl = secrets.length
    ? `\n// Secrets (set with: wrangler secret put NAME). wrangler types only sees vars, so they're declared here.\ndeclare global {\n  interface Env {\n${secrets.map((s) => `    ${s}: string;`).join("\n")}\n  }\n}\n`
    : "";

  const index = `import { AIChatAgent } from "@cloudflare/ai-chat";
import { getAgentByName, routeAgentRequest } from "agents";
import { createAI } from "agents/models/ai-sdk";
${c.builtins.webSearch ? 'import { webSearchTool } from "agents/websearch/ai-sdk";\n' : ""}${c.builtins.urlFetch ? 'import { webFetchTool } from "agents/webfetch/ai-sdk";\n' : ""}import { convertToModelMessages, jsonSchema, stepCountIs, streamText, tool, type UIMessage } from "ai";

/**
 * ${b.agent.name}${b.agent.description ? ` - ${b.agent.description}` : ""}
 * Exported from Agent Studio on ${b.exportedAt.slice(0, 10)}.
${todo.map((t) => ` * TODO: ${t}`).join("\n")}
 */
const SYSTEM_PROMPT = ${JSON.stringify(c.systemPrompt)};
const MODEL = ${JSON.stringify(c.model)};
const ALLOWED_HOSTS: string[] | null = ${c.egress.mode === "allowlist" ? JSON.stringify(c.egress.hosts) : "null"};
${secretDecl}
export class ${cls} extends AIChatAgent<Env> {
  async onChatMessage() {
    const ai = createAI({ binding: this.env.AI, id: this.env.AI_GATEWAY_ID });
    const result = streamText({
      model: ai(MODEL${c.fallbackModels.length ? `, { fallback: ${JSON.stringify(c.fallbackModels)} }` : ""}),
      system: SYSTEM_PROMPT,
      messages: await convertToModelMessages(this.messages),
      temperature: ${c.temperature},${c.maxOutputTokens ? `\n      maxOutputTokens: ${c.maxOutputTokens},` : ""}
      stopWhen: stepCountIs(${c.maxSteps}),
      tools: this.tools(),
    });
    return result.toUIMessageStreamResponse();
  }

  tools() {
    return {
${[...builtins, toolCode].filter(Boolean).join("\n")}
    };
  }

  /** Runs one turn without a browser (schedules, webhooks) and returns the reply text. */
  async runPrompt(text: string): Promise<string> {
    const message: UIMessage = { id: crypto.randomUUID(), role: "user", parts: [{ type: "text", text }] };
    await this.saveMessages((messages) => [...messages, message]);
    const last = [...this.messages].reverse().find((m) => m.role === "assistant");
    return last?.parts.map((p) => (p.type === "text" ? p.text : "")).join("").trim() ?? "";
  }
}

// ---- Custom HTTP tools: {{args.x}} and {{secret.NAME}} (Worker secrets) ----

interface HttpConfig {
  method: string;
  url: string;
  headers: { name: string; value: string }[];
  bodyTemplate?: string;
  timeoutMs: number;
}

function fill(template: string, args: Record<string, unknown>, env: Env, encode = (s: string) => s): string {
  return template.replace(/\\{\\{\\s*(args|secret)\\.([\\w.-]+)\\s*\\}\\}/g, (_m, kind: string, path: string) => {
    const v = kind === "secret" ? (env as unknown as Record<string, unknown>)[path] : path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], args);
    return v === undefined || v === null ? "" : encode(typeof v === "string" ? v : JSON.stringify(v));
  });
}

async function callHttp(env: Env, cfg: HttpConfig, args: Record<string, unknown>) {
  const url = new URL(fill(cfg.url, args, env, encodeURIComponent));
  if (ALLOWED_HOSTS && !ALLOWED_HOSTS.some((h) => (h.startsWith("*.") ? url.hostname.endsWith(h.slice(1)) : url.hostname === h))) {
    return { error: \`\${url.hostname} is not on the allowed list.\` };
  }
  const headers = new Headers(cfg.headers.map((h) => [h.name, fill(h.value, args, env)] as [string, string]));
  let body: string | undefined;
  if (cfg.bodyTemplate) body = fill(cfg.bodyTemplate, args, env, (s) => JSON.stringify(s).slice(1, -1));
  else if (cfg.method !== "GET" && cfg.method !== "DELETE") body = JSON.stringify(args);
  else for (const [k, v] of Object.entries(args)) if (!cfg.url.includes(\`args.\${k}\`) && v != null) url.searchParams.set(k, String(v));
  if (body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const res = await fetch(url, { method: cfg.method, headers, body, signal: AbortSignal.timeout(cfg.timeoutMs) });
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: text.slice(0, 50_000) };
  }
}

// ---- Entry points ----

const agent = (env: Env, session: string) => getAgentByName(env.${cls}, session);

export default {
  async fetch(request, env) {${hooks
    .map(
      (h, i) => `
    // Webhook trigger "${h.name}"
    if (request.method === "POST" && new URL(request.url).pathname === "/hooks/${i === 0 ? "default" : ident(h.name).toLowerCase()}") {
      if (request.headers.get("authorization") !== \`Bearer \${env.WEBHOOK_TOKEN}\`) return new Response("Unauthorized", { status: 401 });
      const body = await request.text();
      const prompt = ${JSON.stringify((h.config as { prompt: string }).prompt)}.replace("{{body}}", body);
      const reply = await (await agent(env, \`webhook-\${crypto.randomUUID()}\`)).runPrompt(prompt);
      return Response.json({ reply });
    }`,
    )
    .join("")}
    // Chat: connect with useAgentChat({ agent: "${cls.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase()}", name: "<session id>" })
    return (await routeAgentRequest(request, env)) ?? new Response("Not found", { status: 404 });
  },${crons.length ? `

  async scheduled(controller, env, ctx) {
    const prompts: Record<string, string> = ${json(Object.fromEntries(crons.map((t) => [(t.config as { schedule: string }).schedule, (t.config as { prompt: string }).prompt]))).replace(/\n/g, "\n    ")};
    const prompt = prompts[controller.cron];
    if (prompt) ctx.waitUntil(agent(env, \`cron-\${Date.now()}\`).then((a) => a.runPrompt(prompt)));
  },` : ""}
} satisfies ExportedHandler<Env>;
`;

  const wrangler = {
    $schema: "node_modules/wrangler/config-schema.json",
    name: slug,
    main: "src/index.ts",
    compatibility_date: "2026-12-01",
    compatibility_flags: ["nodejs_compat"],
    ai: { binding: "AI" },
    durable_objects: { bindings: [{ name: cls, class_name: cls }] },
    migrations: [{ tag: "v1", new_sqlite_classes: [cls] }],
    ...(crons.length ? { triggers: { crons: [...new Set(crons.map((t) => (t.config as { schedule: string }).schedule))] } } : {}),
    vars: { AI_GATEWAY_ID: "default" },
    observability: { enabled: true },
  };

  const pkg = {
    name: slug,
    private: true,
    type: "module",
    scripts: { dev: "wrangler dev", deploy: "wrangler deploy", types: "wrangler types" },
    dependencies: { "@cloudflare/ai-chat": "^0.12.6", agents: "^0.36.0", ai: "^7.1.4", zod: "^4.6.7" },
    devDependencies: { typescript: "^5.9.3", wrangler: "^4.173.1" },
  };

  const readme = `# ${b.agent.name}

${b.agent.description || "An agent exported from Agent Studio."}

This is a standalone Cloudflare Worker built on the Agents SDK. It no longer needs Agent Studio.

## Run it

\`\`\`sh
npm install
npx wrangler types
${secrets.map((s) => `npx wrangler secret put ${s}`).join("\n") || "# no secrets needed"}
npm run dev
\`\`\`

Deploy with \`npm run deploy\`.

## What came across

- Model: \`${c.model}\`${c.fallbackModels.length ? `, falling back to ${c.fallbackModels.map((m) => `\`${m}\``).join(", ")}` : ""}
- Custom tools: ${b.tools.map((t) => `\`${t.name}\``).join(", ") || "none"}
- Built-in tools: ${Object.entries(c.builtins).filter(([, on]) => on).map(([k]) => k).join(", ") || "none"}
- Schedules: ${crons.map((t) => `${t.name} (\`${(t.config as { schedule: string }).schedule}\`, UTC)`).join(", ") || "none"}
- Webhooks: ${hooks.map((h, i) => `${h.name} → POST /hooks/${i === 0 ? "default" : ident(h.name).toLowerCase()}`).join(", ") || "none"}
${todo.length ? `\n## Left to do\n\n${todo.map((t) => `- ${t}`).join("\n")}\n` : ""}
Cron schedules run in UTC here (the studio supported time zones). \`agent.json\` is the original export, which Agent Studio can import again.
`;

  const tsconfig = {
    compilerOptions: {
      target: "es2022",
      module: "es2022",
      moduleResolution: "bundler",
      lib: ["es2023"],
      types: ["./worker-configuration.d.ts"],
      strict: true,
      skipLibCheck: true,
      noEmit: true,
    },
    include: ["src", "worker-configuration.d.ts"],
  };

  return {
    "src/index.ts": index,
    "wrangler.jsonc": json(wrangler) + "\n",
    "package.json": json(pkg) + "\n",
    "tsconfig.json": json(tsconfig) + "\n",
    "README.md": readme,
    "agent.json": json(b) + "\n",
    ".gitignore": "node_modules\n.wrangler\n.dev.vars\n",
  };
}

export function downloadBlob(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadProjectZip(b: AgentBundle) {
  const files = generateProject(b);
  const slug = (b.agent.slug ?? "agent").replace(/[^a-z0-9-]/gi, "-");
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, s]) => [`${slug}/${p}`, strToU8(s)])));
  downloadBlob(`${slug}.zip`, zip as BlobPart, "application/zip");
}
