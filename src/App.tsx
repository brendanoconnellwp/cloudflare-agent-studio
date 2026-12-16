import type { AgentSummary, ModelInfo } from "@agent-studio/schema";
import { useCallback, useEffect, useRef, useState, type ComponentType } from "react";
import { AgentEditor } from "./AgentEditor";
import { api } from "./api";
import { ConnectionsPage } from "./ConnectionsPage";
import { signOut } from "./Login";
import { BrandMark, IconActivity, IconAgents, IconKey, IconMoon, IconPlug, IconPlus, IconSun, IconTools, IconUpload, IconWrench } from "./icons";
import { RunsPage } from "./RunsPage";
import { SetupPage } from "./SetupPage";
import { SecretsPage } from "./SecretsPage";
import { ToolsPage } from "./ToolsPage";
import { Avatar, Banner, EmptyState, errorText, Link, ListItem, ListPane, Skeleton, usePath, useTheme } from "./ui";

type Section = "agents" | "tools" | "connections" | "secrets" | "runs" | "setup";

const NAV: { id: Section; label: string; href: string; Icon: ComponentType<{ size?: number }> }[] = [
  { id: "agents", label: "Agents", href: "/", Icon: IconAgents },
  { id: "connections", label: "Apps", href: "/connections", Icon: IconPlug },
  { id: "tools", label: "Custom tools", href: "/tools", Icon: IconTools },
  { id: "secrets", label: "Secrets", href: "/secrets", Icon: IconKey },
];
const NAV_OPERATE: typeof NAV = [
  { id: "runs", label: "Runs", href: "/runs", Icon: IconActivity },
  { id: "setup", label: "Setup", href: "/setup", Icon: IconWrench },
];

export function App() {
  const [path, navigate] = usePath();
  const [theme, toggleTheme] = useTheme();
  const pathname = path.split("?")[0] ?? "/";
  const section: Section = pathname.startsWith("/runs")
    ? "runs"
    : pathname.startsWith("/setup")
      ? "setup"
      : pathname.startsWith("/tools")
    ? "tools"
    : pathname.startsWith("/connections")
      ? "connections"
      : pathname.startsWith("/secrets")
        ? "secrets"
        : "agents";

  return (
    <div className="flex h-dvh overflow-hidden">
      <nav className="flex w-[216px] shrink-0 flex-col border-r border-zinc-200/80 bg-chrome dark:border-zinc-800/60">
        <div className="flex h-14 items-center gap-2.5 px-4">
          <BrandMark size={26} />
          <div className="leading-tight">
            <div className="text-[14px] font-semibold tracking-[-0.01em]">Agent Studio</div>
            <div className="font-mono text-[10px] text-zinc-500">workspace · default</div>
          </div>
        </div>

        <div className="eyebrow px-5 pt-4 pb-2">Build</div>
        <NavGroup items={NAV} section={section} />
        <div className="eyebrow px-5 pt-6 pb-2">Operate</div>
        <NavGroup items={NAV_OPERATE} section={section} />

        <div className="mt-auto border-t border-zinc-200/80 p-2.5 dark:border-zinc-800/70">
          <button className="btn-ghost w-full justify-start gap-2.5 px-2.5 text-[12px] font-normal" onClick={toggleTheme}>
            {theme === "dark" ? <IconSun size={15} /> : <IconMoon size={15} />}
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
          <button className="btn-ghost w-full justify-start gap-2.5 px-2.5 text-[12px] font-normal" onClick={signOut}>
            <IconKey size={15} />
            Sign out
          </button>
        </div>
      </nav>

      <main className="min-w-0 flex-1">
        {section === "agents" && <AgentsSection path={pathname} navigate={navigate} />}
        {section === "tools" && <ToolsPage />}
        {section === "connections" && <ConnectionsPage query={path.split("?")[1] ?? ""} navigate={navigate} />}
        {section === "secrets" && <SecretsPage />}
        {section === "runs" && <RunsPage query={path.split("?")[1] ?? ""} navigate={navigate} />}
        {section === "setup" && <SetupPage />}
      </main>
    </div>
  );
}

