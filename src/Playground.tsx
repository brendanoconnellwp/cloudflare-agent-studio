import { sessionInstanceName, type SessionState } from "@agent-studio/schema";
import { getToolApproval, getToolInput, getToolOutput, getToolPartState, useAgentChat } from "@cloudflare/ai-chat/react";
import { useAgent } from "agents/react";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { IconCheck, IconChevron, IconFn, IconRefresh, IconSend, IconShield, IconSparkle, IconStop, IconX } from "./icons";
import { Markdown } from "./Markdown";

interface Props {
  agentId: string;
  /** Latest saved version: what a new session will run. */
  versionId: string;
  version: number;
  /** The editor has changes that aren't saved yet. */
  unsaved: boolean;
}

/** A link can open a specific session (e.g. a triggered run waiting for approval) with ?session=. */
function sessionFromUrl(): string | null {
  const url = new URL(location.href);
  const id = url.searchParams.get("session");
  if (!id) return null;
  url.searchParams.delete("session");
  history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  return id;
}

function storedSession(agentId: string): string {
  const key = `agent-studio:session:${agentId}`;
  const linked = sessionFromUrl();
  if (linked) {
    rememberSession(agentId, linked);
    return linked;
  }
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const fresh = crypto.randomUUID();
    localStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
}

function rememberSession(agentId: string, sessionId: string) {
  try {
    localStorage.setItem(`agent-studio:session:${agentId}`, sessionId);
  } catch {
    // Storage unavailable: the session just won't survive a reload.
  }
}

export function Playground(props: Props) {
  const [sessionId, setSessionId] = useState(() => storedSession(props.agentId));
  const newSession = () => {
    const fresh = crypto.randomUUID();
    rememberSession(props.agentId, fresh);
    setSessionId(fresh);
  };
  // Remount per session so the WebSocket and chat state start clean.
  return <Session key={sessionId} {...props} sessionId={sessionId} onNewSession={newSession} />;
}

