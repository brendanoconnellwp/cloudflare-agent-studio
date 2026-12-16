import type { AgentConfig, AgentDetail, ModelInfo } from "@agent-studio/schema";
import { useEffect, useRef, useState } from "react";
import { AgentKnowledge } from "./AgentKnowledge";
import { AgentTools, countEnabledTools } from "./AgentTools";
import { AgentTriggers } from "./AgentTriggers";
import { downloadBlob, downloadProjectZip } from "./exportCode";
import { RunsView } from "./RunsPage";
import { api } from "./api";
import { IconCode, IconDownload, IconHistory, IconPanel } from "./icons";
import { ModelPicker } from "./ModelPicker";
import { Playground } from "./Playground";
import { Avatar, Banner, errorText, ResizeHandle, SettingsSection, StatusPill, Tabs, useColumnWidth } from "./ui";

interface Props {
  agentId: string;
  models: ModelInfo[];
  onChanged: () => void;
  onArchived: () => void;
}

type Tab = "config" | "tools" | "knowledge" | "triggers" | "runs" | "versions";

const PLAYGROUND_KEY = "agent-studio:playground";
/** Keeps the editor at least 400px wide whatever the window size (nav 216px + list column). */
const PLAYGROUND_MAX = "max(320px, calc(100vw - 216px - var(--list-w, 0px) - 400px))";

