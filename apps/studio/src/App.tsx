// The studio. Inside Blender's window (the hub) Loranze is an app, each part its own page:
// ?embed=frame, the app page: the page bar on top, and under it the whole window for the pages that aren't 3D (your
// projects, a project's overview, Story, Studio); on the 3D pages (Characters, World, Animate) it is only the bar,
// over Blender's top bar, and the editor sits under it: ?embed=left (the stage's list, what's in the shot),
// ?embed=right (the inspector and Loranze Agent) and ?embed=bottom (the timeline) around Blender's 3D view.
// With no ?embed (a browser, for development) the same parts sit on one page. They agree through Loranze's core: it
// holds what is open (and which page), and streams what happens (in Blender, and in the other panels).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { AiPanel } from "./AiPanel.tsx";
import { Inspector } from "./Inspector.tsx";
import { Timeline } from "./Timeline.tsx";
import { StageNeeds } from "./StageBar.tsx";
import { Overview, PageBar, useProduction } from "./MissionControl.tsx";
import { Home } from "./Home.tsx";
import { Swap } from "./motion.tsx";
import { useTheme } from "./theme.tsx";
import { StoryBoard, useStory } from "./StoryBoard.tsx";
import { StoryChat } from "./StoryChat.tsx";
import { CastList, CastPanel, useCast } from "./CastBoard.tsx";
import { SetHead, SetsList, isSet } from "./WorldBoard.tsx";
import { ShotHead, ShotsList } from "./AnimateBoard.tsx";
import { StudioBoard } from "./StudioBoard.tsx";
import { ROLES, fold, shape } from "./structure.ts";
import type { CollectionTree, Manifest, ManifestObject, Project, Stage, StageState, Story, StoryStep, View } from "./types.ts";
const PART = new URLSearchParams(location.search).get("embed");   // "frame" | "left" | "right" | "bottom" | null (browser)

const message = (e: unknown) => (e as Error).message;