function Session({ agentId, versionId, version, unsaved, sessionId, onNewSession }: Props & {
  sessionId: string;
  onNewSession: () => void;
}) {
  const [pinned, setPinned] = useState<SessionState | null>(null);
  const agent = useAgent<SessionState>({
    agent: "ConfigAgent",
    name: sessionInstanceName(agentId, sessionId),
    onStateUpdate: (s) => setPinned(s),
  });
  const { messages, sendMessage, status, stop, error, clearError, addToolApprovalResponse, isStreaming } = useAgentChat({ agent });
  const [input, setInput] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [messages, status]);

  // Grow the composer with its content, up to a limit.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const busy = status === "submitted" || status === "streaming" || isStreaming;
  const approve: Approve = (id, approved) => void addToolApprovalResponse({ id, approved });
  const stale = pinned?.versionId && pinned.versionId !== versionId;

  function send(text: string) {
    if (!text.trim() || busy) return;
    setInput("");
    clearError?.();
    // versionId only matters on a session's first turn; after that the session stays pinned.
    void sendMessage({ text: text.trim() }, { body: { versionId } });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    send(input);
  }

  const lastIsUser = messages.at(-1)?.role === "user";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-zinc-200/80 px-4 dark:border-zinc-800/70">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-orange-500/10 text-orange-600 dark:text-orange-400">
          <IconSparkle size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold">Playground</div>
          <div className="flex items-center gap-1.5 truncate text-[11.5px] text-zinc-500">
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${pinned?.versionId ? "bg-emerald-500" : "bg-zinc-400"}`} />
            {pinned?.versionId ? `v${pinned.version} · ${shortModel(pinned.model)}` : `new session · runs v${version}`}
          </div>
        </div>
        <button className="btn-ghost h-7 gap-1.5 px-2 text-[12px]" onClick={onNewSession} disabled={busy} title="Start a fresh conversation">
          <IconRefresh size={13} /> New session
        </button>
      </header>

      {(stale || unsaved) && (
        <div className="flex shrink-0 items-start gap-2 border-b border-amber-500/20 bg-amber-500/[0.07] px-4 py-2 text-[12px] leading-snug text-amber-900 dark:text-amber-200">
          <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
          <span className="flex-1">
            {unsaved ? "Unsaved changes aren't in this session. Save, then start a new session." : `This session runs v${pinned?.version}. Start a new session to try v${version}.`}
          </span>
          {stale && !unsaved && (
            <button className="font-medium underline underline-offset-2" onClick={onNewSession} disabled={busy}>New session</button>
          )}
        </div>
      )}

      <div ref={scroller} className="min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-5">
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center px-4 text-center">
            <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-200 bg-white text-orange-600 shadow-card dark:border-zinc-800 dark:bg-zinc-900 dark:text-orange-400">
              <IconSparkle size={18} />
            </span>
            <p className="text-[13px] font-medium">Try the agent</p>
            <p className="mt-1 max-w-[260px] text-[12px] leading-relaxed text-zinc-500">
              Conversations run the latest saved version, with real tools. Nothing here is shown to users.
            </p>
            <div className="mt-5 flex w-full max-w-[300px] flex-col gap-1.5">
              {["What can you help me with?", "Which tools do you have access to?"].map((q) => (
                <button key={q} onClick={() => send(q)}
                  className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-left text-[12px] text-zinc-600 transition-colors hover:border-zinc-300 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-200">
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => (
          <Message key={m.id} message={m} onApprove={approve} />
        ))}
        {busy && lastIsUser && <Typing />}
        {error && (
          <div className="rounded-lg border border-red-500/25 bg-red-500/[0.07] px-3 py-2 text-[12.5px] text-red-800 dark:text-red-200">
            {error.message || "Something went wrong."}
          </div>
        )}
      </div>

      <form onSubmit={submit} className="shrink-0 p-3 pt-0">
        <div className="flex items-end gap-2 rounded-xl border border-zinc-300/90 bg-white p-1.5 pl-3 shadow-card transition-[border-color,box-shadow] focus-within:border-orange-500 focus-within:ring-3 focus-within:ring-orange-500/15 dark:border-zinc-800 dark:bg-panel dark:focus-within:border-orange-500/80">
          <textarea
            ref={box}
            className="max-h-[180px] min-h-[24px] flex-1 resize-none bg-transparent py-1.5 text-[13px] leading-relaxed outline-none placeholder:text-zinc-400 focus-visible:outline-none"
            rows={1}
            placeholder="Message the agent…"
            aria-label="Message the agent"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) submit(e);
            }}
          />
          {busy ? (
            <button type="button" className="btn-secondary h-8 w-8 px-0" onClick={() => stop()} aria-label="Stop">
              <IconStop size={14} />
            </button>
          ) : (
            <button type="submit" className="btn-primary h-8 w-8 px-0" disabled={!input.trim()} aria-label="Send">
              <IconSend size={16} />
            </button>
          )}
        </div>
        <div className="mt-1.5 px-1 text-[10.5px] text-zinc-400">Enter to send · Shift+Enter for a new line</div>
      </form>
    </div>
  );
}

function shortModel(id: string | null) {
  if (!id) return "";
  return id.split("/").pop() ?? id;
}

function Typing() {
  return (
    <div className="flex animate-enter items-center gap-1 pl-1" aria-label="Agent is thinking">
      {[0, 150, 300].map((d) => (
        <span key={d} className="h-1.5 w-1.5 animate-bounce rounded-full bg-zinc-400" style={{ animationDelay: `${d}ms` }} />
      ))}
    </div>
  );
}

type Approve = (approvalId: string, approved: boolean) => void;

function Message({ message, onApprove }: { message: UIMessage; onApprove: Approve }) {
  if (message.role === "user") {
    const text = message.parts.map((p) => (p.type === "text" ? p.text : "")).join("");
    return (
      <div className="flex animate-enter justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-zinc-900 px-3.5 py-2 text-[13.5px] leading-relaxed whitespace-pre-wrap text-zinc-50 dark:bg-zinc-800">
          {text}
        </div>
      </div>
    );
  }
  return (
    <div className="animate-enter space-y-2">
      {message.parts.map((part, i) => {
        if (part.type === "text") return part.text.trim() ? <Markdown key={i} text={part.text} /> : null;
        if (part.type === "reasoning") {
          return part.text.trim() ? (
            <details key={i} className="group text-[12px] text-zinc-500">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 select-none hover:text-zinc-700 dark:hover:text-zinc-300">
                <IconChevron size={12} className="transition-transform group-open:rotate-90" /> Reasoning
              </summary>
              <div className="mt-1.5 border-l-2 border-zinc-200 pl-3 leading-relaxed whitespace-pre-wrap dark:border-zinc-800">{part.text}</div>
            </details>
          ) : null;
        }
        if (isToolUIPart(part)) return <ToolCall key={i} part={part} onApprove={onApprove} />;
        return null;
      })}
    </div>
  );
}

function ToolCall({ part, onApprove }: { part: Parameters<typeof getToolName>[0]; onApprove: Approve }) {
  const state = getToolPartState(part);
  const approval = getToolApproval(part);
  const input = getToolInput(part);
  const output = state === "error" ? (part as { errorText?: string }).errorText : getToolOutput(part);
  // Our tools report failures as { error } results rather than throwing.
  const failed = state === "error" || (state === "complete" && !!output && typeof output === "object" && "error" in output);
  const waiting = state === "waiting-approval";
  const running = state === "loading" || state === "streaming" || state === "approved";

  const badge = failed
    ? { text: "Failed", cls: "text-red-600 dark:text-red-400", icon: <IconX size={12} /> }
    : state === "denied"
      ? { text: "Denied", cls: "text-zinc-500", icon: <IconX size={12} /> }
      : waiting
        ? { text: "Needs approval", cls: "text-amber-600 dark:text-amber-400", icon: <IconShield size={12} /> }
        : running
          ? { text: "Running", cls: "text-zinc-500", icon: <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-zinc-400 border-t-transparent" /> }
          : { text: "Done", cls: "text-emerald-600 dark:text-emerald-400", icon: <IconCheck size={12} /> };

  return (
    <div className={`overflow-hidden rounded-lg border text-[12px] ${
      waiting ? "border-amber-500/40 bg-amber-500/[0.04]" : "border-zinc-200/80 bg-panel dark:border-zinc-800/80"
    }`}>
      <details open={waiting} className="group">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 select-none">
          <IconChevron size={12} className="shrink-0 text-zinc-400 transition-transform group-open:rotate-90" />
          <IconFn size={13} className="shrink-0 text-zinc-400" />
          <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium">{getToolName(part)}</code>
          <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${badge.cls}`}>{badge.icon}{badge.text}</span>
        </summary>
        <div className="space-y-2 border-t border-zinc-200/80 px-2.5 py-2 dark:border-zinc-800/70">
          {input !== undefined && <JsonBlock label="Arguments" value={input} />}
          {output !== undefined && <JsonBlock label={failed ? "Error" : "Result"} value={output} />}
        </div>
      </details>
      {waiting && approval && (
        <div className="flex items-center gap-2 border-t border-amber-500/25 px-2.5 py-2">
          <IconShield size={14} className="text-amber-600 dark:text-amber-400" />
          <span className="flex-1 text-[12px] font-medium text-amber-900 dark:text-amber-200">Allow this call?</span>
          <button className="btn-secondary h-7 px-2.5 text-[12px]" onClick={() => onApprove(approval.id, false)}>Deny</button>
          <button className="btn-primary h-7 px-2.5 text-[12px]" onClick={() => onApprove(approval.id, true)}>Approve</button>
        </div>
      )}
    </div>
  );
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="eyebrow mb-1 text-[10px]">{label}</div>
      <pre className="max-h-64 overflow-auto rounded-md border border-zinc-200/70 bg-zinc-50 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
        {text.length > 8000 ? `${text.slice(0, 8000)}\n… [truncated]` : text}
      </pre>
    </div>
  );
}
