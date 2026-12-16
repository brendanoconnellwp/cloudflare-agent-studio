import type { Trigger, TriggerInput, TriggerKind, TriggerRunResult } from "@agent-studio/schema";
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { api } from "./api";
import { IconChevron, IconClock, IconCopy, IconLayers, IconMail, IconPlay, IconPlus, IconTrash, IconWebhook } from "./icons";
import { Markdown } from "./Markdown";
import { Banner, errorText, Link, SettingsSection, StatusPill, Toggle } from "./ui";

const KINDS: Record<TriggerKind, { label: string; Icon: ComponentType<{ size?: number }>; blurb: string; example: string }> = {
  cron: { label: "Schedule", Icon: IconClock, blurb: "Runs on a timetable.", example: "Every weekday at 9:00, summarise yesterday's tickets." },
  webhook: { label: "Webhook", Icon: IconWebhook, blurb: "Another app calls a URL.", example: "A form submission or a Stripe event starts a run." },
  email: { label: "Email", Icon: IconMail, blurb: "An email arrives.", example: "support@yourdomain.com gets a reply from the agent." },
  queue: { label: "Queue", Icon: IconLayers, blurb: "A Worker sends a message.", example: "Your own Workers hand the agent background jobs." },
};

// ---- Schedule helpers ----

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n: string) => n.padStart(2, "0");

function describeCron(expr: string): string {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [m, h, dom, mon, dow] = f as [string, string, string, string, string];
  const num = (s: string) => /^\d+$/.test(s);
  if (m.startsWith("*/") && h === "*" && dom === "*" && mon === "*" && dow === "*") return `Every ${m.slice(2)} minutes`;
  if (num(m) && h === "*" && dom === "*" && mon === "*" && dow === "*") return `Every hour at :${pad(m)}`;
  if (num(m) && num(h) && mon === "*") {
    const at = `${pad(h)}:${pad(m)}`;
    if (dom === "*" && dow === "*") return `Every day at ${at}`;
    if (dom === "*" && dow === "1-5") return `Weekdays at ${at}`;
    if (dom === "*" && num(dow)) return `Every ${DAYS[Number(dow) % 7]} at ${at}`;
    if (num(dom) && dow === "*") return `Monthly on day ${dom} at ${at}`;
  }
  return expr;
}

const SCHEDULE_PRESETS = [
  { label: "Every hour", cron: "0 * * * *" },
  { label: "Every day 9:00", cron: "0 9 * * *" },
  { label: "Weekdays 9:00", cron: "0 9 * * 1-5" },
  { label: "Mondays 9:00", cron: "0 9 * * 1" },
  { label: "1st of the month", cron: "0 9 1 * *" },
];

const localTz = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();
const TIMEZONES: string[] = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf("timeZone");
  } catch {
    return ["UTC", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];
  }
})();

function relTime(ms: number): string {
  const d = ms - Date.now();
  const abs = Math.abs(d);
  const unit = abs < 3600_000 ? [Math.round(abs / 60_000), "min"] : abs < 86_400_000 ? [Math.round(abs / 3600_000), "h"] : [Math.round(abs / 86_400_000), "d"];
  const s = `${unit[0]} ${unit[1]}`;
  return d >= 0 ? `in ${s}` : `${s} ago`;
}

export function summarize(t: Pick<Trigger, "kind" | "config">): string {
  const c = t.config as Record<string, unknown>;
  if (t.kind === "cron") return `${describeCron(String(c.schedule))} · ${String(c.timezone)}`;
  if (t.kind === "webhook") return c.mode === "sync" ? "POST, waits for the answer" : "POST, replies at once with a run id";
  if (t.kind === "email") return `${String(c.address)}${c.reply ? " · replies to sender" : ""}`;
  return "Messages on agent-studio-tasks";
}

