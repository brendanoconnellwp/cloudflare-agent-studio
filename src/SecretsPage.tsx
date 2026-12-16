import type { SecretSummary } from "@agent-studio/schema";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { IconKey, IconLock, IconTrash } from "./icons";
import { Banner, errorText, PageHeader, SettingsSection, Skeleton } from "./ui";

export function SecretsPage() {
  const [secrets, setSecrets] = useState<SecretSummary[] | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const refresh = useCallback(async () => {
    try {
      setSecrets((await api.listSecrets()).secrets);
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function save(e: FormEvent) {
    e.preventDefault();
    const n = (editing ?? name).trim();
    if (!n || !value) return;
    setBusy(true);
    setStatus(null);
    try {
      await api.putSecret(n, value);
      setStatus({ kind: "ok", text: `${n} saved` });
      setName("");
      setValue("");
      setEditing(null);
      await refresh();
    } catch (err) {
      setStatus({ kind: "error", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(n: string) {
    if (!window.confirm(`Delete ${n}? Tools and connections that use it will fail.`)) return;
    try {
      await api.deleteSecret(n);
      await refresh();
    } catch (e) {
      setStatus({ kind: "error", text: errorText(e) });
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <PageHeader
        eyebrow="Security"
        title="Secrets"
        subtitle={
          <>
            API keys and tokens, encrypted at rest with AES-GCM. Values are write-only: once saved, nobody can read them back here. Use one in a tool as{" "}
            <code className="font-mono text-[12px] text-zinc-700 dark:text-zinc-300">{"{{secret.NAME}}"}</code>.
          </>
        }
      />
      <div className="mx-auto max-w-[52rem] px-8 py-8">
        {status && <div className="mb-4"><Banner kind={status.kind} onClose={() => setStatus(null)}>{status.text}</Banner></div>}

        <SettingsSection
          title={editing ? "Replace value" : "Add a secret"}
          description={editing ? "The new value replaces the old one everywhere it's used." : "Names are UPPER_SNAKE_CASE. Saving an existing name replaces its value."}
          bare
        >
          <form onSubmit={save} className={`card ${editing ? "ring-1 ring-orange-500/25" : ""}`}>
            <div className="grid gap-4 @md:grid-cols-[1fr_1.4fr]">
              <div>
                <label className="label" htmlFor="sname">Name</label>
                <input id="sname" className="field font-mono" placeholder="GITHUB_TOKEN" value={editing ?? name} disabled={!!editing}
                  onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))} />
              </div>
              <div>
                <label className="label" htmlFor="svalue">Value</label>
                <input id="svalue" type="password" autoComplete="off" className="field font-mono" placeholder="••••••••••••" value={value}
                  autoFocus={!!editing} onChange={(e) => setValue(e.target.value)} />
              </div>
            </div>
            <div className="mt-4 flex items-center justify-end gap-2">
              <span className="mr-auto inline-flex items-center gap-1.5 text-[11.5px] text-zinc-500"><IconLock size={12} /> Encrypted before it's stored</span>
              {editing && <button type="button" className="btn-ghost" onClick={() => { setEditing(null); setValue(""); }}>Cancel</button>}
              <button type="submit" className="btn-primary" disabled={busy || !(editing ?? name).trim() || !value}>{busy ? "Saving…" : editing ? "Replace" : "Save secret"}</button>
            </div>
          </form>
        </SettingsSection>

        <SettingsSection bare title="Stored secrets" description={secrets?.length ? `${secrets.length} in this workspace` : undefined}>
          {secrets === null ? (
            <Skeleton rows={2} />
          ) : secrets.length === 0 ? (
            <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-4 text-[13px] text-zinc-500 dark:border-zinc-800">No secrets yet.</p>
          ) : (
            <ul className="panel divide-y divide-zinc-200/70 overflow-hidden dark:divide-zinc-800/70">
              {secrets.map((s) => (
                <li key={s.name} className="group flex items-center gap-3 px-4 py-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">
                    <IconKey size={14} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <code className="block truncate font-mono text-[12.5px] font-medium">{s.name}</code>
                    <span className="text-[11.5px] text-zinc-500">Updated {new Date(s.updatedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
                  </div>
                  <span className="hidden font-mono text-[12px] tracking-widest text-zinc-300 sm:inline dark:text-zinc-700">••••••••</span>
                  <button className="btn-ghost h-7 px-2 text-[12px]" onClick={() => { setEditing(s.name); setValue(""); }}>Replace</button>
                  <button className="btn-ghost h-7 w-7 px-0 hover:text-red-600 dark:hover:text-red-400" onClick={() => remove(s.name)} aria-label={`Delete ${s.name}`} title="Delete">
                    <IconTrash size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SettingsSection>
      </div>
    </div>
  );
}
