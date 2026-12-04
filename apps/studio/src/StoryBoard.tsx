// The Story board (the Story stage, over Blender's 3D view), a wizard in two steps. 1: the topic cards Loranze AI
// found (scored, with sources); pick one to name the video and go on. 2: the brief, the hook, the script and the
// shots. Loranze AI writes it from the conversation (the right panel); everything here can also be changed by hand.
// Each change is saved when you leave the field, and is one step of the Story's Undo.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { VoiceBoard } from "./VoiceBoard.tsx";
import type { Line, Scene, Story, StoryChange, StoryShot, TopicCard } from "@loranze/core/types";

/** What a board gets to change the story with. */
export interface StoryTools {
  story: Story | null;
  save: (update: StoryChange) => Promise<void>;
  undo: () => Promise<void>;
  err: string | null;
  setErr: (e: string | null) => void;
}

/** The project's story, kept up to date as the AI or another panel changes it. */
export function useStory(id: string): StoryTools {
  const [story, setStory] = useState<Story | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setStory(null);
    if (!id) return;
    api.story(id).then(setStory).catch((e) => setErr(e.message));
    return onEvent((ev) => { if (ev.type === "story" && ev.project === id) setStory(ev.story); });
  }, [id]);
  const save = (update: StoryChange) => api.writeStory(id, update).then(setStory).catch((e) => setErr(e.message));
  const undo = () => api.storyUndo(id).then(setStory).catch((e) => setErr(e.message));
  return { story, save, undo, err, setErr };
}

/** A text field that saves when you leave it (only if it changed). */
type FieldProps = { value: string | null | undefined; onSave: (v: string) => void; multi?: boolean; placeholder?: string; className?: string; title?: string };
function Field({ value, onSave, multi = false, ...rest }: FieldProps) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  const done = () => { if (v !== (value ?? "")) onSave(v); };
  const keys = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => { e.stopPropagation(); if (e.key === "Enter" && !multi) e.currentTarget.blur(); };
  return multi
    ? <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={keys} rows={2} {...rest} />
    : <input value={v} onChange={(e) => setV(e.target.value)} onBlur={done} onKeyDown={keys} {...rest} />;
}

const nextId = (taken: Set<string>, prefix: string) => { let i = 1; while (taken.has(`${prefix}${i}`)) i++; return `${prefix}${i}`; };

