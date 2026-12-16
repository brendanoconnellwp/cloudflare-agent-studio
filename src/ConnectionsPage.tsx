import type { Connection, ConnectionInput, SecretSummary } from "@agent-studio/schema";
import { useCallback, useEffect, useState } from "react";
import { ConnectionStatus } from "./AgentTools";
import { api, type McpConnectResult } from "./api";
import { IconChevron, IconLock, IconPlug, IconPlus, IconRefresh, IconTrash } from "./icons";
import { Banner, EmptyState, errorText, Link, PageHeader, Skeleton } from "./ui";

interface Props {
  query: string;
  navigate: (to: string) => void;
}

const BLANK: ConnectionInput = { name: "", url: "", authType: "none" };

/** One-click starting points. All are remote MCP servers run by the provider. */
const PRESETS: { name: string; url: string; authType: ConnectionInput["authType"]; blurb: string }[] = [
  { name: "Composio", url: "https://connect.composio.dev/mcp", authType: "oauth", blurb: "500+ apps in one: Gmail, Slack, Sheets, HubSpot…" },
  { name: "Notion", url: "https://mcp.notion.com/mcp", authType: "oauth", blurb: "Search, read and update pages" },
  { name: "Linear", url: "https://mcp.linear.app/mcp", authType: "oauth", blurb: "Issues, projects and comments" },
  { name: "GitHub", url: "https://api.githubcopilot.com/mcp/", authType: "bearer", blurb: "Repos, issues and pull requests (needs a token)" },
  { name: "Cloudflare Docs", url: "https://docs.mcp.cloudflare.com/mcp", authType: "none", blurb: "Search Cloudflare's documentation" },
];

