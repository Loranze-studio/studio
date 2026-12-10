// The Animate stage (docs/PIPELINE.md): every shot card becomes a Blender shot. Loranze assembles it (its set and
// characters from the library, a camera, the length, the voice), then Loranze Agent acts it out in Blender's window.
// Afterwards it's an ordinary shot: click anything, change it by hand or by asking, scrub the timeline, undo.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import type { AnimateShot, AnimateState } from "./types.ts";

type SetErr = (e: string | null) => void;
const message = (e: unknown) => (e as Error).message;

export function useAnimate(id: string) {
  const [state, setState] = useState<AnimateState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setState(null);
    api.animate(id).then(setState).catch((e) => setErr(e.message));
    return onEvent((ev) => {
      if (ev.type !== "animate" || ev.project !== id) return;
      setState(ev.animate);
      if (ev.phase === "error") setErr(`${ev.shot}: ${ev.message}`);
    });
  }, [id]);
  return { state, err, setErr };
}

const pic = (id: string, s: AnimateShot) => (s.preview ? `/files/${id}/${s.id}/previews/frame.png?v=${s.version}` : undefined);
const statusOf = (s: AnimateShot) => s.making ? "Putting it together…" : s.missing.length ? `Needs ${s.missing.join(", ")}` : !s.made ? "Not made yet" : s.animated ? "Acted ✓" : "Still: nothing moves yet";