export function StoryBoard({ id, title }: { id: string; title: string }) {
  const { story, save, undo, err, setErr } = useStory(id);
  if (!story) return <div className="board"><p className="muted">{err ?? "Opening the story…"}</p></div>;
  if (story.brief.step === "topic") return <TopicBoard id={id} story={story} save={save} undo={undo} err={err} setErr={setErr} />;
  if (story.brief.step === "voice") return <VoiceBoard id={id} story={story} save={save} setErr={setErr} />;
  const { brief, storyboard: sb } = story;
  const lines: Record<string, Line> = Object.fromEntries(sb.lines.map((l) => [l.id, l]));
  const total = sb.scenes.flatMap((s) => s.shots).reduce((t, s) => t + s.seconds, 0);
  const setSb = (next: NonNullable<StoryChange["storyboard"]>) => save({ storyboard: next });
  const setScene = (i: number, sc: Scene) => setSb({ ...sb, scenes: sb.scenes.map((x, j) => (j === i ? sc : x)) });
  const setShot = (i: number, k: number, sh: StoryShot) => setScene(i, { ...sb.scenes[i], shots: sb.scenes[i].shots.map((x, j) => (j === k ? sh : x)) });
  const moveShot = (i: number, k: number, by: number) => {
    const shots = [...sb.scenes[i].shots], to = k + by;
    if (to < 0 || to >= shots.length) return;
    [shots[k], shots[to]] = [shots[to], shots[k]];
    setScene(i, { ...sb.scenes[i], shots });
  };
  const addShot = (i: number) => {
    const taken = new Set(sb.scenes.flatMap((s) => s.shots.map((x) => x.id)));
    const sc = sb.scenes[i];
    let n = sc.shots.length + 1, sid = `${sc.id}-${String(n).padStart(2, "0")}`;
    while (taken.has(sid)) sid = `${sc.id}-${String(++n).padStart(2, "0")}`;
    setScene(i, { ...sc, shots: [...sc.shots, { id: sid, seconds: 3, what: "", cast: [], camera: "", lines: [] }] });
  };
  const addScene = () => {
    const sid = nextId(new Set(sb.scenes.map((s) => s.id)), "s");
    setSb({ ...sb, scenes: [...sb.scenes, { id: sid, title: "", shots: [] }] });
  };
  const setLine = (lid: string, patch: Partial<Line>) => setSb({ ...sb, lines: sb.lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)) });
  const addLine = () => setSb({ ...sb, lines: [...sb.lines, { id: nextId(new Set(sb.lines.map((l) => l.id)), "n"), who: "narrator", text: "…" }] });
  const removeLine = (lid: string) => setSb({
    scenes: sb.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((sh) => ({ ...sh, lines: sh.lines.filter((x) => x !== lid) })) })),
    lines: sb.lines.filter((l) => l.id !== lid),
  });

  return (
    <div className="board">
      <header className="board-head">
        <button className="btn ghost" onClick={() => save({ step: "topic" })} title="Back to the topic ideas">← Topics</button>
        <h1>{title}</h1>
        <span className="grow" />
        <span className="muted small">{sb.scenes.length} scene{sb.scenes.length === 1 ? "" : "s"} · {sb.scenes.flatMap((s) => s.shots).length} shots · {Math.round(total)} s{brief.seconds ? ` of ${brief.seconds}` : ""}</span>
        <button className="btn ghost" onClick={undo} disabled={!story.undo} title="Put the story back as it was before its last change">Undo{story.undo ? ` (${story.undo})` : ""}</button>
        <button className="btn" onClick={() => save({ step: "voice" })} disabled={!sb.lines.length} title="Step 3: record the script with ElevenLabs voices, and play the storyboard">Next: Voice →</button>
      </header>
      {err && <p className="danger banner" onClick={() => setErr(null)}>{err}</p>}

      <section className="board-brief">
        <label>Topic<Field value={brief.topic} placeholder="What is the video about?" onSave={(v) => save({ brief: { topic: v } })} /></label>
        <label>For<Field value={brief.audience} placeholder="Who is it for?" onSave={(v) => save({ brief: { audience: v } })} /></label>
        <label className="wide" title="The one surprising fact or question the whole video is built around">The catch<Field value={brief.catch} placeholder="The surprising fact or the tension" onSave={(v) => save({ brief: { catch: v } })} /></label>
        <label>Length (s)<Field value={brief.seconds ? String(brief.seconds) : ""} placeholder="60" onSave={(v) => save({ brief: { seconds: Number(v) || null } })} /></label>
        <label className="full" title="Your own rules for this video: Loranze AI always follows them">Requirements<Field multi value={brief.notes} placeholder="Tone, style, must-haves: “lighter and funnier”, “end on a question”, “no gore”" onSave={(v) => save({ brief: { notes: v } })} /></label>
      </section>
      <div className="draft-row">
        <button className="btn" onClick={() => api.draftStory(id).catch((e) => setErr(e.message))}
          title="Loranze AI writes three hooks, the script and every shot from the brief above, in one go">
          {sb.scenes.length || sb.lines.length ? "Redraft the whole story" : "Draft the whole story"}</button>
        <span className="muted small">From the brief above. Undo puts the previous draft back.</span>
      </div>

      <h3>The hook <span className="muted" title="The first ~2 seconds: what we see and the first words said. It decides whether people keep watching. Shot 1 shows it.">· the first 2 seconds, shot 1 shows it</span></h3>
      {!!brief.hooks.length && (
        <ul className="hooks">
          {brief.hooks.map((h, i) => (
            <li key={i}><button className={`hook ${h === brief.hook ? "on" : ""}`} onClick={() => save({ hook: h })} title="Use this hook">{h}</button></li>
          ))}
        </ul>
      )}
      <Field multi value={brief.hook} className="hook-text" placeholder={brief.hooks.length ? "Pick one above, or write your own" : "Loranze AI offers three hooks once it knows the topic and the catch"} onSave={(v) => save({ hook: v })} />

      <h3>Script <span className="muted">{sb.lines.length}</span></h3>
      <ol className="script">
        {sb.lines.map((l) => (
          <li key={l.id}>
            <span className="tl-chip">{l.id}</span>
            <Field value={l.who} className="who" onSave={(v) => setLine(l.id, { who: v })} />
            <Field multi value={l.text} className="line-text" onSave={(v) => setLine(l.id, { text: v })} />
            <button className="linkish" onClick={() => removeLine(l.id)} title="Remove this line">✕</button>
          </li>
        ))}
      </ol>
      <button className="btn ghost small-btn" onClick={addLine}>Add a line</button>

      <h3>Scenes and shots</h3>
      {sb.scenes.map((sc, i) => (
        <section key={sc.id} className="scene">
          <div className="scene-head">
            <span className="tl-chip">{sc.id}</span>
            <Field value={sc.title} className="scene-title" placeholder="Scene title" onSave={(v) => setScene(i, { ...sc, title: v })} />
            <label className="small muted">set <Field value={sc.set ?? ""} className="set" placeholder="place-id" onSave={(v) => setScene(i, { ...sc, set: v || undefined })} /></label>
          </div>
          <ul className="shots">
            {sc.shots.map((sh, k) => (
              <li key={sh.id} className={`shot-card ${i === 0 && k === 0 ? "hook-shot" : ""}`}>
                <div className="shot-top">
                  <strong className="small">{sh.id}</strong>
                  {i === 0 && k === 0 && <span className="chip" title="The first shot is the hook: it decides whether people keep watching">Hook shot</span>}
                  <Field value={String(sh.seconds)} className="secs" title="Seconds" onSave={(v) => setShot(i, k, { ...sh, seconds: Number(v) || sh.seconds })} /><span className="muted small">s</span>
                  <span className="grow" />
                  <button className="linkish" onClick={() => moveShot(i, k, -1)} disabled={k === 0} title="Earlier">←</button>
                  <button className="linkish" onClick={() => moveShot(i, k, 1)} disabled={k === sc.shots.length - 1} title="Later">→</button>
                  <button className="linkish" onClick={() => setScene(i, { ...sc, shots: sc.shots.filter((_, j) => j !== k) })} title="Remove this shot">✕</button>
                </div>
                <Field multi value={sh.what} placeholder="What we see" onSave={(v) => setShot(i, k, { ...sh, what: v })} />
                <Field value={sh.camera} placeholder="Camera" className="small" onSave={(v) => setShot(i, k, { ...sh, camera: v })} />
                <Field value={sh.cast.join(", ")} placeholder="Who's in it (pip, mo)" className="small" onSave={(v) => setShot(i, k, { ...sh, cast: v.split(",").map((x) => x.trim()).filter(Boolean) })} />
                {!!sh.lines.length && <p className="small shot-lines">{sh.lines.map((lid) => <span key={lid} title={lines[lid]?.text}>“{lines[lid]?.text}”</span>)}</p>}
              </li>
            ))}
            <li><button className="shot-card add-shot" onClick={() => addShot(i)}>+ shot</button></li>
          </ul>
        </section>
      ))}
      <button className="btn ghost small-btn" onClick={addScene}>Add a scene</button>
      {!sb.scenes.length && !sb.lines.length && <p className="muted">Tell Loranze AI (on the right) what the video is about. It asks about the audience, the catch and the hook, then writes the script and the shots here.</p>}
    </div>
  );
}

