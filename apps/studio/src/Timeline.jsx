// The timeline: Blender's animation for this shot, the Loranze way. A ruler in seconds (frame ticks when zoomed in),
// a playhead across every row, one row per animated object with its keyframes as diamonds, and the selected object
// opened into Position / Rotation / Size rows. Click or drag the ruler to scrub; drag a diamond to retime it; pick a
// diamond and press Delete to remove it; ◆ Key (Blender: I) keys the selection where the playhead is.
// Ctrl/⌘ + scroll zooms around the pointer, Shift + scroll pans.
import { useEffect, useMemo, useRef, useState } from "react";

const LABEL_W = 200;
const GROUPS = [["position", "Position"], ["rotation", "Rotation"], ["size", "Size"]];

export function Timeline({ m, frame, onSeek, playing, onPlay, selected, onSelect, names, onEdit, busy, parentOf }) {
  const start = m.scene.frame_start, end = m.scene.frame_end, fps = m.scene.fps || 24;
  const total = Math.max(1, end - start);
  const lane = useRef(null);
  const [view, setView] = useState(null);                    // { from, span } in frames, or null = the whole shot
  const span = Math.min(total, view?.span ?? total), v0 = Math.max(start, Math.min(end - span, view?.from ?? start));
  const x = (f) => `${((f - v0) / span) * 100}%`;
  const [pick, setPick] = useState(null);                    // a picked diamond: { id, frame, what }
  const [ghost, setGhost] = useState(null);                  // a diamond being dragged: { id, frame, what, to }
  const [len, setLen] = useState(end);
  useEffect(() => setLen(end), [end]);

  // rows: animated objects, and the selected one (even if it has no keys yet)
  const rows = useMemo(() => {
    const objs = m.objects.filter((o) => o.animation || o.id === selected);
    return objs.sort((a, b) => (a.id === selected ? -1 : b.id === selected ? 1 : a.name.localeCompare(b.name)));
  }, [m, selected]);

  const frameAt = (clientX) => {
    const r = lane.current?.getBoundingClientRect();
    if (!r) return frame;
    return Math.round(Math.max(start, Math.min(end, v0 + ((clientX - r.left) / r.width) * span)));
  };

  // scrubbing: live while dragging (throttled by the caller), final on release
  const scrub = (e) => {
    e.preventDefault();
    onSeek(frameAt(e.clientX), false);
    const move = (ev) => onSeek(frameAt(ev.clientX), false);
    const up = (ev) => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); onSeek(frameAt(ev.clientX), true); };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  // dragging a diamond retimes it (on release, if it moved)
  const dragKey = (e, id, f, what) => {
    e.stopPropagation();
    e.preventDefault();
    setPick({ id, frame: f, what });
    onSelect(id);
    const x0 = e.clientX, w = lane.current.getBoundingClientRect().width;
    let to = f;
    const move = (ev) => { to = Math.round(Math.max(start, Math.min(end, f + ((ev.clientX - x0) / w) * span))); setGhost({ id, frame: f, what, to }); };
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up);
      setGhost(null);
      if (to !== f) { onEdit("key_move", { id, frame: f, to, ...(what ? { what: [what] } : {}) }); setPick({ id, frame: to, what }); }
      else onSeek(f, true);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  // keys: Delete removes the picked diamond; I keys the selection; ← → step a frame; Home / End
  useEffect(() => {
    const key = (e) => {
      if (e.target.closest?.("input, textarea, select")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && pick) {
        e.preventDefault(); e.stopImmediatePropagation();
        onEdit("key_delete", { id: pick.id, frame: pick.frame, ...(pick.what ? { what: [pick.what] } : {}) });
        setPick(null);
      } else if (e.key.toLowerCase() === "i" && selected && !e.metaKey && !e.ctrlKey) {
        onEdit("key_insert", { id: selected, frame });
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        onSeek(Math.max(start, Math.min(end, frame + (e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 10 : 1))), true);
      } else if (e.key === "Home") onSeek(start, true);
      else if (e.key === "End") onSeek(end, true);
      else if (e.key === "Escape") setPick(null);
    };
    addEventListener("keydown", key, true);   // first, so Delete removes a key, not the object
    return () => removeEventListener("keydown", key, true);
  }, [pick, selected, frame, start, end, onEdit, onSeek]);

  // Ctrl/⌘ + scroll zooms around the pointer; Shift + scroll pans
  const box = useRef(null);
  const wheel = useRef(() => {});
  wheel.current = (e) => {
    const r = lane.current?.getBoundingClientRect();
    if (!r) return;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const at = v0 + ((e.clientX - r.left) / r.width) * span;
      const next = Math.max(12, Math.min(total, span * (e.deltaY < 0 ? 0.8 : 1.25)));
      setView(next >= total ? null : { span: next, from: Math.max(start, Math.min(end - next, at - (at - v0) * (next / span))) });
    } else if (view && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      e.preventDefault();
      const d = ((e.shiftKey ? e.deltaY : e.deltaX) / r.width) * span;
      setView({ span, from: Math.max(start, Math.min(end - span, v0 + d)) });
    }
  };
  useEffect(() => {
    const el = box.current;
    const fn = (e) => wheel.current(e);
    el.addEventListener("wheel", fn, { passive: false });
    return () => el.removeEventListener("wheel", fn);
  }, []);
  // the window follows the playhead while playing
  useEffect(() => { if (view && (frame < v0 || frame > v0 + span)) setView({ span, from: Math.max(start, Math.min(end - span, frame - span * 0.1)) }); }, [frame]);

  // ruler ticks: whole seconds labelled; frames when there is room
  const ticks = useMemo(() => {
    const out = [];
    const pxPerFrame = (lane.current?.clientWidth ?? 800) / span;
    const every = pxPerFrame > 9 ? 1 : pxPerFrame > 3 ? 6 : fps / 2;
    // count from the shot's first frame, so whole seconds land on ticks
    for (let f = start + Math.ceil((v0 - start) / every) * every; f <= v0 + span; f += every) {
      const sec = (f - start) / fps;
      out.push({ f, major: Number.isInteger(sec) || f === start, label: Number.isInteger(sec) ? `${sec}s` : null });
    }
    return out;
  }, [v0, span, fps, start]);

  const keysOf = (o, what) => (what ? o.animation?.groups?.[what] : o.animation?.frames) ?? [];
  const prevKey = () => { const all = rows.flatMap((o) => keysOf(o)).filter((f) => f < frame); if (all.length) onSeek(Math.max(...all), true); };
  const nextKey = () => { const all = rows.flatMap((o) => keysOf(o)).filter((f) => f > frame); if (all.length) onSeek(Math.min(...all), true); };
  const time = (f) => `${((f - start) / fps).toFixed(2)} s`;

  const Diamonds = ({ o, what }) => keysOf(o, what).map((f) => {
    const on = pick && pick.id === o.id && pick.frame === f && (pick.what ?? null) === (what ?? null);
    const dragging = ghost && ghost.id === o.id && ghost.frame === f && (ghost.what ?? null) === (what ?? null);
    return (
      <button key={f} className={`key ${on ? "on" : ""} ${what ? "sub" : ""}`} style={{ left: x(dragging ? ghost.to : f) }}
        title={`${names[o.id] ?? o.id}${what ? ` · ${what}` : ""} · frame ${f} (${time(f)}) — drag to move, Delete to remove`}
        onPointerDown={(e) => dragKey(e, o.id, f, what)} />
    );
  });

  return (
    <div className="timeline-panel" ref={box}>
      <div className="tl-head">
        <div className="transport" role="group" aria-label="Playback">
          <button onClick={() => onSeek(start, true)} title="To the start (Home)">⏮</button>
          <button onClick={prevKey} title="Previous key">◆◀</button>
          <button className="play" onClick={onPlay} title="Play / pause (Space)">{playing ? "❚❚" : "▶"}</button>
          <button onClick={nextKey} title="Next key">▶◆</button>
          <button onClick={() => onSeek(end, true)} title="To the end (End)">⏭</button>
        </div>
        <span className="tl-time"><strong>{time(frame)}</strong> · frame {frame}</span>
        <button className="btn ghost small-btn" disabled={!selected || busy} onClick={() => onEdit("key_insert", { id: selected, frame })}
          title="Key the selection's position, rotation and size here (I)">◆ Key</button>
        <span className="grow" />
        <label className="tl-len" title="The shot's length">
          Length
          <input type="number" min={start + 1} value={len} onChange={(e) => setLen(e.target.value)}
            onBlur={() => Number(len) !== end && onEdit("set_range", { end: Number(len) })}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
          frames · {((end - start + 1) / fps).toFixed(1)} s · {fps} fps
        </label>
        <button className="btn ghost small-btn" onClick={() => setView(null)} disabled={!view} title="See the whole shot">Fit</button>
      </div>

      <div className="tl-body">
      <div className="tl-grid" style={{ gridTemplateColumns: `${LABEL_W}px 1fr` }}>
        <div className="tl-label tl-ruler-label muted small">{rows.length ? "Animated" : "Nothing is animated yet"}</div>
        <div className="tl-lane tl-ruler" ref={lane} onPointerDown={scrub}>
          {ticks.map((t) => (
            <span key={t.f} className={`tick ${t.major ? "major" : ""}`} style={{ left: x(t.f) }}>
              {t.label && <span className="tick-label">{t.label}</span>}
            </span>
          ))}
        </div>

        {rows.map((o) => (
          <Row key={o.id} o={o} selected={selected} onSelect={onSelect} names={names} parentOf={parentOf} x={x} Diamonds={Diamonds} scrub={scrub} />
        ))}

      </div>
        {/* the playhead, over the lanes (outside the grid, so it never pushes the rows around) */}
        <div className="tl-playhead-wrap" style={{ left: LABEL_W }}>
          <div className="tl-playhead" style={{ left: x(frame) }} />
        </div>
      </div>
      {!rows.length && <p className="tl-empty muted small">Select something and press <kbd>◆ Key</kbd> (or <kbd>I</kbd>) to start animating it. Move the playhead, change it, key again.</p>}
    </div>
  );
}

