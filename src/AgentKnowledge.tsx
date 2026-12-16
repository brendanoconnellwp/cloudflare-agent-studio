import { MAX_FILE_BYTES, type KnowledgeFile } from "@agent-studio/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { IconFile, IconTrash, IconUpload } from "./icons";
import { Banner, errorText, SettingsSection, StatusPill } from "./ui";

interface Props {
  agentId: string;
  enabled: boolean;
  onEnable: () => void;
}

const ACCEPT = ".pdf,.txt,.md,.markdown,.html,.htm,.csv,.json,.xml,.docx,.xlsx";

export function AgentKnowledge({ agentId, enabled, onEnable }: Props) {
  const [files, setFiles] = useState<KnowledgeFile[] | null>(null);
  const [uploading, setUploading] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      setFiles((await api.listFiles(agentId)).files);
    } catch (e) {
      setError(errorText(e));
    }
  }, [agentId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Indexing runs in the background; poll while anything is still in progress.
  const indexing = files?.some((f) => f.status === "uploaded") ?? false;
  useEffect(() => {
    if (!indexing) return;
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [indexing, refresh]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setError(null);
    const picked = [...list];
    const tooBig = picked.filter((f) => f.size > MAX_FILE_BYTES);
    if (tooBig.length) setError(`Over the 4 MB limit: ${tooBig.map((f) => f.name).join(", ")}`);
    for (const f of picked.filter((f) => f.size <= MAX_FILE_BYTES)) {
      setUploading((u) => [...u, f.name]);
      try {
        const r = await api.uploadFile(agentId, f);
        if (r.error) setError(`${f.name}: ${r.error}`);
      } catch (e) {
        setError(`${f.name}: ${errorText(e)}`);
      } finally {
        setUploading((u) => u.filter((n) => n !== f.name));
        void refresh();
      }
    }
    if (input.current) input.current.value = "";
  }

  async function remove(f: KnowledgeFile) {
    if (!window.confirm(`Remove ${f.filename} from this agent's knowledge?`)) return;
    try {
      await api.deleteFile(agentId, f.id);
      await refresh();
    } catch (e) {
      setError(errorText(e));
    }
  }

  const total = files?.reduce((n, f) => n + f.sizeBytes, 0) ?? 0;

  return (
    <>
      {!enabled && (
        <div className="pb-4">
          <Banner kind="warn">
            Knowledge search is off, so the agent can't read these files yet.{" "}
            <button className="font-medium underline underline-offset-2" onClick={onEnable}>Turn it on</button>, then save.
          </Banner>
        </div>
      )}
      {error && <div className="pb-4"><Banner kind="error" onClose={() => setError(null)}>{error}</Banner></div>}

      <SettingsSection bare title="Upload" description="Files are chunked and embedded into this agent's own AI Search index. Only this agent can search them.">
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={uploading.length > 0}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void upload(e.dataTransfer.files);
          }}
          className={`flex w-full flex-col items-center rounded-xl border border-dashed px-6 py-9 text-center transition-colors ${
            dragging
              ? "border-orange-500 bg-orange-500/[0.06]"
              : "border-zinc-300 bg-panel/60 hover:border-zinc-400 hover:bg-panel dark:border-zinc-700/80 dark:hover:border-zinc-600"
          }`}
        >
          <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-zinc-100 text-zinc-500 dark:bg-zinc-800">
            <IconUpload size={18} />
          </span>
          <span className="text-[13px] font-medium">{uploading.length ? `Uploading ${uploading[0]}…` : "Drop files, or click to browse"}</span>
          <span className="mt-1 text-[12px] text-zinc-500">PDF, Markdown, text, HTML, CSV, JSON, Office · up to 4 MB each</span>
        </button>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => void upload(e.target.files)} />
      </SettingsSection>

      <SettingsSection
        bare
        title="Files"
        description={files?.length ? `${files.length} file${files.length === 1 ? "" : "s"} · ${formatBytes(total)}` : "Nothing indexed yet."}
      >
        {files === null ? (
          <div className="h-16 animate-pulse rounded-xl bg-zinc-200/50 dark:bg-zinc-900" />
        ) : files.length === 0 && uploading.length === 0 ? (
          <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-4 text-[13px] text-zinc-500 dark:border-zinc-800">
            Uploaded files will appear here.
          </p>
        ) : (
          <ul className="panel divide-y divide-zinc-200/70 overflow-hidden dark:divide-zinc-800/70">
            {uploading.map((n) => (
              <li key={`up-${n}`} className="flex items-center gap-3 px-4 py-3">
                <FileBadge name={n} />
                <span className="min-w-0 flex-1 truncate text-[13px]">{n}</span>
                <StatusPill tone="amber" pulse>Uploading</StatusPill>
              </li>
            ))}
            {files.map((f) => (
              <li key={f.id} className="group flex items-center gap-3 px-4 py-3">
                <FileBadge name={f.filename} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{f.filename}</div>
                  <div className="truncate text-[11.5px] text-zinc-500">
                    {formatBytes(f.sizeBytes)} · added {new Date(f.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                    {f.error ? <span className="text-red-600 dark:text-red-400"> · {f.error}</span> : null}
                  </div>
                </div>
                <StatusPill tone={f.status === "indexed" ? "green" : f.status === "failed" ? "red" : "amber"} pulse={f.status === "uploaded"}>
                  {f.status === "uploaded" ? "Indexing" : f.status === "indexed" ? "Indexed" : "Failed"}
                </StatusPill>
                <button className="btn-ghost h-7 w-7 px-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => remove(f)} aria-label={`Remove ${f.filename}`}>
                  <IconTrash size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </>
  );
}

function FileBadge({ name }: { name: string }) {
  const ext = (name.split(".").pop() ?? "").slice(0, 4).toUpperCase();
  return (
    <span className="relative flex h-9 w-8 shrink-0 items-center justify-center text-zinc-400">
      <IconFile size={30} strokeWidth={1.2} />
      <span className="absolute bottom-1 rounded-sm bg-zinc-700 px-0.5 font-mono text-[7.5px] leading-tight font-semibold text-white dark:bg-zinc-600">{ext}</span>
    </span>
  );
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
