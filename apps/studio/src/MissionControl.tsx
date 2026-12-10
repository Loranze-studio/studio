// Mission Control: what is being made for a video, read only from the project folder's production/ record
// (blender/loranze_core/production.py) and the stage files, so it can never disagree with the work.
// - PageBar: the bar across the top of every screen. Inside a stage: the way back to the Overview and the stage
//   you're in, with its state (the Overview is where you move between stages).
// - Overview: the project's home page (OpenMontage's board, the Loranze way): the stages, what's next, the script,
//   the shots, the video, and beside them what runs now, what finished and everything that happened.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { STAGE_NAMES } from "./StageBar.tsx";
import { ThemeToggle } from "./theme.tsx";
import { AnimatePresence, SPRING, Slider, Swap, motion } from "./motion.tsx";
import { Activity, Connections, tokens, TypeCard, Usage } from "./MissionPages.tsx";
import type { AnimateState, Production, RenderState, Stage, Story, ThemeMode, TypeReport, Work } from "./types.ts";

/** The production record of a project, read again whenever it (or a stage's files) changes. */
export function useProduction(id: string | null) {
  const [prod, setProd] = useState<Production | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    setProd(null);
    if (!id) return;
    // at most one read at a time; asked again while one runs → one more after it
    const f = { on: false, again: false, gone: false };
    const read = async () => {
      if (f.on) { f.again = true; return; }
      f.on = true;
      try { do { f.again = false; const p = await api.production(id); if (!f.gone) setProd(p); } while (f.again); }
      catch { /* the next change reads it again */ }
      finally { f.on = false; }
    };
    read();
    const stop = onEvent((ev) => {
      if (!("project" in ev) || ev.project !== id) return;
      if (["production", "stage", "story", "cast", "sets", "animate"].includes(ev.type)) read();
    });
    const t = setInterval(() => tick((n) => n + 1), 30_000);   // "4 min ago" moves on
    return () => { f.gone = true; stop(); clearInterval(t); };
  }, [id]);
  return prod;
}

