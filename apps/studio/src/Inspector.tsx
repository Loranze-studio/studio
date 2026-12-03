// The selected object's settings, changed by hand. Each change goes to Blender through the bridge (undoable).
import { useEffect, useState } from "react";
import { ROLE_NAMES } from "./structure.ts";
import type { ManifestObject } from "@loranze/core/types";

const DEG = 180 / Math.PI;
const toHex = (c: number[]) => "#" + c.slice(0, 3).map((v) => Math.round(Math.min(1, Math.max(0, v)) ** (1 / 2.2) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => [1, 3, 5].map((k) => (parseInt(h.slice(k, k + 2), 16) / 255) ** 2.2);   // Blender colours are linear

function Vec({ label, value, scale = 1, step = 0.1, onApply }: { label: string; value: number[]; scale?: number; step?: number; onApply: (v: number[]) => void }) {
  const [v, setV] = useState<(number | string)[]>(value.map((x) => +(x * scale).toFixed(3)));
  useEffect(() => setV(value.map((x) => +(x * scale).toFixed(3))), [value.join(","), scale]);
  const apply = () => onApply(v.map((x) => Number(x) / scale));
  return (
    <div className="field">
      <label>{label}</label>
      <div className="vec">
        {["X", "Y", "Z"].map((axis, i) => (
          <input key={axis} type="number" step={step} value={v[i]} aria-label={`${label} ${axis}`}
            onChange={(e) => setV(v.map((x, j) => (j === i ? e.target.value : x)))}
            onBlur={apply} onKeyDown={(e) => e.key === "Enter" && apply()} />
        ))}
      </div>
    </div>
  );
}

/** A colour that is sent once, when the picker closes (not on every step of the drag). */
function Colour({ label, value, onApply }: { label: string; value: string; onApply: (hex: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <div className="field">
      <label>{label}</label>
      <input type="color" value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onApply(v)} />
    </div>
  );
}

export function Inspector({ entry, onSet, busy, onSelect, parentName }: {
  entry: ManifestObject | null | undefined; onSet: (props: object) => void; busy?: boolean;
  onSelect: (id: string) => void; parentName?: string;
}) {
  if (!entry) return <div className="inspector"><p className="muted">Click something in Blender (or in the list below) to change it here.</p></div>;
  const mat = entry.materials?.[0];
  return (
    <div className="inspector">
      <div className="ins-head">
        <h2>{entry.name}</h2>
        <select className="role" value={entry.role} disabled={busy} onChange={(e) => onSet({ role: e.target.value })}
          title={entry.role_source === "set" ? "What this is in the shot (set on purpose)" : "What this is in the shot (Loranze's guess: change it if it's wrong)"}>
          {Object.entries(ROLE_NAMES).map(([r, label]) => <option key={r} value={r}>{label}</option>)}
        </select>
      </div>
      {!!entry.collections?.length && <p className="muted small">In {entry.collections.map((c) => (c === "Scene Collection" ? "the scene" : `“${c}”`)).join(", ")}{entry.role_source !== "set" ? " · role guessed" : ""}</p>}
      <p className="muted small">ID <code>{entry.id}</code></p>
      {entry.parent && (
        <button className="btn ghost small-btn" onClick={() => onSelect(entry.parent!)}>↑ Select the whole {parentName ?? entry.parent}</button>
      )}
      <fieldset disabled={busy}>
        <Vec label="Position" value={entry.location} onApply={(location) => onSet({ location })} />
        <Vec label="Rotation (°)" value={entry.rotation} scale={DEG} step={5} onApply={(rotation) => onSet({ rotation })} />
        <Vec label="Size" value={entry.scale} step={0.05} onApply={(scale) => onSet({ scale })} />
        {entry.type === "MESH" && (
          <Colour label={`Colour${mat && !mat.color ? " (tints the texture)" : ""}`} value={mat?.color ? toHex(mat.color) : "#ffffff"} onApply={(h) => onSet({ color: fromHex(h) })} />
        )}
        {entry.camera && (
          <div className="field">
            <label>Lens (mm)</label>
            <input type="number" defaultValue={entry.camera.lens} key={entry.camera.lens} onBlur={(e) => onSet({ lens: Number(e.target.value) })} />
          </div>
        )}
        {entry.light && (
          <>
            <div className="field">
              <label>Strength</label>
              <input type="number" step="0.1" defaultValue={entry.light.energy} key={entry.light.energy} onBlur={(e) => onSet({ energy: Number(e.target.value) })} />
            </div>
            <Colour label="Light colour" value={toHex(entry.light.color)} onApply={(h) => onSet({ light_color: fromHex(h) })} />
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={!entry.hidden} onChange={(e) => onSet({ hidden: !e.target.checked })} /> Visible
        </label>
      </fieldset>
      {entry.animation && <p className="muted small">Animated: frames {entry.animation.from}–{entry.animation.to} ({Object.keys(entry.animation.groups).join(", ")})</p>}
    </div>
  );
}