/** Everything the parts share: what is open, the scene list, the selection, the frame, and the actions. */
function useStudio() {
  const [view, setView] = useState<View | null>(null);
  const [project, setProject] = useState<(Project & { stages: StageState[] }) | null>(null);
  const [m, setM] = useState<Manifest | null>(null);
  const [frame, setFrame] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [rendered, setRendered] = useState<string | null>(null);
  const theme = useTheme();
  const id = view?.project ?? null, shot = view?.shot ?? null, overview = !!view?.overview;
  const prod = useProduction(id);

  const doing = async <T,>(what: string | null, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(what); setErr(null);
    try { return await fn(); } catch (e) { setErr(message(e)); } finally { setBusy(null); }
  };

  useEffect(() => { api.view().then(setView).catch((e) => setErr(e.message)); }, []);
  const reloadProject = useCallback(async () => { setProject(id ? await api.project(id) : null); }, [id]);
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
    } catch (e) { setErr(message(e)); }
    finally { f.on = false; }
  }, [id, shot]);

  useEffect(() => {
    setM(null); setSelected(null); setPlaying(false); setRendered(null);
    if (!id || !shot) return;
    api.manifest(id, shot).then((man) => { setM(man); setFrame(man.scene.frame); }).catch((e) => setErr(e.message));
    api.status(id, shot).then((st) => setUndoCount(st.undo ?? 0)).catch(() => {});
  }, [id, shot]);

  // everything that happens: another panel opened something, or Blender selected, played, changed
  const here = useRef({ id, shot, refresh });
  here.current = { id, shot, refresh };
  useEffect(() => {
    return onEvent((ev) => {
      const h = here.current;
      if (ev.type === "open") { setView({ project: ev.project, shot: ev.shot, overview: ev.overview }); return; }
      // the project's stage, and what each stage needs (the story changed, or another panel moved on)
      if ((ev.type === "stage" || ev.type === "story") && ev.project === h.id) {
        const stage = ev.type === "stage" ? ev.stage : undefined, title = ev.type === "story" ? ev.title : undefined;
        setProject((p) => p && { ...p, stage: stage ?? p.stage, stages: ev.stages ?? p.stages, title: title ?? p.title });
        return;
      }
      if (!("shot" in ev) || ev.project !== h.id || ev.shot !== h.shot) return;
      if (ev.type === "selection") setSelected(ev.active ?? ev.selected[0] ?? null);
      else if (ev.type === "frame") { setFrame(ev.frame); setPlaying(ev.playing); }
      else if (ev.type === "changed") h.refresh();
      else if (ev.type === "ai" && (ev.phase === "done" || ev.phase === "error")) h.refresh();
    });
  }, []);

  /** Go to a stage's page (from the overview too). */
  const onStage = (stage: Stage) => doing(null, async () => {
    if (stage !== project?.stage) {
      const r = await api.stage(id!, stage);
      setProject((p) => p && { ...p, stage: r.stage, stages: r.stages });
    }
    // always: the core decides whether the app page covers the 3D view, and this page's idea of "on the overview"
    // can be behind it (the overview opened from another panel, or the API)
    setView(await api.overview(false));
  });
  const onOverview = () => doing(null, async () => { setView(await api.overview(true)); });
  const open = (project: string | null, s: string | null = null, over?: boolean) =>
    doing(project ? "Opening it in Blender…" : null, () => api.openView(project, s, over).then(setView));
  /** Pick something here: Blender selects it too (and so does every other panel). */
  const pick = (oid: string | null, focus = false) => {
    setSelected(oid);
    if (id && shot) api.select(id, shot, oid ? [oid] : [], oid, focus).catch((e) => setErr(e.message));
  };
  const onSet = (props: object) => doing("Changing it in Blender…", async () => { await api.set(id!, shot!, selected!, props); await refresh(); });
  const onUndo = () => doing("Undoing…", async () => { await api.undo(id!, shot!); await refresh(); });
  const EDITING: Record<string, string> = { key_insert: "Adding a key…", key_delete: "Removing the key…", key_move: "Moving the key…", set_range: "Changing the length…" };
  const onEdit = (op: string, params: object) => doing(EDITING[op] ?? "Changing…", async () => {
    const r = await api.edit(id!, shot!, op, params);
    await refresh();
    return r;
  });
  // the frame: Blender holds it; while it is busy, only the latest frame asked for is kept (scrubbing stays smooth)
  const live = useRef<{ busy: boolean; want: number | null }>({ busy: false, want: null });
  const blenderTo = async (f: number) => {
    const l = live.current;
    l.want = f;
    if (l.busy) return;
    l.busy = true;
    try { while (l.want !== null) { const w: number = l.want; l.want = null; await api.frame(id!, shot!, w); } }
    catch (e) { setErr(message(e)); }
    finally { l.busy = false; }
  };
  const onSeek = (f: number) => { if (playing) api.play(id!, shot!, false).catch(() => {}); setPlaying(false); setFrame(f); blenderTo(f); };
  const togglePlay = () => id && shot && api.play(id, shot, !playing).then((r) => setPlaying(r.playing)).catch((e) => setErr(message(e)));
  const onRender = () => doing("Rendering this frame in Blender…", async () => {
    const r = await api.preview(id!, shot!, frame ?? undefined);
    setRendered(`/files/${id}/${shot}/previews/frame.png?v=${r.version}`);
  });
  const onCameraToView = () => doing("Moving the shot camera…", async () => {
    const r = await api.cameraToView(id!, shot!);
    if (r.note) setErr(r.note);
    await refresh();
  });

  // Space plays, ⌘Z / Ctrl+Z undoes Loranze's last change (when this panel has the keyboard)
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as Element | null)?.closest?.("input, textarea, select")) return;
      if (e.key === " ") { e.preventDefault(); togglePlay(); }
      else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && undoCount) { e.preventDefault(); onUndo(); }
    };
    addEventListener("keydown", down);
    return () => removeEventListener("keydown", down);
  });

  const names = useMemo<Record<string, string>>(() => Object.fromEntries((m?.objects ?? []).map((o) => [o.id, o.name])), [m]);
  const entry = m?.objects.find((o) => o.id === selected) ?? null;
  return {
    view, id, shot, overview, project, reloadProject, prod, theme, onOverview, m, frame, playing, selected, undoCount, busy, err, setErr, rendered, setRendered,
    names, entry, doing, open, pick, onStage, onSet, onUndo, onEdit, onSeek, togglePlay, onRender, onCameraToView,
  };
}

type Studio = ReturnType<typeof useStudio>;