function defaults(kind: TriggerKind): TriggerInput {
  switch (kind) {
    case "cron":
      return { kind, name: "Daily run", enabled: true, config: { schedule: "0 9 * * 1-5", timezone: localTz, prompt: "", sessionMode: "new" } };
    case "webhook":
      return { kind, name: "Webhook", enabled: true, config: { prompt: "A webhook was received.\n\n{{body}}", mode: "async", sessionMode: "new" } };
    case "email":
      return {
        kind,
        name: "Email",
        enabled: true,
        config: { address: "", prompt: "New email from {{from}}\nSubject: {{subject}}\n\n{{text}}", reply: true, sessionMode: "per_sender" },
      };
    case "queue":
      return { kind, name: "Queue jobs", enabled: true, config: { prompt: "A task arrived on the queue.\n\n{{body}}", sessionMode: "new" } };
  }
}

const VARS: Record<TriggerKind, { v: string; hint: string }[]> = {
  cron: [{ v: "{{now}}", hint: "current time (ISO)" }],
  webhook: [
    { v: "{{body}}", hint: "the request body" },
    { v: "{{json.field}}", hint: "one field of a JSON body" },
    { v: "{{query.name}}", hint: "a URL query value" },
    { v: "{{now}}", hint: "current time" },
  ],
  email: [
    { v: "{{from}}", hint: "sender" },
    { v: "{{subject}}", hint: "subject line" },
    { v: "{{text}}", hint: "message body" },
    { v: "{{now}}", hint: "current time" },
  ],
  queue: [
    { v: "{{body}}", hint: "the message data" },
    { v: "{{json.field}}", hint: "one field of the data" },
  ],
};

// ---- Component ----

