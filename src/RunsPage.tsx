import type { AgentSummary, Run, RunSource, RunStats } from "@agent-studio/schema";
import type { UIMessage } from "ai";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { IconActivity, IconRefresh, IconX } from "./icons";
import { Markdown } from "./Markdown";
import { Banner, EmptyState, errorText, Link, PageHeader, StatusPill } from "./ui";

const SOURCE_LABEL: Record<RunSource, string> = {
  playground: "Playground",
  cron: "Schedule",
  webhook: "Webhook",
  email: "Email",
  queue: "Queue",
};

const STATUS: Record<Run["status"], { tone: "green" | "amber" | "red" | "zinc"; label: string }> = {
  running: { tone: "zinc", label: "Running" },
  completed: { tone: "green", label: "Completed" },
  waiting_approval: { tone: "amber", label: "Needs approval" },
  error: { tone: "red", label: "Error" },
  aborted: { tone: "zinc", label: "Stopped" },
};

export const usd = (n: number | null | undefined, unpriced = false) => {
  if (n === null || n === undefined) return "—";
  if (n === 0) return unpriced ? "—" : "$0";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
};
const compact = (n: number) => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const when = (ms: number) => {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};
const duration = (r: Run) => (r.endedAt ? `${((r.endedAt - r.startedAt) / 1000).toFixed(1)}s` : "…");

export function RunsPage({ query, navigate }: { query: string; navigate: (to: string) => void }) {
  const params = new URLSearchParams(query);
  const agent = params.get("agent") ?? "";
  const runId = params.get("run");
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  useEffect(() => {
    api.listAgents().then((r) => setAgents(r.agents), () => {});
  }, []);

  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(query);
    if (v) p.set(k, v);
    else p.delete(k);
    const s = p.toString();
    navigate(`/runs${s ? `?${s}` : ""}`);
  };

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        eyebrow="Observe"
        title="Runs"
        subtitle="Every agent turn, from the playground or a trigger, with tokens and estimated cost. Exact billing lives in your AI Gateway logs."
      />
      <div className="mx-auto max-w-[52rem] px-8 py-8">
        <RunsView agentId={agent || undefined} agents={agents} onAgentChange={(id) => setParam("agent", id || null)} openRunId={runId} onOpenRun={(id) => setParam("run", id)} />
      </div>
    </div>
  );
}