export function ConnectionsPage({ query, navigate }: Props) {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [form, setForm] = useState<ConnectionInput | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      setConnections((await api.listConnections()).connections);
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }, []);

  useEffect(() => {
    void refresh();
    api.listSecrets().then((r) => setSecrets(r.secrets), () => {});
  }, [refresh]);

  // Back from an OAuth sign-in: /connections?connection=<id>&result=ok|error
  useEffect(() => {
    const params = new URLSearchParams(query);
    const id = params.get("connection");
    if (!id) return;
    navigate("/connections");
    if (params.get("result") === "ok") {
      setStatus({ kind: "ok", text: "Signed in. Loading tools…" });
      void run(id, () => api.refreshConnection(id));
    } else {
      setStatus({ kind: "error", text: "Sign-in was cancelled or failed. Try Connect again." });
      void refresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function handle(result: McpConnectResult, name: string) {
    if (result.state === "ready") setStatus({ kind: "ok", text: `${name}: connected, ${result.tools.length} tool${result.tools.length === 1 ? "" : "s"}.` });
    else if (result.state === "authorizing") {
      setStatus({ kind: "warn", text: `${name} needs you to sign in. Opening the provider…` });
      window.location.assign(result.authUrl);
    } else setStatus({ kind: "error", text: `${name}: ${result.error}` });
  }

  async function run(id: string, fn: () => Promise<{ connection: Connection; result: McpConnectResult }>) {
    setBusy(id);
    try {
      const r = await fn();
      handle(r.result, r.connection.name);
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  async function create() {
    if (!form) return;
    setBusy("new");
    setStatus(null);
    try {
      const input: ConnectionInput = { ...form, secretName: form.authType === "bearer" ? form.secretName : undefined };
      const r = await api.createConnection(input);
      setForm(null);
      handle(r.result, r.connection.name);
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(null);
      void refresh();
    }
  }

  async function remove(c: Connection) {
    if (!window.confirm(`Remove ${c.name}? Agents using it lose its tools on their next turn.`)) return;
    try {
      await api.deleteConnection(c.id);
      await refresh();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        eyebrow="Integrations"
        title="Apps"
        subtitle="Connect the services your agents work with. Sign in once here, then choose in each agent what it's allowed to do."
        actions={!form && <button className="btn-secondary" onClick={() => setForm(BLANK)}><IconPlus size={15} /> Add by URL</button>}
      />
      <div className="mx-auto max-w-[52rem] space-y-4 px-8 py-8">
        {status && <Banner kind={status.kind} onClose={() => setStatus(null)}>{status.text}</Banner>}

        {form && (
          <div className="card animate-enter space-y-5 ring-1 ring-orange-500/20">
            <div>
              <h2 className="section-title">{form.name ? `Connect ${form.name}` : "Connect an app"}</h2>
              <p className="hint mt-0.5">Any service with an MCP server address (Streamable HTTP or SSE).</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-[1fr_2fr]">
              <div>
                <label className="label" htmlFor="cname">Name</label>
                <input id="cname" className="field" placeholder="GitHub" value={form.name} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <label className="label" htmlFor="curl">MCP server address</label>
                <input id="curl" className="field font-mono" placeholder="https://mcp.example.com/mcp" value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })} />
              </div>
            </div>
            <div>
              <span className="label">Authentication</span>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Authentication">
                {([
                  { v: "none", t: "None", d: "Public server" },
                  { v: "oauth", t: "OAuth", d: "Sign in with the provider" },
                  { v: "bearer", t: "Bearer token", d: "From a secret" },
                ] as const).map((o) => {
                  const on = form.authType === o.v;
                  return (
                    <button key={o.v} type="button" role="radio" aria-checked={on} onClick={() => setForm({ ...form, authType: o.v })}
                      className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        on ? "border-orange-500 bg-orange-500/[0.06] ring-3 ring-orange-500/10" : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700"
                      }`}>
                      <div className="text-[13px] font-medium">{o.t}</div>
                      <div className="text-[11.5px] text-zinc-500">{o.d}</div>
                    </button>
                  );
                })}
              </div>
            </div>
            {form.authType === "bearer" && (
              <div className="animate-enter">
                <label className="label" htmlFor="csecret">Token secret</label>
                {secrets.length === 0 ? (
                  <p className="hint">No secrets yet. <Link to="/secrets" className="underline underline-offset-2">Add one</Link> first.</p>
                ) : (
                  <select id="csecret" className="field font-mono" value={form.secretName ?? ""} onChange={(e) => setForm({ ...form, secretName: e.target.value || undefined })}>
                    <option value="">Choose a secret…</option>
                    {secrets.map((s) => <option key={s.name} value={s.name}>{s.name}</option>)}
                  </select>
                )}
              </div>
            )}
            <div className="flex justify-end gap-2 border-t border-zinc-200/80 pt-4 dark:border-zinc-800/70">
              <button className="btn-ghost" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn-primary" onClick={create}
                disabled={busy === "new" || !form.name.trim() || !form.url.trim() || (form.authType === "bearer" && !form.secretName)}>
                {busy === "new" ? "Connecting…" : "Connect"}
              </button>
            </div>
          </div>
        )}

        {!form && connections && (() => {
          const available = PRESETS.filter((p) => !connections.some((c) => c.url.replace(/\/$/, "") === p.url.replace(/\/$/, "")));
          if (!available.length) return null;
          return (
            <section className="pb-4">
              <h2 className="section-title">Popular apps</h2>
              <p className="hint mt-0.5 mb-3">One click to set up. You'll sign in with the app itself; Studio never sees your password.</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {available.map((p) => (
                  <button key={p.url} className="panel group flex items-start gap-3 p-3.5 text-left transition-colors hover:border-zinc-300 dark:hover:border-zinc-700"
                    onClick={() => setForm({ name: p.name, url: p.url, authType: p.authType })}>
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-[13px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      {p.name[0]}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-[13px] font-medium">
                        {p.name}
                        <IconPlus size={13} className="ml-auto text-zinc-400 group-hover:text-orange-600" />
                      </span>
                      <span className="block text-[12px] leading-snug text-zinc-500">{p.blurb}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })()}

        {connections && connections.length > 0 && !form && <h2 className="section-title pt-2">Connected</h2>}

        {connections === null ? (
          <Skeleton rows={2} />
        ) : connections.length === 0 && !form ? (
          <div className="card">
            <EmptyState
              icon={<IconPlug size={22} />}
              title="No apps connected"
              actions={<button className="btn-primary" onClick={() => setForm(BLANK)}><IconPlus size={15} /> Add by URL</button>}
            >
              Pick a popular app above, or add any service that offers an MCP server.
            </EmptyState>
          </div>
        ) : (
          connections.map((c) => (
            <div key={c.id} className="card animate-enter p-0">
              <div className="flex items-center gap-3.5 px-5 py-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                  <IconPlug size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[14px] font-semibold">{c.name}</span>
                    <ConnectionStatus status={c.status} />
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 truncate text-[12px] text-zinc-500">
                    <span className="truncate font-mono">{c.url}</span>
                    <span className="text-zinc-300 dark:text-zinc-700">·</span>
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <IconLock size={11} />
                      {c.authType === "none" ? "No auth" : c.authType === "oauth" ? "OAuth" : <span className="font-mono">{c.secretName}</span>}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {c.status === "ready" ? (
                    <button className="btn-secondary h-7 gap-1.5 px-2.5 text-[12px]" disabled={busy === c.id} onClick={() => run(c.id, () => api.refreshConnection(c.id))}>
                      <IconRefresh size={13} className={busy === c.id ? "animate-spin" : ""} /> Refresh
                    </button>
                  ) : (
                    <button className="btn-primary h-7 px-2.5 text-[12px]" disabled={busy === c.id} onClick={() => run(c.id, () => api.connect(c.id))}>
                      {busy === c.id ? "Connecting…" : c.authType === "oauth" ? "Sign in" : "Connect"}
                    </button>
                  )}
                  <button className="btn-ghost h-7 w-7 px-0 hover:text-red-600 dark:hover:text-red-400" onClick={() => remove(c)} aria-label={`Remove ${c.name}`} title="Remove">
                    <IconTrash size={14} />
                  </button>
                </div>
              </div>
              {c.lastError && c.status !== "ready" && (
                <p className="border-t border-zinc-200/80 px-5 py-2.5 font-mono text-[11.5px] text-red-600 dark:border-zinc-800/70 dark:text-red-400">{c.lastError}</p>
              )}
              {c.tools.length > 0 && (
                <details className="group border-t border-zinc-200/80 dark:border-zinc-800/70">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 px-5 py-2.5 text-[12px] text-zinc-500 select-none hover:text-zinc-800 dark:hover:text-zinc-300">
                    <IconChevron size={12} className="transition-transform group-open:rotate-90" />
                    {c.tools.length} action{c.tools.length === 1 ? "" : "s"}
                  </summary>
                  <ul className="grid gap-px bg-zinc-200/60 sm:grid-cols-2 dark:bg-zinc-800/50">
                    {c.tools.map((t) => (
                      <li key={t.name} className="min-w-0 bg-well px-5 py-2.5">
                        <code className="font-mono text-[12px] font-medium">{t.name}</code>
                        {t.description && <p className="line-clamp-2 text-[11.5px] leading-snug text-zinc-500">{t.description}</p>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