export function AgentTriggers({ agentId, publishedVersion, latestVersion }: { agentId: string; publishedVersion: number | null; latestVersion: number | null }) {
  const [triggers, setTriggers] = useState<Trigger[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ id: string | null; input: TriggerInput } | null>(null);
  /** Token shown once after creating a webhook or rotating its token. */
  const [revealed, setRevealed] = useState<{ id: string; token: string } | null>(null);
  const [origin, setOrigin] = useState(location.origin);

  const refresh = () => api.listTriggers(agentId).then((r) => setTriggers(r.triggers), (e) => setError(errorText(e)));
  useEffect(() => {
    void refresh();
    api.health().then((r) => setOrigin(r.origin), () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  async function save() {
    if (!draft) return;
    setError(null);
    try {
      if (draft.id) {
        await api.updateTrigger(draft.id, draft.input);
      } else {
        const r = await api.createTrigger(agentId, draft.input);
        if (r.token) setRevealed({ id: r.trigger.id, token: r.token });
      }
      setDraft(null);
      await refresh();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function toggle(t: Trigger, enabled: boolean) {
    try {
      await api.updateTrigger(t.id, { kind: t.kind, name: t.name, enabled, config: t.config } as TriggerInput);
      await refresh();
    } catch (e) {
      setError(errorText(e));
    }
  }

  async function remove(t: Trigger) {
    if (!window.confirm(`Delete the trigger "${t.name}"? Past runs stay in history.`)) return;
    await api.deleteTrigger(t.id).catch((e) => setError(errorText(e)));
    await refresh();
  }

  async function rotate(t: Trigger) {
    if (!window.confirm("Make a new token? The old one stops working immediately.")) return;
    try {
      const { token } = await api.rotateTrigger(t.id);
      setRevealed({ id: t.id, token });
    } catch (e) {
      setError(errorText(e));
    }
  }

  const versionNote = publishedVersion
    ? `Triggers run the live version (v${publishedVersion}).`
    : `Nothing is published yet, so triggers run the latest version (v${latestVersion ?? 1}). Publish to pin what they run.`;

  return (
    <>
      {error && <div className="pb-4"><Banner kind="error" onClose={() => setError(null)}>{error}</Banner></div>}

      <SettingsSection
        bare
        title="Triggers"
        description={<>Run this agent without anyone chatting. {versionNote} Every run shows up in <Link to={`/runs?agent=${agentId}`} className="text-orange-700 underline-offset-2 hover:underline dark:text-orange-400">run history</Link>.</>}
        action={
          triggers?.length && !draft ? (
            <AddMenu onPick={(k) => setDraft({ id: null, input: defaults(k) })} />
          ) : undefined
        }
      >
        {draft && !draft.id && (
          <div className="mb-3">
            <TriggerForm value={draft.input} onChange={(input) => setDraft({ ...draft, input })} onCancel={() => setDraft(null)} onSave={save} isNew />
          </div>
        )}

        {triggers === null ? (
          <div className="h-20 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />
        ) : triggers.length === 0 && !draft ? (
          <div className="grid gap-3 @md:grid-cols-2">
            {(Object.keys(KINDS) as TriggerKind[]).map((k) => {
              const { label, Icon, blurb, example } = KINDS[k];
              return (
                <button
                  key={k}
                  onClick={() => setDraft({ id: null, input: defaults(k) })}
                  className="group rounded-xl border border-dashed border-zinc-300/80 p-4 text-left transition-colors hover:border-orange-500/50 hover:bg-panel dark:border-zinc-800 dark:hover:border-orange-500/40"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-500 transition-colors group-hover:border-orange-500/30 group-hover:bg-orange-500/10 group-hover:text-orange-600 dark:border-zinc-800 dark:bg-zinc-900 dark:group-hover:text-orange-400">
                      <Icon size={16} />
                    </span>
                    <div>
                      <div className="text-[13px] font-medium">{label}</div>
                      <div className="text-[12px] text-zinc-500">{blurb}</div>
                    </div>
                    <IconPlus size={15} className="ml-auto text-zinc-400 group-hover:text-orange-600" />
                  </div>
                  <p className="mt-3 border-t border-zinc-200/70 pt-3 text-[12px] leading-snug text-zinc-500 dark:border-zinc-800/70">{example}</p>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="space-y-3">
            {triggers.map((t) =>
              draft?.id === t.id ? (
                <TriggerForm key={t.id} value={draft.input} onChange={(input) => setDraft({ ...draft, input })} onCancel={() => setDraft(null)} onSave={save} />
              ) : (
                <TriggerRow
                  key={t.id}
                  trigger={t}
                  origin={origin}
                  token={revealed?.id === t.id ? revealed.token : null}
                  onDismissToken={() => setRevealed(null)}
                  onEdit={() => setDraft({ id: t.id, input: { kind: t.kind, name: t.name, enabled: t.enabled, config: t.config } as TriggerInput })}
                  onToggle={(v) => void toggle(t, v)}
                  onDelete={() => void remove(t)}
                  onRotate={() => void rotate(t)}
                  onRan={() => void refresh()}
                />
              ),
            )}
          </div>
        )}
      </SettingsSection>
    </>
  );
}

function AddMenu({ onPick }: { onPick: (k: TriggerKind) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button className="btn-secondary h-7 gap-1 px-2.5 text-[12px]" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <IconPlus size={14} /> Add trigger
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="panel absolute right-0 z-20 mt-1.5 w-60 animate-enter p-1">
            {(Object.keys(KINDS) as TriggerKind[]).map((k) => {
              const { label, Icon, blurb } = KINDS[k];
              return (
                <button
                  key={k}
                  className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800/70"
                  onClick={() => {
                    setOpen(false);
                    onPick(k);
                  }}
                >
                  <span className="text-zinc-500"><Icon size={15} /></span>
                  <span>
                    <span className="block text-[13px] font-medium">{label}</span>
                    <span className="block text-[11px] text-zinc-500">{blurb}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function lastStatusPill(t: Trigger) {
  if (!t.lastStatus) return <StatusPill tone="zinc" dot={false}>Never run</StatusPill>;
  const tone = t.lastStatus === "completed" ? "green" : t.lastStatus === "queued" ? "zinc" : t.lastStatus === "waiting_approval" ? "amber" : "red";
  const label = { completed: "Last run OK", queued: "Queued", waiting_approval: "Needs approval", error: "Last run failed", skipped: "Skipped", aborted: "Stopped" }[t.lastStatus] ?? t.lastStatus;
  return <StatusPill tone={tone}>{label}</StatusPill>;
}

function TriggerRow(props: {
  trigger: Trigger;
  origin: string;
  token: string | null;
  onDismissToken: () => void;
  onEdit: () => void;
  onToggle: (v: boolean) => void;
  onDelete: () => void;
  onRotate: () => void;
  onRan: () => void;
}) {
  const { trigger: t, origin, token } = props;
  const { Icon, label } = KINDS[t.kind];
  const [open, setOpen] = useState(!!token);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TriggerRunResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const takesInput = t.kind === "webhook" || t.kind === "queue";
  const [sample, setSample] = useState(() => sampleInput(t));
  const sampleError = useMemo(() => {
    if (!takesInput) return null;
    try {
      JSON.parse(sample);
      return null;
    } catch {
      return "Not valid JSON";
    }
  }, [sample, takesInput]);

  useEffect(() => {
    if (token) setOpen(true);
  }, [token]);

  async function runNow() {
    setRunning(true);
    setResult(null);
    setRunError(null);
    setOpen(true);
    try {
      let vars: Record<string, unknown> | undefined;
      if (takesInput) {
        const parsed: unknown = JSON.parse(sample);
        vars = t.kind === "webhook" ? { body: parsed, json: parsed } : { data: parsed };
      }
      setResult((await api.runTrigger(t.id, vars)).result);
      props.onRan();
    } catch (e) {
      setRunError(errorText(e));
    } finally {
      setRunning(false);
    }
  }

  const hookUrl = `${origin}/hooks/${t.id}`;

  return (
    <div className={t.enabled ? "panel overflow-hidden" : "overflow-hidden rounded-xl border border-dashed border-zinc-300/80 dark:border-zinc-800"}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
            t.enabled ? "border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400" : "border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900"
          }`}>
            <Icon size={15} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-[13px] font-medium">{t.name}</span>
              <span className="eyebrow text-[10px]">{label}</span>
            </span>
            <span className="block truncate text-[12px] text-zinc-500">{summarize(t)}</span>
          </span>
          <IconChevron size={14} className={`shrink-0 text-zinc-400 transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
        <div className="hidden shrink-0 flex-col items-end gap-0.5 @sm:flex">
          {lastStatusPill(t)}
          <span className="font-mono text-[10.5px] text-zinc-400">
            {t.kind === "cron" && t.enabled && t.nextRunAt ? (t.nextRunAt <= Date.now() ? "due now" : `next ${relTime(t.nextRunAt)}`) : t.lastRunAt ? `ran ${relTime(t.lastRunAt)}` : ""}
          </span>
        </div>
        <Toggle label={`${t.name} on`} checked={t.enabled} onChange={props.onToggle} />
      </div>

      {open && (
        <div className="space-y-4 border-t border-zinc-200/70 bg-well px-4 py-4 dark:border-zinc-800/70">
          {token && (
            <Banner kind="warn" onClose={props.onDismissToken}>
              <div className="font-medium">Copy this token now. It won't be shown again.</div>
              <CopyField value={token} mono className="mt-2" />
            </Banner>
          )}

          {t.kind === "webhook" && (
            <div className="space-y-2.5">
              <Field label="URL"><CopyField value={hookUrl} mono /></Field>
              <Field label="Try it">
                <CopyField
                  mono
                  multiline
                  value={`curl -X POST ${hookUrl} \\\n  -H "Authorization: Bearer ${token ?? "<your token>"}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"message": "hello"}'`}
                />
              </Field>
              <p className="hint">
                Send the token as a Bearer header, or add <code className="font-mono">?token=</code> to the URL for services that can't set headers.
                {t.hasSecret && (
                  <> Lost it? <button className="text-orange-700 underline-offset-2 hover:underline dark:text-orange-400" onClick={props.onRotate}>Make a new token</button>.</>
                )}
              </p>
            </div>
          )}

          {t.kind === "email" && (
            <p className="hint">
              In the Cloudflare dashboard, open your domain → Email → Email Routing, and route{" "}
              <code className="font-mono">{(t.config as { address: string }).address}</code> to the <b>agent-studio</b> Worker.
            </p>
          )}

          {t.kind === "queue" && (
            <Field label="From any Worker bound to the queue">
              <CopyField mono multiline value={`await env.AGENT_TASKS.send({\n  trigger: "${t.id}",\n  data: { /* anything */ },\n});`} />
            </Field>
          )}

          <Field label="What the agent is told">
            <pre className="max-h-40 overflow-auto rounded-lg border border-zinc-200/80 bg-panel px-3 py-2 font-mono text-[12px] whitespace-pre-wrap text-zinc-700 dark:border-zinc-800 dark:text-zinc-300">
              {(t.config as { prompt: string }).prompt}
            </pre>
          </Field>

          {t.lastError && t.lastStatus !== "completed" && <Banner kind="error">{t.lastError}</Banner>}

          {takesInput && (
            <Field label={t.kind === "webhook" ? "Test body (JSON)" : "Test message data (JSON)"}>
              <textarea
                className="field min-h-[72px] font-mono text-[12px]"
                spellCheck={false}
                value={sample}
                onChange={(e) => setSample(e.target.value)}
              />
              {sampleError && <p className="mt-1 text-[12px] text-red-600 dark:text-red-400">{sampleError}</p>}
            </Field>
          )}

          {(running || result || runError) && (
            <div className="rounded-lg border border-zinc-200/80 bg-panel p-3 dark:border-zinc-800">
              <div className="mb-2 flex items-center gap-2">
                <span className="eyebrow">Test run</span>
                {running && <StatusPill tone="zinc" pulse>Running…</StatusPill>}
                {result && <StatusPill tone={result.status === "completed" ? "green" : result.status === "waiting_approval" ? "amber" : "red"}>{result.status.replace("_", " ")}</StatusPill>}
                {result && <Link to={`/runs?run=${result.runId}`} className="ml-auto text-[12px] text-orange-700 hover:underline dark:text-orange-400">Open run</Link>}
              </div>
              {runError && <p className="text-[13px] text-red-600 dark:text-red-400">{runError}</p>}
              {result?.error && <p className="text-[13px] text-red-600 dark:text-red-400">{result.error}</p>}
              {result?.output && <div className="prose-chat max-h-72 overflow-auto"><Markdown text={result.output} /></div>}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200/70 pt-3 dark:border-zinc-800/70">
            <button className="btn-secondary h-7 gap-1.5 px-2.5 text-[12px]" onClick={() => void runNow()} disabled={running || !!sampleError}>
              <IconPlay size={12} /> {running ? "Running…" : "Run now"}
            </button>
            <span className="hint">{t.kind === "cron" ? "Runs it once, right now." : takesInput ? "Sends the test input above and waits for the answer." : "Sends a sample email and waits for the answer."}</span>
            <div className="ml-auto flex gap-1">
              <button className="btn-ghost h-7 px-2.5 text-[12px]" onClick={props.onEdit}>Edit</button>
              <button className="btn-danger h-7 w-7 px-0" onClick={props.onDelete} title="Delete trigger" aria-label="Delete trigger">
                <IconTrash size={14} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Builds a starter test body from the {{json.x}} / {{data.x}} fields the prompt mentions. */
function sampleInput(t: Trigger): string {
  const prompt = (t.config as { prompt?: string }).prompt ?? "";
  const root = t.kind === "webhook" ? "json" : "data";
  const obj: Record<string, unknown> = {};
  for (const m of prompt.matchAll(new RegExp(`\\{\\{\\s*${root}\\.([\\w.]+)\\s*\\}\\}`, "g"))) {
    const path = (m[1] ?? "").split(".");
    let cur = obj;
    path.forEach((k, i) => {
      if (i === path.length - 1) cur[k] = cur[k] ?? `example ${k}`;
      else cur = (cur[k] = (cur[k] as Record<string, unknown>) ?? {}) as Record<string, unknown>;
    });
  }
  if (!Object.keys(obj).length) obj.message = "hello";
  return JSON.stringify(obj, null, 2);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="label">{label}</div>
      {children}
    </div>
  );
}

function CopyField({ value, mono, multiline, className = "" }: { value: string; mono?: boolean; multiline?: boolean; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={`group relative ${className}`}>
      <pre className={`rounded-lg border border-zinc-200/80 bg-panel py-2 pr-10 pl-3 text-[12px] text-zinc-800 dark:border-zinc-800 dark:text-zinc-200 ${mono ? "font-mono" : ""} ${multiline ? "overflow-x-auto whitespace-pre" : "truncate overflow-hidden whitespace-nowrap"}`}>
        {value}
      </pre>
      <button
        className="btn-ghost absolute top-1 right-1 h-7 w-7 px-0"
        onClick={() => {
          void navigator.clipboard.writeText(value).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
        title="Copy"
        aria-label="Copy"
      >
        {copied ? <span className="text-[11px] text-emerald-600">✓</span> : <IconCopy size={14} />}
      </button>
    </div>
  );
}

function TriggerForm({ value, onChange, onCancel, onSave, isNew }: {
  value: TriggerInput;
  onChange: (v: TriggerInput) => void;
  onCancel: () => void;
  onSave: () => void;
  isNew?: boolean;
}) {
  const { Icon, label } = KINDS[value.kind];
  const cfg = value.config as Record<string, unknown>;
  const setCfg = (patch: Record<string, unknown>) => onChange({ ...value, config: { ...value.config, ...patch } } as TriggerInput);
  const [saving, setSaving] = useState(false);
  const isPreset = value.kind === "cron" && SCHEDULE_PRESETS.some((p) => p.cron === cfg.schedule);
  const [customCron, setCustomCron] = useState(value.kind === "cron" && !isPreset);
  const tzList = useMemo(() => TIMEZONES, []);

  const promptRequired = value.kind === "cron";
  const canSave = value.name.trim() && (!promptRequired || String(cfg.prompt ?? "").trim()) && (value.kind !== "email" || String(cfg.address ?? "").includes("@"));

  return (
    <div className="panel overflow-hidden ring-2 ring-orange-500/20">
      <div className="flex items-center gap-3 border-b border-zinc-200/70 px-4 py-3 dark:border-zinc-800/70">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-orange-500/30 bg-orange-500/10 text-orange-600 dark:text-orange-400">
          <Icon size={15} />
        </span>
        <div className="text-[13px] font-medium">{isNew ? `New ${label.toLowerCase()} trigger` : `Edit ${label.toLowerCase()} trigger`}</div>
      </div>

      <div className="space-y-4 p-4">
        <div>
          <label className="label" htmlFor="tr-name">Name</label>
          <input id="tr-name" className="field" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} />
        </div>

        {value.kind === "cron" && (
          <div>
            <div className="label">When</div>
            <div className="flex flex-wrap gap-1.5">
              {SCHEDULE_PRESETS.map((p) => (
                <button
                  key={p.cron}
                  type="button"
                  onClick={() => {
                    setCustomCron(false);
                    setCfg({ schedule: p.cron });
                  }}
                  className={`h-7 rounded-full border px-3 text-[12px] transition-colors ${
                    !customCron && cfg.schedule === p.cron
                      ? "border-orange-500/50 bg-orange-500/10 font-medium text-orange-700 dark:text-orange-300"
                      : "border-zinc-300/80 text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:text-zinc-400"
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setCustomCron(true)}
                className={`h-7 rounded-full border px-3 text-[12px] ${
                  customCron ? "border-orange-500/50 bg-orange-500/10 font-medium text-orange-700 dark:text-orange-300" : "border-zinc-300/80 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400"
                }`}
              >
                Custom…
              </button>
            </div>
            <div className="mt-3 grid gap-3 @md:grid-cols-[1fr_1fr]">
              {customCron && (
                <div>
                  <label className="label" htmlFor="tr-cron">Cron expression</label>
                  <input id="tr-cron" className="field font-mono" value={String(cfg.schedule)} onChange={(e) => setCfg({ schedule: e.target.value })} placeholder="30 8 * * 1-5" />
                  <p className="hint mt-1">minute · hour · day · month · weekday → <span className="text-zinc-700 dark:text-zinc-300">{describeCron(String(cfg.schedule))}</span></p>
                </div>
              )}
              <div>
                <label className="label" htmlFor="tr-tz">Time zone</label>
                <input id="tr-tz" className="field" list="tz-list" value={String(cfg.timezone)} onChange={(e) => setCfg({ timezone: e.target.value })} />
                <datalist id="tz-list">{tzList.map((z) => <option key={z} value={z} />)}</datalist>
              </div>
            </div>
          </div>
        )}

        {value.kind === "email" && (
          <div>
            <label className="label" htmlFor="tr-addr">Address</label>
            <input id="tr-addr" className="field" placeholder="support@yourdomain.com" value={String(cfg.address)} onChange={(e) => setCfg({ address: e.target.value })} />
            <p className="hint mt-1">An address on a domain in this Cloudflare account, with Email Routing turned on.</p>
          </div>
        )}

        <div>
          <label className="label" htmlFor="tr-prompt">{value.kind === "cron" ? "What should the agent do each time?" : "What the agent is told"}</label>
          <textarea
            id="tr-prompt"
            className="field min-h-[96px] font-mono text-[12.5px] leading-relaxed"
            value={String(cfg.prompt ?? "")}
            placeholder={value.kind === "cron" ? "Check the open tickets and post a summary of anything urgent." : ""}
            onChange={(e) => setCfg({ prompt: e.target.value })}
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="hint">Insert:</span>
            {VARS[value.kind].map((x) => (
              <button
                key={x.v}
                type="button"
                title={x.hint}
                className="h-6 rounded-md border border-zinc-200 bg-zinc-50 px-1.5 font-mono text-[11px] text-zinc-600 hover:border-orange-500/40 hover:text-orange-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:text-orange-300"
                onClick={() => setCfg({ prompt: `${String(cfg.prompt ?? "")}${String(cfg.prompt ?? "").endsWith("\n") || !cfg.prompt ? "" : " "}${x.v}` })}
              >
                {x.v}
              </button>
            ))}
          </div>
        </div>

        {value.kind === "webhook" && (
          <Choice
            label="Response"
            value={String(cfg.mode)}
            onChange={(mode) => setCfg({ mode })}
            options={[
              { id: "async", title: "Reply at once", hint: "202 with a run id. Best for events (Stripe, GitHub)." },
              { id: "sync", title: "Wait for the answer", hint: "Returns the agent's reply. Best for forms and scripts." },
            ]}
          />
        )}

        {value.kind === "email" && (
          <label className="flex items-center gap-3">
            <Toggle label="Reply to sender" checked={!!cfg.reply} onChange={(reply) => setCfg({ reply })} />
            <span className="text-[13px]">Email the agent's answer back to the sender</span>
          </label>
        )}

        <Choice
          label="Memory between runs"
          value={String(cfg.sessionMode)}
          onChange={(sessionMode) => setCfg({ sessionMode })}
          options={[
            { id: "new", title: "Fresh each time", hint: "Every run starts a new conversation." },
            ...(value.kind === "email" ? [{ id: "per_sender", title: "One thread per sender", hint: "Follow-ups from the same person keep context." }] : []),
            { id: "continue", title: "One ongoing conversation", hint: "The agent remembers every earlier run." },
          ]}
        />
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-zinc-200/70 bg-well px-4 py-3 dark:border-zinc-800/70">
        <button className="btn-ghost" onClick={onCancel}>Cancel</button>
        <button
          className="btn-primary"
          disabled={!canSave || saving}
          onClick={async () => {
            setSaving(true);
            try {
              await onSave();
            } finally {
              setSaving(false);
            }
          }}
        >
          {saving ? "Saving…" : isNew ? "Create trigger" : "Save trigger"}
        </button>
      </div>
    </div>
  );
}

function Choice({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; title: string; hint: string }[] }) {
  return (
    <div>
      <div className="label">{label}</div>
      <div className={`grid gap-2 ${options.length === 3 ? "@md:grid-cols-3" : "@md:grid-cols-2"}`}>
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            onClick={() => onChange(o.id)}
            className={`rounded-lg border px-3 py-2 text-left transition-colors ${
              value === o.id ? "border-orange-500/50 bg-orange-500/[0.06] ring-1 ring-orange-500/20" : "border-zinc-200 hover:border-zinc-300 dark:border-zinc-800 dark:hover:border-zinc-700"
            }`}
          >
            <div className="flex items-center gap-2 text-[13px] font-medium">
              <span className={`h-3 w-3 rounded-full border ${value === o.id ? "border-[3.5px] border-orange-600" : "border-zinc-300 dark:border-zinc-600"}`} />
              {o.title}
            </div>
            <div className="mt-0.5 pl-5 text-[12px] leading-snug text-zinc-500">{o.hint}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