/** Stats + filters + list + detail. Used by the Runs page and the agent editor's Runs tab. */
export function RunsView({
  agentId,
  agents,
  onAgentChange,
  openRunId,
  onOpenRun,
}: {
  agentId?: string;
  agents?: AgentSummary[];
  onAgentChange?: (id: string) => void;
  openRunId?: string | null;
  onOpenRun?: (id: string | null) => void;
}) {
  const [days, setDays] = useState(7);
  const [source, setSource] = useState<string>("");
  const [status, setStatus] = useState<string>("");
  const [stats, setStats] = useState<RunStats | null>(null);
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localOpen, setLocalOpen] = useState<string | null>(null);
  const open = onOpenRun ? (openRunId ?? null) : localOpen;
  const setOpen = onOpenRun ?? setLocalOpen;

  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, r] = await Promise.all([api.runStats(days, agentId), api.listRuns({ agent: agentId, source, status, limit: 50 })]);
      setStats(s.stats);
      setRuns(r.runs);
      setMore(r.runs.length === 50);
    } catch (e) {
      setError(errorText(e));
    }
  }, [days, agentId, source, status]);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep polling while anything is still running.
  useEffect(() => {
    if (!runs?.some((r) => r.status === "running")) return;
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [runs, load]);

  async function loadMore() {
    if (!runs?.length) return;
    const r = await api.listRuns({ agent: agentId, source, status, limit: 50, before: runs[runs.length - 1]!.startedAt });
    setRuns([...runs, ...r.runs]);
    setMore(r.runs.length === 50);
  }

  return (
    <>
      {error && <div className="pb-4"><Banner kind="error">{error}</Banner></div>}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented value={String(days)} onChange={(v) => setDays(Number(v))} options={[["1", "24 h"], ["7", "7 days"], ["30", "30 days"]]} />
        {agents && onAgentChange && (
          <select className="field h-8 w-auto py-0 pr-8 text-[12px]" value={agentId ?? ""} onChange={(e) => onAgentChange(e.target.value)} aria-label="Agent">
            <option value="">All agents</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        )}
        <select className="field h-8 w-auto py-0 pr-8 text-[12px]" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
          <option value="">All sources</option>
          {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="field h-8 w-auto py-0 pr-8 text-[12px]" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
        </select>
        <button className="btn-ghost ml-auto h-8 w-8 px-0" onClick={() => void load()} title="Refresh" aria-label="Refresh">
          <IconRefresh size={15} />
        </button>
      </div>

      {stats && <StatTiles stats={stats} days={days} />}
      {stats && stats.runs > 0 && <DailyBars stats={stats} days={days} />}

      <div className="panel mt-5 overflow-hidden">
        {runs === null ? (
          <div className="h-40 animate-pulse bg-zinc-100/60 dark:bg-zinc-900/50" />
        ) : runs.length === 0 ? (
          <EmptyState icon={<IconActivity size={20} />} title="No runs yet">
            Chat with an agent in the playground or add a trigger. Each turn lands here with its cost.
          </EmptyState>
        ) : (
          <table className="w-full table-fixed text-[13px]">
            <thead>
              <tr className="border-b border-zinc-200/80 bg-well text-left text-[11px] font-medium tracking-wide text-zinc-500 uppercase dark:border-zinc-800/70">
                <th className="w-[92px] px-4 py-2 font-medium">When</th>
                <th className="px-2 py-2 font-medium">Run</th>
                <th className="hidden w-[96px] px-2 py-2 font-medium @2xl:table-cell sm:table-cell">Source</th>
                <th className="w-[118px] px-2 py-2 font-medium">Status</th>
                <th className="hidden w-[70px] px-2 py-2 text-right font-medium sm:table-cell">Tokens</th>
                <th className="w-[76px] px-4 py-2 text-right font-medium">Cost</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/60">
              {runs.map((r) => (
                <tr
                  key={r.id}
                  onClick={() => setOpen(r.id)}
                  className={`cursor-pointer transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/60 ${open === r.id ? "bg-orange-500/[0.05]" : ""}`}
                >
                  <td className="px-4 py-2.5 font-mono text-[11.5px] whitespace-nowrap text-zinc-500 tabular-nums">{when(r.startedAt)}</td>
                  <td className="min-w-0 px-2 py-2.5">
                    <div className="truncate">{r.input || <span className="text-zinc-400">(no text)</span>}</div>
                    <div className="truncate text-[11.5px] text-zinc-500">
                      {!agentId && <span className="font-medium text-zinc-600 dark:text-zinc-400">{r.agentName ?? "Deleted agent"}</span>}
                      {!agentId && " · "}
                      {r.triggerName ?? `v${r.version ?? "?"}`}
                      {r.toolCalls.length > 0 && ` · ${r.toolCalls.length} tool call${r.toolCalls.length === 1 ? "" : "s"}`}
                    </div>
                  </td>
                  <td className="hidden px-2 py-2.5 text-[12px] text-zinc-600 sm:table-cell dark:text-zinc-400">{SOURCE_LABEL[r.source]}</td>
                  <td className="px-2 py-2.5"><StatusPill tone={STATUS[r.status].tone} pulse={r.status === "running"}>{STATUS[r.status].label}</StatusPill></td>
                  <td className="hidden px-2 py-2.5 text-right font-mono text-[11.5px] text-zinc-500 tabular-nums sm:table-cell">{compact(r.inputTokens + r.outputTokens)}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-[12px] tabular-nums">{usd(r.costUsd, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {more && (
          <div className="border-t border-zinc-200/70 p-2 text-center dark:border-zinc-800/60">
            <button className="btn-ghost h-7 text-[12px]" onClick={() => void loadMore()}>Load older runs</button>
          </div>
        )}
      </div>

      {open && <RunDrawer runId={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Segmented({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className="inline-flex h-8 items-center rounded-lg border border-zinc-300/80 bg-white p-0.5 dark:border-zinc-800 dark:bg-canvas" role="radiogroup">
      {options.map(([v, label]) => (
        <button
          key={v}
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={`h-full rounded-md px-2.5 text-[12px] transition-colors ${value === v ? "bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function StatTiles({ stats, days }: { stats: RunStats; days: number }) {
  const errRate = stats.runs ? Math.round((stats.errors / stats.runs) * 100) : 0;
  const tiles = [
    { label: "Runs", value: compact(stats.runs), sub: `last ${days === 1 ? "24 hours" : `${days} days`}` },
    {
      label: "Estimated cost",
      value: usd(stats.costUsd),
      sub: stats.unpriced ? `${stats.unpriced} run${stats.unpriced === 1 ? "" : "s"} on unpriced models` : stats.runs ? `${usd(stats.costUsd / stats.runs)} per run` : "—",
    },
    { label: "Tokens", value: compact(stats.inputTokens + stats.outputTokens), sub: `${compact(stats.inputTokens)} in · ${compact(stats.outputTokens)} out` },
    { label: "Errors", value: String(stats.errors), sub: stats.runs ? `${errRate}% of runs` : "—", warn: stats.errors > 0 },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="panel px-4 py-3.5">
          <div className="text-[11.5px] font-medium text-zinc-500">{t.label}</div>
          <div className={`mt-1 text-[22px] font-semibold tracking-[-0.02em] tabular-nums ${t.warn ? "text-red-600 dark:text-red-400" : ""}`}>{t.value}</div>
          <div className="mt-0.5 truncate text-[11.5px] text-zinc-500">{t.sub}</div>
        </div>
      ))}
    </div>
  );
}

/** Runs per day, one series. Hover a bar for that day's runs, cost and errors. */
function DailyBars({ stats, days }: { stats: RunStats; days: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const span = Math.max(days, 1);
  const byDay = new Map(stats.byDay.map((d) => [d.day, d]));
  const series = Array.from({ length: span }, (_, i) => {
    const d = new Date(Date.now() - (span - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return byDay.get(d) ?? { day: d, runs: 0, costUsd: 0, errors: 0 };
  });
  const max = Math.max(1, ...series.map((s) => s.runs));
  const h = 72;
  const active = hover !== null ? series[hover] : null;
  const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" });

  return (
    <div className="panel mt-3 px-4 pt-3 pb-2.5">
      <div className="mb-2 flex items-baseline gap-2">
        <div className="text-[12px] font-medium text-zinc-600 dark:text-zinc-400">Runs per day</div>
        <div className="ml-auto font-mono text-[11px] text-zinc-500 tabular-nums">
          {active ? `${fmtDay(active.day)} · ${active.runs} run${active.runs === 1 ? "" : "s"} · ${usd(active.costUsd)}${active.errors ? ` · ${active.errors} error${active.errors === 1 ? "" : "s"}` : ""}` : `peak ${max}`}
        </div>
      </div>
      <div className="flex items-end justify-between gap-[2px]" style={{ height: h }} onMouseLeave={() => setHover(null)} role="img" aria-label={`Runs per day over the last ${span} days, peak ${max}`}>
        {series.map((s, i) => (
          <div key={s.day} className="flex h-full max-w-12 flex-1 items-end justify-center" onMouseEnter={() => setHover(i)} title={`${fmtDay(s.day)}: ${s.runs} runs`}>
            <div
              className={`w-full max-w-9 rounded-t-[4px] transition-colors ${s.runs === 0 ? "bg-zinc-200/70 dark:bg-zinc-800/70" : hover === i ? "bg-orange-500" : "bg-orange-500/70 dark:bg-orange-500/60"}`}
              style={{ height: s.runs === 0 ? 2 : Math.max(4, (s.runs / max) * h) }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[10.5px] text-zinc-400">
        <span>{fmtDay(series[0]!.day)}</span>
        <span>{span === 1 ? "today" : fmtDay(series[series.length - 1]!.day)}</span>
      </div>
    </div>
  );
}

function RunDrawer({ runId, onClose }: { runId: string; onClose: () => void }) {
  const [run, setRun] = useState<Run | null>(null);
  const [messages, setMessages] = useState<UIMessage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRun(null);
    setMessages(null);
    api.getRun(runId).then((r) => setRun(r.run), (e) => setError(errorText(e)));
    api.runTranscript(runId).then((r) => setMessages(r.messages), () => setMessages([]));
  }, [runId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // The session can hold many runs; show the turns from this run's input onward.
  const turn = (() => {
    if (!messages || !run) return [];
    let start = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      const text = m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n").trim();
      if (m.role === "user" && run.input && text.startsWith(run.input.replace(/…$/, "").slice(0, 200))) {
        start = i;
        break;
      }
    }
    if (start < 0) return messages.slice(-2);
    const end = messages.findIndex((m, i) => i > start && m.role === "user");
    return messages.slice(start, end < 0 ? undefined : end);
  })();

  return (
    <>
      <div className="fixed inset-0 z-30 bg-black/20 backdrop-blur-[1px] dark:bg-black/40" onClick={onClose} />
      <aside className="fixed inset-y-0 right-0 z-40 flex w-full max-w-[560px] animate-enter flex-col border-l border-zinc-200 bg-canvas shadow-2xl dark:border-zinc-800">
        <header className="flex items-center gap-3 border-b border-zinc-200/80 bg-chrome px-5 py-3.5 dark:border-zinc-800/70">
          <div className="min-w-0 flex-1">
            <div className="eyebrow">Run</div>
            <div className="truncate font-mono text-[12px] text-zinc-500">{runId}</div>
          </div>
          {run && <StatusPill tone={STATUS[run.status].tone}>{STATUS[run.status].label}</StatusPill>}
          <button className="btn-ghost h-8 w-8 px-0" onClick={onClose} aria-label="Close"><IconX size={16} /></button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {error && <Banner kind="error">{error}</Banner>}
          {!run ? (
            <div className="h-32 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />
          ) : (
            <>
              <dl className="panel grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-[12.5px] sm:grid-cols-3">
                <Meta k="Agent"><Link to={`/a/${run.agentId}`} className="text-orange-700 hover:underline dark:text-orange-400">{run.agentName ?? "Deleted"}</Link> <span className="text-zinc-500">v{run.version}</span></Meta>
                <Meta k="Source">{SOURCE_LABEL[run.source]}{run.triggerName ? ` · ${run.triggerName}` : ""}</Meta>
                <Meta k="Started">{new Date(run.startedAt).toLocaleString()}</Meta>
                <Meta k="Duration">{duration(run)}</Meta>
                <Meta k="Tokens">{run.inputTokens.toLocaleString()} in · {run.outputTokens.toLocaleString()} out</Meta>
                <Meta k="Est. cost">{run.costUsd === null ? <span title="This model has no price in the catalog">no price</span> : usd(run.costUsd)}</Meta>
                <Meta k="Model"><span className="font-mono text-[11.5px] break-all">{run.model}</span></Meta>
                <Meta k="Steps">{run.steps}</Meta>
                <Meta k="Session"><span className="font-mono text-[11.5px] break-all">{run.sessionId}</span></Meta>
              </dl>

              {run.error && <Banner kind="error">{run.error}</Banner>}
              {run.status === "waiting_approval" && (
                <Banner kind="warn">
                  This run paused for a tool approval.{" "}
                  <Link to={`/a/${run.agentId}?session=${encodeURIComponent(run.sessionId)}`} className="font-medium underline underline-offset-2">
                    Open the conversation to approve or deny it
                  </Link>
                  . The rest of the turn is added to this run.
                </Banner>
              )}

              {run.toolCalls.length > 0 && (
                <div>
                  <div className="label">Tools called</div>
                  <div className="flex flex-wrap gap-1.5">
                    {run.toolCalls.map((t, i) => (
                      <code key={i} className="rounded-md border border-zinc-200 bg-panel px-1.5 py-0.5 font-mono text-[11.5px] dark:border-zinc-800">{t}</code>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div className="label">Conversation</div>
                {messages === null ? (
                  <div className="h-24 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />
                ) : (
                  <div className="space-y-3">
                    {(turn.length ? turn : []).map((m) => <TranscriptMessage key={m.id} m={m} />)}
                    {turn.length === 0 && (
                      <>
                        <Bubble role="user" text={run.input} />
                        {run.output && <Bubble role="assistant" text={run.output} />}
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}

function Meta({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] text-zinc-500">{k}</dt>
      <dd className="mt-0.5 min-w-0">{children}</dd>
    </div>
  );
}

function Bubble({ role, text }: { role: "user" | "assistant"; text: string }) {
  return role === "user" ? (
    <div className="ml-8 rounded-xl rounded-tr-sm bg-zinc-900 px-3.5 py-2.5 text-[13px] whitespace-pre-wrap text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900">{text}</div>
  ) : (
    <div className="panel prose-chat px-3.5 py-2.5"><Markdown text={text} /></div>
  );
}

function TranscriptMessage({ m }: { m: UIMessage }) {
  if (m.role === "user") {
    return <Bubble role="user" text={m.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n")} />;
  }
  return (
    <div className="space-y-2">
      {m.parts.map((p, i) => {
        if (p.type === "text") return p.text.trim() ? <Bubble key={i} role="assistant" text={p.text} /> : null;
        if (p.type.startsWith("tool-") || p.type === "dynamic-tool") {
          const part = p as unknown as { type: string; toolName?: string; state?: string; input?: unknown; output?: unknown; errorText?: string };
          const name = part.toolName ?? p.type.slice(5);
          return (
            <details key={i} className="group rounded-lg border border-zinc-200/80 bg-well text-[12px] dark:border-zinc-800">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
                <span className="h-1.5 w-1.5 rounded-full bg-orange-500" />
                <code className="font-mono font-medium">{name}</code>
                <span className="text-zinc-500">{part.state?.replace(/-/g, " ")}</span>
                <span className="ml-auto text-zinc-400 group-open:rotate-90">›</span>
              </summary>
              <div className="space-y-2 border-t border-zinc-200/70 px-3 py-2 dark:border-zinc-800/70">
                <pre className="overflow-x-auto font-mono text-[11px] whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">{JSON.stringify(part.input, null, 2)}</pre>
                {(part.output !== undefined || part.errorText) && (
                  <pre className="max-h-48 overflow-auto border-t border-zinc-200/70 pt-2 font-mono text-[11px] whitespace-pre-wrap text-zinc-600 dark:border-zinc-800/70 dark:text-zinc-400">
                    {part.errorText ?? JSON.stringify(part.output, null, 2)}
                  </pre>
                )}
              </div>
            </details>
          );
        }
        return null;
      })}
    </div>
  );
}
