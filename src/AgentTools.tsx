import { BUILTIN_TOOLS, mcpToolName, type AgentConfig, type BuiltinKey, type Connection, type CustomTool } from "@agent-studio/schema";
import { useEffect, useState, type ComponentType } from "react";
import { api } from "./api";
import { IconBook, IconChevron, IconFn, IconGlobe, IconLink, IconPlug, IconShield, IconTerminal } from "./icons";
import { Banner, errorText, Link, StatusPill, SettingsSection, Toggle } from "./ui";

export function countEnabledTools(c: AgentConfig): number {
  return Object.values(c.builtins).filter(Boolean).length + c.toolIds.length + c.mcp.length;
}

const BUILTIN_ICONS: Record<BuiltinKey, ComponentType<{ size?: number }>> = {
  webSearch: IconGlobe,
  urlFetch: IconLink,
  codeExecution: IconTerminal,
  knowledgeSearch: IconBook,
};

interface Props {
  config: AgentConfig;
  onChange: (c: AgentConfig) => void;
}

export function AgentTools({ config, onChange }: Props) {
  const [tools, setTools] = useState<CustomTool[] | null>(null);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.listTools().then((r) => setTools(r.tools), (e) => setError(errorText(e)));
    api.listConnections().then((r) => setConnections(r.connections), (e) => setError(errorText(e)));
  }, []);

  const set = (patch: Partial<AgentConfig>) => onChange({ ...config, ...patch });
  const needsApproval = (n: string) => config.approvalRequired.includes(n);
  const setApproval = (n: string, on: boolean) =>
    set({ approvalRequired: on ? [...new Set([...config.approvalRequired, n])] : config.approvalRequired.filter((x) => x !== n) });

  const toggleBuiltin = (k: BuiltinKey, on: boolean) => set({ builtins: { ...config.builtins, [k]: on } });
  const toggleTool = (t: CustomTool, on: boolean) =>
    set({
      toolIds: on ? [...config.toolIds, t.id] : config.toolIds.filter((id) => id !== t.id),
      approvalRequired: on ? config.approvalRequired : config.approvalRequired.filter((x) => x !== t.name),
    });

  const mcpEntry = (id: string) => config.mcp.find((m) => m.connectionId === id);
  const toggleConnection = (c: Connection, on: boolean) =>
    set({ mcp: on ? [...config.mcp, { connectionId: c.id, tools: null }] : config.mcp.filter((m) => m.connectionId !== c.id) });
  const toggleMcpTool = (c: Connection, tool: string, on: boolean) => {
    const entry = mcpEntry(c.id);
    if (!entry) return;
    const current = entry.tools ?? c.tools.map((t) => t.name);
    const next = on ? [...new Set([...current, tool])] : current.filter((x) => x !== tool);
    const all = c.tools.every((t) => next.includes(t.name));
    set({ mcp: config.mcp.map((m) => (m.connectionId === c.id ? { ...m, tools: all ? null : next } : m)) });
  };

  return (
    <>
      {error && <div className="pb-4"><Banner kind="error">{error}</Banner></div>}

      <SettingsSection bare title="Built-in tools" description="Each runs on a Cloudflare product in your account. Nothing to set up beyond switching it on.">
        <div className="grid gap-3 @md:grid-cols-2">
          {(Object.keys(BUILTIN_TOOLS) as BuiltinKey[]).map((k) => {
            const b = BUILTIN_TOOLS[k];
            const on = config.builtins[k];
            const Icon = BUILTIN_ICONS[k];
            return (
              <div
                key={k}
                className={`group relative rounded-xl border p-4 transition-colors ${
                  on
                    ? "border-zinc-200/80 bg-panel shadow-card dark:border-zinc-800/80"
                    : "border-dashed border-zinc-300/80 hover:border-zinc-400/70 dark:border-zinc-800 dark:hover:border-zinc-700"
                }`}
              >
                <div className="flex items-start gap-3">
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                    on ? "border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400" : "border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900"
                  }`}>
                    <Icon size={16} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className={`text-[13px] font-medium ${on ? "" : "text-zinc-600 dark:text-zinc-400"}`}>{b.label}</div>
                    <p className="mt-0.5 text-[12px] leading-snug text-zinc-500">{b.description}</p>
                  </div>
                  <Toggle label={b.label} checked={on} onChange={(v) => toggleBuiltin(k, v)} />
                </div>
                <div className="mt-3 flex h-6 min-w-0 items-center gap-2 border-t border-zinc-200/70 pt-3 dark:border-zinc-800/70">
                  <code className="min-w-0 truncate font-mono text-[11px] text-zinc-400">{b.name}</code>
                  {on && <ApprovalCheck name={b.name} checked={needsApproval(b.name)} onChange={setApproval} />}
                </div>
              </div>
            );
          })}
        </div>
      </SettingsSection>


      <SettingsSection
        bare
        title="Apps"
        description={<>Apps you've <Link to="/connections" className="text-orange-700 underline-offset-2 hover:underline dark:text-orange-400">connected</Link>. Switch one on, then pick which of its actions this agent may use.</>}
      >
        {connections === null ? (
          <div className="h-16 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />
        ) : connections.length === 0 ? (
          <EmptyRow icon={<IconPlug size={16} />} text="No apps connected yet." to="/connections" cta="Connect an app" />
        ) : (
          <div className="space-y-3">
            {connections.map((c) => {
              const entry = mcpEntry(c.id);
              const enabledCount = entry ? (entry.tools === null ? c.tools.length : entry.tools.length) : 0;
              return (
                <div key={c.id} className={entry ? "panel overflow-hidden" : "overflow-hidden rounded-xl border border-dashed border-zinc-300/80 dark:border-zinc-800"}>
                  <div className="flex items-center gap-3 px-4 py-3">
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                      entry ? "border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400" : "border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900"
                    }`}>
                      <IconPlug size={15} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-medium">{c.name}</span>
                        <ConnectionStatus status={c.status} />
                      </div>
                      <div className="truncate font-mono text-[11px] text-zinc-500">{c.url}</div>
                    </div>
                    {entry && c.tools.length > 0 && (
                      <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{enabledCount}/{c.tools.length} actions</span>
                    )}
                    <Toggle label={c.name} checked={!!entry} onChange={(v) => toggleConnection(c, v)} />
                  </div>
                  {entry && c.tools.length > 0 && (
                    <ul className="divide-y divide-zinc-200/70 border-t border-zinc-200/70 bg-well dark:divide-zinc-800/60 dark:border-zinc-800/70">
                      {c.tools.map((t) => {
                        const enabled = entry.tools === null || entry.tools.includes(t.name);
                        const modelName = mcpToolName(c.name, t.name);
                        return (
                          <li key={t.name} className="flex items-start gap-3 py-2.5 pr-4 pl-[60px]">
                            <input type="checkbox" className="mt-[3px] h-3.5 w-3.5 accent-orange-600" checked={enabled} aria-label={t.name}
                              onChange={(e) => toggleMcpTool(c, t.name, e.target.checked)} />
                            <div className="min-w-0 flex-1">
                              <code className={`font-mono text-[12px] ${enabled ? "" : "text-zinc-400"}`}>{t.name}</code>
                              {t.description && <p className="line-clamp-1 text-[11.5px] text-zinc-500">{t.description}</p>}
                            </div>
                            {enabled && <ApprovalCheck name={modelName} checked={needsApproval(modelName)} onChange={setApproval} />}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {entry && c.status === "ready" && c.tools.length === 0 && (
                    <p className="border-t border-zinc-200/80 px-4 py-2.5 text-[12px] text-zinc-500 dark:border-zinc-800/70">This server lists no tools.</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        bare
        title="Custom tools"
        description={<>Web services you set up on the <Link to="/tools" className="text-orange-700 underline-offset-2 hover:underline dark:text-orange-400">Custom tools</Link> page.</>}
      >
        {tools === null ? (
          <div className="h-16 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />
        ) : tools.length === 0 ? (
          <EmptyRow icon={<IconFn size={16} />} text="No custom tools yet." to="/tools" cta="Create one" />
        ) : (
          <ul className="panel divide-y divide-zinc-200/70 overflow-hidden dark:divide-zinc-800/70">
            {tools.map((t) => {
              const on = config.toolIds.includes(t.id);
              return (
                <li key={t.id} className="flex items-center gap-3 px-4 py-3">
                  <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
                    on ? "border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400" : "border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900"
                  }`}>
                    <IconFn size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <code className="font-mono text-[12.5px] font-medium">{t.name}</code>
                      <span className="rounded border border-zinc-200 px-1 font-mono text-[10px] text-zinc-500 dark:border-zinc-700">{t.config.method}</span>
                    </div>
                    <p className="truncate text-[12px] text-zinc-500">{t.description}</p>
                  </div>
                  {on && <ApprovalCheck name={t.name} checked={needsApproval(t.name)} onChange={setApproval} />}
                  <Toggle label={t.name} checked={on} onChange={(v) => toggleTool(t, v)} />
                </li>
              );
            })}
          </ul>
        )}
      </SettingsSection>

      <NetworkAccess config={config} connections={connections ?? []} tools={tools ?? []} onChange={(egress) => set({ egress })} />
    </>
  );
}

/** Hosts the agent's tools may reach. Collects the hosts its tools already use as one-click suggestions. */
function NetworkAccess({ config, tools, connections, onChange }: {
  config: AgentConfig;
  tools: CustomTool[];
  connections: Connection[];
  onChange: (e: AgentConfig["egress"]) => void;
}) {
  const egress = config.egress;
  const [input, setInput] = useState("");
  const hostOf = (u: string) => {
    try {
      return new URL(u.replace(/\{\{[^}]+\}\}/g, "x")).hostname.toLowerCase();
    } catch {
      return null;
    }
  };
  const used = [
    ...tools.filter((t) => config.toolIds.includes(t.id)).map((t) => hostOf(t.config.url)),
    ...connections.filter((c) => config.mcp.some((m) => m.connectionId === c.id)).map((c) => hostOf(c.url)),
  ].filter((h): h is string => !!h);
  const suggestions = [...new Set(used)].filter((h) => !egress.hosts.includes(h));
  const add = (raw: string) => {
    const h = raw.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!h || egress.hosts.includes(h)) return;
    onChange({ ...egress, hosts: [...egress.hosts, h] });
    setInput("");
  };
  const blocked = egress.mode === "allowlist" ? [...new Set(used)].filter((h) => !egress.hosts.some((e) => (e.startsWith("*.") ? h.endsWith(e.slice(1)) : h === e))) : [];

  return (
    <SettingsSection
      title="Network access"
      description="Which websites and APIs this agent's tools may call: custom tools, Read web page, and apps. Web search and the code sandbox are not affected (the sandbox has no internet)."
    >
      <div className="grid gap-2 @md:grid-cols-2">
        {([
          ["open", "Any public site", "Tools can reach any public address. Private networks are always blocked."],
          ["allowlist", "Only sites I list", "Anything not on the list is refused, and the agent is told why."],
        ] as const).map(([id, title, hint]) => (
          <button
            key={id}
            type="button"
            onClick={() => onChange({ ...egress, mode: id, hosts: id === "allowlist" && egress.hosts.length === 0 ? [...new Set(used)] : egress.hosts })}
            className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
              egress.mode === id ? "border-orange-500/50 bg-orange-500/[0.06] ring-1 ring-orange-500/20" : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700"
            }`}
          >
            <div className="flex items-center gap-2 text-[13px] font-medium">
              <span className={`h-3 w-3 rounded-full border ${egress.mode === id ? "border-[3.5px] border-orange-600" : "border-zinc-300 dark:border-zinc-600"}`} />
              {title}
            </div>
            <div className="mt-0.5 pl-5 text-[12px] leading-snug text-zinc-500">{hint}</div>
          </button>
        ))}
      </div>

      {egress.mode === "allowlist" && (
        <div className="mt-4 space-y-3 border-t border-zinc-200/70 pt-4 dark:border-zinc-800/70">
          <div className="flex gap-2">
            <input
              className="field font-mono text-[12.5px]"
              placeholder="api.example.com or *.example.com"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), add(input))}
              aria-label="Add allowed host"
            />
            <button className="btn-secondary" onClick={() => add(input)} disabled={!input.trim()}>Add</button>
          </div>
          {egress.hosts.length === 0 ? (
            <p className="hint">Nothing is allowed yet, so every tool that calls the internet will be refused.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {egress.hosts.map((h) => (
                <span key={h} className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-well py-0.5 pr-1 pl-2 font-mono text-[12px] dark:border-zinc-800">
                  {h}
                  <button className="rounded p-0.5 text-zinc-400 hover:text-red-600" onClick={() => onChange({ ...egress, hosts: egress.hosts.filter((x) => x !== h) })} aria-label={`Remove ${h}`}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          {suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="hint">Used by this agent's tools:</span>
              {suggestions.map((h) => (
                <button key={h} className="h-6 rounded-md border border-dashed border-zinc-300 px-1.5 font-mono text-[11px] text-zinc-600 hover:border-orange-500/50 hover:text-orange-700 dark:border-zinc-700 dark:text-zinc-400" onClick={() => add(h)}>
                  + {h}
                </button>
              ))}
            </div>
          )}
          {blocked.length > 0 && (
            <Banner kind="warn">Some of this agent's tools call hosts that aren't listed and will be refused: {blocked.join(", ")}.</Banner>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

function EmptyRow({ icon, text, to, cta }: { icon: React.ReactNode; text: string; to: string; cta: string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-dashed border-zinc-300 px-4 py-4 text-[13px] text-zinc-500 dark:border-zinc-800">
      <span className="text-zinc-400">{icon}</span>
      <span className="flex-1">{text}</span>
      <Link to={to} className="inline-flex items-center gap-0.5 text-[12px] font-medium text-orange-700 hover:underline dark:text-orange-400">
        {cta} <IconChevron size={13} />
      </Link>
    </div>
  );
}

function ApprovalCheck({ name, checked, onChange }: { name: string; checked: boolean; onChange: (name: string, on: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(name, !checked)}
      aria-pressed={checked}
      title="Pause for a person to approve each call"
      className={`ml-auto inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-1.5 text-[11px] transition-colors ${
        checked
          ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
          : "border-transparent text-zinc-400 hover:border-zinc-200 hover:text-zinc-600 dark:hover:border-zinc-800 dark:hover:text-zinc-300"
      }`}
    >
      <IconShield size={12} />
      {checked ? "Approval required" : "Require approval"}
    </button>
  );
}

export function ConnectionStatus({ status }: { status: Connection["status"] }) {
  const tone = status === "ready" ? "green" : status === "failed" ? "red" : status === "authorizing" ? "amber" : "zinc";
  const label = status === "authorizing" ? "Needs sign-in" : status === "ready" ? "Connected" : status === "failed" ? "Failed" : "Not connected";
  return <StatusPill tone={tone}>{label}</StatusPill>;
}
