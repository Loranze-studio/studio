// The studio. Inside Blender's window (the hub) it is three panels around Blender's 3D view, each its own page:
// ?embed=left (projects, shots, what's in the shot), ?embed=right (the inspector and Loranze AI) and ?embed=bottom
// (the timeline). In a browser (LORANZE_HUB=0) the same three parts sit on one page. They agree through the
// Loranze service: it holds what is open, and streams what happens (in Blender, and in the other panels).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";
import { AiPanel } from "./AiPanel.jsx";
import { Inspector } from "./Inspector.jsx";
import { Timeline } from "./Timeline.jsx";
import { ROLES, fold, shape } from "./structure.js";
const PART = new URLSearchParams(location.search).get("embed");   // "left" | "right" | "bottom" | null (browser)

/** Everything the parts share: what is open, the scene list, the selection, the frame, and the actions. */
function useStudio() {
  const [view, setView] = useState(null);               // { project, shot }
  const [project, setProject] = useState(null);
  const [m, setM] = useState(null);                     // the manifest
  const [frame, setFrame] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState(null);
  const [undoCount, setUndoCount] = useState(0);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [rendered, setRendered] = useState(null);
  const id = view?.project ?? null, shot = view?.shot ?? null;

  const doing = async (what, fn) => {
    setBusy(what); setErr(null);
    try { return await fn(); } catch (e) { setErr(e.message); } finally { setBusy(null); }
  };

  useEffect(() => { api.view().then(setView).catch((e) => setErr(e.message)); }, []);
  const reloadProject = useCallback(() => (id ? api.project(id).then(setProject) : Promise.resolve(setProject(null))), [id]);
  useEffect(() => { reloadProject().catch((e) => setErr(e.message)); }, [reloadProject]);

  // the scene list, again (at most one fetch at a time; asked again while one runs → one more after it)
  const fetching = useRef({ on: false, again: false });
  const refresh = useCallback(async () => {
    if (!id || !shot) return;
    const f = fetching.current;
    if (f.on) { f.again = true; return; }
    f.on = true;
    try {
      do {
        f.again = false;
        const [man, st] = await Promise.all([api.manifest(id, shot), api.status(id, shot)]);
        setM(man); setUndoCount(st.undo ?? 0);
      } while (f.again);
    } catch (e) { setErr(e.message); }
    finally { f.on = false; }
  }, [id, shot]);

  useEffect(() => {
    setM(null); setSelected(null); setPlaying(false); setRendered(null);
    if (!id || !shot) return;
    api.manifest(id, shot).then((man) => { setM(man); setFrame(man.scene.frame); }).catch((e) => setErr(e.message));
    api.status(id, shot).then((st) => setUndoCount(st.undo ?? 0)).catch(() => {});
  }, [id, shot]);

  // everything that happens: another panel opened something, or Blender selected, played, changed
  const here = useRef({});
  here.current = { id, shot, refresh };
  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onmessage = (msg) => {
      const ev = JSON.parse(msg.data), h = here.current;
      if (ev.type === "open") { setView({ project: ev.project, shot: ev.shot }); return; }
      if (ev.project !== h.id || ev.shot !== h.shot) return;
      if (ev.type === "selection") setSelected(ev.active ?? ev.selected[0] ?? null);
      else if (ev.type === "frame") { setFrame(ev.frame); setPlaying(ev.playing); }
      else if (ev.type === "changed") h.refresh();
      else if (ev.type === "ai" && (ev.phase === "done" || ev.phase === "error")) h.refresh();
    };
    return () => es.close();
  }, []);

  const open = (project, s = null) => doing(project ? "Opening it in Blender…" : null, () => api.openView(project, s).then(setView));
  /** Pick something here: Blender selects it too (and so does every other panel). */
  const pick = (oid, focus = false) => {
    setSelected(oid);
    if (id && shot) api.select(id, shot, oid ? [oid] : [], oid, focus).catch((e) => setErr(e.message));
  };
  const onSet = (props) => doing("Changing it in Blender…", async () => { await api.set(id, shot, selected, props); await refresh(); });
  const onUndo = () => doing("Undoing…", async () => { await api.undo(id, shot); await refresh(); });
  const onEdit = (op, params) => doing(({ key_insert: "Adding a key…", key_delete: "Removing the key…", key_move: "Moving the key…", set_range: "Changing the length…" }[op] ?? "Changing…"), async () => {
    const r = await api.edit(id, shot, op, params);
    await refresh();
    return r;
  });
  // the frame: Blender holds it; while it is busy, only the latest frame asked for is kept (scrubbing stays smooth)
  const live = useRef({ busy: false, want: null });
  const blenderTo = async (f) => {
    const l = live.current;
    l.want = f;
    if (l.busy) return;
    l.busy = true;
    try { while (l.want !== null) { const w = l.want; l.want = null; await api.frame(id, shot, w); } }
    catch (e) { setErr(e.message); }
    finally { l.busy = false; }
  };
  const onSeek = (f) => { if (playing) api.play(id, shot, false).catch(() => {}); setPlaying(false); setFrame(f); blenderTo(f); };
  const togglePlay = () => id && shot && api.play(id, shot, !playing).then((r) => setPlaying(r.playing)).catch((e) => setErr(e.message));
  const onRender = () => doing("Rendering this frame in Blender…", async () => {
    const r = await api.preview(id, shot, frame ?? undefined);
    setRendered(`/files/${id}/${shot}/previews/frame.png?v=${r.version}`);
  });
  const onCameraToView = () => doing("Moving the shot camera…", async () => {
    const r = await api.cameraToView(id, shot);
    if (r.note) setErr(r.note);
    await refresh();
  });

  // Space plays, ⌘Z / Ctrl+Z undoes Loranze's last change (when this panel has the keyboard)
  useEffect(() => {
    const down = (e) => {
      if (e.target.closest?.("input, textarea, select")) return;
      if (e.key === " ") { e.preventDefault(); togglePlay(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && undoCount) { e.preventDefault(); onUndo(); }
    };
    addEventListener("keydown", down);
    return () => removeEventListener("keydown", down);
  });

  const names = useMemo(() => Object.fromEntries((m?.objects ?? []).map((o) => [o.id, o.name])), [m]);
  const entry = m?.objects.find((o) => o.id === selected) ?? null;
  return {
    view, id, shot, project, reloadProject, m, frame, playing, selected, undoCount, busy, err, setErr, rendered, setRendered,
    names, entry, doing, open, pick, onSet, onUndo, onEdit, onSeek, togglePlay, onRender, onCameraToView,
  };
}

