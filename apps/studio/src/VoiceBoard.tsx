// The Voice step (the wizard's step 3, over Blender's 3D view): a voice for each speaker, every line recorded by
// ElevenLabs with the time of each word, and the storyboard played through with the voice and word-by-word
// subtitles. Changing a line or a voice re-records only those lines; recording times the shots from the voice.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { useRoughRead, type StoryTools } from "./StoryBoard.tsx";
import type { MusicState, Story, Voice, VoiceLine, VoiceState } from "./types.ts";

const GAP = 0.25;   // the breath between lines (blender/loranze_core/voice.py)
const lineUrl = (p: string, l: VoiceLine) => `/audio/${p}/${l.id}.mp3?v=${l.seconds}`;
const musicUrl = (p: string, m: MusicState) => `/music/${p}.mp3?v=${encodeURIComponent(m.made?.at ?? "")}`;
const MUSIC_UNDER_VOICE = 0.3;   // the storyboard player's music level (the render mixes by the style's numbers)
/** A line as it's heard: delivery tags ([giggles]) aren't words. */
const spoken = (t: string) => t.replace(/\[[^[\]]{1,40}\]/g, "").replace(/\s{2,}/g, " ").trim();

/** The video's music: what's made, and making it (again). */
function useMusic(id: string, setErr: (e: string) => void) {
  const [music, setMusic] = useState<MusicState | null>(null);
  const load = () => api.music(id).then(setMusic).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    return onEvent((ev) => {
      if (!("project" in ev) || ev.project !== id || ev.type !== "music") return;
      load();
      if (ev.phase === "error") setErr(ev.message ?? "The music couldn't be made.");
    });
  }, [id]);
  const make = () => api.makeMusic(id).then(load).catch((e) => setErr(e.message));
  return { music, make };
}
type Progress = { done: number; total: number };

function useVoice(id: string) {
  const [state, setState] = useState<VoiceState | null>(null);
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);   // while recording
  const [err, setErr] = useState<string | null>(null);
  const load = () => api.voice(id).then(setState).catch((e) => setErr(e.message));
  useEffect(() => {
    load();
    api.voices().then((r) => setVoices(r.voices)).catch((e) => setErr(e.message));
    return onEvent((ev) => {
      if (!("project" in ev) || ev.project !== id) return;
      if (ev.type === "voice" && ev.voice) setState(ev.voice);
      else if (ev.type === "story") load();   // the script changed: lines may need recording again
      else if (ev.type === "voice-record") {
        if (ev.phase === "start" || ev.phase === "line") setProgress({ done: ev.done ?? 0, total: ev.total });
        if (ev.phase === "line") load();
        if (ev.phase === "done" || ev.phase === "error") { setProgress(null); load(); }
        if (ev.phase === "error") setErr(ev.message ?? "Recording stopped.");
      }
    });
  }, [id]);
  return { state, voices, progress: progress ?? state?.recording ?? null, err, setErr };
}

/** One sample player for the page: a voice's sample or a line. */
function useSample() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const play = (key: string, url: string) => {
    audio.current?.pause();
    if (playing === key) { setPlaying(null); return; }
    const a = new Audio(url);
    audio.current = a;
    a.onended = () => setPlaying(null);
    a.play().then(() => setPlaying(key)).catch(() => setPlaying(null));
  };
  useEffect(() => () => audio.current?.pause(), []);
  return { playing, play };
}