/** Left: the shots, scene by scene. */
export function ShotsList({ id, open }: { id: string; open: string | null }) {
  const { state, err, setErr } = useAnimate(id);
  if (!state) return <p className="muted small">{err ?? "Opening the shots…"}</p>;
  const ready = state.shots.filter((s) => !s.made && !s.missing.length);
  const go = (s: AnimateShot) => api.openAnimateShot(id, s.id).catch((e) => setErr(e.message));
  const scenes: { id: string; title: string; shots: AnimateShot[] }[] = [];
  for (const s of state.shots) { if (scenes.at(-1)?.id !== s.scene) scenes.push({ id: s.scene, title: s.sceneTitle, shots: [] }); scenes.at(-1)!.shots.push(s); }
  return (
    <>
      {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
      <Guide id={id} state={state} ready={ready} setErr={setErr} />
      {scenes.map((sc) => (
        <div key={sc.id}>
          <h3>{sc.title || sc.id}</h3>
          <ul className="cast-list shots">
            {sc.shots.map((s) => (
              <li key={s.id} className={open === s.id ? "on" : ""}>
                <button onClick={() => go(s)} disabled={!!s.missing.length || s.making} title={s.what}>
                  {pic(id, s) ? <img src={pic(id, s)} alt="" /> : <span className="cast-blank">{s.id}</span>}
                  <span className="cast-text">
                    <strong>{s.id} · {s.seconds} s</strong>
                    <span className="small clamp">{s.what || "(no description)"}</span>
                    <span className={`small ${s.missing.length ? "danger" : "muted"}`}>{statusOf(s)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

/**
 * The Animate stage in three steps, with where the video is: make the shots (seconds, no AI), act them out (Loranze
 * AI, every shot in a row with one button), then play them. The next step is the big button.
 */
function Guide({ id, state, ready, setErr }: { id: string; state: AnimateState; ready: AnimateShot[]; setErr: SetErr }) {
  const shots = state.shots;
  const made = shots.filter((s) => s.made).length;
  const acted = shots.filter((s) => s.animated).length;
  const blocked = shots.filter((s) => s.missing.length).length;
  const q = state.queue;
  const step = made < shots.length - blocked ? 1 : acted < made ? 2 : 3;
  const run = (fn: () => Promise<unknown>) => fn().catch((e) => setErr(message(e)));
  return (
    <div className="guide">
      <ol className="guide-steps">
        <li className={step === 1 ? "on" : "done"}><strong>Make the shots</strong> <span className="muted small">{made} of {shots.length}: each shot's set, characters and camera, put together (seconds, no AI)</span></li>
        <li className={step === 2 ? "on" : step > 2 ? "done" : ""}><strong>Act them out</strong> <span className="muted small">{acted} of {shots.length}: Loranze Agent makes them move (the camera, walking, faces, gestures)</span></li>
        <li className={step === 3 ? "on" : ""}><strong>Play</strong> <span className="muted small">open a shot and press ▶ (Space) under it</span></li>
      </ol>
      {q ? (
        <div className="queue">
          <p className="busy small">Animating {q.current ?? "…"} ({q.done + 1} of {q.total}). Watch it in Blender.</p>
          <button className="btn ghost small-btn" disabled={q.stopping} onClick={() => run(() => api.stopAnimateAll(id))}>{q.stopping ? "Stopping after this shot…" : "Stop after this shot"}</button>
        </div>
      ) : step === 1 && ready.length ? (
        <button className="btn wide" onClick={() => run(() => api.makeShots(id))}>Make the {ready.length} shot{ready.length === 1 ? "" : "s"}</button>
      ) : acted < made ? (
        <button className="btn wide" onClick={() => run(() => api.animateAll(id))}
          title="Loranze Agent acts out every shot that doesn't move yet, one after another (a few minutes each), live in Blender. You can stop any time.">
          ✦ Animate everything ({made - acted} shot{made - acted === 1 ? "" : "s"})</button>
      ) : null}
      {step === 2 && !q && <p className="muted small">A few minutes a shot. Or act out one shot: pick it below.</p>}
      {blocked > 0 && <p className="muted small">{blocked} shot{blocked === 1 ? "" : "s"} can't be made yet: see what they need below.</p>}
    </div>
  );
}

/** Right, above the editor: the open shot's card, and acting it out with Loranze Agent. */
export function ShotHead({ id, shot }: { id: string; shot: string | null }) {
  const { state, err, setErr } = useAnimate(id);
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);   // "Start over" throws work away: a second click
  const [playing, setPlaying] = useState(false);
  const [acting, setActing] = useState(false);   // Loranze Agent is working on this shot now
  useEffect(() => { setActing(false); }, [shot]);
  useEffect(() => onEvent((ev) => {
    if (ev.type === "frame" && (!("shot" in ev) || ev.shot === shot)) setPlaying(!!ev.playing);
    if (ev.type === "ai" && ev.project === id && ev.shot === shot) setActing(ev.phase !== "done" && ev.phase !== "error");
  }), [id, shot]);
  const s = state?.shots.find((x) => x.id === shot);
  if (!state) return null;
  if (!s) return <p className="muted small">Pick a shot on the left. Loranze puts it together from its card, then Loranze Agent acts it out here in Blender.</p>;
  const act = async () => {
    setBusy(true);
    try { await api.animateShot(id, s.id, ask.trim()); setAsk(""); } catch (e) { setErr(message(e)); } finally { setBusy(false); }
  };
  const remake = () => { if (!sure) { setSure(true); setTimeout(() => setSure(false), 4000); return; } setSure(false); return api.makeShot(id, s.id, true).then(() => api.openAnimateShot(id, s.id)).catch((e) => setErr(e.message)); };
  return (
    <div className="set-head">
      <h2>{s.id} <span className="muted small">{s.seconds} s · {s.setName ?? "no set"}{s.cast.length ? ` · ${s.cast.map((c) => c.name).join(", ")}` : ""}</span></h2>
      <p className="small">{s.what}</p>
      {s.camera && <p className="muted small">Camera: {s.camera}</p>}
      {s.lines.map((l) => <p key={l.id} className="small line-said"><span className="muted">{l.who}:</span> “{l.text}”</p>)}
      {s.made && (() => {
        const voiced = s.lines.filter((l) => l.seconds != null).length;
        const heard = [voiced ? `${voiced === s.lines.length ? "the voice" : `${voiced} of ${s.lines.length} lines`}` : s.lines.length ? "no voice yet (record it in Voice)" : "no lines", state.music ? "the music" : "no music"];
        const toggle = async () => {
          try {
            if (!playing) await api.frame(id, s.id, 1).catch(() => {});   // from the start of the shot
            const r = await api.play(id, s.id, !playing);
            setPlaying(r.playing);
          } catch (e) { setErr(message(e)); }
        };
        return (
          <div className="flex items-center gap-2.5 py-1">
            <button className="btn" onClick={toggle} title="Play the shot in Blender from the start, with its sound (Space plays from where the playhead is)">{playing ? "❚❚ Pause" : "▶ Play the shot"}</button>
            <span className="muted small">With {heard.join(" and ")}</span>
          </div>
        );
      })()}
      {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
      <div className="ask">
        {!s.animated && s.made && <p><strong>Nothing moves in this shot yet.</strong> It's put together (the set, the characters, the camera), but play shows a still picture until it's acted out.</p>}
        <p>{s.animated ? "Loranze Agent acted this shot. Ask for changes below, or act it out again from the card." : "Loranze Agent acts it out here in Blender: where everyone stands, the camera move, faces and gestures timed to the words. It takes a few minutes."}</p>
        <textarea rows={2} placeholder="Anything to add? (optional) e.g. “Alfie trips on the way”" value={ask} onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <div className="row-end">
          {s.made && <button className="btn ghost" disabled={acting || busy} onClick={remake} title="Put the shot together again from its card (what was done in it is lost)">{sure ? "Sure? Click again" : "Start over"}</button>}
          <button className="btn" disabled={busy || acting} onClick={act}>{busy ? "Starting…" : acting ? "Loranze Agent is on it…" : s.animated ? "✦ Act it out again" : "✦ Act it out with Loranze Agent"}</button>
        </div>
      </div>
    </div>
  );
}