export function AgentEditor({ agentId, models, onChanged, onArchived }: Props) {
  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [config, setConfig] = useState<AgentConfig | null>(null);
  /** Version the form was loaded from (latest unless the user loaded an older one). */
  const [baseVersionId, setBaseVersionId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>("config");
  const [showPlayground, setShowPlayground] = useState(() => {
    if (new URLSearchParams(location.search).has("session")) return true;
    try {
      return localStorage.getItem(PLAYGROUND_KEY) !== "hidden";
    } catch {
      return true;
    }
  });
  const saveRef = useRef<() => void>(() => {});
  const playgroundCol = useColumnWidth("playground", 440, 340, 760);

  function load(a: AgentDetail) {
    setAgent(a);
    setName(a.name);
    setDescription(a.description);
    setConfig(a.config);
    setBaseVersionId(a.latestVersionId);
  }

  useEffect(() => {
    api.getAgent(agentId).then(
      (r) => load(r.agent),
      (e) => setStatus({ kind: "error", text: errorText(e) }),
    );
  }, [agentId]);

  // Ctrl/Cmd+S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Status toasts fade on their own unless they're errors.
  useEffect(() => {
    if (status?.kind !== "ok") return;
    const t = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(t);
  }, [status]);

  if (!agent || !config) {
    return (
      <div className="p-8">
        {status ? <Banner kind="error">{status.text}</Banner> : <div className="h-8 w-56 animate-pulse rounded-lg bg-zinc-200/60 dark:bg-zinc-900" />}
      </div>
    );
  }

  const identityDirty = name !== agent.name || description !== agent.description;
  const configDirty = baseVersionId !== agent.latestVersionId || JSON.stringify(config) !== JSON.stringify(agent.config);
  const dirty = identityDirty || configDirty;
  const update = <K extends keyof AgentConfig>(key: K, value: AgentConfig[K]) => setConfig({ ...config, [key]: value });

  async function save() {
    if (!agent || !config || !dirty || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      let next = agent;
      if (identityDirty) next = (await api.updateAgent(agent.id, { name, description })).agent;
      if (configDirty) {
        const baseVersion = agent.versions.find((v) => v.id === baseVersionId)?.version;
        const note = baseVersionId !== agent.latestVersionId && baseVersion ? `Restored from v${baseVersion}` : "";
        const r = await api.saveVersion(agent.id, config, note);
        next = r.agent;
        setStatus({ kind: "ok", text: r.saved.created ? `Saved as v${r.saved.version}` : "No config changes" });
      } else {
        setStatus({ kind: "ok", text: "Saved" });
      }
      load(next);
      onChanged();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }
  saveRef.current = () => void save();

  async function publishLatest() {
    if (!agent?.latestVersionId) return;
    setBusy(true);
    try {
      load((await api.publish(agent.id, agent.latestVersionId)).agent);
      setStatus({ kind: "ok", text: `v${agent.latestVersion} is now live` });
      onChanged();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function loadVersion(versionId: string) {
    if (!agent) return;
    try {
      const { version } = await api.getVersion(agent.id, versionId);
      setConfig(version.config);
      setBaseVersionId(version.id);
      setTab("config");
      setStatus(version.id === agent.latestVersionId ? null : { kind: "ok", text: `Loaded v${version.version}. Save to restore it as a new version.` });
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }

  async function archive() {
    if (!agent) return;
    if (!window.confirm(`Archive "${agent.name}"? Its sessions stop working.`)) return;
    await api.archiveAgent(agent.id);
    onArchived();
  }

  function togglePlayground() {
    setShowPlayground((v) => {
      try {
        localStorage.setItem(PLAYGROUND_KEY, v ? "hidden" : "shown");
      } catch {
        // ignore
      }
      return !v;
    });
  }

  const canPublish = !dirty && agent.latestVersionId !== agent.publishedVersionId;
  const toolCount = countEnabledTools(config);

  return (
    <div className="flex h-full min-h-0">
      <section className="flex min-w-0 flex-1 flex-col">
        <header className="@container border-b border-zinc-200/80 bg-chrome px-8 pt-5 dark:border-zinc-800/60">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-3">
            <span className="hidden @xl:block"><Avatar id={agent.id} name={name || agent.name} size={40} /></span>
            <div className="min-w-[11rem] flex-1 basis-[11rem]">
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="min-w-[4rem] truncate text-[17px] font-semibold tracking-[-0.015em]">{name || "Untitled agent"}</h1>
                <span className="hidden @xl:inline-flex">{agent.publishedVersion ? <StatusPill tone="green">Live · v{agent.publishedVersion}</StatusPill> : <StatusPill tone="zinc">Draft</StatusPill>}</span>
                {dirty && (
                  <>
                    <span className="hidden @xl:inline-flex"><StatusPill tone="amber">Unsaved</StatusPill></span>
                    <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500 @xl:hidden" title="Unsaved changes" aria-label="Unsaved changes" />
                  </>
                )}
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden text-[12px] whitespace-nowrap text-zinc-500">
                <span className="truncate font-mono text-[11px]">{agent.slug}</span>
                <span className="text-zinc-300 dark:text-zinc-700">·</span>
                <span className="shrink-0">v{agent.latestVersion}</span>
              </div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <button
                className={`btn-ghost h-8 w-8 px-0 ${showPlayground ? "text-orange-600 dark:text-orange-400" : ""}`}
                onClick={togglePlayground}
                title={showPlayground ? "Hide playground" : "Show playground"}
                aria-pressed={showPlayground}
              >
                <IconPanel size={16} />
              </button>
              <ExportMenu agentId={agent.id} slug={agent.slug} onError={(text) => setStatus({ kind: "error", text })} />
              <button
                className="btn-secondary"
                onClick={publishLatest}
                disabled={busy || !canPublish}
                title={dirty ? "Save first" : canPublish ? "Make the latest version live" : "The latest version is already live"}
              >
                Publish
              </button>
              <button className="btn-primary min-w-[76px]" onClick={() => void save()} disabled={busy || !dirty} title="Save (Ctrl+S)">
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
          <div className="mt-4">
            <Tabs<Tab>
              value={tab}
              onChange={setTab}
              tabs={[
                { id: "config", label: "Configuration" },
                { id: "tools", label: "Tools", badge: toolCount || undefined },
                { id: "knowledge", label: "Knowledge" },
                { id: "triggers", label: "Triggers" },
                { id: "runs", label: "Runs" },
                { id: "versions", label: "Versions", badge: agent.versions.length },
              ]}
            />
          </div>
        </header>

        <div className="relative min-h-0 flex-1 overflow-y-auto">
          {status && (
            <div className="sticky top-0 z-10 px-8 pt-4">
              <Banner kind={status.kind} onClose={() => setStatus(null)}>{status.text}</Banner>
            </div>
          )}

          <div className="mx-auto max-w-[52rem] animate-enter px-8 py-8" key={tab}>
            {tab === "config" && (
              <>
                <SettingsSection title="Identity" description="How the agent appears in this workspace.">
                  <div className="grid gap-4 @md:grid-cols-2">
                    <div>
                      <label className="label" htmlFor="name">Name</label>
                      <input id="name" className="field" value={name} onChange={(e) => setName(e.target.value)} />
                    </div>
                    <div>
                      <label className="label" htmlFor="desc">Description</label>
                      <input id="desc" className="field" value={description} placeholder="What this agent is for" onChange={(e) => setDescription(e.target.value)} />
                    </div>
                  </div>
                </SettingsSection>

                <SettingsSection title="Model" description="Runs through your AI Gateway. The fallback is tried if the primary fails before answering.">
                  <div className="grid gap-4 @md:grid-cols-2">
                    <ModelPicker label="Primary" value={config.model} models={models} onChange={(id) => id && update("model", id)} />
                    <ModelPicker label="Fallback" allowNone value={config.fallbackModels[0] ?? null} models={models}
                      onChange={(id) => update("fallbackModels", id ? [id] : [])} />
                  </div>
                  <div className="-mx-5 mt-5 -mb-5 grid gap-4 rounded-b-xl border-t border-zinc-200/70 bg-well px-5 py-4 @md:grid-cols-2 @2xl:grid-cols-4 dark:border-zinc-800/70">
                    <div>
                      <label className="label flex justify-between" htmlFor="temp">
                        Temperature <span className="font-mono text-zinc-400 tabular-nums">{config.temperature.toFixed(1)}</span>
                      </label>
                      <input id="temp" type="range" min={0} max={2} step={0.1} value={config.temperature} className="mt-1.5 w-full accent-orange-600"
                        onChange={(e) => update("temperature", Number(e.target.value))} />
                    </div>
                    <div>
                      <label className="label" htmlFor="reasoning">Reasoning</label>
                      <select id="reasoning" className="field" value={config.reasoningEffort === null ? "off" : (config.reasoningEffort ?? "default")}
                        onChange={(e) => {
                          const v = e.target.value;
                          update("reasoningEffort", v === "default" ? undefined : v === "off" ? null : (v as "low" | "medium" | "high"));
                        }}>
                        <option value="default">Model default</option>
                        <option value="off">Off</option>
                        <option value="low">Low</option>
                        <option value="medium">Medium</option>
                        <option value="high">High</option>
                      </select>
                    </div>
                    <div>
                      <label className="label" htmlFor="maxtok">Max output tokens</label>
                      <input id="maxtok" type="number" min={1} className="field tabular-nums" placeholder="Default" value={config.maxOutputTokens ?? ""}
                        onChange={(e) => update("maxOutputTokens", e.target.value ? Number(e.target.value) : undefined)} />
                    </div>
                    <div>
                      <label className="label" htmlFor="steps">Max steps per turn</label>
                      <input id="steps" type="number" min={1} max={50} className="field tabular-nums" value={config.maxSteps}
                        onChange={(e) => update("maxSteps", Math.min(50, Math.max(1, Number(e.target.value) || 1)))} />
                    </div>
                  </div>
                </SettingsSection>

                <SettingsSection
                  title="System instruction"
                  description="Who the agent is and how it works. Enabled tools are listed for the model after this text automatically."
                  bare
                >
                  <div className="panel overflow-hidden focus-within:border-orange-500 focus-within:ring-3 focus-within:ring-orange-500/15 dark:focus-within:border-orange-500/80">
                    <textarea
                      className="block min-h-[360px] w-full resize-y bg-transparent px-4 py-3 font-mono text-[12.5px] leading-[1.7] outline-none placeholder:text-zinc-400 focus-visible:outline-none"
                      value={config.systemPrompt}
                      placeholder="You are…"
                      aria-label="System instruction"
                      spellCheck={false}
                      onChange={(e) => update("systemPrompt", e.target.value)}
                    />
                    <div className="flex justify-between border-t border-zinc-200/70 bg-well px-4 py-1.5 font-mono text-[10.5px] text-zinc-400 dark:border-zinc-800/70">
                      <span>markdown supported</span>
                      <span className="tabular-nums">{config.systemPrompt.length.toLocaleString()} chars</span>
                    </div>
                  </div>
                </SettingsSection>

                <SettingsSection title="Danger zone">
                  <div className="flex items-center gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium">Archive this agent</div>
                      <p className="hint">It disappears from the list and its sessions stop.</p>
                    </div>
                    <button className="btn-danger border border-red-500/25" onClick={archive}>Archive</button>
                  </div>
                </SettingsSection>
              </>
            )}

            {tab === "tools" && <AgentTools config={config} onChange={setConfig} />}

            {tab === "knowledge" && (
              <AgentKnowledge agentId={agent.id} enabled={config.builtins.knowledgeSearch}
                onEnable={() => update("builtins", { ...config.builtins, knowledgeSearch: true })} />
            )}

            {tab === "triggers" && (
              <AgentTriggers agentId={agent.id} publishedVersion={agent.publishedVersion} latestVersion={agent.latestVersion} />
            )}

            {tab === "runs" && <RunsView agentId={agent.id} />}

            {tab === "versions" && (
              <SettingsSection
                title="Version history"
                description="Each save is an immutable version. Running sessions keep the version they started on; Publish picks what new production sessions run."
              >
                <ol className="relative space-y-1 before:absolute before:top-3 before:bottom-3 before:left-[11px] before:w-px before:bg-zinc-200 dark:before:bg-zinc-800">
                  {agent.versions.map((v) => {
                    const live = v.id === agent.publishedVersionId;
                    const inEditor = v.id === baseVersionId;
                    return (
                      <li key={v.id} className={`relative flex items-center gap-3 rounded-lg py-2 pr-2 pl-0 ${inEditor ? "bg-zinc-100/80 dark:bg-zinc-800/40" : ""}`}>
                        <span className={`relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[10px] ${
                          live ? "border-emerald-500 bg-emerald-500 text-white" : "border-zinc-300 bg-panel text-zinc-500 dark:border-zinc-700"
                        }`}>
                          <IconHistory size={11} />
                        </span>
                        <span className="w-9 font-mono text-[12px] font-medium tabular-nums">v{v.version}</span>
                        <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-500">
                          {new Date(v.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                          {v.note ? <span className="text-zinc-400"> · {v.note}</span> : null}
                        </span>
                        {live && <StatusPill tone="green">Live</StatusPill>}
                        {inEditor ? (
                          <span className="w-[52px] text-center text-[11px] text-zinc-400">in editor</span>
                        ) : (
                          <button className="btn-ghost h-7 w-[52px] px-0 text-[12px]" onClick={() => loadVersion(v.id)}>Load</button>
                        )}
                      </li>
                    );
                  })}
                </ol>
              </SettingsSection>
            )}
          </div>
        </div>
      </section>

      {showPlayground && agent.latestVersionId && (
        <aside className="relative flex shrink-0 flex-col border-l border-zinc-200/80 bg-chrome dark:border-zinc-800/60" style={{ width: playgroundCol.width, maxWidth: PLAYGROUND_MAX }}>
          <ResizeHandle edge="left" label="Resize the playground" col={playgroundCol} />
          <Playground agentId={agent.id} versionId={agent.latestVersionId} version={agent.latestVersion ?? 0} unsaved={configDirty} />
        </aside>
      )}
    </div>
  );
}

function ExportMenu({ agentId, slug, onError }: { agentId: string; slug: string; onError: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  async function run(kind: "json" | "code") {
    setOpen(false);
    try {
      const bundle = await api.exportAgent(agentId);
      if (kind === "json") downloadBlob(`${slug}.agent.json`, JSON.stringify(bundle, null, 2), "application/json");
      else downloadProjectZip(bundle);
    } catch (e) {
      onError(errorText(e));
    }
  }
  return (
    <div className="relative">
      <button className="btn-ghost h-8 w-8 px-0" onClick={() => setOpen((v) => !v)} title="Export" aria-label="Export" aria-expanded={open}>
        <IconDownload size={16} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="panel absolute right-0 z-20 mt-1.5 w-72 animate-enter p-1">
            <button className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800/70" onClick={() => void run("json")}>
              <span className="mt-0.5 text-zinc-500"><IconDownload size={15} /></span>
              <span>
                <span className="block text-[13px] font-medium">Agent file (.json)</span>
                <span className="block text-[11.5px] leading-snug text-zinc-500">Config, custom tools, apps and triggers. Import it into another install. No secret values.</span>
              </span>
            </button>
            <button className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800/70" onClick={() => void run("code")}>
              <span className="mt-0.5 text-zinc-500"><IconCode size={15} /></span>
              <span>
                <span className="block text-[13px] font-medium">Standalone code (.zip)</span>
                <span className="block text-[11.5px] leading-snug text-zinc-500">A Worker project on the Agents SDK with this agent baked in. Deploy it without the studio.</span>
              </span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
