import type { CustomTool, DraftToolResult, SecretSummary, ToolCallResult, ToolInput } from "@agent-studio/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { IconCheck, IconChevron, IconFn, IconLink, IconPlay, IconPlug, IconPlus, IconSparkle, IconTrash, IconX } from "./icons";
import { Banner, EmptyState, errorText, Link, ListItem, ListPane, SettingsSection, Skeleton, StatusPill } from "./ui";

type Method = ToolInput["config"]["method"];

interface Draft {
  name: string;
  description: string;
  method: Method;
  url: string;
  headers: { name: string; value: string }[];
  schemaText: string;
  bodyTemplate: string;
  timeoutMs: number;
}

const EMPTY: Draft = {
  name: "",
  description: "",
  method: "GET",
  url: "",
  headers: [],
  schemaText: JSON.stringify({ type: "object", properties: {}, required: [] }, null, 2),
  bodyTemplate: "",
  timeoutMs: 15000,
};

function toDraft(t: Pick<CustomTool, "name" | "description" | "inputSchema" | "config">): Draft {
  return {
    name: t.name,
    description: t.description,
    method: t.config.method,
    url: t.config.url,
    headers: t.config.headers,
    schemaText: JSON.stringify(t.inputSchema, null, 2),
    bodyTemplate: t.config.bodyTemplate ?? "",
    timeoutMs: t.config.timeoutMs,
  };
}

function toInput(d: Draft): ToolInput {
  let schema: unknown;
  try {
    schema = JSON.parse(d.schemaText);
  } catch (e) {
    throw new Error(`Inputs JSON is not valid: ${errorText(e)}`);
  }
  if (!schema || typeof schema !== "object" || (schema as { type?: unknown }).type !== "object") {
    throw new Error('Inputs must be a JSON Schema object with "type": "object".');
  }
  return {
    name: d.name.trim(),
    description: d.description.trim(),
    inputSchema: schema as ToolInput["inputSchema"],
    config: {
      method: d.method,
      url: d.url.trim(),
      headers: d.headers.filter((h) => h.name.trim()),
      bodyTemplate: d.bodyTemplate.trim() || undefined,
      timeoutMs: d.timeoutMs,
    },
  };
}

// ---------- Inputs as a simple form <-> JSON Schema ----------

type FieldType = "string" | "number" | "integer" | "boolean" | "list";
interface Field {
  name: string;
  type: FieldType;
  required: boolean;
  description: string;
}

const TYPE_LABEL: Record<FieldType, string> = {
  string: "Text",
  number: "Number",
  integer: "Whole number",
  boolean: "Yes / no",
  list: "List of text",
};

/** Fields if the schema is simple enough for the form; null means "JSON only". */
function parseFields(schemaText: string): Field[] | null {
  let s: { type?: string; properties?: Record<string, Record<string, unknown>>; required?: unknown };
  try {
    s = JSON.parse(schemaText);
  } catch {
    return null;
  }
  if (s?.type !== "object") return null;
  const required = Array.isArray(s.required) ? (s.required as string[]) : [];
  const out: Field[] = [];
  for (const [name, p] of Object.entries(s.properties ?? {})) {
    const extra = Object.keys(p).filter((k) => !["type", "description", "items", "default"].includes(k));
    if (extra.length) return null;
    let type: FieldType;
    if (p.type === "array") {
      const items = p.items as { type?: string } | undefined;
      if (items && items.type !== "string") return null;
      type = "list";
    } else if (p.type === "string" || p.type === "number" || p.type === "integer" || p.type === "boolean") {
      if (p.items) return null;
      type = p.type;
    } else return null;
    out.push({ name, type, required: required.includes(name), description: typeof p.description === "string" ? p.description : "" });
  }
  return out;
}

function fieldsToSchemaText(fields: Field[]): string {
  const properties: Record<string, unknown> = {};
  for (const f of fields) {
    properties[f.name] = {
      type: f.type === "list" ? "array" : f.type,
      ...(f.type === "list" ? { items: { type: "string" } } : {}),
      ...(f.description ? { description: f.description } : {}),
    };
  }
  return JSON.stringify({ type: "object", properties, required: fields.filter((f) => f.required).map((f) => f.name) }, null, 2);
}

/** Test values (as typed) -> call arguments. Blank values are left out. */
function formArgs(fields: Field[], values: Record<string, string | boolean>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === "boolean") {
      if (typeof v === "boolean") out[f.name] = v;
      continue;
    }
    if (typeof v !== "string" || !v.trim()) continue;
    if (f.type === "number" || f.type === "integer") out[f.name] = Number(v);
    else if (f.type === "list") out[f.name] = v.split(",").map((x) => x.trim()).filter(Boolean);
    else out[f.name] = v;
  }
  return out;
}

