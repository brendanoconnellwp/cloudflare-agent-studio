# Agent Studio

A config-driven AI agent builder on Cloudflare. An agent is a versioned row of config (prompt, model, tools), not a deployed Worker: edit it in the studio and chat with it immediately, no redeploy.

Self-hosted and single-tenant: each install runs in your own Cloudflare account, so model usage bills to your AI Gateway / Workers AI.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/brendanoconnellwp/cloudflare-agent-studio)

![Agent Studio: agent editor with the playground on the right](docs/studio.png)

## Quick start

**One click.** Press the button above. Cloudflare copies this repo into your GitHub account, creates the D1 database and queue, builds the code-execution container, deploys one Worker and applies the database migrations. It asks for two secrets:

| Secret | What to enter |
|---|---|
| `ADMIN_PASSWORD` | The password for the studio's login page. Anyone with it can run agents on your account, so make it long. |
| `SECRETS_KEY` | Encrypts the API keys you store in the studio. Any long random string (`openssl rand -base64 32`). **Never change it later**: stored secrets would become unreadable. |

When the build finishes, open the `*.workers.dev` URL, sign in, and check **Setup**. Every later push to your copy of the repo redeploys automatically.

**Requirements:** a Cloudflare account on the **Workers Paid** plan (code execution runs on Containers, which the free plan doesn't include). Workers AI usage is billed per token; the default model costs about $0.30 / $1.20 per million tokens.

**From your terminal instead:**

```sh
git clone https://github.com/brendanoconnellwp/cloudflare-agent-studio && cd cloudflare-agent-studio
pnpm install
npx wrangler login
pnpm run setup        # Docker must be running: it builds the code-execution image
```

`setup` deploys, creates the database and queue, generates `SECRETS_KEY` and an `ADMIN_PASSWORD` (printed once), and is safe to re-run. Later updates are `pnpm run deploy`.

**Locally, without deploying:**

```sh
pnpm install
pnpm run setup --local   # writes .dev.vars, applies local migrations
pnpm dev                 # http://localhost:5173, no login on localhost
```

Workers AI and AI Search always run against your real account, even in dev, so run `npx wrangler login` first.

## Layout

One Worker, one repo root:

```
src/             React UI (static assets)
worker/          Hono API for the studio, login, webhooks; the Worker entry (worker/index.ts)
worker/runtime/  ConfigAgent DO (AIChatAgent, one per chat session), McpConnection DO (one per MCP
                 server), CodeSandbox container DO (one per session), cron/email/queue handlers
sandbox/         Dockerfile for the code-execution container
packages/schema  Zod config types, model catalog, D1 queries
migrations/      D1 migrations
```

## Architecture

Everything runs in one Worker in your account. The studio API owns the config in D1; each chat session is its own Durable Object that reads its pinned config version and calls models through your AI Gateway.

```mermaid
flowchart LR
  browser([Browser])
  callers([Webhook callers<br/>Email · other Workers])

  subgraph worker["agent-studio Worker"]
    assets[Static UI<br/>React]
    login[Login<br/>ADMIN_PASSWORD]
    api[Studio API<br/>/api/*]
    hooks[Webhooks<br/>/hooks/*]
    handlers[cron · email · queue<br/>handlers]
    subgraph dos["Durable Objects"]
      agent[ConfigAgent<br/>one per chat session]
      mcp[McpConnection<br/>one per MCP app]
      sandbox[CodeSandbox<br/>container per session]
    end
  end

  d1[(D1<br/>agents · versions · tools<br/>secrets · triggers · runs)]
  search[(AI Search<br/>one instance per agent)]
  gateway[AI Gateway]
  models[Workers AI<br/>+ model catalog]
  ext[External APIs<br/>and MCP servers]

  browser --> assets
  browser --> login --> api
  browser -- "/agents/* WebSocket" --> agent
  callers --> hooks
  callers --> handlers
  api --> d1
  api --> mcp
  hooks --> agent
  handlers --> agent
  agent --> d1
  agent --> gateway --> models
  agent --> search
  agent --> sandbox
  agent --> mcp --> ext
  agent -- "custom HTTP tools<br/>egress allowlist" --> ext
```

### A chat turn

A session pins the config version it started on, so saving a new version never changes a conversation mid-flight.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (playground)
  participant W as Worker
  participant A as ConfigAgent DO<br/>agentId__sessionId
  participant D as D1
  participant G as AI Gateway → model
  participant T as Tools

  B->>W: WebSocket /agents/config-agent/… (session cookie)
  W->>W: check login
  W->>A: route to the session's Durable Object
  B->>A: user message
  A->>D: load pinned config version (first turn pins it)
  A->>A: build tools from config<br/>(built-ins, custom HTTP, MCP, knowledge)
  loop up to "max steps per turn"
    A->>G: streamText (tagged tenant/agent/version/session)
    G-->>A: tokens / tool calls
    opt tool call
      alt needs approval
        A-->>B: ask Approve / Deny
        B->>A: decision
      end
      A->>T: run tool (egress allowlist applies)
      T-->>A: result
    end
  end
  A-->>B: streamed reply
  A->>D: record run (tokens, est. cost, tools)
```

### Triggers

Triggers run an agent with nobody chatting. All four kinds end in the same place: the trigger's prompt template is filled in and sent to a ConfigAgent session running the agent's **published** version.

```mermaid
flowchart LR
  cron["Cron tick<br/>every minute"] -->|due schedules,<br/>claimed atomically| fire
  hook["POST /hooks/:id<br/>bearer token"] --> fire
  mail["Email Routing"] --> fire
  queue["Queue<br/>agent-studio-tasks"] --> fire
  fire["fireTrigger<br/>render prompt template"] --> session{"Memory"}
  session -->|new conversation| fresh[New ConfigAgent session]
  session -->|continue| same[Same session every run]
  fresh --> run[Run headless turn] --> runs[(runs table)]
  same --> run
  run -.->|email| reply[Reply in thread]
  run -.->|webhook, wait mode| resp[HTTP response with output]
```

Chat sessions keep their state in Durable Object storage, so a redeploy only drops open connections for a moment; the playground reconnects and the conversation is still there.

## How config versions work

- Every **Save** writes a new immutable `agent_versions` row (`v1`, `v2`, …). Saving an unchanged config is a no-op.
- **Publish** marks a version live. Triggers (and later MCP and widgets) run the published version, falling back to the latest save if nothing is published.
- A chat **session pins its version on its first turn** and keeps it. The playground asks for the latest saved version; to test a new save, click **New session**.
- Loading an old version into the editor and saving restores it as a new version.

## Tools

Enabled per agent on its **Tools** tab. The runtime builds the tool set fresh each turn from the session's pinned config, and lists the enabled tools for the model after the system prompt.

| Kind | Name the model sees | Backed by |
|---|---|---|
| Web search | `web_search` | Cloudflare Web Search via AI Gateway (beta) |
| URL context | `fetch_url` | `env.AI` web fetch (beta) |
| Code execution | `run_code` | A container per session (Python, Node, bash; no internet; `/workspace` persists for the session) |
| Knowledge search | `search_knowledge` | One AI Search instance per agent (`agent-<id>`), filled from the **Knowledge** tab |
| Function tools | their own name | HTTP calls defined on the **Tools** page: JSON Schema, method, URL, headers, optional body template, **Test call** button |
| MCP | `<connection>_<tool>` | Remote MCP servers from **Connections** (none, bearer or OAuth), with per-agent, per-tool on/off |

Any tool can be marked **Needs approval**: the turn pauses and the playground shows Approve / Deny.

Function tool templates: `{{args.path}}` and `{{secret.NAME}}` work in the URL, headers and body. In a JSON body template, a placeholder that is a whole string value (`"labels": "{{args.labels}}"`) is replaced by the raw JSON value. Arguments are never re-expanded, so a model can't pull secrets in through an argument. Requests to private and loopback hosts are refused.

**Secrets** are AES-GCM encrypted in D1 with the `SECRETS_KEY` Worker secret and are write-only from the UI.

## Network access (egress allowlist)

Per agent, on the **Tools** tab. **Any public site** (default) or **Only sites I list**: exact hosts (`api.example.com`) or subdomain wildcards (`*.example.com`, which does not match `example.com` itself). Switching to the allowlist pre-fills the hosts the agent's tools and apps already use.

The list covers custom HTTP tools, `fetch_url` and MCP apps (an app whose host isn't listed is not connected). A blocked call returns an error the model can explain. Private and loopback addresses are always refused, list or not. Web search and the code sandbox (which has no internet) are unaffected.

## Triggers

Run an agent without anyone chatting. Set up on each agent's **Triggers** tab; every trigger has **Run now** for testing. Triggers run the agent's published version.

| Kind | Fires when | Notes |
|---|---|---|
| Schedule | A cron expression comes due, in the timezone you pick | The runtime ticks once a minute and claims each due schedule atomically, so it never double-fires. Schedules live in D1, so adding one needs no redeploy. **Only fires when deployed**; in dev use Setup → *Fire due schedules now*. |
| Webhook | `POST /hooks/<trigger id>` | Token as `Authorization: Bearer <token>`, `?token=` or `x-webhook-token`. Only a SHA-256 of the token is stored; it is shown once, with *Make a new token* to rotate. Body up to 200 KB. **Wait for the answer** returns `{runId, status, output}`; **Reply at once** returns `202 {runId}`. |
| Email | Mail arrives at the address you set | Route that address to the **agent-studio** Worker in Email Routing. Can reply in-thread. Memory can be per sender. |
| Queue | A message lands on `agent-studio-tasks` | From any Worker with a producer binding: `env.AGENT_TASKS.send({ trigger: "<id>", data: {...} })`. |

The prompt is a template: `{{body}}`, `{{json.field}}`, `{{query.x}}` (webhook), `{{from}}`, `{{subject}}`, `{{text}}` (email), `{{data.field}}` (queue), and `{{now}}` everywhere. **Memory**: *new conversation each time*, or *continue one conversation* so the agent remembers earlier runs.

## Run history

**Runs** (sidebar, and each agent's **Runs** tab) lists every turn from the playground and from triggers: input, output, tools called, tokens, and estimated cost from the model catalog's per-token prices. Open a run for the full conversation. A turn that pauses for approval shows as *Needs approval* and, once approved, the rest of the turn is added to the same run. Exact billing is in your AI Gateway logs (each call is tagged with tenant, agent, version and session).

## Export and import

The download icon in the agent header gives:

- **Agent file (.json)**: config, custom tools, apps and triggers, without secret values. **Import** (agents list) recreates it in another install, reusing tools with the same name and apps with the same URL. Imported triggers start switched off, and the result lists any secrets to add.
- **Standalone code (.zip)**: a Worker project on the Agents SDK with the prompt, model and custom HTTP tools baked in, plus webhook routes and the cron schedules. It runs without the studio. Things that depend on studio infrastructure (MCP apps, knowledge, code execution, approvals) are left as TODOs at the top of `src/index.ts`.

## Models

The dropdown lists curated models from `packages/schema/src/models.ts`; **Custom model id…** accepts anything `createAI` can route:

| Id shape | Goes to | Billing |
|---|---|---|
| `@cf/<author>/<model>` | Workers AI | The install's Cloudflare account |
| `<author>/<model>` (e.g. `openai/gpt-5.5`) | AI Gateway catalog | Unified Billing credits or a key stored on the gateway |
| `dynamic/<route>` | AI Gateway dynamic route | Whatever the route uses |

Default: `@cf/deepseek-ai/deepseek-v4.1-flash-1017` ($0.30 / $1.20 per M tokens, 1M context, function calling).

Every call goes through the AI Gateway named by `AI_GATEWAY_ID` (default `default`, auto-created), tagged with `tenant`, `agent`, `version` and `session` metadata for cost per agent and per run. Chat responses skip the gateway cache.

## Develop

```sh
pnpm install
pnpm run setup --local
pnpm dev
pnpm typecheck
```

Local dev caveats:

- **AI Search** has no local emulator; the binding is `remote: true`, so knowledge files go to your real account. Indexing a brand-new instance can take several minutes; the Knowledge tab shows "indexing" and refreshes on its own.
- Local dev uploads **text formats only** (md, txt, csv, json, html…). Binary files (PDF, Office) can't cross the remote-binding proxy; they work when deployed.
- **Code execution** doesn't run locally on Windows (`dev.enable_containers: false`); turning it on returns a clear tool error. It works when deployed.
- MCP OAuth redirects come back to `<studio origin>/agents/mcp-connection/<id>/callback`, so the provider must accept that origin.
- With `ADMIN_PASSWORD` empty in `.dev.vars`, localhost skips the login. Set it to try the login page.

## Security

- **Login.** The studio API and chat sessions need a session cookie, issued for `ADMIN_PASSWORD` and signed with it (changing the password signs everyone out). With no password set, a deployed studio refuses every request and shows how to set one; only `localhost` opens without it.
- **Webhooks** (`/hooks/*`) skip the login and check their own per-trigger token.
- **Cloudflare Access** works on top if you want SSO: protect the Worker's hostname and its preview URLs (`*-agent-studio.<subdomain>.workers.dev`), and add a **Bypass** policy for `/hooks` only (webhooks carry their own tokens). MCP OAuth callbacks need no bypass: they return to your own signed-in browser.
- **Secrets** you store in the studio are AES-GCM encrypted in D1 with `SECRETS_KEY` and are write-only from the UI.
- The Worker refuses cross-site requests that carry the cookie (form posts, cross-site WebSockets).

> Pinned on purpose: `@cloudflare/vite-plugin` stays on 1.x. Version 2 drops `wrangler.jsonc` in favour of `cf` CLI config; migrate deliberately, not by accident.

## License

MIT. See [LICENSE](LICENSE).

## Roadmap

- **Phase 1:** runtime, versioned config, model picker, playground.
- **Phase 2:** built-in tools (URL fetch, web search, code execution, knowledge search), custom HTTP tools with a JSON-schema editor, MCP connections, file uploads, approvals, encrypted secrets.
- **Phase 3 (this):** schedule, webhook, email and queue triggers; run history with estimated cost; egress allowlist; one-command install and a Setup page; agent import/export and export as code.
- **Phase 4:** operator console across client accounts.

Public routes (webhooks now; widget and MCP endpoint later) skip the login and carry their own auth.