function Status({ st }) {
  return (
    <>
      {st.busy && <p className="busy banner">{st.busy}</p>}
      {st.err && <p className="danger banner" onClick={() => st.setErr(null)}>{st.err}</p>}
    </>
  );
}

// ---------- left: projects, then the project's shots and what's in the shot ----------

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
    <div className="part-body">
      <h2 className="brand">Loranze</h2>
      <h3>Your projects</h3>
      <ul className="cards">
        {list?.map((p) => (
          <li key={p.id}><button className="card" onClick={() => onOpen(p.id)}><strong>{p.title}</strong><span className="muted small">{p.style} · {p.frame}</span></button></li>
        ))}
      </ul>
      {list && !list.length && <p className="muted">No projects yet.</p>}
      <form className="add" onSubmit={create}>
        <input placeholder="A new video's title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn" disabled={!title.trim()}>New</button>
      </form>
      {err && <p className="danger">{err}</p>}
    </div>
  );
}

/** What's in the shot: by role (characters with their parts inside, the set, props…), or as Blender's layers. */
function Outline({ st }) {
  const { m, selected, pick } = st;
  const [mode, setMode] = useState("roles");            // "roles" | "layers"
  const [opened, setOpened] = useState(() => new Set());
  const { byId, kids } = useMemo(() => shape(m?.objects ?? []), [m]);
  // everything above the selection opens by itself
  const ancestry = useMemo(() => {
    const out = new Set();
    for (let o = byId[byId[selected]?.parent]; o; o = byId[o.parent]) out.add(o.id);
    return out;
  }, [byId, selected]);
  if (!m) return null;
  const toggle = (k) => setOpened((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const isOpen = (k, inside = []) => opened.has(k) || ancestry.has(k) || inside.some((o) => o.id === selected || ancestry.has(o.id));

  const Items = ({ objs, depth }) => fold(objs).map((it) => it.o
    ? <Obj key={it.o.id} o={it.o} depth={depth} />
    : <Family key={`f:${it.family}`} name={it.family} members={it.members} depth={depth} />);
  const Obj = ({ o, depth }) => {
    const children = kids[o.id] ?? [];
    const open = children.length > 0 && isOpen(o.id);
    return (
      <li>
        <div className={`node ${o.id === selected ? "on" : ""}`} style={{ paddingLeft: 4 + depth * 14 }}>
          {children.length ? <button className="caret" onClick={() => toggle(o.id)} aria-label={open ? "Close" : "Open"}>{open ? "▾" : "▸"}</button> : <span className="caret" />}
          <button className="name" onClick={() => pick(o.id)} onDoubleClick={() => pick(o.id, true)} title={`${o.name} · ${o.type.toLowerCase()} · click to select, double-click to zoom to it`}>
            {o.name}{o.role === "character" && <span className="tl-chip">character</span>}
          </button>
        </div>
        {open && <ul className="tree"><Items objs={children} depth={depth + 1} /></ul>}
      </li>
    );
  };
  const Family = ({ name, members, depth }) => {
    const key = `f:${depth}:${name}`, open = isOpen(key, members);
    return (
      <li>
        <div className="node" style={{ paddingLeft: 4 + depth * 14 }}>
          <button className="caret" onClick={() => toggle(key)}>{open ? "▾" : "▸"}</button>
          <button className="name" onClick={() => toggle(key)} title="Copies of one thing">{name} <span className="muted">×{members.length}</span></button>
        </div>
        {open && <ul className="tree">{members.map((o) => <Obj key={o.id} o={o} depth={depth + 1} />)}</ul>}
      </li>
    );
  };
  const Layer = ({ col, depth }) => {
    const key = `c:${col.name}`, inCol = col.objects.map((i) => byId[i]).filter(Boolean);
    const roots = inCol.filter((o) => !o.parent || !col.objects.includes(o.parent));
    const all = (c) => [...c.objects.map((i) => byId[i]).filter(Boolean), ...(c.children ?? []).flatMap(all)];
    const open = depth === 0 || isOpen(key, all(col));
    return (
      <li>
        <div className={`node layer ${col.hidden ? "muted" : ""}`} style={{ paddingLeft: 4 + depth * 14 }}>
          <button className="caret" onClick={() => toggle(key)}>{open ? "▾" : "▸"}</button>
          <button className="name" onClick={() => toggle(key)} title={`Blender collection "${col.name}"${col.hidden ? " (hidden)" : ""}`}>▤ {col.name} <span className="muted">{all(col).length}</span></button>
        </div>
        {open && (
          <ul className="tree">
            {(col.children ?? []).map((c) => <Layer key={c.name} col={c} depth={depth + 1} />)}
            <Items objs={roots} depth={depth + 1} />
          </ul>
        )}
      </li>
    );
  };

  const tops = m.objects.filter((o) => !o.parent || !byId[o.parent]);
  return (
    <>
      <div className="tabs-row" role="tablist">
        <button role="tab" className={mode === "roles" ? "on" : ""} onClick={() => setMode("roles")} title="Characters, the set, props, cameras, lights">What's in it</button>
        <button role="tab" className={mode === "layers" ? "on" : ""} onClick={() => setMode("layers")} title="Blender's collections, as its outliner shows them">Blender's layers</button>
      </div>
      {mode === "roles" ? ROLES.map(([role, title]) => {
        const objs = tops.filter((o) => (o.role === "part" ? "character" : o.role) === role);
        if (!objs.length) return null;
        return (
          <div key={role}>
            <h3>{title} <span className="muted">{objs.length}</span></h3>
            <ul className="tree"><Items objs={objs} depth={0} /></ul>
          </div>
        );
      }) : m.collections && <ul className="tree"><Layer col={m.collections} depth={0} /></ul>}
    </>
  );
}

function Left({ st }) {
  const [from, setFrom] = useState("");
  if (!st.id) return <><Status st={st} /><Projects onOpen={(p) => st.open(p)} /></>;
  const addShot = (e) => {
    e.preventDefault();
    st.doing("Adding the shot…", async () => { const r = await api.importShot(st.id, from.trim()); setFrom(""); await st.reloadProject(); await st.open(st.id, r.shot); });
  };
  return (
    <>
      <header className="bar">
        <button className="btn ghost" onClick={() => st.open(null)} title="Your projects">←</button>
        <strong className="title">{st.project?.title ?? st.id}</strong>
      </header>
      <Status st={st} />
      <div className="part-body">
        <h3>Shots</h3>
        <ul className="list">
          {st.project?.shots.map((s) => <li key={s.id}><button className={s.id === st.shot ? "on" : ""} onClick={() => st.open(st.id, s.id)}>{s.id}</button></li>)}
        </ul>
        <form className="add" onSubmit={addShot}>
          <input placeholder="Add a shot (.blend path)" value={from} onChange={(e) => setFrom(e.target.value)} />
          <button className="btn ghost" disabled={!from.trim() || !!st.busy}>Add</button>
        </form>
        <Outline st={st} />
      </div>
    </>
  );
}

// ---------- right: the shot's controls, the inspector, Loranze AI ----------

function Right({ st }) {
  if (!st.id || !st.shot) {
    return (
      <div className="part-body welcome">
        <h2>Make a video</h2>
        <p className="muted">Open a project on the left. Its shot opens here in the middle, in Blender, exactly as it will look.</p>
        <p className="muted">Then click anything in the shot to change just that, by hand or by asking Loranze AI.</p>
      </div>
    );
  }
  const off = !!st.busy;
  return (
    <>
      <header className="bar tools-bar">
        <button className="btn ghost" onClick={st.onUndo} disabled={off || !st.undoCount} title="Undo Loranze's last change (⌘Z)">Undo{st.undoCount ? ` (${st.undoCount})` : ""}</button>
        <button className="btn ghost" disabled={off} onClick={() => api.window(st.id, st.shot, { camera: true }).catch((e) => st.setErr(e.message))} title="Look through the shot camera">Camera</button>
        <button className="btn ghost" disabled={off || !st.m?.scene.camera} onClick={st.onCameraToView} title="Move the shot camera to where you are looking">Camera here</button>
        <span className="grow" />
        <button className="btn" disabled={off} onClick={st.onRender} title="Blender renders this frame through the shot camera">Render</button>
      </header>
      <Status st={st} />
      {st.rendered && (
        <figure className="rendered-frame">
          <img src={st.rendered} alt="Blender's render of this frame" />
          <figcaption className="small muted">Frame {st.frame} · <a href={st.rendered} target="_blank" rel="noreferrer">open</a> · <button className="linkish" onClick={() => st.setRendered(null)}>close</button></figcaption>
        </figure>
      )}
      <div className="part-body">
        <Inspector entry={st.entry} onSet={st.onSet} busy={off} onSelect={(oid) => st.pick(oid)} parentName={st.entry?.parent ? st.names[st.entry.parent] : null} />
      </div>
      <AiPanel project={st.id} shot={st.shot} selected={st.selected} selectedName={st.entry?.name ?? st.selected}
        onUndo={st.onUndo} onDone={() => {}} />
    </>
  );
}

// ---------- bottom: the timeline ----------

function Bottom({ st }) {
  if (!st.m) return <div className="part-body"><p className="muted small">The shot's timeline shows here.</p></div>;
  const m = st.m;
  return (
    <div className="part-body bottom">
      <Status st={st} />
      <Timeline m={m} frame={st.frame ?? m.scene.frame_start} onSeek={st.onSeek} playing={st.playing} onPlay={st.togglePlay}
        selected={st.selected} onSelect={(oid) => st.pick(oid)} names={st.names} onEdit={st.onEdit} busy={!!st.busy}
        parentOf={(oid) => { const p = m.objects.find((o) => o.id === oid)?.parent; return p ? st.names[p] : null; }} />
    </div>
  );
}

export function App() {
  const st = useStudio();
  if (PART === "left") return <div className="part left"><Left st={st} /></div>;
  if (PART === "right") return <div className="part right"><Right st={st} /></div>;
  if (PART === "bottom") return <div className="part bottom"><Bottom st={st} /></div>;
  // in a browser: the three parts on one page; the 3D view is Blender's own window
  return (
    <div className="whole">
      <div className="part left"><Left st={st} /></div>
      <div className="centre">
        <div className="viewer empty">The 3D view is Blender's own window.</div>
        <div className="part bottom"><Bottom st={st} /></div>
      </div>
      <div className="part right"><Right st={st} /></div>
    </div>
  );
}
