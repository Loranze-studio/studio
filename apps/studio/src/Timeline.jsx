// The timeline: Blender's animation for this shot, the Loranze way. A ruler in seconds (frame ticks when zoomed in),
// a playhead across every row, and rows that follow how the shot is built: one row per character (all its parts'
// keys; open it to see each animated part), one per family of copies (Steam_Puff ×9), one per other animated
// object. The selected object opens into a row per kind of key it has (Position, Rotation, Size, and Pose with a row
// per bone, Face shapes, Shown / hidden, Colour, Settings, Material). Click or drag the ruler to scrub; drag a
// diamond to retime it; pick a diamond and press Delete to remove it; ◆ Key (Blender: I) keys the selection where the
// playhead is. Ctrl/⌘ + scroll zooms around the pointer, Shift + scroll pans.
//
// Speed: the rows (hundreds of diamonds) only draw again when the shot, the selection, the zoom or a picked diamond
// changes, never because the frame moved. The playhead and the time move on their own: while Blender plays they
// glide at the shot's speed (Loranze hears Blender's frame a few times a second and corrects them).
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fold, shape } from "./structure.js";

const LABEL_W = 150;
// every kind of key, in order; the first three always show for the selection (they are what ◆ Key adds)
const KINDS = [["position", "Position"], ["rotation", "Rotation"], ["size", "Size"], ["pose", "Pose (bones)"], ["shape", "Face shapes"],
  ["visibility", "Shown / hidden"], ["colour", "Colour"], ["settings", "Settings"], ["material", "Material"], ["other", "Other"]];
const ALWAYS = new Set(["position", "rotation", "size"]);
const union = (objs) => [...new Set(objs.flatMap((o) => o.animation?.frames ?? []))].sort((a, b) => a - b);
const keysOf = (o, what, bone) => (bone ? o.animation?.bones?.[bone] : what ? o.animation?.groups?.[what] : o.animation?.frames) ?? [];
const same = (a, id, what, bone) => a && a.id === id && (a.what ?? null) === (what ?? null) && (a.bone ?? null) === (bone ?? null);

