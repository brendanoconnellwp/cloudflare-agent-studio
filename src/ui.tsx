import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconCheck, IconSearch, IconX } from "./icons";

// ---- Resizable columns ----

/** The flexible middle column never gets narrower than this from a drag. */
const MIN_NEIGHBOUR = 380;
const clampTo = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** A column width the user can drag, remembered per browser. */
export function useColumnWidth(key: string, initial: number, min: number, max: number) {
  const storageKey = `agent-studio:width:${key}`;
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      return saved ? clampTo(saved, min, max) : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (w: number, persist = true) => {
      const next = clampTo(Math.round(w), min, max);
      setWidth(next);
      if (persist) {
        try {
          localStorage.setItem(storageKey, String(next));
        } catch {
          // Storage unavailable: the width just won't survive a reload.
        }
      }
    },
    [storageKey, min, max],
  );
  return { width, setWidth: set, min, max, initial };
}

/**
 * Drag handle on a column's edge. `edge="right"` for a column on the left (drag right to widen),
 * `edge="left"` for a column on the right. Double-click resets; arrow keys nudge.
 */
export function ResizeHandle({ edge, label, col }: { edge: "left" | "right"; label: string; col: ReturnType<typeof useColumnWidth> }) {
  const drag = useRef<{ x: number; w: number; cap: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dir = edge === "right" ? 1 : -1;
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={col.width}
      aria-valuemin={col.min}
      aria-valuemax={col.max}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      className={`group absolute top-0 bottom-0 z-20 w-2 cursor-col-resize touch-none outline-none ${edge === "right" ? "-right-1" : "-left-1"}`}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        // Only take space from the neighbouring column while it stays usable.
        const column = e.currentTarget.parentElement;
        const neighbour = (edge === "right" ? column?.nextElementSibling : column?.previousElementSibling) as HTMLElement | null;
        const spare = neighbour ? neighbour.getBoundingClientRect().width - MIN_NEIGHBOUR : Infinity;
        drag.current = { x: e.clientX, w: col.width, cap: col.width + Math.max(0, spare) };
        setDragging(true);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) col.setWidth(Math.min(d.cap, d.w + dir * (e.clientX - d.x)), false);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d) return;
        col.setWidth(Math.min(d.cap, d.w + dir * (e.clientX - d.x)));
        drag.current = null;
        setDragging(false);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }}
      onDoubleClick={() => col.setWidth(col.initial)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 16;
        if (e.key === "ArrowLeft") col.setWidth(col.width - dir * step);
        else if (e.key === "ArrowRight") col.setWidth(col.width + dir * step);
        else return;
        e.preventDefault();
      }}
    >
      <span
        className={`absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 transition-colors ${
          dragging ? "bg-orange-500" : "bg-transparent group-hover:bg-orange-500/50 group-focus-visible:bg-orange-500"
        }`}
      />
    </div>
  );
}

// ---- Tiny path router. App routes avoid /agents/* (the runtime's chat path). ----

export function usePath(): [string, (to: string) => void] {
  const [path, setPath] = useState(() => window.location.pathname + window.location.search);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname + window.location.search);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const navigate = useCallback((to: string) => {
    if (to !== window.location.pathname + window.location.search) window.history.pushState(null, "", to);
    setPath(to);
  }, []);
  return [path, navigate];
}

/** In-app link: client-side navigation, real href for open-in-new-tab. */
export function Link({ to, className, children }: { to: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        window.history.pushState(null, "", to);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }}
    >
      {children}
    </a>
  );
}

// ---- Theme ----

export function useTheme(): ["dark" | "light", () => void] {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return localStorage.getItem("agent-studio:theme") === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      localStorage.setItem("agent-studio:theme", theme);
    } catch {
      // ignore
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "dark" ? "light" : "dark"))];
}

