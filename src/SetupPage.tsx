import { useEffect, useState } from "react";
import { api, type HealthCheck } from "./api";
import { IconCheck, IconRefresh } from "./icons";
import { Banner, errorText, PageHeader, SettingsSection, StatusPill } from "./ui";

export function SetupPage() {
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [origin, setOrigin] = useState(location.origin);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState<string | null>(null);

  const load = () => {
    setError(null);
    api.health().then(
      (r) => {
        setChecks(r.checks);
        setOrigin(r.origin);
      },
      (e) => setError(errorText(e)),
    );
  };
  useEffect(load, []);

  const required = checks?.filter((c) => c.level === "required") ?? [];
  const optional = checks?.filter((c) => c.level === "warn") ?? [];
  const ready = checks !== null && required.every((c) => c.ok);

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        eyebrow="Install"
        title="Setup"
        subtitle="Checks that this install is wired up correctly. Re-run them after deploying or changing settings."
        actions={
          <button className="btn-secondary" onClick={load}>
            <IconRefresh size={14} /> Re-check
          </button>
        }
      />
      <div className="mx-auto max-w-[52rem] px-8 py-8">
        {error && <div className="pb-4"><Banner kind="error">{error}</Banner></div>}
        {checks && (
          <div className="pb-6">
            <Banner kind={ready ? "ok" : "warn"}>
              {ready ? "This install is ready. Agents, triggers and run history are working." : "Some required pieces are missing. Fix the items marked below, then re-check."}
            </Banner>
          </div>
        )}

        <SettingsSection bare title="Required">
          <CheckList checks={checks === null ? null : required} />
        </SettingsSection>

        {optional.length > 0 && (
          <SettingsSection bare title="Features in use" description="Only shown for things you've set up. The studio works without them.">
            <CheckList checks={optional} />
          </SettingsSection>
        )}

        <SettingsSection title="Scheduler" description="Once deployed, the Worker checks schedules every minute. In local dev there is no cron, so fire due schedules by hand.">
          <div className="flex flex-wrap items-center gap-3">
            <button
              className="btn-secondary"
              onClick={async () => {
                setTick(null);
                try {
                  const r = await api.tick();
                  setTick(r.fired.length ? `Fired ${r.fired.length} schedule${r.fired.length === 1 ? "" : "s"}. Check Runs in a few seconds.` : "Nothing was due.");
                } catch (e) {
                  setTick(errorText(e));
                }
              }}
            >
              Fire due schedules now
            </button>
            {tick && <span className="hint">{tick}</span>}
          </div>
        </SettingsSection>

        <SettingsSection title="Public endpoints" description="Everything else should sit behind Cloudflare Access. These paths must stay reachable from the internet.">
          <ul className="space-y-2 text-[13px]">
            <li className="flex flex-wrap items-baseline gap-2">
              <code className="rounded-md bg-well px-1.5 py-0.5 font-mono text-[12px]">{origin}/hooks/*</code>
              <span className="text-zinc-500">Webhook triggers. Each checks its own token. Add an Access Bypass policy for this path.</span>
            </li>
            <li className="flex flex-wrap items-baseline gap-2">
              <code className="rounded-md bg-well px-1.5 py-0.5 font-mono text-[12px]">{origin}/agents/mcp-connection/*/callback</code>
              <span className="text-zinc-500">OAuth return address when connecting apps. Your browser hits it while signed in, so Access can stay on.</span>
            </li>
          </ul>
        </SettingsSection>
      </div>
    </div>
  );
}

function CheckList({ checks }: { checks: HealthCheck[] | null }) {
  if (checks === null) return <div className="h-40 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />;
  return (
    <div className="panel divide-y divide-zinc-200/70 dark:divide-zinc-800/60">
      {checks.map((c) => (
        <div key={c.id} className="flex items-start gap-3 px-4 py-3.5">
          <span
            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
              c.ok ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : c.level === "required" ? "bg-red-500/15 text-red-600 dark:text-red-400" : "bg-amber-500/15 text-amber-700 dark:text-amber-400"
            }`}
          >
            {c.ok ? <IconCheck size={12} /> : <span className="text-[11px] font-bold">!</span>}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-medium">{c.label}</span>
              {!c.ok && <StatusPill tone={c.level === "required" ? "red" : "amber"} dot={false}>{c.level === "required" ? "Needs fixing" : "Check"}</StatusPill>}
            </div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-zinc-500">{c.detail}</p>
            {!c.ok && c.fix && <p className="mt-1.5 font-mono text-[11.5px] text-zinc-700 dark:text-zinc-300">{c.fix}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}