export function Timeline({ m, frame, onSeek, playing, onPlay, selected, onSelect, names, onEdit, busy, parentOf }) {
  const start = m.scene.frame_start, end = m.scene.frame_end, fps = m.scene.fps || 24;
  const total = Math.max(1, end - start);
  const lane = useRef(null);
  const [view, setView] = useState(null);                    // { from, span } in frames, or null = the whole shot
  const span = Math.min(total, view?.span ?? total), v0 = Math.max(start, Math.min(end - span, view?.from ?? start));
  const x = useCallback((f) => `${((f - v0) / span) * 100}%`, [v0, span]);
  const [pick, setPick] = useState(null);                    // a picked diamond: { id, frame, what, bone }
  const [ghost, setGhost] = useState(null);                  // a diamond being dragged: { id, frame, what, bone, to }
  const [opened, setOpened] = useState(() => new Set());     // characters and families opened by hand
  const [len, setLen] = useState(end);
  useEffect(() => setLen(end), [end]);
  const time = (f) => `${((f - start) / fps).toFixed(2)} s`;

  // the rows: characters (their animated parts inside), families of copies, other animated objects, and the
  // selected object even if it has no keys yet
  const { units, animated } = useMemo(() => {
    const { characterOf } = shape(m.objects);
    const animated = m.objects.filter((o) => o.animation);
    const chars = new Map(), loose = [];
    for (const o of animated.concat(m.objects.filter((o) => o.id === selected && !o.animation))) {
      const c = characterOf(o);
      if (c) { if (!chars.has(c.id)) chars.set(c.id, { key: c.id, label: c.name, character: c, members: [], frames: [] }); chars.get(c.id).members.push(o); }
      else loose.push(o);
    }
    const units = [...chars.values()];
    for (const u of units) u.frames = union(u.members);
    for (const item of fold(loose.sort((a, b) => a.name.localeCompare(b.name)))) {
      units.push(item.o ? { key: item.o.id, o: item.o } : { key: `family:${item.family}`, label: `${item.family} ×${item.members.length}`, members: item.members, frames: union(item.members) });
    }
    const has = (u) => u.o?.id === selected || u.members?.some((o) => o.id === selected);
    units.sort((a, b) => (has(a) ? -1 : has(b) ? 1 : 0));   // the selection's row first
    return { units, animated };
  }, [m, selected]);

  // what the rows do, behind one steady handle (so the rows never draw again just because a handler is new)
  const now = useRef({});
  now.current = { onSeek, onSelect, onEdit, parentOf, start, end, span, v0, frame };
  const frameAt = (clientX) => {
    const r = lane.current?.getBoundingClientRect(), n = now.current;
    if (!r) return n.frame;
    return Math.round(Math.max(n.start, Math.min(n.end, n.v0 + ((clientX - r.left) / r.width) * n.span)));
  };
  const act = useMemo(() => ({
    // scrubbing: live while dragging (at most once per screen refresh), final on release
    scrub(e) {
      e.preventDefault();
      let raf = 0, last = null;
      const go = (f, final) => { if (final || f !== last) { last = f; now.current.onSeek(f, final); } };
      go(frameAt(e.clientX), false);
      const move = (ev) => { cancelAnimationFrame(raf); const f = frameAt(ev.clientX); raf = requestAnimationFrame(() => go(f, false)); };
      const up = (ev) => { cancelAnimationFrame(raf); removeEventListener("pointermove", move); removeEventListener("pointerup", up); go(frameAt(ev.clientX), true); };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
    },
    // dragging a diamond retimes it (on release, if it moved)
    dragKey(e, id, f, what, bone) {
      e.stopPropagation();
      e.preventDefault();
      setPick({ id, frame: f, what, bone });
      now.current.onSelect(id);
      const x0 = e.clientX, w = lane.current.getBoundingClientRect().width, n = now.current;
      let to = f;
      const move = (ev) => {
        const t = Math.round(Math.max(n.start, Math.min(n.end, f + ((ev.clientX - x0) / w) * n.span)));
        if (t !== to) { to = t; setGhost({ id, frame: f, what, bone, to }); }
      };
      const up = () => {
        removeEventListener("pointermove", move); removeEventListener("pointerup", up);
        setGhost(null);
        if (to !== f) { now.current.onEdit("key_move", { id, frame: f, to, ...(what ? { what: [what] } : {}), ...(bone ? { bone } : {}) }); setPick({ id, frame: to, what, bone }); }
        else now.current.onSeek(f, true);
      };
      addEventListener("pointermove", move);
      addEventListener("pointerup", up);
    },
    seek: (f) => now.current.onSeek(f, true),
    select: (id) => now.current.onSelect(id),
    parentOf: (id) => now.current.parentOf?.(id),
    toggle: (k) => setOpened((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // keys: Delete removes the picked diamond; I keys the selection; ← → step a frame; Home / End
  useEffect(() => {
    const key = (e) => {
      if (e.target.closest?.("input, textarea, select")) return;
      if ((e.key === "Delete" || e.key === "Backspace") && pick) {
        e.preventDefault(); e.stopImmediatePropagation();
        onEdit("key_delete", { id: pick.id, frame: pick.frame, ...(pick.what ? { what: [pick.what] } : {}), ...(pick.bone ? { bone: pick.bone } : {}) });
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

  // the playhead and the time: placed straight on the page (no redraw of anything else); while playing they glide
  // at the shot's speed from the last frame Blender reported
  const head = useRef(null), clock = useRef(null);
  useEffect(() => {
    const place = (f) => {
      if (head.current) head.current.style.left = x(f);
      if (clock.current) clock.current.textContent = `${time(Math.round(f))} · frame ${Math.round(f)}`;
    };
    place(frame);
    if (!playing) return;
    const t0 = performance.now(), length = end - start + 1;
    let raf = requestAnimationFrame(function tick(t) {
      place(start + ((frame - start + ((t - t0) / 1000) * fps) % length));
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, playing, x, fps, start, end]);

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

  const allKeys = () => animated.flatMap((o) => keysOf(o));
  const prevKey = () => { const all = allKeys().filter((f) => f < frame); if (all.length) onSeek(Math.max(...all), true); };
  const nextKey = () => { const all = allKeys().filter((f) => f > frame); if (all.length) onSeek(Math.min(...all), true); };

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
        <span className="tl-time" ref={clock} />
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
          <div className="tl-label tl-ruler-label muted small">{units.length ? "Animated" : "Nothing is animated yet"}</div>
          <div className="tl-lane tl-ruler" ref={lane} onPointerDown={act.scrub}>
            {ticks.map((t) => (
              <span key={t.f} className={`tick ${t.major ? "major" : ""}`} style={{ left: x(t.f) }}>
                {t.label && <span className="tick-label">{t.label}</span>}
              </span>
            ))}
          </div>
          <Rows units={units} opened={opened} selected={selected} names={names} x={x} pick={pick} ghost={ghost} act={act} fps={fps} start={start} />
        </div>
        {/* the playhead, over the lanes (outside the grid, so it never pushes the rows around) */}
        <div className="tl-playhead-wrap" style={{ left: LABEL_W }}>
          <div className="tl-playhead" ref={head} />
        </div>
      </div>
      {!units.length && <p className="tl-empty muted small">Select something and press <kbd>◆ Key</kbd> (or <kbd>I</kbd>) to start animating it. Move the playhead, change it, key again.</p>}
    </div>
  );
}

/** All the rows. Drawn again only when what they show changes (not when the frame moves). */
const Rows = memo(function Rows({ units, opened, selected, names, x, pick, ghost, act, fps, start }) {
  const ctx = { selected, names, x, pick, ghost, act, fps, start };
  return units.map((u) => {
    if (u.o) return <Row key={u.key} o={u.o} {...ctx} />;
    const open = opened.has(u.key) || u.members.some((o) => o.id === selected);
    return (
      <Group key={u.key} u={u} open={open} on={u.character?.id === selected} x={x} act={act} fps={fps} start={start}>
        {open && u.members.map((o) => <Row key={o.id} o={o} {...ctx} indent />)}
      </Group>
    );
  });
});

function Diamonds({ o, what, bone, x, pick, ghost, act, names, fps, start }) {
  return keysOf(o, what, bone).map((f) => {
    const on = same(pick, o.id, what, bone) && pick.frame === f;
    const dragging = same(ghost, o.id, what, bone) && ghost.frame === f;
    return (
      <button key={f} className={`key ${on ? "on" : ""} ${what ? "sub" : ""}`} style={{ left: x(dragging ? ghost.to : f) }}
        title={`${names[o.id] ?? o.id}${bone ? ` · ${bone}` : what ? ` · ${what}` : ""} · frame ${f} (${((f - start) / fps).toFixed(2)} s) — drag to move, Delete to remove`}
        onPointerDown={(e) => act.dragKey(e, o.id, f, what, bone)} />
    );
  });
}

function Group({ u, open, on, x, act, fps, start, children }) {
  const chip = u.character ? "character" : "copies", frames = u.frames;
  return (
    <>
      <button className={`tl-label group ${on ? "on" : ""}`} onClick={() => { act.toggle(u.key); if (u.character) act.select(u.character.id); }}
        title={chip === "character" ? "A character: open it to see each animated part" : "Copies of one thing"}>
        <span className="caret">{open ? "▾" : "▸"}</span>{u.label}<span className="tl-chip">{chip}</span>
      </button>
      <div className={`tl-lane ${on ? "on" : ""}`} onPointerDown={act.scrub}>
        {frames.length > 0 && <span className="tl-span" style={{ left: x(frames[0]), width: `calc(${x(frames.at(-1))} - ${x(frames[0])})` }} />}
        {frames.map((f) => (
          <button key={f} className="key summary" style={{ left: x(f) }} title={`frame ${f} (${((f - start) / fps).toFixed(2)} s)`}
            onPointerDown={(e) => { e.stopPropagation(); act.seek(f); }} />
        ))}
      </div>
      {children}
    </>
  );
}

function Row({ o, indent, ...ctx }) {
  const { selected, names, x, act } = ctx;
  const open = o.id === selected;
  const span = o.animation ? [o.animation.from, o.animation.to] : null;
  const kinds = KINDS.filter(([k]) => ALWAYS.has(k) || o.animation?.groups?.[k]);
  const parent = act.parentOf(o.id);
  return (
    <>
      <button className={`tl-label ${open ? "on" : ""} ${indent ? "indent" : ""}`} onClick={() => act.select(o.id)} title={parent ? `Part of ${parent}` : o.name}>
        <span className="caret">{open ? "▾" : "▸"}</span>{names[o.id] ?? o.name}
      </button>
      <div className={`tl-lane ${open ? "on" : ""}`} onPointerDown={act.scrub}>
        {span && <span className="tl-span" style={{ left: x(span[0]), width: `calc(${x(span[1])} - ${x(span[0])})` }} />}
        <Diamonds o={o} {...ctx} />
      </div>
      {open && kinds.map(([what, label]) => {
        const bones = what === "pose" ? Object.keys(o.animation?.bones ?? {}) : [];
        return (
          <Kind key={what} label={label} scrub={act.scrub}>
            <Diamonds o={o} what={what} {...ctx} />
            {bones.map((b) => (
              <Kind key={b} label={b} bone scrub={act.scrub}><Diamonds o={o} what="pose" bone={b} {...ctx} /></Kind>
            ))}
          </Kind>
        );
      })}
    </>
  );
}

/** One kind of key (or one bone) under the selected object: its label, and its lane. */
function Kind({ label, bone, scrub, children }) {
  const [lane, ...more] = Array.isArray(children) ? children : [children];
  return (
    <>
      <div className={`tl-label sub muted small ${bone ? "bone" : ""}`} title={bone ? `The rig's bone "${label}"` : undefined}>{label}</div>
      <div className="tl-lane sub" onPointerDown={scrub}>{lane}</div>
      {more}
    </>
  );
}