function Row({ o, selected, onSelect, names, parentOf, x, Diamonds, scrub }) {
  const open = o.id === selected;
  const span = o.animation ? [o.animation.from, o.animation.to] : null;
  return (
    <>
      <button className={`tl-label ${open ? "on" : ""}`} onClick={() => onSelect(o.id)} title={parentOf?.(o.id) ? `Part of ${parentOf(o.id)}` : o.name}>
        <span className="caret">{open ? "▾" : "▸"}</span>{names[o.id] ?? o.name}
      </button>
      <div className={`tl-lane ${open ? "on" : ""}`} onPointerDown={scrub}>
        {span && <span className="tl-span" style={{ left: x(span[0]), width: `calc(${x(span[1])} - ${x(span[0])})` }} />}
        <Diamonds o={o} />
      </div>
      {open && GROUPS.map(([what, label]) => (
        <SubRow key={what} o={o} what={what} label={label} x={x} Diamonds={Diamonds} scrub={scrub} />
      ))}
    </>
  );
}

function SubRow({ o, what, label, Diamonds, scrub }) {
  return (
    <>
      <div className="tl-label sub muted small">{label}</div>
      <div className="tl-lane sub" onPointerDown={scrub}><Diamonds o={o} what={what} /></div>
    </>
  );
}