// ---- Components ----

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; badge?: ReactNode }[]; value: T; onChange: (t: T) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setFade({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [value]);
  const mask =
    fade.left || fade.right
      ? `linear-gradient(to right, ${fade.left ? "transparent, black 28px" : "black"}, ${fade.right ? "black calc(100% - 28px), transparent" : "black"})`
      : undefined;
  return (
    <div
      ref={ref}
      onScroll={measure}
      style={{ maskImage: mask, WebkitMaskImage: mask }}
      className="no-scrollbar flex gap-4 overflow-x-auto border-b border-zinc-200 dark:border-zinc-800/80"
      role="tablist"
    >
      {tabs.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            role="tab"
            aria-selected={active}
            onClick={() => onChange(t.id)}
            className={`relative flex shrink-0 items-center gap-1.5 py-2.5 text-[13px] whitespace-nowrap transition-colors ${
              active ? "font-medium text-zinc-900 dark:text-zinc-50" : "text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300"
            }`}
          >
            {t.label}
            {t.badge !== undefined && (
              <span className={`rounded-full px-1.5 font-mono text-[10px] leading-4 tabular-nums ${
                active ? "bg-orange-500/15 text-orange-700 dark:text-orange-300" : "bg-zinc-200/80 text-zinc-500 dark:bg-zinc-800"
              }`}>
                {t.badge}
              </span>
            )}
            <span className={`absolute inset-x-0 bottom-0 h-[2px] rounded-full transition-colors ${active ? "bg-orange-500" : "bg-transparent"}`} />
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
        checked ? "border-orange-600 bg-orange-600" : "border-zinc-300 bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800"
      }`}
    >
      <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-200 ${checked ? "translate-x-[15px]" : "translate-x-[1px]"}`} />
    </button>
  );
}

const PILL = {
  green: { box: "bg-emerald-500/10 text-emerald-700 ring-emerald-600/15 dark:text-emerald-300 dark:ring-emerald-400/20", dot: "bg-emerald-500" },
  amber: { box: "bg-amber-500/10 text-amber-800 ring-amber-600/20 dark:text-amber-300 dark:ring-amber-400/20", dot: "bg-amber-500" },
  red: { box: "bg-red-500/10 text-red-700 ring-red-600/15 dark:text-red-300 dark:ring-red-400/20", dot: "bg-red-500" },
  zinc: { box: "bg-zinc-500/10 text-zinc-600 ring-zinc-500/15 dark:text-zinc-400 dark:ring-zinc-400/15", dot: "bg-zinc-400" },
};