function Status({ st }: { st: Studio }) {
  return (
    <>
      {st.busy && <p className="busy banner">{st.busy}</p>}
      {st.err && <p className="danger banner" onClick={() => st.setErr(null)}>{st.err}</p>}
    </>
  );
}

// ---------- left: projects, then the project's shots and what's in the shot ----------

/** What's in the shot: by role (characters with their parts inside, the set, props…), or as Blender's layers. */
function Outline({ st }: { st: Studio }) {
  const { m, selected, pick } = st;
  const [mode, setMode] = useState<"roles" | "layers">("roles");
  const [opened, setOpened] = useState(() => new Set<string>());
  const { byId, kids } = useMemo(() => shape(m?.objects ?? []), [m]);
  // everything above the selection opens by itself
  const ancestry = useMemo(() => {
    const out = new Set<string>();
    const up = (o: ManifestObject | undefined) => (o?.parent ? byId[o.parent] : undefined);
    for (let o = up(selected ? byId[selected] : undefined); o; o = up(o)) out.add(o.id);
    return out;
  }, [byId, selected]);
  if (!m) return null;
  const toggle = (k: string) => setOpened((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const isOpen = (k: string, inside: ManifestObject[] = []) => opened.has(k) || ancestry.has(k) || inside.some((o) => o.id === selected || ancestry.has(o.id));

  const Items = ({ objs, depth }: { objs: ManifestObject[]; depth: number }) => fold(objs).map((it) => it.o
    ? <Obj key={it.o.id} o={it.o} depth={depth} />
    : <Family key={`f:${it.family}`} name={it.family} members={it.members} depth={depth} />);
  const Obj = ({ o, depth }: { o: ManifestObject; depth: number }) => {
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
  const Family = ({ name, members, depth }: { name: string; members: ManifestObject[]; depth: number }) => {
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
  const Layer = ({ col, depth }: { col: CollectionTree; depth: number }) => {
    const key = `c:${col.name}`, inCol = col.objects.map((i) => byId[i]).filter(Boolean);
    const roots = inCol.filter((o) => !o.parent || !col.objects.includes(o.parent));
    const all = (c: CollectionTree): ManifestObject[] => [...c.objects.map((i) => byId[i]).filter(Boolean), ...(c.children ?? []).flatMap(all)];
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

function Left({ st }: { st: Studio }) {
  const [from, setFrom] = useState("");
  const id = st.id;
  if (!id) return null;   // the projects are the app page's
  const stage = st.project?.stage ?? "story";
  const addShot = (e: React.FormEvent) => {
    e.preventDefault();
    st.doing("Adding the shot…", async () => { const r = await api.importShot(id, from.trim()); setFrom(""); await st.reloadProject(); await st.open(id, r.shot); });
  };
  return (
    <>
      <Status st={st} />
      {st.project?.stage === "story" ? <Scenes id={id} /> : st.project?.stage === "characters" ? <CastList id={id} /> : st.project?.stage === "world" ? (
        <div className="part-body"><SetsList id={id} openShot={st.shot} />{isSet(st.shot) && <><h3>In this set</h3><Outline st={st} /></>}</div>
      ) : st.project?.stage === "animate" && st.project?.storyboard?.scenes?.length ? (
        <div className="part-body"><ShotsList id={id} open={st.shot} />{st.shot && !isSet(st.shot) && <><h3>In this shot</h3><Outline st={st} /></>}</div>
      ) : (
      <div className="part-body">
        <StageNeeds stage={stage} stages={st.project?.stages} />
        <h3>Shots</h3>
        <ul className="list">
          {st.project?.shots.map((s) => <li key={s.id}><button className={s.id === st.shot ? "on" : ""} onClick={() => st.open(id, s.id)}>{s.id}</button></li>)}
        </ul>
        <form className="add" onSubmit={addShot}>
          <input placeholder="Add a shot (.blend path)" value={from} onChange={(e) => setFrom(e.target.value)} />
          <button className="btn ghost" disabled={!from.trim() || !!st.busy}>Add</button>
        </form>
        <Outline st={st} />
      </div>
      )}
    </>
  );
}

/** The new-video wizard's three steps; a step already reached can be opened again. */
function WizardSteps({ id, step, story }: { id: string; step: StoryStep; story: Story }) {
  const at = ["topic", "story", "voice"].indexOf(step);
  const steps: [StoryStep, string][] = [["topic", story.brief.topic ? `Topic: ${story.brief.topic}` : "Find the topic"], ["story", "Write the story"], ["voice", "The voice"]];
  const go = (s: StoryStep) => api.writeStory(id, { step: s }).catch(() => {});
  return (
    <ol className="wizard-steps">
      {steps.map(([s, label], i) => (
        <li key={s} className={i === at ? "on" : i < at ? "done" : ""}>
          {i !== at && (i < at || (s === "voice" && story.storyboard.lines.length) || (s === "story" && story.brief.topic))
            ? <button className="linkish" onClick={() => go(s)}>{label}</button> : label}
        </li>
      ))}
    </ol>
  );
}

/** In the Story stage, the left panel lists the scenes and their shots (the board is in the middle). */
function Scenes({ id }: { id: string }) {
  const { story } = useStory(id);
  const sb = story?.storyboard;
  const step = story?.brief.step;
  if (story && step === "topic") {
    const starred = story.brief.topics.filter((t) => t.starred);
    return (
      <div className="part-body">
        <WizardSteps id={id} step="topic" story={story} />
        <h3>Starred <span className="muted">{starred.length}</span></h3>
        {!starred.length && <p className="muted small">Star the topics you like on the board to keep them here.</p>}
        <ul className="list">{starred.map((t) => <li key={t.id}><div className="scene-row"><strong>{t.title}</strong><span className="muted small">{t.angle}</span></div></li>)}</ul>
      </div>
    );
  }
  return (
    <div className="part-body">
      {story && step && <WizardSteps id={id} step={step} story={story} />}
      <h3>Scenes</h3>
      {!sb?.scenes.length && <p className="muted small">The scenes show here once the story has them.</p>}
      <ul className="list scenes">
        {sb?.scenes.map((sc) => (
          <li key={sc.id}><div className="scene-row"><strong>{sc.title || sc.id}</strong><span className="muted small">{sc.shots.length} shots · {Math.round(sc.shots.reduce((t, x) => t + x.seconds, 0))} s{sc.set ? ` · ${sc.set}` : ""}</span></div></li>
        ))}
      </ul>
      {story?.brief.hook && <><h3>The hook</h3><p className="small">{story.brief.hook}</p></>}
    </div>
  );
}

// ---------- right: the shot's controls, the inspector, Loranze Agent ----------

function Right({ st }: { st: Studio }) {
  const id = st.id, shot = st.shot;
  if (id && st.project?.stage === "story") return <StoryChat project={id} />;
  if (id && st.project?.stage === "characters") return <CastPanel id={id} />;
  const storyShots = st.project?.stage === "animate" && !!st.project?.storyboard?.scenes?.length;
  if (id && storyShots && (!shot || isSet(shot))) return <div className="part-body"><ShotHead id={id} shot={null} /></div>;
  if (id && st.project?.stage === "world" && !isSet(shot)) return <div className="part-body"><SetHead id={id} shot={null} /></div>;
  if (!id || !shot) {
    return (
      <div className="part-body welcome">
        <h2>Make a video</h2>
        <p className="muted">Open a project on the left. Its shot opens here in the middle, in Blender, exactly as it will look.</p>
        <p className="muted">Then click anything in the shot to change just that, by hand or by asking Loranze Agent.</p>
      </div>
    );
  }
  const off = !!st.busy;
  return (
    <>
      <header className="bar tools-bar">
        <button className="btn ghost" onClick={st.onUndo} disabled={off || !st.undoCount} title="Undo Loranze's last change (⌘Z)">Undo{st.undoCount ? ` (${st.undoCount})` : ""}</button>
        <button className="btn ghost" disabled={off} onClick={() => api.window(id, shot, { camera: true }).catch((e) => st.setErr(e.message))} title="Look through the shot camera">Camera</button>
        <button className="btn ghost" disabled={off || !st.m?.scene.camera} onClick={st.onCameraToView} title="Move the shot camera to where you are looking">Camera here</button>
        <span className="grow" />
        <button className="btn" disabled={off} onClick={st.onRender} title="Blender renders this frame through the shot camera">Render</button>
      </header>
      <Status st={st} />
      {isSet(shot) && <div className="part-body set-top"><SetHead id={id} shot={shot} /></div>}
      {storyShots && !isSet(shot) && <div className="part-body set-top"><ShotHead id={id} shot={shot} /></div>}
      {st.rendered && (
        <figure className="rendered-frame">
          <img src={st.rendered} alt="Blender's render of this frame" />
          <figcaption className="small muted">Frame {st.frame} · <a href={st.rendered} target="_blank" rel="noreferrer">open</a> · <button className="linkish" onClick={() => st.setRendered(null)}>close</button></figcaption>
        </figure>
      )}
      <div className="part-body">
        <Inspector entry={st.entry} onSet={st.onSet} busy={off} onSelect={(oid) => st.pick(oid)} parentName={st.entry?.parent ? st.names[st.entry.parent] : undefined} />
      </div>
      <AiPanel project={id} shot={shot} selected={st.selected} selectedName={st.entry?.name ?? st.selected ?? undefined}
        onUndo={st.onUndo} onDone={() => {}} />
    </>
  );
}

// ---------- bottom: the timeline ----------

function Bottom({ st }: { st: Studio }) {
  if (st.id && st.project?.stage === "characters") return <div className="part-body"><p className="muted small">Characters: pick one on the left; Blender shows it here in the middle. Change its look on the right, by hand or by asking Loranze Agent.</p></div>;
  if (!st.m) return <div className="part-body"><p className="muted small">The shot's timeline shows here.</p></div>;
  const m = st.m;
  return (
    <div className="part-body bottom">
      <Status st={st} />
      <Timeline m={m} frame={st.frame ?? m.scene.frame_start} onSeek={st.onSeek} playing={st.playing} onPlay={st.togglePlay}
        selected={st.selected} onSelect={(oid) => st.pick(oid)} names={st.names} onEdit={st.onEdit} busy={!!st.busy}
        parentOf={(oid) => { const p = m.objects.find((o) => o.id === oid)?.parent; return p ? st.names[p] : undefined; }} />
    </div>
  );
}

// ---------- the app page: the page bar, and the pages that don't need the 3D view ----------

/** The pages that cover Blender's window (the core lays the window out the same way: shots.ts frameFull). */
const isFull = (st: Studio) => !st.id || st.overview || st.project?.stage === "story" || st.project?.stage === "studio";

/** Story as a page: Loranze Agent on the left, the story being designed on the right (director mode). */
function StoryPage({ st }: { st: Studio }) {
  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
      <StoryChat project={st.id!} />
      <div className="min-h-0">
        <StoryBoard id={st.id!} title={st.project?.title ?? st.id!} frame={st.project?.frame} />
      </div>
    </div>
  );
}

function Frame({ st }: { st: Studio }) {
  const id = st.id, stage = st.project?.stage;
  const threeD = !!id && !isFull(st);
  // home: its own two columns, the logo in the left one, no page bar
  if (!id) return <div className="frame"><main className="frame-body"><Swap id="home" className="swap"><Home onOpen={(p, over) => st.open(p, null, over)} theme={st.theme} /></Swap></main></div>;
  const body = st.overview ? <Overview id={id} title={st.project?.title ?? id} prod={st.prod} frame={st.project?.frame} onStage={st.onStage} />
      : stage === "story" ? <StoryPage st={st} />
        : stage === "studio" ? <StudioBoard id={id} title={st.project?.title ?? id} frame={st.project?.frame} /> : null;
  return (
    <div className={`frame ${threeD ? "strip" : ""}`}>
      <PageBar title={id ? st.project?.title ?? id : undefined} stage={stage} overview={st.overview} prod={st.prod} theme={st.theme}
        onHome={id ? () => st.open(null) : undefined} onOverview={st.onOverview} onStage={st.onStage} busy={!!st.busy}
        onFullBlender={threeD && st.shot ? () => api.window(id!, st.shot!, { simple: false }).catch((e) => st.setErr(e.message)) : undefined} />
      {body && <main className="frame-body"><Swap id={st.overview ? "overview" : stage ?? ""} className="swap">{body}</Swap></main>}
    </div>
  );
}

/**
 * In a browser there is no Blender viewport in the middle (Blender's own window has it), so show the next best thing:
 * the latest picture of what's open (a character's portrait, a set's or a shot's last render), marked while Loranze
 * AI is working on it in Blender and refreshed when it's done. One click renders the frame under the playhead.
 */
function BrowserViewer({ st }: { st: Studio }) {
  const id = st.id, stage = st.project?.stage;
  // what's open belongs to this stage? (a set left open from World isn't Animate's, a shot isn't World's)
  const shot = !st.shot ? null : stage === "world" ? (isSet(st.shot) ? st.shot : null) : stage === "animate" || stage === "studio" ? (isSet(st.shot) ? null : st.shot) : st.shot;
  const [v, setV] = useState(() => Date.now())   // never 0: a reload must not get the browser's old copy;
  const [working, setWorking] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => { setWorking(null); setMissing(false); }, [id, shot]);
  useEffect(() => onEvent((ev) => {
    if (!id || !("project" in ev) || ev.project !== id) return;
    if (ev.type === "ai" && ev.shot === shot) {
      if (ev.phase === "start") setWorking("Loranze Agent is working on this in Blender…");
      else if (ev.phase === "step") setWorking(ev.say || "Loranze Agent is working on this in Blender…");
      else if (ev.phase === "done" || ev.phase === "error") {
        setWorking(null);
        // a set's picture is made by the service after its turn; a shot's is made here
        if (ev.phase === "done" && shot && !isSet(shot)) {
          setWorking("Rendering its picture in Blender…");
          api.preview(id, shot).then(() => { setMissing(false); setV(Date.now()); setWorking(null); })
            .catch((e) => setWorking(`Couldn't render its picture: ${(e as Error).message}. Try “Render this frame”.`));
        }
      }
    }
    if (ev.type === "sets" && ev.phase === "built") { setMissing(false); setV(Date.now()); }
  }), [id, shot]);
  if (stage === "characters" && id) return <CastViewer id={id} />;
  const src = (shot ? st.rendered : null) ?? (id && shot ? `/files/${id}/${shot}/previews/frame.png?v=${v}` : null);
  useEffect(() => { setMissing(false); }, [src]);   // a new picture: try it, even if the last one wasn't there
  return (
    <div className="viewer browser-viewer">
      {src && !missing
        ? <img key={src} src={src} alt="The latest picture of this shot" onError={() => setMissing(true)} onLoad={() => setMissing(false)} />
        : <p className="muted small">{shot ? "No picture of this yet. Render one, or build it with Loranze Agent." : "Pick a place or a shot on the left."}</p>}
      {working && <p className="browser-working">{!working.startsWith("Couldn't") && <span className="dot" />}{working}</p>}
      <div className="browser-viewer-bar">
        <span className="muted small">The live 3D view is in Blender's window. This is its latest render.</span>
        {shot && <button className="btn ghost" disabled={!!st.busy} onClick={st.onRender}>Render this frame</button>}
      </div>
    </div>
  );
}

/** The Characters stage in a browser: the selected character's portrait, big. */
function CastViewer({ id }: { id: string }) {
  const { state } = useCast(id);
  const c = state?.cast.find((x) => x.id === state.selected);
  const src = c?.item?.thumb ? `/thumbs/${id}/${c.id}.png?v=${c.item.version}` : null;
  return (
    <div className="viewer browser-viewer">
      {src ? <img src={src} alt={c?.name ?? ""} /> : <p className="muted small">{c ? `${c.name} isn't made yet.` : "Pick a character on the left."}</p>}
      <div className="browser-viewer-bar"><span className="muted small">The live 3D view is in Blender's window.</span></div>
    </div>
  );
}

export function App() {
  const st = useStudio();
  if (PART === "frame") return <Frame st={st} />;
  if (PART === "left") return <div className="part left"><Left st={st} /></div>;
  if (PART === "right") return <div className="part right"><Right st={st} /></div>;
  if (PART === "bottom") return <div className="part bottom"><Bottom st={st} /></div>;
  // in a browser: the app page, and under its bar the editor's three parts (the 3D view is Blender's own window)
  if (isFull(st)) return <Frame st={st} />;
  return (
    <div className="whole-app">
      <Frame st={st} />
      <div className="whole">
        <div className="part left"><Left st={st} /></div>
        <div className="centre">
          <BrowserViewer st={st} />
          <div className="part bottom"><Bottom st={st} /></div>
        </div>
        <div className="part right"><Right st={st} /></div>
      </div>
    </div>
  );
}