export function VoiceBoard({ id, story, save }: { id: string; story: Story; save: StoryTools["save"]; setErr?: StoryTools["setErr"] }) {
  const { state, voices, progress, err, setErr } = useVoice(id);
  const sample = useSample();
  const { music, make: makeMusic } = useMusic(id, (e) => setErr(e));
  const [player, setPlayer] = useState(false);
  const rough = useRoughRead(story.storyboard);
  if (!state) return <div className="board"><p className="muted">{err ?? "Opening the voice…"}</p></div>;
  const recordable = state.configured && state.toRecord > 0 && !progress;
  const record = () => api.recordVoice(id).catch((e) => setErr(e.message));
  const byId: Record<string, VoiceLine> = Object.fromEntries(state.lines.map((l) => [l.id, l]));
  const allRecorded = state.lines.length > 0 && state.toRecord === 0;

  return (
    <div className="board">
      <header className="board-head">
        <button className="btn ghost" onClick={() => save({ step: "story" })} title="Back to the story">← Story</button>
        <div><p className="muted small wizard-kicker">New video · step 3 of 3</p><h1>The voice</h1></div>
        <span className="grow" />
        {state.seconds > 0 && <span className="muted small">{state.seconds} s of voice</span>}
        {rough.at
          ? <button className="btn ghost" onClick={rough.stop}>■ Stop</button>
          : <button className="btn ghost" disabled={!story.storyboard.lines.length} onClick={rough.play} title="The whole script read out with the Mac's own voices: free, rough, no recording">▶ Rough read</button>}
        <button className="btn ghost" disabled={!state.lines.some((l) => l.status === "recorded")} onClick={() => setPlayer(true)}
          title="The shots in order, with the voice and subtitles">▶ Play the storyboard</button>
        <button className="btn" onClick={() => api.stage(id, "characters").catch((e) => setErr(e.message))}
          title={allRecorded ? "The story is done: on to the characters" : "The voice is optional: record it now or any time later (it's here in the Story stage)"}>
          {allRecorded ? "Next: Characters →" : "Skip for now: Characters →"}</button>
      </header>
      {(() => {
        // the recorded voice against the video's length: past it by more than a breath, say so here, where it's fixable
        const target = story.brief.seconds ?? 0, voiced = state.seconds;
        if (!target || voiced <= target * 1.08) return null;
        const words = story.storyboard.lines.reduce((n, l) => n + spoken(l.text).split(/\s+/).filter(Boolean).length, 0);
        const cut = Math.max(1, Math.round(words * (1 - target / voiced)));
        return (
          <div className="voice-long" role="status">
            <span><strong>The voice runs {voiced} s; the video is meant to be {target} s.</strong> This voice reads slower than
              the script was timed for. Cut about {cut} words, or choose a quicker voice above.</span>
            <button className="btn ghost" onClick={() => api.storyAi(id, `Tighter: the recorded voice runs ${voiced} s but the video is ${target} s. Cut about ${cut} words from the script so it fits ${target} s, keeping the hook, the facts and the ending.`).catch((e) => setErr(e.message))}>
              ✦ Make it fit {target} s</button>
          </div>
        );
      })()}
      {!allRecorded && state.lines.length > 0 && <p className="muted small">The voice is optional. You can go on without it and record it any time later, from Story → The voice.</p>}
      {err && <p className="danger banner" onClick={() => setErr(null)}>{err}</p>}
      {!state.configured && <p className="muted banner">No ElevenLabs key yet, so the real voices can't be recorded. <strong>▶ Rough read</strong> narrates the script with the Mac's own voices meanwhile. For the real ones, add <code>ELEVENLABS_API_KEY=…</code> to <code>~/Loranze/.env</code>.</p>}
      {rough.at && <p className="small">Reading: <strong>{story.storyboard.lines.find((l) => l.id === rough.at!.line)?.who}</strong> “{story.storyboard.lines.find((l) => l.id === rough.at!.line)?.text}”</p>}
      {!state.lines.length && <p className="muted">The story has no script yet. Write it in the Story step first.</p>}

      {state.lines.length > 0 && (
        <>
          <h3>Who speaks</h3>
          <ul className="cast-voices">
            {Object.entries(state.cast).map(([who, voice]) => {
              const v = voices?.find((x) => x.id === voice);
              return (
                <li key={who}>
                  <strong>{who}</strong>
                  <select value={voice ?? ""} disabled={!voices?.length || !!progress} onChange={(e) => api.setVoice(id, who, e.target.value).catch((x) => setErr(x.message))}>
                    {!voice && <option value="">Choose a voice…</option>}
                    {voices?.map((x) => <option key={x.id} value={x.id}>{x.name}{x.auto ? " (recommended narrator)" : ""}</option>)}
                  </select>
                  {v?.preview && <button className="btn ghost small-btn" onClick={() => sample.play(`v:${who}`, v.preview!)}>{sample.playing === `v:${who}` ? "■" : "▶"} Sample</button>}
                  {v?.about && <span className="muted small">{v.about}</span>}
                </li>
              );
            })}
          </ul>

          <div className="draft-row">
            {progress
              ? <><span className="busy">Recording {progress.done} of {progress.total}…</span><button className="btn ghost" onClick={() => api.stopVoice(id)}>Stop</button></>
              : <button className="btn" disabled={!recordable} onClick={record}
                  title="ElevenLabs speaks each line that's new or changed (it uses your ElevenLabs characters)">
                  {state.toRecord ? `Record ${state.toRecord} line${state.toRecord === 1 ? "" : "s"}` : "All lines recorded"}</button>}
            {!progress && state.toRecord > 0 && <span className="muted small">About {state.characters.toLocaleString()} ElevenLabs characters. Only new or changed lines are recorded; then each shot is timed from the voice.</span>}
            {allRecorded && !progress && <span className="muted small">Change a line or a voice and only that is recorded again.</span>}
          </div>

          <h3>The music</h3>
          <div className="draft-row">
            {music?.making
              ? <span className="busy">Composing {Math.round(music.seconds)} s of music…</span>
              : <button className="btn" disabled={!music?.configured || !music.seconds} onClick={makeMusic}
                  title={music?.prompt ? `ElevenLabs composes it to this video's style and story, exactly as long as the video:\n\n${music.prompt}` : undefined}>
                  {music?.file ? "Make the music again" : "Make the music"}</button>}
            {music?.file && !music.making && <button className="btn ghost small-btn" onClick={() => sample.play("music", musicUrl(id, music))}>{sample.playing === "music" ? "■" : "▶"} Music</button>}
            <span className="muted small">{music?.file
              ? `Made${music.made ? ` for ${Math.round(music.made.seconds)} s` : ""}. It plays under the voice, dipping while anyone speaks.`
              : music?.seconds ? `Composed to this style's vibe and the story's turns, ${Math.round(music.seconds)} s long (it uses ElevenLabs credits).`
              : "Record the voice first: the music is made to the video's length."}</span>
          </div>

          <h3>Lines</h3>
          <ol className="voice-lines">
            {state.lines.map((l) => (
              <li key={l.id} className={l.status}>
                <span className="tl-chip">{l.id}</span>
                <span className="who small">{l.who}</span>
                <span className="line-text">{l.text}</span>
                {l.status === "recorded"
                  ? <button className="btn ghost small-btn" onClick={() => sample.play(`l:${l.id}`, lineUrl(id, l))}>{sample.playing === `l:${l.id}` ? "■" : "▶"} {(l.seconds ?? 0).toFixed(1)} s</button>
                  : <span className="chip">{l.status === "changed" ? "changed" : "not recorded"}</span>}
              </li>
            ))}
          </ol>
        </>
      )}
      {player && <Player id={id} story={story} lines={byId} music={music?.file ? musicUrl(id, music) : null} onClose={() => setPlayer(false)} />}
    </div>
  );
}

