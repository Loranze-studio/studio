import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import { Explore } from "./Explore.jsx";
import { AiPanel } from "./AiPanel.jsx";
import { Inspector } from "./Inspector.jsx";
import { Timeline } from "./Timeline.jsx";

const ROLE_ORDER = ["character", "part", "prop", "set", "camera", "light"];

function Projects({ onOpen }) {
  const [list, setList] = useState(null);
  const [title, setTitle] = useState("");
  const [err, setErr] = useState(null);
  useEffect(() => { api.projects().then(setList).catch((e) => setErr(e.message)); }, []);
  const create = async (e) => {
    e.preventDefault();
    if (!title.trim()) return;
    try { const p = await api.createProject(title.trim(), "toon-shorts"); onOpen(p.id); } catch (x) { setErr(x.message); }
  };
  return (
    <main className="projects">
      <h1>Your projects</h1>
      <form className="row" onSubmit={create}>
        <input placeholder="A new video's title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn">New project</button>
      </form>
      {err && <p className="danger">{err}</p>}
      {list && !list.length && <p className="muted">No projects yet.</p>}
      <ul className="cards">
        {list?.map((p) => (
          <li key={p.id}><button className="card" onClick={() => onOpen(p.id)}><strong>{p.title}</strong><span className="muted small">{p.style} · {p.frame}</span></button></li>
        ))}
      </ul>
    </main>
  );
}

