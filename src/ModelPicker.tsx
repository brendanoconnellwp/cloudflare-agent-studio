import type { ModelInfo } from "@agent-studio/schema";
import { useId, useState } from "react";

const CUSTOM = "__custom__";
const NONE = "__none__";

interface Props {
  label: string;
  value: string | null;
  models: ModelInfo[];
  onChange: (id: string | null) => void;
  /** Adds a "None" option (for the fallback picker). */
  allowNone?: boolean;
}

/** Model dropdown grouped by family, with a free-text escape hatch for any routable id. */
export function ModelPicker({ label, value, models, onChange, allowNone }: Props) {
  const id = useId();
  const known = value !== null && models.some((m) => m.id === value);
  const [custom, setCustom] = useState(value !== null && !known && models.length > 0);
  const showCustom = custom || (value !== null && !known && models.length > 0);

  const groups = new Map<string, ModelInfo[]>();
  for (const m of models) {
    const key = m.provider === "workers-ai" ? `${m.family} · Workers AI` : `${m.family} · AI Gateway catalog`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }

  const selected = models.find((m) => m.id === value);
  const selectValue = showCustom ? CUSTOM : value === null ? NONE : value;

  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      <select
        id={id}
        className="field"
        value={selectValue}
        onChange={(e) => {
          const v = e.target.value;
          if (v === CUSTOM) {
            setCustom(true);
          } else {
            setCustom(false);
            onChange(v === NONE ? null : v);
          }
        }}
      >
        {allowNone && <option value={NONE}>None</option>}
        {[...groups].map(([group, items]) => (
          <optgroup key={group} label={group}>
            {items.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </optgroup>
        ))}
        <option value={CUSTOM}>Custom model id…</option>
      </select>

      {showCustom && (
        <input
          className="field mt-2 font-mono"
          placeholder="@cf/author/model, author/model or dynamic/route"
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value.trim() || null)}
        />
      )}

      {selected && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
          <code className="truncate rounded bg-zinc-100 px-1.5 py-px font-mono text-[10.5px] dark:bg-zinc-900">{selected.id}</code>
          {selected.contextWindow ? <span className="tabular-nums">{Math.round(selected.contextWindow / 1000)}k context</span> : null}
          {selected.inputPerM !== undefined ? <span className="tabular-nums">· ${selected.inputPerM} / ${selected.outputPerM} per M</span> : null}
        </div>
      )}
    </div>
  );
}