/**
 * The storyboard played through: each shot's card, its lines spoken in order with the words lit as they're said.
 * A shot with no recorded lines holds for its length.
 */
function Player({ id, story, lines, music, onClose }: { id: string; story: Story; lines: Record<string, VoiceLine>; music: string | null; onClose: () => void }) {
  const shots = useMemo(() => story.storyboard.scenes.flatMap((sc) => sc.shots.map((sh) => ({ ...sh, scene: sc.title || sc.id }))), [story]);
  const [at, setAt] = useState({ shot: 0, line: 0 });
  const [time, setTime] = useState(0);
  const [paused, setPaused] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  const shot = shots[at.shot];
  const said = shot ? shot.lines.map((x) => lines[x]).filter((l) => l?.status === "recorded") : [];
  const line = said[at.line];
  const next = () => setAt((a) => (a.line + 1 < said.length ? { shot: a.shot, line: a.line + 1 } : { shot: a.shot + 1, line: 0 }));

  useEffect(() => {
    if (!shot || paused) return;
    setTime(0);
    if (!line) { const t = setTimeout(next, shot.seconds * 1000); return () => clearTimeout(t); }
    const a = new Audio(lineUrl(id, line));
    audio.current = a;
    let gap: ReturnType<typeof setTimeout> | undefined;
    a.ontimeupdate = () => setTime(a.currentTime);
    a.onended = () => { gap = setTimeout(next, GAP * 1000); };
    a.play().catch(() => { gap = setTimeout(next, 500); });
    return () => { a.pause(); clearTimeout(gap); };
  }, [at, paused]);
  // the music under it all, from the start (it stops with the player)
  const bed = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (!music) return;
    const m = new Audio(music);
    m.volume = MUSIC_UNDER_VOICE;
    bed.current = m;
    m.play().catch(() => undefined);
    return () => m.pause();
  }, [music]);
  useEffect(() => { if (paused) bed.current?.pause(); else bed.current?.play().catch(() => undefined); }, [paused]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); if (e.key === " ") { e.preventDefault(); setPaused((p) => !p); } };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);

  if (!shot) {
    return (
      <div className="player"><div className="player-frame end"><h2>The end</h2>
        <div className="row-end"><button className="btn ghost" onClick={() => setAt({ shot: 0, line: 0 })}>Play again</button><button className="btn" onClick={onClose}>Close</button></div></div></div>
    );
  }
  return (
    <div className="player" onClick={onClose}>
      <div className="player-frame" onClick={(e) => e.stopPropagation()}>
        <div className="player-top">
          <span className="small muted">{shot.scene} · {shot.id}{at.shot === 0 ? " · hook" : ""}</span>
          <span className="grow" />
          <span className="small muted">{at.shot + 1} / {shots.length}</span>
        </div>
        <p className="player-what">{shot.what}</p>
        {shot.camera && <p className="small muted">{shot.camera}</p>}
        <p className="subtitle">
          {line ? (line.words ?? []).map((w, i) => <span key={i} className={time >= w.start ? "said" : ""}>{w.text} </span>)
            : <span className="muted">{shot.lines.length ? "(not recorded yet)" : "(no lines)"}</span>}
        </p>
        <div className="progress"><i style={{ width: `${(at.shot / shots.length) * 100}%` }} /></div>
        <div className="row-end">
          <button className="btn ghost" onClick={() => setAt((a) => ({ shot: Math.max(0, a.shot - 1), line: 0 }))}>←</button>
          <button className="btn ghost" onClick={() => setPaused((p) => !p)}>{paused ? "▶" : "❚❚"}</button>
          <button className="btn ghost" onClick={() => setAt((a) => ({ shot: a.shot + 1, line: 0 }))}>→</button>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