export function StatusPill({ tone, children, dot = true, pulse }: { tone: keyof typeof PILL; children: ReactNode; dot?: boolean; pulse?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-px text-[11px] font-medium whitespace-nowrap ring-1 ring-inset ${PILL[tone].box}`}>
      {dot && <span className={`h-1.5 w-1.5 rounded-full ${PILL[tone].dot} ${pulse ? "animate-pulse" : ""}`} />}
      {children}
    </span>
  );
}

export function Banner({ kind, children, onClose }: { kind: "ok" | "error" | "warn"; children: ReactNode; onClose?: () => void }) {
  const tones = {
    ok: "border-emerald-600/20 bg-emerald-500/[0.07] text-emerald-900 dark:text-emerald-200",
    error: "border-red-600/20 bg-red-500/[0.07] text-red-900 dark:text-red-200",
    warn: "border-amber-600/25 bg-amber-500/[0.08] text-amber-900 dark:text-amber-200",
  };
  const icon = kind === "ok" ? <IconCheck size={14} /> : <span className="text-[13px] leading-none font-bold">!</span>;
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`flex animate-enter items-start gap-2.5 rounded-lg border px-3 py-2 text-[13px] ${tones[kind]}`}>
      <span className="mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-current/10">{icon}</span>
      <div className="min-w-0 flex-1 leading-relaxed break-words">{children}</div>
      {onClose && (
        <button className="mt-0.5 rounded p-0.5 opacity-50 hover:opacity-100" onClick={onClose} aria-label="Dismiss">
          <IconX size={14} />
        </button>
      )}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, eyebrow }: { title: string; subtitle?: ReactNode; actions?: ReactNode; eyebrow?: string }) {
  return (
    <header className="border-b border-zinc-200/80 bg-chrome px-8 pt-8 pb-6 dark:border-zinc-800/60">
      <div className="mx-auto flex max-w-[48rem] flex-wrap items-end gap-4">
      <div className="min-w-0 flex-1">
        {eyebrow && <div className="eyebrow mb-1.5">{eyebrow}</div>}
        <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-zinc-900 dark:text-zinc-50">{title}</h1>
        {subtitle && <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-zinc-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** Left-hand list column shared by Agents and Tools. */
export function ListPane({ title, count, action, search, children }: {
  title: string;
  count?: number;
  action?: ReactNode;
  search?: { value: string; onChange: (v: string) => void; placeholder: string };
  children: ReactNode;
}) {
  const col = useColumnWidth("list", 300, 240, 420);
  useEffect(() => {
    // Lets sibling columns (the playground) size themselves around this one.
    document.documentElement.style.setProperty("--list-w", `${col.width}px`);
    return () => {
      document.documentElement.style.removeProperty("--list-w");
    };
  }, [col.width]);
  return (
    <section className="relative flex shrink-0 flex-col border-r border-zinc-200/80 bg-chrome dark:border-zinc-800/60" style={{ width: col.width }}>
      <ResizeHandle edge="right" label={`Resize the ${title.toLowerCase()} list`} col={col} />
      <div className="flex h-14 items-center gap-2 px-4">
        <h1 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h1>
        {count !== undefined && <span className="font-mono text-[11px] text-zinc-400 tabular-nums">{count}</span>}
        <div className="ml-auto">{action}</div>
      </div>
      {search && (
        <div className="px-3 pb-2">
          <div className="relative">
            <IconSearch size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-zinc-400" />
            <input className="field h-8 py-1 pl-8" placeholder={search.placeholder} value={search.value} onChange={(e) => search.onChange(e.target.value)} aria-label={search.placeholder} />
          </div>
        </div>
      )}
      <div className="flex-1 overflow-y-auto px-2 pt-1 pb-4">{children}</div>
    </section>
  );
}

export function ListItem({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "true" : undefined}
      className={`group relative mb-px flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
        active ? "bg-panel shadow-card ring-1 ring-zinc-200/80 dark:ring-zinc-800" : "hover:bg-zinc-200/50 dark:hover:bg-zinc-900/70"
      }`}
    >
      {active && <span className="absolute top-2 bottom-2 left-0 w-[2px] rounded-full bg-orange-500" />}
      {children}
    </button>
  );
}

export function EmptyState({ icon, title, children, actions }: { icon: ReactNode; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex animate-enter flex-col items-center px-6 py-12 text-center">
      <div className="relative mb-4">
        <div className="absolute inset-0 -m-3 rounded-2xl bg-orange-500/10 blur-xl" />
        <div className="relative flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-200 bg-white text-orange-600 shadow-card dark:border-zinc-800 dark:bg-zinc-900 dark:text-orange-400">
          {icon}
        </div>
      </div>
      <h2 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h2>
      {children && <div className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-zinc-500">{children}</div>}
      {actions && <div className="mt-5 flex gap-2">{actions}</div>}
    </div>
  );
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2 px-2 py-1" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-11 animate-pulse rounded-lg bg-zinc-200/50 dark:bg-zinc-900" style={{ animationDelay: `${i * 120}ms` }} />
      ))}
    </div>
  );
}

const PALETTE = ["#d9622b", "#2f8f6b", "#3d6fd6", "#b5477a", "#7a5ccf", "#1f8a8a", "#b8860b", "#5c7c3a"];
export function Avatar({ id, name, size = 36 }: { id: string; name: string; size?: number }) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const c = PALETTE[h % PALETTE.length];
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-[10px] font-semibold text-white ring-1 ring-black/10 ring-inset"
      style={{ width: size, height: size, fontSize: size * 0.36, background: `linear-gradient(140deg, ${c}, color-mix(in oklab, ${c}, black 28%))` }}
    >
      {initials}
    </span>
  );
}

/** Settings row: what it is on the left, the controls on the right. */
export function SettingsSection({ title, description, action, bare, children }: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Children bring their own boxes (card grids, lists) instead of sitting in one panel. */
  bare?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="pb-9 last:pb-2">
      <div className="mb-3 flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="section-title">{title}</h2>
          {description && <p className="hint mt-0.5 max-w-2xl">{description}</p>}
        </div>
        {action}
      </div>
      <div className={`@container min-w-0 ${bare ? "" : "panel p-5"}`}>{children}</div>
    </section>
  );
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