const STATUS: Record<Work["status"], string> = { running: "running", done: "finished", failed: "failed", stopped: "stopped", interrupted: "interrupted" };
export function ago(iso: string | undefined) {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  if (s < 7 * 86400) return `${Math.floor(s / 86400)} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
const took = (w: Work) => {
  if (!w.ended) return "";
  const s = Math.round((Date.parse(w.ended) - Date.parse(w.started)) / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
};
export const money = (usd: number) => (usd ? `$${usd < 1 ? usd.toFixed(3) : usd.toFixed(2)}` : "$0");

type StageState3 = "working" | "ready" | "todo";
type StageLook = { stage: Stage; state: StageState3; needs: string[]; running: Work[]; last: Work | undefined; open: boolean; waitsFor?: Stage };
export function stageLooks(prod: Production): StageLook[] {
  return prod.stages.map((s) => {
    const running = prod.running.filter((w) => w.stage === s.stage);
    return { stage: s.stage, state: running.length ? "working" : s.done ? "ready" : "todo", needs: s.needs, running, last: prod.recent.find((w) => w.stage === s.stage), open: s.open ?? true, waitsFor: s.waitsFor };
  });
}

/** One colour per petal, clockwise from the top: pink, amber, meadow, mint, cloud blue, violet (as the web Loranze). */
const PETALS = ["#ff78c5", "#ffd05b", "#8fd06a", "#9bf1cd", "#bfe1fb", "#7458d0"];

/** Loranze's mark: a six-petal flower in colourful petals on a sky-blue tile, its centre see-through, outlined in white.
 * `spin`: Loranze's loading sign: the flower turns inside the tile, the tile stays still (Loranze Agent at work). */
export function LogoMark({ size = 26, spin = false }: { size?: number; spin?: boolean }) {
  return (
    <svg className="brand-mark" width={size} height={size} style={{ width: size, height: size }} viewBox="0 0 40 40" aria-hidden="true">
      <defs>
        <linearGradient id="loranze-mark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3195e0" /><stop offset="1" stopColor="#49a9f3" /></linearGradient>
        <mask id="loranze-mark-centre"><rect width="40" height="40" fill="#fff" /><circle cx="20" cy="20" r="3.8" fill="#000" /></mask>
      </defs>
      <rect x="1" y="1" width="38" height="38" rx="12" fill="url(#loranze-mark)" />
      <g mask="url(#loranze-mark-centre)">
        <g className={spin ? "logo-spin" : undefined}>
          {PETALS.map((fill, i) => <ellipse key={i} cx="20" cy="12.5" rx="4.6" ry="6.4" fill={fill} stroke="#fff" strokeWidth="1.2" transform={`rotate(${i * 60} 20 20)`} />)}
        </g>
      </g>
      <circle cx="20" cy="20" r="3.8" fill="none" stroke="#fff" strokeWidth="1.2" />
    </svg>
  );
}

/** Loranze Agent is working: the logo with its flower turning. Use it wherever Loranze Agent is busy. */
export const LoranzeLoading = ({ size = 16 }: { size?: number }) => <LogoMark size={size} spin />;

/** Loranze's mark and name. */
export function Brand({ onClick, big }: { onClick?: () => void; big?: boolean }) {
  const inner = <><LogoMark size={big ? 44 : 26} /><span className="wordmark" style={big ? { fontSize: 34 } : undefined}>Loranze</span></>;
  return onClick ? <button className="brand-btn" onClick={onClick} title="Your projects">{inner}</button> : <span className="brand-btn" style={big ? { gap: 12, margin: 0, padding: 0 } : undefined}>{inner}</span>;
}

/** The dot that says a stage's state: running (pulsing), ready (a tick), to do (an empty ring). */
function StateDot({ state }: { state: StageState3 }) {
  if (state === "working") return <span className="sdot working" aria-label="working" />;
  if (state === "ready") return (
    <span className="sdot ready" aria-label="ready"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6.3l2 2 4-4.3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
  );
  return <span className="sdot todo" aria-label="to do" />;
}

export interface PageBarProps {
  title?: string;
  stage?: Stage;
  overview?: boolean;
  prod?: Production | null;
  theme: ThemeMode;
  onHome?: () => void;
  onOverview?: () => void;
  onStage?: (s: Stage) => void;
  onFullBlender?: () => void;
  busy?: boolean;
}

/** The bar across the top: on the projects, the name and the theme; inside a project, its pages. */
export function PageBar({ title, stage, overview, prod, theme, onHome, onOverview, onStage, onFullBlender, busy }: PageBarProps) {
  const looks = prod ? stageLooks(prod) : [];
  const running = prod?.running ?? [];
  return (
    <header className="pagebar">
      <Brand onClick={onHome} />
      {title !== undefined && (
        <>
          <span className="pb-sep" aria-hidden="true">/</span>
          <span className="pb-title" title={title}>{title}</span>
          {/* no stage tabs: the Overview is where you move between stages; inside one, the way back and where you are */}
          <AnimatePresence mode="popLayout">
          {!overview && stage && (
            <motion.nav key="stage" className="pb-tabs" aria-label="Pages" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0, transition: SPRING.soft }} exit={{ opacity: 0, x: -10, transition: { duration: 0.12 } }}>
              <button className="pb-tab" onClick={onOverview} disabled={busy} title="Back to the project's overview: every stage, what's next">
                <span className="pb-label">← Overview</span>
              </button>
              <span className="pb-tab on" aria-current="page">
                <Slider group="pb-tab" />{looks.find((x) => x.stage === stage) && <StateDot state={looks.find((x) => x.stage === stage)!.state} />}<Swap id={stage} className="pb-label">{STAGE_NAMES[stage]}</Swap>
              </span>
            </motion.nav>
          )}
          </AnimatePresence>
        </>
      )}
      <span className="grow" />
      {running.length > 0 && (
        <button className="pb-live" onClick={onOverview} title={running.map((w) => w.label + (w.note ? `: ${w.note}` : "")).join("\n")}>
          <span className="live-dot" />
          <span className="pb-live-text">{running[0].label}{running[0].progress ? ` · ${running[0].progress.done}/${running[0].progress.total}` : ""}{running.length > 1 ? ` +${running.length - 1}` : ""}</span>
        </button>
      )}
      {onFullBlender && <button className="pb-ghost" onClick={onFullBlender} title="All of Blender: its menus, editors and workspaces. Its Loranze tab brings you back.">Full Blender</button>}
      <ThemeToggle mode={theme} />
    </header>
  );
}

const Lock = () => (
  <svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-label="Locked"><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></svg>
);

/** One piece of running work: what, how far, what it's doing now. */
function Running({ w }: { w: Work }) {
  const pct = w.progress?.total ? Math.round((w.progress.done / w.progress.total) * 100) : null;
  return (
    <li className="ov-run">
      <div className="ov-row"><span className="live-dot" /><strong className="clamp1">{w.label}</strong><span className="grow" /><span className="muted small nowrap">{ago(w.started)}</span></div>
      {pct != null && <div className="meter"><i style={{ width: `${pct}%` }} /></div>}
      {(w.note || w.progress) && <p className="muted small clamp2">{w.progress ? `${w.progress.done} of ${w.progress.total}` : ""}{w.progress && w.note ? " · " : ""}{w.note}</p>}
    </li>
  );
}

const HOW: Record<Stage, string> = {
  story: "The topic, the script and the voice.",
  characters: "Everyone in the story, built in Blender.",
  world: "A set for every scene.",
  animate: "Every shot, set up and acted.",
  studio: "The whole video, rendered.",
};

/** The project's home page. */
type McTab = "board" | "activity" | "usage" | "connections";
const MC_TABS: [McTab, string][] = [["board", "Board"], ["activity", "Activity"], ["usage", "Usage"], ["connections", "Connections"]];

export function Overview({ id, title, prod, frame, onStage }: { id: string; title: string; prod: Production | null; frame?: string; onStage: (s: Stage) => void }) {
  const [story, setStory] = useState<Story | null>(null);
  const [shots, setShots] = useState<AnimateState | null>(null);
  const [render, setRender] = useState<RenderState | null>(null);
  const [tab, setTab] = useState<McTab>("board");
  const [typed, setTyped] = useState<TypeReport | null>(null);
  useEffect(() => {
    let gone = false;
    const readShots = () => api.animate(id).then((a) => { if (!gone) setShots(a); }).catch(() => {});
    const readType = () => api.typeReport(id).then((r) => { if (!gone) setTyped(r); }).catch(() => {});
    api.story(id).then((s) => { if (!gone) setStory(s); }).catch(() => {});
    readType();
    readShots();
    api.render(id).then((r) => { if (!gone) setRender(r); }).catch(() => {});
    const stop = onEvent((ev) => {
      if (!("project" in ev) || ev.project !== id) return;
      if (ev.type === "story") { setStory(ev.story); readShots(); readType(); }
      else if (ev.type === "animate") setShots(ev.animate);
      else if (ev.type === "render") setRender(ev.render);
    });
    return () => { gone = true; stop(); };
  }, [id]);

  if (!prod) return <div className="ov"><p className="muted">Opening…</p></div>;
  const looks = stageLooks(prod);
  const sb = story?.storyboard;
  const all = shots?.shots ?? [];
  const seconds = Math.round(sb?.scenes.reduce((t, sc) => t + sc.shots.reduce((u, x) => u + x.seconds, 0), 0) ?? 0);
  const next = looks.find((s) => s.state === "todo");
  /** step by step: a stage opens once every stage before it is done */
  const can = (st: Stage) => { const l = looks.find((x) => x.stage === st); return !l || l.open; };
  const vertical = (frame ?? "9:16") === "9:16";
  const lineOf = Object.fromEntries((sb?.lines ?? []).map((l) => [l.id, l]));
  const who: Record<string, string> = Object.fromEntries((sb?.cast ?? []).map((c) => [c.id, c.name ?? c.id]));
  const final = render?.final;
  const video = final && (
    <section className="card ov-video">
      <div className="card-head"><h3>The video</h3><span className="muted small">{final.at ? `rendered ${ago(final.at)}` : ""}</span><span className="grow" />{can("studio") && <button className="btn-text" onClick={() => onStage("studio")}>Studio →</button>}</div>
      <video key={final.url} src={final.url} controls playsInline preload="metadata" className={vertical ? "tall" : ""} />
    </section>
  );
  const nShots = all.length || (sb?.scenes.reduce((n, sc) => n + sc.shots.length, 0) ?? 0);

  return (
    <div className="ov">
      <section className="ov-slate">
        <div className="ov-slate-main">
          <p className="kicker">Overview</p>
          <h1>{title}</h1>
          <div className="ov-chips">
            {sb && sb.scenes.length > 0 && <span className="badge">{sb.scenes.length} scenes · {nShots} shots</span>}
            {seconds > 0 && <span className="badge">{seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`}</span>}
            {typed?.type && <span className="badge">{typed.type.name}</span>}
            {frame && <span className="badge">{frame}</span>}
            {story?.brief.topic && story.brief.topic.trim().toLowerCase() !== title.trim().toLowerCase() && <span className="badge clamp1" title={story.brief.topic}>{story.brief.topic}</span>}
          </div>
        </div>
        <div className="ov-stats">
          <div className="ov-stat">
            <span className="kicker">Status</span>
            {prod.running.length ? <strong className="ov-live"><span className="live-dot" />Working</strong> : <strong>{next ? "Idle" : "Ready"}</strong>}
          </div>
          <button className="ov-stat cursor-pointer text-left font-sans text-ink" onClick={() => setTab("usage")} title="What Loranze Agent has used for this video so far (on the API, this is what it would cost)">
            <span className="kicker">AI spent</span>
            <strong>{money(prod.spent.ai_usd)}</strong>
          </button>
          <button className="ov-stat cursor-pointer text-left font-sans text-ink" onClick={() => setTab("usage")} title="Tokens sent to and written by the model, for this video">
            <span className="kicker">Tokens</span>
            <strong>{prod.spent.ai.aiTurns ? `${tokens(prod.spent.ai.input + prod.spent.ai.cacheRead + prod.spent.ai.cacheWrite)} ↑ ${tokens(prod.spent.ai.output)} ↓` : "—"}</strong>
          </button>
        </div>
      </section>

      <nav className="mt-6 mb-1 flex" aria-label="Mission Control">
        <div className="inline-flex gap-0.5 rounded-full bg-panel-soft p-[3px]">
          {MC_TABS.map(([t, label]) => (
            <button key={t} aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}
              className={`relative isolate cursor-pointer rounded-full border-0 bg-transparent px-4 py-1.5 font-sans text-[13.5px] transition-colors duration-150 ${tab === t ? "font-semibold text-mark-text" : "text-ink-soft hover:text-ink"}`}>
              {tab === t && <Slider group="mc-tab" className="absolute inset-0 -z-10 rounded-full bg-mark shadow-[0_1px_3px_rgba(120,110,0,.22)]" />}
              {label}
            </button>
          ))}
        </div>
      </nav>
      <Swap id={tab} className="mt-5">
        {tab === "activity" ? <Activity id={id} /> : tab === "usage" ? <Usage prod={prod} shots={nShots} /> : tab === "connections" ? <Connections /> : (
        <>
      <ol className="ov-rail" aria-label="Stages">
        {looks.map((s, i) => (
          <li key={s.stage} className={`ov-node ${s.state} ${s.stage === prod.stage ? "here" : ""} ${s.open ? "" : "locked"}`}>
            <button onClick={() => onStage(s.stage)} disabled={!s.open}
              title={s.open ? `Open ${STAGE_NAMES[s.stage]}` : `Opens once ${STAGE_NAMES[s.waitsFor!]} is done`}>
              <span className="ov-node-dot">{s.state === "ready" ? "✓" : s.state === "working" ? "" : !s.open ? <Lock /> : i + 1}</span>
              <span className="ov-node-name">{STAGE_NAMES[s.stage]}</span>
              <span className="ov-node-sub">
                {s.state === "working" ? s.running.map((w) => w.label + (w.progress ? ` · ${w.progress.done}/${w.progress.total}` : "")).join(", ")
                  : s.state === "ready" ? (s.last ? `${s.last.label} ${STATUS[s.last.status]} ${ago(s.last.ended)}` : HOW[s.stage])
                    : !s.open ? `After ${STAGE_NAMES[s.waitsFor!]}`
                      : `Needs ${s.needs.slice(0, 2).join(", ")}${s.needs.length > 2 ? ` +${s.needs.length - 2}` : ""}`}
              </span>
            </button>
          </li>
        ))}
      </ol>

      {next ? (
        <section className="ov-next book">
          <span className="book-tab"><span className="hl">Next</span></span>
          <div>
            <h2>{STAGE_NAMES[next.stage]}</h2>
            <p className="muted">{HOW[next.stage]} Still needed: {next.needs.slice(0, 4).join(", ")}{next.needs.length > 4 ? ` and ${next.needs.length - 4} more` : ""}.</p>
          </div>
          <button className="btn" onClick={() => onStage(next.stage)}>Open {STAGE_NAMES[next.stage]}</button>
        </section>
      ) : !final && (
        <section className="ov-next book">
          <span className="book-tab"><span className="hl">Next</span></span>
          <div><h2>Render the video</h2><p className="muted">Every stage is ready. Render all the shots, with the voice, into one video.</p></div>
          <button className="btn" onClick={() => onStage("studio")}>Open Studio</button>
        </section>
      )}

      <div className="ov-grid">
        <div className="ov-main">
          {final && !vertical && video}

          {all.length > 0 && (
            <section className="card">
              <div className="card-head"><h3>Shots</h3><span className="muted small">{all.filter((s) => s.animated).length} of {all.length} animated</span><span className="grow" />{can("animate") && <button className="btn-text" onClick={() => onStage("animate")}>Animate →</button>}</div>
              <ol className={`ov-strip ${vertical ? "tall" : ""}`}>
                {all.map((s) => {
                  const working = prod.running.some((w) => w.id === `shot-ai:${s.id}` || w.id === `make-shot:${s.id}`);
                  const state = working ? "working" : s.animated ? "animated" : s.made ? "made" : "todo";
                  return (
                    <li key={s.id} className={`ov-shot ${state}`} title={s.what}>
                      <div className="ov-shot-pic">
                        {s.preview ? <img src={`/files/${id}/${s.id}/previews/frame.png?v=${s.version}`} alt="" loading="lazy" /> : <span>{s.made ? "No preview" : "Not made"}</span>}
                        {working && <span className="ov-shot-live"><span className="live-dot" /></span>}
                      </div>
                      <div className="ov-row small"><strong>{s.id}</strong><span className="grow" /><span className={`tag ${state}`}>{{ working: "Working", animated: "Animated", made: "Set up", todo: "To make" }[state]}</span></div>
                      <p className="muted small clamp2">{s.what}</p>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}

          <section className="card ov-script">
            <div className="card-head"><h3>Script</h3>{sb && sb.lines.length > 0 && <span className="muted small">{sb.lines.length} lines</span>}<span className="grow" /><button className="btn-text" onClick={() => onStage("story")}>Story →</button></div>
            {!sb?.scenes.length ? <p className="muted">No script yet. The story is written in Story.</p> : (
              <div className="screenplay">
                {story?.brief.hook && <p className="sp-hook">“{story.brief.hook}”</p>}
                {sb.scenes.slice(0, 4).map((sc, i) => (
                  <div key={sc.id} className="sp-scene">
                    <p className="sp-slug">{i + 1}. {sc.title || sc.id}{sc.set ? ` · ${sc.set}` : ""}</p>
                    {sc.shots.flatMap((sh) => sh.lines).slice(0, 4).map((lid) => lineOf[lid] && (
                      <p key={lid} className="sp-line"><span className="sp-who">{who[lineOf[lid].who] ?? lineOf[lid].who}</span>{lineOf[lid].text}</p>
                    ))}
                  </div>
                ))}
                {sb.scenes.length > 4 && <p className="muted small">… {sb.scenes.length - 4} more scenes</p>}
              </div>
            )}
          </section>
        </div>

        <aside className="ov-side">
          {final && vertical && video}
          <TypeCard id={id} report={typed} />
          <section className="card">
            <div className="card-head"><h3>Now</h3></div>
            {prod.running.length ? <ul className="ov-list">{prod.running.map((w) => <Running key={w.id} w={w} />)}</ul> : <p className="muted small">Nothing running.</p>}
            {prod.blender.held && <p className="muted small ov-held">Blender stays on that work: {prod.blender.held}</p>}
          </section>
          <section className="card">
            <div className="card-head"><h3>Finished</h3><span className="muted small">{prod.recent.length || ""}</span></div>
            {!prod.recent.length && <p className="muted small">Nothing yet.</p>}
            <ul className="ov-list">
              {prod.recent.slice(0, 8).map((w) => (
                <li key={w.id + w.started} className="ov-done">
                  <div className="ov-row"><span className={`wdot ${w.status}`} /><span className="clamp1">{w.label}</span><span className="grow" /><span className={`tag ${w.status}`}>{STATUS[w.status]}</span></div>
                  <p className="muted small clamp2">{ago(w.ended)}{took(w) ? ` · ${took(w)}` : ""}{w.cost ? ` · ${money(w.cost)}` : ""}</p>
                  {w.error && <p className="danger small clamp2">{w.error}</p>}
                </li>
              ))}
            </ul>
          </section>
          <section className="card">
            <div className="card-head"><h3>Activity</h3></div>
            {!prod.events.length && <p className="muted small">Nothing yet.</p>}
            <ol className="ov-feed">
              {[...prod.events].reverse().slice(0, 40).map((e, i) => (
                <li key={e.t + i} className={e.kind}>
                  <time title={new Date(e.t).toLocaleString()}>{new Date(e.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                  <span>{e.text}</span>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
        </>
        )}
      </Swap>
    </div>
  );
}