function Project({ id, onBack }) {
  const [project, setProject] = useState(null);
  const [shot, setShot] = useState(null);
  const [m, setM] = useState(null);                 // manifest
  const [frame, setFrame] = useState(null);
  const [selected, setSelected] = useState(null);
  const [busy, setBusy] = useState(null);           // what is happening, in words
  const [mode, setMode] = useState("hidden");
  const [undoCount, setUndoCount] = useState(0);
  const [err, setErr] = useState(null);
  const [from, setFrom] = useState("");
  const [tab, setTab] = useState("shot");           // "shot" (live, through the shot camera) | "explore" (live, free camera)
  const [playing, setPlaying] = useState(false);

  const reload = useCallback(() => api.project(id).then((p) => { setProject(p); setShot((s) => s ?? p.shots[0]?.id ?? null); }), [id]);
  useEffect(() => { reload().catch((e) => setErr(e.message)); }, [reload]);

  const doing = async (what, fn) => {
    setBusy(what); setErr(null);
    try { return await fn(); } catch (e) { setErr(e.message); } finally { setBusy(null); }
  };
  // Blender's real render: only when Render is clicked (returns the picture's URL, shown over the live view)
  const onRenderShot = () => doing("Rendering this frame in Blender…", async () => {
    const r = await api.preview(id, shot, frame ?? undefined);
    return `/files/${id}/${shot}/previews/frame.png?v=${r.version}`;
  });

  // open the shot: its scene list (the live view loads itself; nothing is rendered)
  useEffect(() => {
    if (!shot) return;
    setM(null); setSelected(null); setTab("shot"); setPlaying(false);
    doing("Opening the shot in Blender…", async () => {
      const st = await api.status(id, shot);
      setMode(st.mode ?? "hidden"); setUndoCount(st.undo ?? 0);
      const man = await api.manifest(id, shot);
      setM(man);
      setFrame(man.scene.frame_start);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, shot]);

  const names = useMemo(() => Object.fromEntries((m?.objects ?? []).map((o) => [o.id, o.name])), [m]);
  const entry = m?.objects.find((o) => o.id === selected) ?? null;
  // the object tree: top-level objects by role, their parts nested under them
  const { groups, kids, ancestry, outline } = useMemo(() => {
    const objs = m?.objects ?? [], byId = Object.fromEntries(objs.map((o) => [o.id, o])), kids = {}, g = {};
    for (const o of objs) {
      if (o.parent && byId[o.parent]) (kids[o.parent] ??= []).push(o);
      else (g[o.role] ??= []).push(o);
    }
    const ancestry = new Set();
    for (let o = byId[selected]; o; o = byId[o.parent]) ancestry.add(o.id);
    const outline = [];
    const walk = (id) => { outline.push(id); for (const k of kids[id] ?? []) walk(k.id); };
    if (selected) walk(selected);
    return { groups: ROLE_ORDER.filter((r) => g[r]).map((r) => [r, g[r]]), kids, ancestry, outline };
  }, [m, selected]);
  const Tree = ({ o, depth }) => (
    <li>
      <button className={o.id === selected ? "on" : ""} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => setSelected(o.id)}>
        {kids[o.id] ? <span className="caret">{ancestry.has(o.id) ? "▾" : "▸"}</span> : null}{o.name}
      </button>
      {kids[o.id] && ancestry.has(o.id) && <ul className="list">{kids[o.id].map((k) => <Tree key={k.id} o={k} depth={depth + 1} />)}</ul>}
    </li>
  );

  const onSet = (props) => doing("Changing it in Blender…", async () => {
    const r = await api.set(id, shot, selected, props);
    setUndoCount(r.undo);
    setM(await api.manifest(id, shot));   // the live view follows Blender by itself
  });
  const onUndo = () => doing("Undoing…", async () => {
    const r = await api.undo(id, shot);
    setUndoCount(r.undo);
    setM(await api.manifest(id, shot));
  });
  useEffect(() => {
    if (!playing || !m) return;
    let stop = false;
    (async () => {
      const fps = m.scene.fps || 24, step = 1000 / fps;
      let f = frame ?? m.scene.frame_start;
      while (!stop) {
        const t0 = performance.now();
        f = f >= m.scene.frame_end ? m.scene.frame_start : f + 1;
        setFrame(f);
        try { await api.frame(id, shot, f); } catch { break; }
        const left = step - (performance.now() - t0);   // never faster than the shot's own speed
        if (left > 0) await new Promise((r) => setTimeout(r, left));
      }
    })();
    return () => { stop = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  const onEdit = (op, params) => doing(({ duplicate: "Duplicating…", delete: "Deleting…", add: "Adding…", show_all: "Showing everything…", key_insert: "Adding a key…", key_delete: "Removing the key…", key_move: "Moving the key…", set_range: "Changing the length…" }[op] ?? "Changing…"), async () => {
    const r = await api.edit(id, shot, op, params);
    setUndoCount(r.undo);
    setM(await api.manifest(id, shot));
    return r;
  });
  // ---- the one current frame (the timeline's playhead) ----
  const live = useRef({ busy: false, want: null });
  /** Blender goes to a frame; while it's busy, only the latest frame asked for is kept (scrubbing stays smooth). */
  const blenderTo = async (f) => {
    const l = live.current;
    l.want = f;
    if (l.busy) return;
    l.busy = true;
    try { while (l.want !== null) { const w = l.want; l.want = null; await api.frame(id, shot, w); } }
    catch (e) { setErr(e.message); }
    finally { l.busy = false; }
  };
  const onFrame = (f) => { setFrame(f); return blenderTo(f); };
  /** The timeline moved the playhead: Blender goes there and the live view follows (both tabs). */
  const onSeek = (f) => { setPlaying(false); setFrame(f); blenderTo(f); };
  const togglePlay = () => setPlaying((p) => !p);
  const onRenderView = (view) => doing("Rendering this view in Blender…", async () => {
    const r = await api.renderView(id, shot, { ...view, frame });
    return `/files/${id}/${shot}/previews/view/frame.png?v=${r.version}`;
  });
  const onCameraHere = (view) => doing("Moving the shot camera…", async () => {
    const r = await api.cameraHere(id, shot, { ...view, id: m.scene.camera });
    setUndoCount(r.undo);
    setM(await api.manifest(id, shot));
    if (r.note) setErr(r.note);
  });
  const toggleMode = () => doing(mode === "hidden" ? "Opening Blender…" : "Back to Loranze…", async () => {
    const next = mode === "hidden" ? "shown" : "hidden";
    await api.mode(id, shot, next);
    setMode(next);
    if (next === "hidden") setM(await api.manifest(id, shot));   // pick up what was changed by hand in Blender
  });
  const addShot = (e) => {
    e.preventDefault();
    doing("Adding the shot…", async () => { const r = await api.importShot(id, from.trim()); setFrom(""); await reload(); setShot(r.shot); });
  };

  if (!project) return <main className="projects">{err ? <p className="danger">{err}</p> : <p className="muted">Loading…</p>}</main>;
  return (
    <div className="studio">
      <header className="bar">
        <button className="btn ghost" onClick={onBack}>← Projects</button>
        <strong className="title">{project.title}</strong>
        <span className="chip">{project.style}</span>
        <span className="grow" />
        {busy && <span className="busy">{busy}</span>}
        <button className="btn ghost" onClick={onUndo} disabled={!!busy || !undoCount}>Undo{undoCount ? ` (${undoCount})` : ""}</button>
        <button className="btn" onClick={toggleMode} disabled={!!busy || !shot}>{mode === "hidden" ? "Show in Blender" : "Back to Loranze"}</button>
      </header>
      {err && <p className="danger banner">{err}</p>}
      <div className="cols">
        <nav className="side">
          <h3>Shots</h3>
          <ul className="list">
            {project.shots.map((s) => <li key={s.id}><button className={s.id === shot ? "on" : ""} onClick={() => setShot(s.id)}>{s.id}</button></li>)}
          </ul>
          <form className="add" onSubmit={addShot}>
            <input placeholder="Add a shot from a .blend file path" value={from} onChange={(e) => setFrom(e.target.value)} />
            <button className="btn ghost" disabled={!from.trim() || !!busy}>Add</button>
          </form>
          {groups.map(([role, obs]) => (
            <div key={role}>
              <h3>{role === "part" ? "Character parts" : role[0].toUpperCase() + role.slice(1) + "s"}</h3>
              <ul className="list">{obs.map((o) => <Tree key={o.id} o={o} depth={0} />)}</ul>
            </div>
          ))}
        </nav>
        <section className="stage">
          {shot && mode === "hidden" && (
            <div className="tabs" role="tablist">
              <button role="tab" aria-selected={tab === "shot"} className={tab === "shot" ? "on" : ""} onClick={() => setTab("shot")} title="Live, through the shot's camera">Shot</button>
              <button role="tab" aria-selected={tab === "explore"} className={tab === "explore" ? "on" : ""} onClick={() => setTab("explore")} title="Live, free camera">Explore</button>
            </div>
          )}
          {mode === "hidden" && shot ? (
            <Explore key={`${id}/${shot}`} project={id} shot={shot} selected={outline} onPick={setSelected} names={names}
              locked={tab === "shot"} onExplore={() => setTab("explore")}
              onRenderShot={onRenderShot} onRenderView={onRenderView} onCameraHere={onCameraHere} busy={!!busy}
              onTransform={(m) => selected && onSet({ apply_world: m })}
              onEdit={onEdit} onHide={() => selected && onSet({ hidden: true })} onUndo={onUndo} onFrame={onFrame}
              frames={m ? { start: m.scene.frame_start, end: m.scene.frame_end, fps: m.scene.fps, current: frame } : null} onPlay={togglePlay} />
          ) : mode === "shown" ? (
            <div className="viewer empty">The shot is open in Blender. Change anything there, then click “Back to Loranze”.</div>
          ) : (
            <div className="viewer empty">Add a shot to start.</div>
          )}
          {m && mode === "hidden" && (
            <Timeline m={m} frame={frame ?? m.scene.frame_start} onSeek={onSeek} playing={playing} onPlay={togglePlay}
              selected={selected} onSelect={setSelected} names={names} onEdit={onEdit} busy={!!busy}
              parentOf={(oid) => { const p = m.objects.find((o) => o.id === oid)?.parent; return p ? names[p] : null; }} />
          )}
        </section>
        <aside className="right">
          <Inspector entry={entry} onSet={onSet} busy={!!busy || mode === "shown"} onSelect={setSelected} parentName={entry?.parent ? names[entry.parent] : null} />
          {shot && mode === "hidden" && (
            <AiPanel project={id} shot={shot} selected={selected} selectedName={entry?.name ?? selected}
              onUndo={onUndo}
              onDone={async (ev) => { if (ev.undo !== undefined) setUndoCount(ev.undo); setM(await api.manifest(id, shot)); }} />
          )}
        </aside>
      </div>
    </div>
  );
}

export function App() {
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).get("p"));
  const go = (p) => { history.replaceState(null, "", p ? `/?p=${p}` : "/"); setOpen(p); };
  return open ? <Project id={open} onBack={() => go(null)} /> : <Projects onOpen={go} />;
}