const SCORES: [keyof TopicCard["scores"], string, string][] = [["hook", "Hook", "How strong the curiosity is in the first 2 seconds"],
  ["style", "Style", "How well it suits this project's style"], ["demand", "Demand", "Evidence people want it now"]];
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

/** Step 1 of the wizard: the topics Loranze AI found, scored. Star the ones you like; use one to go on. */
function TopicBoard({ id, story, save, undo, err, setErr }: StoryTools & { id: string; story: Story }) {
  const topics = [...story.brief.topics].sort((a, b) => (b.starred ? 1 : 0) - (a.starred ? 1 : 0));
  const use = (t: TopicCard) => api.chooseTopic(id, t.id).catch((e) => setErr(e.message));
  return (
    <div className="board">
      <header className="board-head">
        <div><p className="muted small wizard-kicker">New video · step 1 of 3</p><h1>Find the topic</h1></div>
        <span className="grow" />
        <button className="btn ghost" onClick={undo} disabled={!story.undo} title="Put the topics back as they were before the last change">Undo{story.undo ? ` (${story.undo})` : ""}</button>
      </header>
      {err && <p className="danger banner" onClick={() => setErr(null)}>{err}</p>}
      {!topics.length && (
        <div className="topic-empty">
          <p>Tell Loranze AI (on the right) what kind of videos you make, or just say “surprise me”.</p>
          <p className="muted">It searches the web for what's doing well right now, then suggests topics here, each scored for its hook, how well it suits the style, and demand.</p>
        </div>
      )}
      <ul className="topics">
        {topics.map((t) => (
          <li key={t.id} className={`topic-card ${t.starred ? "starred" : ""}`}>
            <div className="topic-top">
              <h2>{t.title}</h2>
              <button className={`star ${t.starred ? "on" : ""}`} onClick={() => save({ star: { id: t.id, on: !t.starred } })} title={t.starred ? "Unstar" : "Star: keep it while you look at others"}>{t.starred ? "★" : "☆"}</button>
            </div>
            {t.angle && <p className="topic-angle">{t.angle}</p>}
            <div className="scores">
              {SCORES.map(([k, label, tip]) => (
                <span key={k} className="score" title={`${tip}: ${t.scores[k]} of 5`}>
                  <span className="small muted">{label}</span>
                  <span className="dots">{[1, 2, 3, 4, 5].map((n) => <i key={n} className={n <= t.scores[k] ? "on" : ""} />)}</span>
                </span>
              ))}
            </div>
            {t.audience && <p className="small"><span className="muted">For:</span> {t.audience}</p>}
            {t.why && <p className="small topic-why">{t.why}</p>}
            {!!t.sources.length && <p className="small muted topic-sources">Sources: {t.sources.map((u) => <span key={u} title={u}>{host(u)}</span>)}</p>}
            <div className="row-end"><button className="btn" onClick={() => use(t)}>Use this topic →</button></div>
          </li>
        ))}
      </ul>
    </div>
  );
}