function argsToValues(args: Record<string, unknown>): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = typeof v === "boolean" ? v : Array.isArray(v) ? v.join(", ") : v == null ? "" : String(v);
  }
  return out;
}

const IDEAS = [
  "Get the weather forecast for a city",
  "Look up the exchange rate between two currencies",
  "Find public holidays for a country and year",
  "Create a GitHub issue in a repository",
];

export function ToolsPage() {
  const [tools, setTools] = useState<CustomTool[] | null>(null);
  const [secrets, setSecrets] = useState<SecretSummary[]>([]);
  const [selected, setSelected] = useState<string | "new" | null>(null);
  /** "describe" shows the plain-language builder; "edit" the editor. */
  const [view, setView] = useState<"describe" | "edit">("edit");
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [drafted, setDrafted] = useState<DraftToolResult | null>(null);

  const [inputsJson, setInputsJson] = useState(false);
  const [testJson, setTestJson] = useState(false);
  const [testValues, setTestValues] = useState<Record<string, string | boolean>>({});
  const [argsText, setArgsText] = useState("{}");
  const [result, setResult] = useState<ToolCallResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const r = await api.listTools();
      setTools(r.tools);
      return r.tools;
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
      return [];
    }
  }, []);

  useEffect(() => {
    void refresh();
    api.listSecrets().then((r) => setSecrets(r.secrets), () => {});
  }, [refresh]);

  function load(d: Draft, args: Record<string, unknown> = {}) {
    setDraft(d);
    setResult(null);
    setTestValues(argsToValues(args));
    setArgsText(JSON.stringify(args, null, 2));
    const fields = parseFields(d.schemaText);
    setInputsJson(fields === null);
    setTestJson(fields === null);
    setAdvanced(d.headers.length > 0 || !!d.bodyTemplate);
  }

  function open(t: CustomTool | "new", mode: "describe" | "edit" = "describe") {
    setStatus(null);
    setDrafted(null);
    if (t === "new") {
      setSelected("new");
      setView(mode);
      load(EMPTY);
    } else {
      setSelected(t.id);
      setView("edit");
      load(toDraft(t));
    }
  }

  const current = tools?.find((t) => t.id === selected) ?? null;
  const dirty = selected === "new" || (current && JSON.stringify(toDraft(current)) !== JSON.stringify(draft));
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const fields = parseFields(draft.schemaText);

  async function save() {
    setBusy(true);
    setStatus(null);
    try {
      const input = toInput(draft);
      const { tool } = selected === "new" || !selected ? await api.createTool(input) : await api.updateTool(selected, input);
      await refresh();
      setSelected(tool.id);
      setDraft(toDraft(tool));
      setDrafted(null);
      setStatus({ kind: "ok", text: "Saved. Turn it on for an agent in the agent's Tools tab." });
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!current || !window.confirm(`Delete ${current.name}? Agents using it lose the tool on their next turn.`)) return;
    try {
      await api.deleteTool(current.id);
      await refresh();
      setSelected(null);
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }

  async function test(override?: { draft: Draft; args: Record<string, unknown> }) {
    setTesting(true);
    setResult(null);
    try {
      const d = override?.draft ?? draft;
      let args: Record<string, unknown>;
      if (override) args = override.args;
      else if (testJson || !fields) {
        try {
          args = JSON.parse(argsText) as Record<string, unknown>;
        } catch (e) {
          throw new Error(`Test values are not valid JSON: ${errorText(e)}`);
        }
      } else args = formArgs(fields, testValues);
      setResult((await api.testDraftTool(toInput(d), args)).result);
    } catch (e) {
      setResult({ ok: false, durationMs: 0, error: errorText(e) });
    } finally {
      setTesting(false);
    }
  }

  function onDrafted(r: DraftToolResult) {
    if (!r.tool) return;
    const d = toDraft(r.tool);
    const args = r.sampleArgs ?? {};
    setDrafted(r);
    load(d, args);
    setView("edit");
    // Try it straight away unless it needs a key the person hasn't added yet.
    const missing = (r.secretsNeeded ?? []).filter((n) => !secrets.some((s) => s.name === n));
    if (missing.length === 0) void test({ draft: d, args });
  }

  const usedSecrets = [...`${draft.url} ${draft.headers.map((h) => h.value).join(" ")} ${draft.bodyTemplate}`.matchAll(/\{\{\s*secret\.([A-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]!);
  const missingSecrets = [...new Set(usedSecrets)].filter((n) => !secrets.some((s) => s.name === n));

  function setFields(next: Field[]) {
    set({ schemaText: fieldsToSchemaText(next) });
  }

  return (
    <div className="flex h-full min-h-0">
      <ListPane
        title="Custom tools"
        count={tools?.length}
        action={
          <button className="btn-primary h-7 gap-1 px-2.5 text-[12px]" onClick={() => open("new")}>
            <IconPlus size={14} /> New
          </button>
        }
      >
        {tools === null && <Skeleton />}
        {tools?.length === 0 && selected !== "new" && <p className="px-3 py-2 text-[12px] text-zinc-500">No custom tools yet.</p>}
        {selected === "new" && (
          <ListItem active onClick={() => {}}>
            <ToolGlyph method={draft.method} />
            <span className="min-w-0 flex-1">
              <code className="block truncate font-mono text-[12.5px] font-medium">{draft.name || "new_tool"}</code>
              <span className="block text-[12px] text-zinc-500 italic">Not saved yet</span>
            </span>
          </ListItem>
        )}
        {tools?.map((t) => (
          <ListItem key={t.id} active={t.id === selected} onClick={() => open(t)}>
            <ToolGlyph method={t.config.method} />
            <span className="min-w-0 flex-1">
              <code className="block truncate font-mono text-[12.5px] font-medium">{t.name}</code>
              <span className="block truncate text-[12px] text-zinc-500">{t.description}</span>
            </span>
          </ListItem>
        ))}
      </ListPane>

      <div className="min-w-0 flex-1 overflow-y-auto">
        {!selected ? (
          <div className="flex h-full items-center justify-center bg-[radial-gradient(ellipse_at_top,rgb(242_111_27/0.06),transparent_60%)]">
            <EmptyState
              icon={<IconFn size={22} />}
              title="Custom tools"
              actions={
                <>
                  <button className="btn-primary" onClick={() => open("new")}><IconSparkle size={14} /> Describe a tool</button>
                  <button className="btn-secondary" onClick={() => open("new", "edit")}>Build by hand</button>
                </>
              }
            >
              Connect your agents to any web service. Say what the tool should do and Studio sets it up and tries it for you.
              <span className="mt-3 block text-[12px]">
                Using Slack, GitHub, Notion or similar? <Link to="/connections" className="text-orange-700 underline-offset-2 hover:underline dark:text-orange-400">Connect it under Apps</Link> instead.
              </span>
            </EmptyState>
          </div>
        ) : view === "describe" ? (
          <Describe onDrafted={onDrafted} onManual={() => setView("edit")} onCancel={() => setSelected(null)} />
        ) : (
          <>
            <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-zinc-200/80 bg-chrome/90 px-8 backdrop-blur dark:border-zinc-800/60">
              <MethodBadge method={draft.method} />
              <h1 className="min-w-0 flex-1 truncate font-mono text-[15px] font-semibold">{draft.name || "new_tool"}</h1>
              {dirty && <StatusPill tone="amber">{selected === "new" ? "Not saved" : "Unsaved"}</StatusPill>}
              {current && (
                <button className="btn-ghost h-8 w-8 px-0 hover:text-red-600 dark:hover:text-red-400" onClick={remove} title="Delete tool" aria-label="Delete tool">
                  <IconTrash size={15} />
                </button>
              )}
              <button className="btn-primary min-w-[76px]" onClick={save} disabled={busy || !dirty}>{busy ? "Saving…" : "Save"}</button>
            </header>

            <div className="mx-auto max-w-[52rem] animate-enter px-8 py-8" key={selected}>
              {status && <div className="mb-8"><Banner kind={status.kind} onClose={() => setStatus(null)}>{status.text}</Banner></div>}

              {drafted && (
                <div className="panel mb-8 flex gap-3 p-4">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-orange-500/10 text-orange-600 dark:text-orange-400">
                    <IconSparkle size={14} />
                  </span>
                  <div className="min-w-0 flex-1 text-[13px] leading-relaxed">
                    <div className="font-medium">Drafted from your description</div>
                    {drafted.notes && <p className="text-zinc-600 dark:text-zinc-400">{drafted.notes}</p>}
                    <p className="mt-1 text-[12px] text-zinc-500">Check the test below, adjust anything, then Save.</p>
                  </div>
                </div>
              )}

              {missingSecrets.length > 0 && (
                <div className="mb-8">
                  <Banner kind="warn">
                    Needs {missingSecrets.length === 1 ? "a key" : "keys"} you haven't added yet: <span className="font-mono">{missingSecrets.join(", ")}</span>.{" "}
                    Add {missingSecrets.length === 1 ? "it" : "them"} on the <Link to="/secrets" className="underline underline-offset-2">Secrets</Link> page, then run the test.
                  </Banner>
                </div>
              )}

              <SettingsSection title="What it does" description="The agent reads this to decide when to use the tool. Say what it's for and what it returns.">
                <label className="label" htmlFor="tname">Name</label>
                <input id="tname" className="field font-mono" value={draft.name} placeholder="get_weather_forecast" onChange={(e) => set({ name: e.target.value })} />
                <div className="mt-4">
                  <label className="label" htmlFor="tdesc">Description</label>
                  <textarea id="tdesc" className="field min-h-[68px] leading-relaxed" value={draft.description}
                    placeholder="Current weather and a 3-day forecast for a location. Temperatures in °C."
                    onChange={(e) => set({ description: e.target.value })} />
                </div>
              </SettingsSection>

              <SettingsSection
                title="Inputs"
                description="What the agent fills in each time it uses the tool."
                bare
                action={<ModeSwitch json={inputsJson} disabled={!fields && inputsJson} onChange={setInputsJson} />}
              >
                {inputsJson || !fields ? (
                  <CodePanel title="Inputs as JSON Schema" meta={<SchemaCheck text={draft.schemaText} />}>
                    <textarea className="block min-h-[260px] w-full resize-y bg-transparent p-4 font-mono text-[12px] leading-[1.7] outline-none focus-visible:outline-none"
                      spellCheck={false} value={draft.schemaText} onChange={(e) => set({ schemaText: e.target.value })} aria-label="Inputs JSON Schema" />
                    {!fields && <p className="border-t border-zinc-200/70 bg-well px-4 py-2 text-[11.5px] text-zinc-500 dark:border-zinc-800/70">This schema uses options the simple form can't show, so it's edited as JSON.</p>}
                  </CodePanel>
                ) : (
                  <div className="panel overflow-hidden">
                    {fields.length === 0 ? (
                      <p className="px-5 py-4 text-[13px] text-zinc-500">No inputs. The tool is called the same way every time.</p>
                    ) : (
                      <div className="divide-y divide-zinc-200/70 dark:divide-zinc-800/70">
                        <div className="hidden grid-cols-[180px_140px_minmax(0,1fr)_72px_28px] gap-3 bg-well px-4 py-2 text-[11px] font-medium text-zinc-500 sm:grid">
                          <span>Name</span><span>Type</span><span>Hint for the agent</span><span>Required</span><span />
                        </div>
                        {fields.map((f, i) => (
                          <div key={i} className="grid grid-cols-1 items-center gap-2 px-4 py-2.5 sm:grid-cols-[180px_140px_minmax(0,1fr)_72px_28px] sm:gap-3">
                            <input className="field h-8 py-1 font-mono text-[12px]" value={f.name} placeholder="city" aria-label="Input name"
                              onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, name: e.target.value.replace(/[^a-zA-Z0-9_]/g, "_") } : x)))} />
                            <select className="field h-8 py-1 text-[12px]" value={f.type} aria-label="Input type"
                              onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, type: e.target.value as FieldType } : x)))}>
                              {(Object.keys(TYPE_LABEL) as FieldType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                            </select>
                            <input className="field h-8 py-1 text-[12px]" value={f.description} placeholder="e.g. City name, like Lisbon" aria-label="Hint"
                              onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                            <label className="flex items-center gap-1.5 text-[12px] text-zinc-600 dark:text-zinc-400">
                              <input type="checkbox" className="h-3.5 w-3.5 accent-orange-600" checked={f.required}
                                onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)))} />
                              <span className="sm:sr-only">Required</span>
                            </label>
                            <button className="btn-ghost h-7 w-7 px-0 hover:text-red-600" aria-label={`Remove ${f.name}`} onClick={() => setFields(fields.filter((_, j) => j !== i))}>
                              <IconX size={14} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="border-t border-zinc-200/70 px-3 py-2 dark:border-zinc-800/70">
                      <button className="btn-ghost h-7 gap-1 px-2 text-[12px]"
                        onClick={() => setFields([...fields, { name: `input_${fields.length + 1}`, type: "string", required: true, description: "" }])}>
                        <IconPlus size={13} /> Add input
                      </button>
                    </div>
                  </div>
                )}
              </SettingsSection>

              <SettingsSection
                title="Web address"
                description={draft.method === "GET" || draft.method === "DELETE"
                  ? "The address the tool calls. Inputs you don't place in it are added to the end automatically."
                  : "The address the tool calls. Inputs are sent along as data unless you set a custom body under Advanced."}
              >
                <div className="flex overflow-hidden rounded-lg border border-zinc-300/90 bg-white focus-within:border-orange-500 focus-within:ring-3 focus-within:ring-orange-500/15 dark:border-zinc-800 dark:bg-canvas">
                  <select className="border-r border-zinc-200 bg-zinc-50 px-3 font-mono text-[12px] font-semibold outline-none dark:border-zinc-800 dark:bg-zinc-800/40"
                    value={draft.method} aria-label="Method" onChange={(e) => set({ method: e.target.value as Method })}>
                    {(["GET", "POST", "PUT", "PATCH", "DELETE"] as const).map((m) => <option key={m}>{m}</option>)}
                  </select>
                  <input className="min-w-0 flex-1 bg-transparent px-3 py-2 font-mono text-[12.5px] outline-none placeholder:text-zinc-400 focus-visible:outline-none"
                    value={draft.url} aria-label="URL" placeholder="https://api.example.com/items/{{args.id}}" onChange={(e) => set({ url: e.target.value })} />
                </div>
                {fields && fields.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-[11.5px] text-zinc-500">Insert an input:</span>
                    {fields.map((f) => (
                      <button key={f.name} type="button" className="rounded-md border border-zinc-200 bg-well px-1.5 py-0.5 font-mono text-[11px] text-zinc-600 hover:border-orange-500/50 hover:text-orange-700 dark:border-zinc-800 dark:text-zinc-400 dark:hover:text-orange-300"
                        onClick={() => set({ url: `${draft.url}{{args.${f.name}}}` })}>
                        {f.name}
                      </button>
                    ))}
                  </div>
                )}

                <div className="-mx-5 mt-5 -mb-5 border-t border-zinc-200/70 dark:border-zinc-800/70">
                  <button type="button" className="flex w-full items-center gap-2 px-5 py-3 text-left text-[12.5px] font-medium text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                    onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced}>
                    <IconChevron size={14} className={`transition-transform ${advanced ? "rotate-90" : ""}`} />
                    Advanced
                    <span className="font-normal text-zinc-400">headers, keys, custom body, timeout</span>
                    {(draft.headers.length > 0 || draft.bodyTemplate) && !advanced && (
                      <span className="ml-auto text-[11px] font-normal text-zinc-400">{draft.headers.length} header{draft.headers.length === 1 ? "" : "s"}{draft.bodyTemplate ? " · custom body" : ""}</span>
                    )}
                  </button>
                  {advanced && (
                    <div className="animate-enter space-y-5 rounded-b-xl bg-well px-5 pt-1 pb-5">
                      <div>
                        <div className="mb-2 flex items-center">
                          <span className="label mb-0 flex-1">Headers <span className="font-normal text-zinc-400">use {"{{secret.NAME}}"} for keys</span></span>
                          <button className="btn-ghost h-7 gap-1 px-2 text-[12px]" onClick={() => set({ headers: [...draft.headers, { name: "", value: "" }] })}>
                            <IconPlus size={13} /> Add header
                          </button>
                        </div>
                        {draft.headers.length === 0 ? (
                          <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-2.5 text-[12px] text-zinc-500 dark:border-zinc-800">No headers.</p>
                        ) : (
                          <div className="overflow-hidden rounded-lg border border-zinc-300/90 dark:border-zinc-800">
                            {draft.headers.map((h, i) => (
                              <div key={i} className="group flex border-b border-zinc-200 last:border-0 dark:border-zinc-800">
                                <input className="w-52 border-r border-zinc-200 bg-zinc-50/70 px-3 py-2 font-mono text-[12px] outline-none placeholder:text-zinc-400 focus:bg-white focus-visible:outline-none dark:border-zinc-800 dark:bg-zinc-800/30 dark:focus:bg-canvas"
                                  placeholder="Authorization" value={h.name} aria-label="Header name"
                                  onChange={(e) => set({ headers: draft.headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                                <input className="min-w-0 flex-1 bg-white px-3 py-2 font-mono text-[12px] outline-none placeholder:text-zinc-400 focus-visible:outline-none dark:bg-canvas"
                                  placeholder="Bearer {{secret.API_KEY}}" value={h.value} aria-label="Header value"
                                  onChange={(e) => set({ headers: draft.headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                                <button className="bg-white px-2.5 text-zinc-400 opacity-0 group-hover:opacity-100 hover:text-red-600 focus-visible:opacity-100 dark:bg-canvas" aria-label="Remove header"
                                  onClick={() => set({ headers: draft.headers.filter((_, j) => j !== i) })}>
                                  <IconX size={14} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {draft.method !== "GET" && draft.method !== "DELETE" && (
                        <div>
                          <label className="label" htmlFor="tbody">Custom body <span className="font-normal text-zinc-400">optional · JSON with {"{{args.x}}"} placeholders</span></label>
                          <textarea id="tbody" className="field min-h-24 font-mono text-[12px] leading-relaxed" spellCheck={false} value={draft.bodyTemplate}
                            placeholder={'{ "title": "{{args.title}}" }'} onChange={(e) => set({ bodyTemplate: e.target.value })} />
                        </div>
                      )}

                      <div className="w-40">
                        <label className="label" htmlFor="ttimeout">Timeout</label>
                        <div className="relative">
                          <input id="ttimeout" type="number" min={1000} max={60000} step={1000} className="field pr-9 tabular-nums" value={draft.timeoutMs}
                            onChange={(e) => set({ timeoutMs: Number(e.target.value) || 15000 })} />
                          <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] text-zinc-400">ms</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </SettingsSection>

              <SettingsSection
                title="Try it"
                description="Runs the tool for real with these values, the same way an agent would. Works before you save."
                bare
                action={fields && fields.length > 0 ? (
                  <ModeSwitch json={testJson} onChange={(j) => {
                    if (j && fields) setArgsText(JSON.stringify(formArgs(fields, testValues), null, 2));
                    if (!j) {
                      try {
                        setTestValues(argsToValues(JSON.parse(argsText) as Record<string, unknown>));
                      } catch {
                        // keep form values
                      }
                    }
                    setTestJson(j);
                  }} />
                ) : undefined}
              >
                <div className="panel overflow-hidden">
                  {testJson || !fields ? (
                    <textarea className="block min-h-[120px] w-full resize-y bg-transparent p-4 font-mono text-[12px] leading-[1.7] outline-none focus-visible:outline-none"
                      spellCheck={false} value={argsText} onChange={(e) => setArgsText(e.target.value)} aria-label="Test values as JSON" />
                  ) : fields.length === 0 ? (
                    <p className="px-5 py-4 text-[13px] text-zinc-500">No inputs to fill in.</p>
                  ) : (
                    <div className="grid gap-4 p-5 sm:grid-cols-2">
                      {fields.map((f) => (
                        <div key={f.name}>
                          <label className="label" htmlFor={`arg-${f.name}`}>
                            <span className="font-mono">{f.name}</span>
                            {!f.required && <span className="font-normal text-zinc-400"> optional</span>}
                          </label>
                          {f.type === "boolean" ? (
                            <select id={`arg-${f.name}`} className="field" value={testValues[f.name] === true ? "yes" : testValues[f.name] === false ? "no" : ""}
                              onChange={(e) => setTestValues({ ...testValues, [f.name]: e.target.value === "" ? "" : e.target.value === "yes" })}>
                              <option value="">Not set</option><option value="yes">Yes</option><option value="no">No</option>
                            </select>
                          ) : (
                            <input id={`arg-${f.name}`} className="field" type={f.type === "number" || f.type === "integer" ? "number" : "text"}
                              placeholder={f.type === "list" ? "Separate items with commas" : f.description || undefined}
                              value={typeof testValues[f.name] === "string" ? (testValues[f.name] as string) : ""}
                              onChange={(e) => setTestValues({ ...testValues, [f.name]: e.target.value })} />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-3 border-t border-zinc-200/70 bg-well px-4 py-2.5 dark:border-zinc-800/70">
                    <span className="flex-1 text-[11.5px] text-zinc-500">{missingSecrets.length ? "Add the missing keys first." : "Uses your saved keys."}</span>
                    <button className="btn-secondary h-8 gap-1.5" onClick={() => void test()} disabled={testing || !draft.url.trim()}>
                      <IconPlay size={12} /> {testing ? "Running…" : "Run test"}
                    </button>
                  </div>
                  {(result || testing) && (
                    <div className="border-t border-zinc-200/70 dark:border-zinc-800/70">
                      {testing ? <div className="m-4 h-16 animate-pulse rounded-lg bg-zinc-200/50 dark:bg-zinc-800/50" /> : result && <ResultView result={result} />}
                    </div>
                  )}
                </div>
              </SettingsSection>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------- Describe it ----------

function Describe({ onDrafted, onManual, onCancel }: { onDrafted: (r: DraftToolResult) => void; onManual: () => void; onCancel: () => void }) {
  const [request, setRequest] = useState("");
  const [docsUrl, setDocsUrl] = useState("");
  const [showDocs, setShowDocs] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => ref.current?.focus(), []);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const { draft } = await api.draftTool(request.trim(), docsUrl.trim() || undefined);
      if (draft.error || !draft.tool) setError(draft.error ?? "Couldn't draft a tool from that.");
      else onDrafted(draft);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-[40rem] animate-enter px-8 py-14">
      <div className="mb-6 flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-orange-500/10 text-orange-600 dark:text-orange-400">
          <IconSparkle size={18} />
        </span>
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em]">New custom tool</h1>
          <p className="text-[13px] text-zinc-500">Describe it in plain words. Studio picks the web service, sets it up and tests it.</p>
        </div>
      </div>

      {error && <div className="mb-4"><Banner kind="error" onClose={() => setError(null)}>{error}</Banner></div>}

      <div className="panel overflow-hidden focus-within:border-orange-500 focus-within:ring-3 focus-within:ring-orange-500/15">
        <textarea ref={ref} className="block min-h-[110px] w-full resize-none bg-transparent px-4 py-3.5 text-[14px] leading-relaxed outline-none placeholder:text-zinc-400 focus-visible:outline-none"
          placeholder="What should the tool do? e.g. Get the weather forecast for a city" value={request} onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && request.trim().length >= 3) void go();
          }} />
        {showDocs && (
          <div className="flex items-center gap-2 border-t border-zinc-200/70 px-4 py-2.5 dark:border-zinc-800/70">
            <IconLink size={14} className="shrink-0 text-zinc-400" />
            <input className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-zinc-400 focus-visible:outline-none" autoFocus
              placeholder="Link to the service's API docs (optional)" value={docsUrl} onChange={(e) => setDocsUrl(e.target.value)} />
          </div>
        )}
        <div className="flex items-center gap-2 border-t border-zinc-200/70 bg-well px-3 py-2 dark:border-zinc-800/70">
          {!showDocs && (
            <button className="btn-ghost h-7 gap-1.5 px-2 text-[12px]" onClick={() => setShowDocs(true)}>
              <IconLink size={13} /> Add a docs link
            </button>
          )}
          <span className="flex-1" />
          <button className="btn-primary h-8 gap-1.5" onClick={go} disabled={busy || request.trim().length < 3}>
            <IconSparkle size={13} /> {busy ? "Setting it up…" : "Create tool"}
          </button>
        </div>
      </div>

      {busy && <p className="mt-3 animate-pulse text-[12px] text-zinc-500">Finding the right service and writing the tool. This takes a few seconds…</p>}

      <div className="mt-6">
        <div className="eyebrow mb-2">Ideas</div>
        <div className="flex flex-wrap gap-2">
          {IDEAS.map((i) => (
            <button key={i} className="rounded-lg border border-zinc-200 bg-panel px-3 py-1.5 text-[12.5px] text-zinc-600 transition-colors hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200"
              onClick={() => setRequest(i)}>
              {i}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-200/70 pt-5 text-[12.5px] text-zinc-500 dark:border-zinc-800/70">
        <span className="inline-flex items-center gap-1.5"><IconPlug size={13} /> For Slack, GitHub, Notion and similar, <Link to="/connections" className="text-orange-700 hover:underline dark:text-orange-400">connect the app</Link> instead.</span>
        <span className="flex-1" />
        <button className="hover:text-zinc-800 dark:hover:text-zinc-300" onClick={onManual}>Build by hand</button>
        <button className="hover:text-zinc-800 dark:hover:text-zinc-300" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

// ---------- Test result ----------

function ResultView({ result }: { result: ToolCallResult }) {
  const [raw, setRaw] = useState(false);
  const body = result.body;
  const isObj = body !== null && typeof body === "object";
  return (
    <div className="animate-enter">
      <div className="flex items-center gap-2 px-4 pt-3 text-[12px]">
        {result.ok ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400"><IconCheck size={14} /> It works</span>
        ) : (
          <span className="inline-flex items-center gap-1.5 font-medium text-red-700 dark:text-red-400"><IconX size={14} /> It didn't work</span>
        )}
        <span className="text-zinc-400">·</span>
        <span className="text-zinc-500 tabular-nums">{result.status ? `${result.status} · ` : ""}{result.durationMs} ms</span>
        <span className="flex-1" />
        {isObj && (
          <button className="text-[11.5px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300" onClick={() => setRaw((v) => !v)}>
            {raw ? "Readable view" : "Raw JSON"}
          </button>
        )}
      </div>
      {result.error ? (
        <p className="px-4 pt-2 pb-4 text-[12.5px] text-red-700 dark:text-red-300">{result.error}</p>
      ) : isObj && !raw ? (
        <div className="max-h-96 overflow-auto px-4 pt-2 pb-4"><Tree value={body} /></div>
      ) : (
        <pre className="max-h-96 overflow-auto px-4 pt-2 pb-4 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-zinc-700 dark:text-zinc-300">
          {typeof body === "string" ? body : JSON.stringify(body, null, 2)}
        </pre>
      )}
    </div>
  );
}

const humanize = (k: string) => k.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

function Scalar({ v }: { v: unknown }) {
  if (v === null || v === undefined) return <span className="text-zinc-400">—</span>;
  if (typeof v === "boolean") return <span>{v ? "Yes" : "No"}</span>;
  if (typeof v === "number") return <span className="tabular-nums">{v}</span>;
  return <span className="break-words">{String(v)}</span>;
}

/** Readable key/value view of a JSON response; long arrays are summarized. */
function Tree({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || typeof value !== "object") return <Scalar v={value} />;
  if (Array.isArray(value)) {
    if (value.every((x) => x === null || typeof x !== "object")) {
      return <span className="break-words">{value.slice(0, 12).map((x) => (x === null ? "—" : String(x))).join(", ")}{value.length > 12 ? `, … (${value.length})` : ""}</span>;
    }
    const shown = value.slice(0, depth === 0 ? 5 : 3);
    return (
      <div className="space-y-2">
        {shown.map((x, i) => (
          <div key={i} className="rounded-lg border border-zinc-200/70 px-3 py-2 dark:border-zinc-800/70">
            <Tree value={x} depth={depth + 1} />
          </div>
        ))}
        {value.length > shown.length && <div className="text-[11.5px] text-zinc-500">and {value.length - shown.length} more</div>}
      </div>
    );
  }
  const entries = Object.entries(value as Record<string, unknown>);
  return (
    <dl className="grid grid-cols-[minmax(110px,max-content)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[12.5px]">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-zinc-500">{humanize(k)}</dt>
          <dd className="min-w-0 text-zinc-800 dark:text-zinc-200">
            {v !== null && typeof v === "object" && depth >= 3 ? <code className="font-mono text-[11px] text-zinc-500">{JSON.stringify(v).slice(0, 120)}</code> : <Tree value={v} depth={depth + 1} />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

// ---------- Small pieces ----------

function ModeSwitch({ json, onChange, disabled }: { json: boolean; onChange: (json: boolean) => void; disabled?: boolean }) {
  return (
    <div className="inline-flex rounded-lg border border-zinc-200 bg-panel p-0.5 text-[11.5px] dark:border-zinc-800" role="radiogroup" aria-label="Editor mode">
      {([false, true] as const).map((j) => (
        <button key={String(j)} role="radio" aria-checked={json === j} disabled={disabled && !j}
          className={`rounded-md px-2 py-0.5 transition-colors disabled:opacity-40 ${json === j ? "bg-zinc-100 font-medium text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100" : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300"}`}
          onClick={() => onChange(j)}>
          {j ? "JSON" : "Simple"}
        </button>
      ))}
    </div>
  );
}

function CodePanel({ title, meta, children }: { title: string; meta?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="panel overflow-hidden focus-within:border-orange-500/60">
      <div className="flex h-9 items-center gap-2 border-b border-zinc-200/70 bg-well px-4 dark:border-zinc-800/70">
        <span className="flex-1 text-[12px] font-medium">{title}</span>
        {meta}
      </div>
      {children}
    </div>
  );
}

const METHOD_TONE: Record<string, string> = {
  GET: "text-emerald-700 bg-emerald-500/10 dark:text-emerald-300",
  POST: "text-orange-700 bg-orange-500/10 dark:text-orange-300",
  PUT: "text-sky-700 bg-sky-500/10 dark:text-sky-300",
  PATCH: "text-violet-700 bg-violet-500/10 dark:text-violet-300",
  DELETE: "text-red-700 bg-red-500/10 dark:text-red-300",
};

function MethodBadge({ method }: { method: string }) {
  return <span className={`rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold ${METHOD_TONE[method] ?? ""}`}>{method}</span>;
}

function ToolGlyph({ method }: { method: string }) {
  return (
    <span className={`flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-[10px] font-mono text-[9px] font-bold ${METHOD_TONE[method] ?? ""}`}>
      {method === "DELETE" ? "DEL" : method === "PATCH" ? "PAT" : method}
    </span>
  );
}

function SchemaCheck({ text }: { text: string }) {
  try {
    const s = JSON.parse(text) as { type?: string; properties?: object };
    if (s.type !== "object") return <span className="text-[11px] text-red-600 dark:text-red-400">top level must be an object</span>;
    const n = Object.keys(s.properties ?? {}).length;
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-400">
        <IconCheck size={12} /> valid · {n} input{n === 1 ? "" : "s"}
      </span>
    );
  } catch {
    return <span className="text-[11px] text-red-600 dark:text-red-400">invalid JSON</span>;
  }
}