function NavGroup({ items, section }: { items: typeof NAV; section: Section }) {
  return (
        <div className="space-y-px px-2.5">
          {items.map(({ id, label, href, Icon }) => {
            const active = section === id;
            return (
              <Link
                key={id}
                to={href}
                className={`group flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors ${
                  active
                    ? "bg-panel font-medium text-zinc-900 shadow-card ring-1 ring-zinc-200/80 dark:text-zinc-50 dark:ring-zinc-800"
                    : "text-zinc-600 hover:bg-zinc-200/50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-200"
                }`}
              >
                <span className={active ? "text-orange-600 dark:text-orange-400" : "text-zinc-400 group-hover:text-zinc-500"}>
                  <Icon size={16} />
                </span>
                {label}
              </Link>
            );
          })}
        </div>

  );
}

function AgentsSection({ path, navigate }: { path: string; navigate: (to: string) => void }) {
  const selectedId = path.match(/^\/a\/([^/]+)/)?.[1] ?? null;
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [importNotes, setImportNotes] = useState<string[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function importFile(file: File) {
    setError(null);
    try {
      const bundle = JSON.parse(await file.text()) as unknown;
      const r = await api.importAgent(bundle);
      await refresh();
      setImportNotes(r.notes);
      navigate(`/a/${r.agentId}`);
    } catch (e) {
      setError(e instanceof SyntaxError ? "That file isn't an agent export (.agent.json)." : errorText(e));
    }
  }

  const refresh = useCallback(async () => {
    try {
      setAgents((await api.listAgents()).agents);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    void refresh();
    api.models().then((r) => setModels(r.models), (e) => setError(errorText(e)));
  }, [refresh]);

  async function createAgent() {
    setCreating(true);
    try {
      const { agent } = await api.createAgent({ name: "Untitled agent", config: { systemPrompt: "You are a helpful assistant." } });
      await refresh();
      navigate(`/a/${agent.id}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCreating(false);
    }
  }

  const q = query.trim().toLowerCase();
  const visible = agents?.filter((a) => !q || `${a.name} ${a.slug} ${a.description}`.toLowerCase().includes(q));
  const modelLabel = (id: string | null) => models.find((m) => m.id === id)?.label ?? (id ? (id.split("/").pop() ?? id) : "");

  return (
    <div className="flex h-full min-h-0">
      <ListPane
        title="Agents"
        count={agents?.length}
        action={
          <div className="flex items-center gap-1">
            <button className="btn-ghost h-7 w-7 px-0" onClick={() => fileRef.current?.click()} title="Import an agent file" aria-label="Import an agent file">
              <IconUpload size={14} />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importFile(f);
              }}
            />
            <button className="btn-primary h-7 gap-1 px-2.5 text-[12px]" onClick={createAgent} disabled={creating}>
              <IconPlus size={14} /> New
            </button>
          </div>
        }
        search={{ value: query, onChange: setQuery, placeholder: "Search agents" }}
      >
        {error && <div className="px-1 pb-2"><Banner kind="error">{error}</Banner></div>}
        {importNotes && (
          <div className="px-1 pb-2">
            <Banner kind="ok" onClose={() => setImportNotes(null)}>
              <div className="font-medium">Agent imported</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[12px]">{importNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>
            </Banner>
          </div>
        )}
        {agents === null && !error && <Skeleton />}
        {visible?.length === 0 && <p className="px-3 py-2 text-[12px] text-zinc-500">{q ? "No agents match." : "No agents yet."}</p>}
        {visible?.map((a) => (
          <ListItem key={a.id} active={a.id === selectedId} onClick={() => navigate(`/a/${a.id}`)}>
            <Avatar id={a.id} name={a.name} size={34} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="truncate text-[13px] font-medium">{a.name}</span>
                {a.publishedVersion ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" title={`Live: v${a.publishedVersion}`} /> : null}
              </span>
              <span className="block truncate text-[12px] text-zinc-500">{a.description || modelLabel(a.model)}</span>
            </span>
          </ListItem>
        ))}
      </ListPane>

      <div className="min-w-0 flex-1">
        {selectedId ? (
          <AgentEditor
            key={selectedId}
            agentId={selectedId}
            models={models}
            onChanged={refresh}
            onArchived={() => {
              void refresh();
              navigate("/");
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,rgb(242_111_27/0.06),transparent_60%)]">
            <EmptyState
              icon={<IconAgents size={22} />}
              title={agents?.length ? "Select an agent" : "Build your first agent"}
              actions={
                <button className="btn-primary" onClick={createAgent} disabled={creating}>
                  <IconPlus size={15} /> New agent
                </button>
              }
            >
              An agent is a saved config: instructions, a model, tools and knowledge. Change it and test it here, no redeploy.
            </EmptyState>
          </div>
        )}
      </div>
    </div>
  );
}
