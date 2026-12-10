// The Story board, the right side of the Story page. Step 1: the topic cards Loranze Agent found (scored, with sources).
// Step 2, director mode: the idea, the hooks, the sound and timing strip, and the storyboard (a pencil sketch of each
// shot, what happens, the camera, the words, the sound). Loranze Agent drafts it from the conversation on the left;
// everything can also be changed by hand. Step 3: the voices.
// Each change is saved when you leave the field, and is one step of the Story's Undo.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { VoiceBoard } from "./VoiceBoard.tsx";
import { AnimatePresence, Collapse, SPRING, motion } from "./motion.tsx";
import { Sketch, frameRatio, roughSketch } from "./Sketch.tsx";
import type { Line, Scene, Story, StoryChange, StoryShot, TopicCard } from "./types.ts";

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

// ---------- the director's board ----------

/** Voices in the strip: the narrator in blue, everyone else a colour of their own. */
const VOICE = ["var(--accent)", "var(--warm)", "var(--fresh)", "var(--mark)", "var(--danger)"];
const hash = (t: string) => { let h = 2166136261; for (const c of t) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
const voiceOf = (who: string, all: string[]) => (/narrat/i.test(who) ? VOICE[0] : VOICE[1 + (Math.max(0, all.indexOf(who)) % (VOICE.length - 1))]);
/** How long a line takes to say, at an easy 2.6 words a second. */
export const sayingSecs = (text: string) => Math.max(0.8, text.trim().split(/\s+/).filter(Boolean).length / 2.6);

const ed = "box-border w-full rounded-lg border border-solid border-transparent bg-transparent px-1.5 py-1 font-sans text-ink hover:border-line focus:border-accent/60 focus:bg-panel focus:outline-none resize-none";
const H = ({ children, aside }: { children: React.ReactNode; aside?: React.ReactNode }) => (
  <div className="mt-8 mb-3 flex items-baseline gap-3"><h3 className="m-0 font-serif text-[22px] font-normal tracking-normal text-ink normal-case">{children}</h3>{aside && <span className="text-[12.5px] text-muted">{aside}</span>}</div>
);

/** The sound strip: the shots, every line as a chunky block of voice, the music cues and the effects, on one clock. */
function SoundStrip({ sb, onShot }: { sb: Story["storyboard"]; onShot: (id: string) => void }) {
  const lines = Object.fromEntries(sb.lines.map((l) => [l.id, l]));
  const whos = [...new Set(sb.lines.map((l) => l.who).filter((w) => !/narrat/i.test(w)))];
  const shots = sb.scenes.flatMap((sc, si) => sc.shots.map((sh) => ({ sh, si })));
  let t = 0;
  const placed = shots.map(({ sh, si }) => { const at = t; t += sh.seconds; return { sh, si, at }; });
  const total = Math.max(1, t);
  const pct = (x: number) => `${(x / total) * 100}%`;
  const said = new Set<string>();
  const voice = placed.flatMap(({ sh, at }) => {
    let k = at;
    return sh.lines.map((lid) => { const l = lines[lid]; if (!l || said.has(lid)) return null; said.add(lid); const d = sayingSecs(l.text); const out = { l, at: k, d }; k += d; return out; }).filter(Boolean) as { l: Line; at: number; d: number }[];
  });
  const music = placed.filter(({ sh }) => /music|drum|beat|score|song|sting|swell/i.test(sh.sound ?? ""));
  const ticks = Array.from({ length: Math.floor(total / 5) + 1 }, (_, i) => i * 5);
  const Lane = ({ name, children }: { name: string; children: React.ReactNode }) => (
    <div className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2">
      <span className="text-[11px] font-semibold text-muted">{name}</span>
      <div className="relative h-full">{children}</div>
    </div>
  );
  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }} className="flex flex-col gap-1.5 rounded-2xl bg-panel p-4 shadow-raise">
      <Lane name="">
        <div className="relative h-4">{ticks.map((s) => <span key={s} className="absolute top-0 -translate-x-1/2 text-[10px] text-muted tabular-nums first:translate-x-0" style={{ left: pct(s) }}>{s}s</span>)}</div>
      </Lane>
      <Lane name="Shots">
        <div className="relative h-8">
          {placed.map(({ sh, si, at }, i) => (
            <motion.button key={sh.id} type="button" onClick={() => onShot(sh.id)} initial={{ opacity: 0, scaleX: 0 }} animate={{ opacity: 1, scaleX: 1, transition: { ...SPRING.soft, delay: (at / total) * 0.5 } }} whileHover={{ y: -2 }} title={`${sh.id} · ${sh.seconds} s · ${sh.what}`}
              className={`absolute inset-y-0 cursor-pointer overflow-hidden rounded-md border border-solid border-panel px-1 text-left font-sans text-[10.5px] font-semibold whitespace-nowrap ${i === 0 ? "bg-mark text-mark-text" : si % 2 ? "bg-panel-soft text-ink-soft" : "bg-accent/15 text-ink"} hover:brightness-95`}
              style={{ left: pct(at), width: pct(sh.seconds), originX: 0 }}>{i + 1}</motion.button>
          ))}
        </div>
      </Lane>
      <Lane name="Voice">
        <div className="relative h-9">
          {voice.map(({ l, at, d }) => {
            const h = hash(l.id + l.text), c = voiceOf(l.who, whos), bars = Math.max(3, Math.round(d * 4));
            return (
              <motion.div key={l.id} title={`${l.who}: “${l.text}” · about ${d.toFixed(1)} s`} className="absolute inset-y-0 flex items-center gap-px overflow-hidden rounded-md px-1"
                initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.15 + (at / total) * 0.5 } }}
                style={{ left: pct(at), width: pct(d), background: `color-mix(in srgb, ${c} 22%, transparent)` }}>
                {Array.from({ length: bars }, (_, k) => <motion.i key={k} className="block w-[3px] min-w-[2px] flex-1 rounded-full" initial={{ scaleY: 0.1 }} animate={{ scaleY: 1, transition: { ...SPRING.soft, delay: 0.2 + (at / total) * 0.5 + k * 0.01 } }}
                  style={{ height: `${25 + (((h >>> (k % 24)) ^ (k * 2654435761)) >>> 0) % 70}%`, background: c }} />)}
              </motion.div>
            );
          })}
        </div>
      </Lane>
      <Lane name="Music">
        <div className="relative h-6">
          {music.length ? <div className="absolute inset-y-1.5 right-0 rounded-full bg-fresh/25" style={{ left: pct(music[0]!.at) }} /> : <div className="absolute inset-y-[11px] inset-x-0 border-0 border-t border-dashed border-line" />}
          {music.map(({ sh, at }) => <motion.span key={sh.id} title={sh.sound} initial={{ scale: 0 }} animate={{ scale: 1, transition: { ...SPRING.snappy, delay: 0.3 + (at / total) * 0.5 } }} className="absolute top-0 grid size-6 place-items-center rounded-full bg-fresh text-[11px] text-panel" style={{ left: pct(at), x: "-50%" }}>♪</motion.span>)}
        </div>
      </Lane>
      <Lane name="Effects">
        <div className="relative h-6">
          {placed.filter(({ sh }) => sh.sound).map(({ sh, at }) => (
            <motion.span key={sh.id} title={sh.sound} initial={{ opacity: 0, scaleX: 0 }} animate={{ opacity: 1, scaleX: 1, transition: { ...SPRING.soft, delay: 0.25 + (at / total) * 0.5 } }} className="absolute inset-y-0 flex items-center overflow-hidden rounded-md bg-warm/20 px-1.5 text-[10.5px] whitespace-nowrap text-ink-soft" style={{ left: pct(at), width: pct(sh.seconds), originX: 0 }}>{sh.sound}</motion.span>
          ))}
        </div>
      </Lane>
      <p className="m-0 mt-1 text-[11px] text-muted">The voice blocks are timed from the words (about 2.6 a second); the real lengths come with the voices in step 3.</p>
    </motion.div>
  );
}

/** The rough read: the script said out loud with the Mac's own voices, line by line, the panel saying it lit up. */
export function useRoughRead(sb: Story["storyboard"]) {
  const [at, setAt] = useState<{ shot: string; line: string } | null>(null);
  const run = useRef(0);
  const stop = () => { run.current++; setAt(null); api.sayStop().catch(() => {}); };
  useEffect(() => () => { run.current++; api.sayStop().catch(() => {}); }, []);
  const play = async () => {
    const me = ++run.current;
    const lines = Object.fromEntries(sb.lines.map((l) => [l.id, l]));
    const speakers = [...new Set(sb.lines.map((l) => l.who).filter((w) => !/narrat/i.test(w)))];
    const order = sb.scenes.flatMap((sc) => sc.shots.flatMap((sh) => sh.lines.map((lid) => ({ shot: sh.id, l: lines[lid] })))).filter((x) => x.l);
    try {
      for (const { shot, l } of order) {
        if (run.current !== me) return;
        setAt({ shot, line: l!.id });
        document.getElementById(`panel-${shot}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        await api.say(l!.text, l!.who, speakers);
      }
    } finally { if (run.current === me) setAt(null); }
  };
  return { at, play, stop };
}

type HookVersion = { hook: string; active: boolean; version: boolean; first: StoryShot | null; shots: number; seconds: number };

/** The hooks as versions of the story: each card shows its own first shot. The last tile adds a hook. */
function HookVersions({ id, story, frame, onPick }: { id: string; story: Story; frame?: string; onPick: (h: string) => void }) {
  const [list, setList] = useState<HookVersion[]>([]);
  const [adding, setAdding] = useState(false);
  const [words, setWords] = useState("");
  useEffect(() => { api.hookVersions(id).then(setList).catch(() => {}); }, [id, story]);
  const names = Object.fromEntries(story.storyboard.cast.map((c) => [c.id, c.name]));
  const add = () => { const h = words.trim(); if (!h) return; setWords(""); setAdding(false); onPick(h); };
  const aiOne = () => { setAdding(false); api.storyAi(id, "Write one new hook, different from the ones we have: add it to `hooks` (send the hooks we have plus the new one). Don't change anything else, not even the chosen hook.").catch(() => {}); };
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
      {list.map((v, i) => (
        <motion.button key={v.hook} type="button" onClick={() => onPick(v.hook)} aria-pressed={v.active}
          initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { ...SPRING.soft, delay: i * 0.05 } }} whileHover={{ y: -3 }} whileTap={{ scale: 0.98 }}
          className={`relative flex cursor-pointer flex-col gap-2 overflow-hidden rounded-2xl border-0 bg-panel p-2.5 text-left font-sans text-[12.5px] leading-snug shadow-raise transition-colors ${v.active ? "text-mark-text" : "text-ink"}`}>
          {v.active && <motion.span layoutId="chosen-hook" transition={SPRING.snappy} className="absolute inset-0 bg-mark" aria-hidden="true" />}
          <span className="relative">
            {v.first ? <Sketch shapes={v.first.sketch?.length ? v.first.sketch : roughSketch(v.first, names)} frame={frame && frameRatio(frame) < 1 ? "4:3" : frame} w={400} faint={!v.version && !v.active} className="h-auto w-full border border-solid border-line" />
              : <span className="grid aspect-[4/3] w-full place-items-center rounded-lg border border-dashed border-line text-[11.5px] text-muted">No version yet: choose it to make one</span>}
          </span>
          <span className="relative flex items-center gap-1.5 text-[10.5px] font-bold tracking-wide uppercase opacity-75">
            {v.active ? "Active" : `Hook ${i + 1}`}<span className="flex-1" />{v.version && <span className="font-semibold tracking-normal normal-case">{v.shots} shots · {v.seconds} s</span>}
          </span>
          <span className="relative line-clamp-4">{v.hook}</span>
        </motion.button>
      ))}
      {adding ? (
        <div className="flex flex-col gap-2 rounded-2xl bg-panel p-3 shadow-raise">
          <textarea autoFocus value={words} onChange={(e) => setWords(e.target.value)} rows={4} placeholder="What we see in the first 2 seconds, and the first words"
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } if (e.key === "Escape") setAdding(false); }}
            className="box-border w-full resize-none rounded-xl border border-solid border-line bg-panel px-3 py-2 font-sans text-[13px] text-ink focus:outline-2 focus:outline-accent/45" />
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn" disabled={!words.trim()} onClick={add} title="A new version: the story as it is, its opening reworked for this hook">Add and try it</button>
            <button className="btn ghost" onClick={aiOne}>Loranze Agent writes one</button>
            <button className="linkish text-[12px]" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <motion.button type="button" layout onClick={() => setAdding(true)} whileTap={{ scale: 0.97 }}
          className="grid min-h-40 cursor-pointer place-items-center rounded-2xl border-2 border-dashed border-line bg-transparent font-sans text-[13px] text-muted hover:border-accent hover:text-ink">
          <span className="flex flex-col items-center gap-1"><span className="text-[22px] leading-none">+</span>Add a hook</span>
        </motion.button>
      )}
    </div>
  );
}

/** One storyboard panel: the sketch, then what happens, the camera, the words and the sound. */
function Panel({ sh, n, hook, frame, names, lines, all, onSave, onMove, onRemove, saying, firstOf }: {
  sh: StoryShot; n: number; hook: boolean; saying?: string | null; frame?: string; names: Record<string, string>; lines: Record<string, Line>; all: string[];
  /** the shot each line starts in: a line running on into this shot is shown once, where it starts */
  firstOf?: Record<string, string>;
  onSave: (sh: StoryShot) => void; onMove: (by: number) => void; onRemove: () => void;
}) {
  const drawn = !!sh.sketch?.length;
  return (
    <motion.li id={`panel-${sh.id}`} layout initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0, transition: { ...SPRING.soft, delay: Math.min(n, 16) * 0.03 } }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }} whileHover={{ y: -3, transition: SPRING.soft }}
      className={`group flex flex-col gap-1.5 rounded-2xl bg-panel p-2.5 shadow-raise ${saying ? "outline-3 outline-accent outline-solid" : hook ? "outline-2 outline-mark outline-solid" : ""}`}>
      <div className="relative">
        <Sketch shapes={drawn ? sh.sketch! : roughSketch(sh, names)} frame={frame} w={600} faint={!drawn || !!sh.sketchStale} className="h-auto w-full border border-solid border-line" />
        <span className="absolute top-1.5 left-1.5 rounded-md bg-ink/80 px-1.5 py-0.5 text-[11px] font-bold text-panel tabular-nums">{n}</span>
        {hook && <span className="absolute top-1.5 left-8 rounded-md bg-mark px-1.5 py-0.5 text-[10.5px] font-bold text-mark-text" title="The first shot is the hook: it decides whether people keep watching">Hook</span>}
        {!drawn && <span className="absolute top-1.5 right-1.5 rounded-md bg-panel/90 px-1.5 py-0.5 text-[10.5px] text-muted" title="Loranze Agent hasn't sketched this shot: ask it to “Sketch every shot”">rough</span>}
        {drawn && sh.sketchStale && <span className="absolute top-1.5 right-1.5 rounded-md bg-warm/90 px-1.5 py-0.5 text-[10.5px] font-semibold text-ink" title="You changed this shot's words since it was drawn: the words win, and the builders don't get this sketch until Loranze Agent redraws it (“Sketch every shot”)">outdated</span>}
        <span className="absolute right-1.5 bottom-1.5 flex items-center rounded-md bg-panel/90 text-[11px] text-ink tabular-nums">
          <Field value={String(sh.seconds)} title="Seconds" className="w-8 border-0 bg-transparent p-0.5 text-right font-sans text-[11px] text-ink focus:outline-none" onSave={(v) => onSave({ ...sh, seconds: Number(v) || sh.seconds })} /><span className="pr-1.5">s</span>
        </span>
      </div>
      <Field multi value={sh.what} placeholder="What we see" className={`${ed} text-[13px] leading-snug`} onSave={(v) => onSave({ ...sh, what: v })} />
      <div className="flex items-center gap-1 text-[11.5px] text-muted">
        <span title="Camera" aria-hidden="true">🎥</span>
        <Field value={sh.camera} placeholder="Camera" className={`${ed} text-[11.5px] text-ink-soft`} onSave={(v) => onSave({ ...sh, camera: v })} />
      </div>
      {sh.lines.map((lid) => lines[lid] && firstOf?.[lid] && firstOf[lid] !== sh.id ? (
        <p key={lid} className="m-0 px-2 py-1 text-[11.5px] text-muted italic" title={`“${lines[lid]!.text}”`}>…{lines[lid]!.who} goes on</p>
      ) : lines[lid] && (
        <p key={lid} className={`m-0 rounded-lg px-2 py-1 text-[12.5px] leading-snug text-ink transition-shadow ${saying === lid ? "ring-2 ring-accent" : ""}`} style={{ background: `color-mix(in srgb, ${voiceOf(lines[lid]!.who, all)} 12%, transparent)` }}>
          <span className="text-[10.5px] font-bold tracking-wide uppercase" style={{ color: voiceOf(lines[lid]!.who, all) }}>{lines[lid]!.who}</span> “{lines[lid]!.text}”
        </p>
      ))}
      <div className="flex items-center gap-1 text-[11.5px] text-muted">
        <span title="Sound" aria-hidden="true">♪</span>
        <Field value={sh.sound ?? ""} placeholder="What we hear" className={`${ed} text-[11.5px] text-ink-soft`} onSave={(v) => onSave({ ...sh, sound: v || undefined })} />
      </div>
      <div className="flex items-center gap-1 text-[11.5px] text-muted">
        <span title="Who's in it" aria-hidden="true">👤</span>
        <Field value={sh.cast.map((c) => names[c] ?? c).join(", ")} placeholder="Who's in it" className={`${ed} text-[11.5px] text-ink-soft`}
          onSave={(v) => { const back = Object.fromEntries(Object.entries(names).map(([k, nm]) => [nm.toLowerCase(), k])); onSave({ ...sh, cast: v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => back[x.toLowerCase()] ?? x.toLowerCase()) }); }} />
        <span className="flex-1" />
        <span className="flex opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <button className="linkish px-1" onClick={() => onMove(-1)} title="Earlier">←</button>
          <button className="linkish px-1" onClick={() => onMove(1)} title="Later">→</button>
          <button className="linkish px-1" onClick={onRemove} title="Remove this shot">✕</button>
        </span>
      </div>
    </motion.li>
  );
}

export function StoryBoard({ id, title, frame }: { id: string; title: string; frame?: string }) {
  const { story, save, undo, err, setErr } = useStory(id);
  const [scrolled, setScrolled] = useState(false);
  const [showIdea, setShowIdea] = useState(false);
  const [hookNote, setHookNote] = useState<string | null>(null);
  const rough = useRoughRead(story?.storyboard ?? { cast: [], sets: [], scenes: [], lines: [] });
  if (!story) return <div className="board"><p className="muted">{err ?? "Opening the story…"}</p></div>;
  if (story.brief.step === "topic") return <TopicBoard id={id} story={story} save={save} undo={undo} err={err} setErr={setErr} />;
  if (story.brief.step === "voice") return <VoiceBoard id={id} story={story} save={save} setErr={setErr} />;
  const { brief, storyboard: sb } = story;
  const lines: Record<string, Line> = Object.fromEntries(sb.lines.map((l) => [l.id, l]));
  const firstOf: Record<string, string> = {};
  for (const sh of sb.scenes.flatMap((sc) => sc.shots)) for (const lid of sh.lines) firstOf[lid] ??= sh.id;
  const names: Record<string, string> = Object.fromEntries(sb.cast.map((c) => [c.id, c.name]));
  const whos = [...new Set(sb.lines.map((l) => l.who).filter((w) => !/narrat/i.test(w)))];
  const allShots = sb.scenes.flatMap((s) => s.shots);
  const total = allShots.reduce((t, s) => t + s.seconds, 0);
  const setSb = (next: NonNullable<StoryChange["storyboard"]>) => save({ storyboard: next });
  const setScene = (i: number, sc: Scene) => setSb({ ...sb, scenes: sb.scenes.map((x, j) => (j === i ? sc : x)) });
  const setShot = (i: number, k: number, sh: StoryShot) => setScene(i, { ...sb.scenes[i]!, shots: sb.scenes[i]!.shots.map((x, j) => (j === k ? sh : x)) });
  const moveShot = (i: number, k: number, by: number) => {
    const shots = [...sb.scenes[i]!.shots], to = k + by;
    if (to < 0 || to >= shots.length) return;
    [shots[k], shots[to]] = [shots[to]!, shots[k]!];
    setScene(i, { ...sb.scenes[i]!, shots });
  };
  const addShot = (i: number) => {
    const taken = new Set(allShots.map((x) => x.id));
    const sc = sb.scenes[i]!;
    let n = sc.shots.length + 1, sid = `${sc.id}-${String(n).padStart(2, "0")}`;
    while (taken.has(sid)) sid = `${sc.id}-${String(++n).padStart(2, "0")}`;
    setScene(i, { ...sc, shots: [...sc.shots, { id: sid, seconds: 3, what: "", cast: [], camera: "", lines: [] }] });
  };
  const addScene = () => setSb({ ...sb, scenes: [...sb.scenes, { id: nextId(new Set(sb.scenes.map((s) => s.id)), "s"), title: "", shots: [] }] });
  const setLine = (lid: string, patch: Partial<Line>) => setSb({ ...sb, lines: sb.lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)) });
  const addLine = () => setSb({ ...sb, lines: [...sb.lines, { id: nextId(new Set(sb.lines.map((l) => l.id)), "n"), who: "narrator", text: "…" }] });
  const removeLine = (lid: string) => setSb({
    scenes: sb.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((sh) => ({ ...sh, lines: sh.lines.filter((x) => x !== lid) })) })),
    lines: sb.lines.filter((l) => l.id !== lid),
  });
  /** A new hook changes the opening: Loranze Agent reworks shot 1 (and what leads out of it) to match, keeping the rest. */
  const pickHook = (h: string) => {
    if (!h.trim() || h === brief.hook) return;
    setHookNote(null);
    api.chooseHook(id, h)
      .then((r) => setHookNote(r.restored ? "Brought back this hook's own storyboard." : r.reworking ? "A new version for this hook: Loranze Agent is reworking its opening (see the left)." : null))
      .catch((x) => setErr((x as Error).message));
  };
  const toShot = (sid: string) => document.getElementById(`panel-${sid}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
  const over = brief.seconds ? total - brief.seconds : 0;
  let n = 0;

  return (
    <div className="h-full min-h-0 overflow-y-auto px-8 pb-16" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}>
      <div className={`sticky top-0 z-10 -mx-8 flex items-start gap-4 border-0 border-b border-solid px-8 pt-6 pb-4 transition-[background-color,border-color,box-shadow] duration-200 ${scrolled ? "border-line bg-ground/70 shadow-raise backdrop-blur-xl backdrop-saturate-150" : "border-transparent bg-transparent"}`}>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[12px] font-bold tracking-wide text-accent uppercase">Story · director mode</p>
          <h2 className="m-0 mt-1 truncate font-serif text-[30px] leading-tight font-normal text-ink" title={title}>{title}</h2>
          <p className="m-0 mt-1 flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
            <span>{sb.scenes.length} scene{sb.scenes.length === 1 ? "" : "s"} · {allShots.length} shots · {sb.lines.length} lines</span>
            <span className={`rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums ${!brief.seconds ? "bg-panel-soft text-ink-soft" : Math.abs(over) <= brief.seconds * 0.1 ? "bg-fresh/20 text-fresh" : "bg-warm/20 text-ink"}`}
              title={brief.seconds ? `${Math.round(total)} s of the ${brief.seconds} s it's meant to be` : "The length of the shots"}>
              {Math.round(total)} s{brief.seconds ? ` of ${brief.seconds}` : ""}</span>
          </p>
        </div>
        <div className="flex flex-none items-center gap-2">
          {rough.at
            ? <button className="btn ghost" onClick={rough.stop} title="Stop the rough read">■ Stop</button>
            : <button className="btn ghost" onClick={rough.play} disabled={!sb.lines.length} title="Hear the script read out with the Mac's own voices, shot by shot (free; the real voices come in step 3)">▶ Rough read</button>}
          <button className="btn ghost" onClick={undo} disabled={!story.undo} title="Put the story back as it was before its last change">Undo{story.undo ? ` (${story.undo})` : ""}</button>
          <button className="btn" onClick={() => save({ step: "voice" })} disabled={!sb.lines.length} title="Step 3: record the script with voices, and play the storyboard">Next: Voice →</button>
        </div>
      </div>
      {err && <p className="danger banner" onClick={() => setErr(null)}>{err}</p>}

      {/* the idea: what we're making, for whom, and the catch */}
      <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }} className="mt-5 grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_120px] gap-x-4 gap-y-2 rounded-2xl bg-panel p-4 shadow-raise">
        <label className="col-span-3 flex flex-col gap-0.5 text-[11px] font-bold tracking-wide text-muted uppercase">The idea
          <Field multi value={brief.topic} placeholder="What is the video about?" className={`${ed} text-[15px] font-normal tracking-normal normal-case`} onSave={(v) => save({ brief: { topic: v } })} />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] font-bold tracking-wide text-muted uppercase" title="The one surprising fact or question the whole video is built around">The catch
          <Field value={brief.catch} placeholder="The surprising fact or the tension" className={`${ed} text-[13px] font-normal tracking-normal normal-case`} onSave={(v) => save({ brief: { catch: v } })} />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] font-bold tracking-wide text-muted uppercase">For
          <Field value={brief.audience} placeholder="Who is it for?" className={`${ed} text-[13px] font-normal tracking-normal normal-case`} onSave={(v) => save({ brief: { audience: v } })} />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] font-bold tracking-wide text-muted uppercase">Length
          <Field value={brief.seconds ? String(brief.seconds) : ""} placeholder="60 s" className={`${ed} text-[13px] font-normal tracking-normal normal-case`} onSave={(v) => save({ brief: { seconds: Number(v) || null } })} />
        </label>
        <div className="col-span-3">
          <button type="button" className="linkish text-[12px]" onClick={() => setShowIdea((o) => !o)}>{showIdea ? "Hide" : "Show"} your rules{brief.research ? " and notes" : ""}</button>
          <Collapse open={showIdea}>
            <label className="mt-2 flex flex-col gap-0.5 text-[11px] font-bold tracking-wide text-muted uppercase" title="Your own rules for this video: Loranze Agent always follows them">Your rules
              <Field multi value={brief.notes} placeholder="Tone, style, must-haves: “lighter and funnier”, “end on a question”, “no gore”" className={`${ed} text-[13px] font-normal tracking-normal normal-case`} onSave={(v) => save({ brief: { notes: v } })} />
            </label>
            {brief.research && <p className="m-0 mt-2 max-h-60 overflow-y-auto rounded-lg bg-panel-soft p-3 text-[12.5px] leading-relaxed whitespace-pre-line text-ink-soft">{brief.research}</p>}
          </Collapse>
        </div>
      </motion.section>

      {!sb.scenes.length && !sb.lines.length ? (
        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: { ...SPRING.soft, delay: 0.08 } }} className="mt-6 grid place-items-center gap-2 rounded-2xl border-2 border-dashed border-line px-8 py-14 text-center">
          <p className="m-0 font-serif text-[22px] text-ink">The storyboard is empty</p>
          <p className="m-0 max-w-md text-[13.5px] text-muted">Press <strong className="text-ink">Draft the whole story</strong> on the left. Loranze Agent writes three hooks, the script and every shot, sketches each one and gives it its sound. Then you direct.</p>
        </motion.div>
      ) : <>
        <H aside="Each hook is its own version of the storyboard. Choose one and every change goes to it; choose another and its version comes back.">Hooks</H>
        {hookNote && <motion.p initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} className="m-0 mb-2 text-[12.5px] text-fresh">✓ {hookNote}</motion.p>}
        <HookVersions id={id} story={story} frame={frame} onPick={pickHook} />
        <label className="mt-3 flex flex-col gap-0.5 text-[11px] font-bold tracking-wide text-muted uppercase" title="Change the words of the active hook: the same version, its opening reworked to match">
          The active hook's words
          <Field multi value={brief.hook} className={`${ed} text-[13px] font-normal tracking-normal normal-case`} placeholder="Pick a hook above, or add one"
            onSave={(v) => { if (v.trim() && v !== brief.hook) { setHookNote(null); api.chooseHook(id, v, brief.hook).then(() => setHookNote("The hook is changed: Loranze Agent is reworking its opening.")).catch((x) => setErr((x as Error).message)); } }} />
        </label>

        <H aside="Click a shot to find its panel.">Sound and timing</H>
        <SoundStrip sb={sb} onShot={toShot} />

        <H aside={`${allShots.length} panels · the sketches are rough on purpose: they show the framing, not the art`}>Storyboard</H>
        {sb.scenes.map((sc, i) => (
          <section key={sc.id} className="mb-6">
            <div className="mb-2 flex items-center gap-2">
              <span className="rounded-md bg-ink/80 px-1.5 py-0.5 text-[11px] font-bold text-panel">Scene {i + 1}</span>
              <Field value={sc.title} placeholder="Scene title" className={`${ed} max-w-md text-[15px] font-semibold`} onSave={(v) => setScene(i, { ...sc, title: v })} />
              <span className="text-[12px] text-muted">{sc.set ? (sb.sets.find((x) => x.id === sc.set)?.name ?? sc.set) : ""} · {Math.round(sc.shots.reduce((t, x) => t + x.seconds, 0))} s</span>
            </div>
            <ul className={`m-0 grid list-none gap-3 p-0 ${frameRatio(frame) < 1 ? "grid-cols-[repeat(auto-fill,minmax(190px,1fr))]" : "grid-cols-[repeat(auto-fill,minmax(260px,1fr))]"}`}>
              <AnimatePresence initial={false}>
              {sc.shots.map((sh, k) => { n++; return (
                <Panel key={sh.id} sh={sh} n={n} hook={i === 0 && k === 0} frame={frame} saying={rough.at?.shot === sh.id ? rough.at.line : null} names={names} lines={lines} all={whos} firstOf={firstOf}
                  onSave={(x) => setShot(i, k, x)} onMove={(by) => moveShot(i, k, by)} onRemove={() => setScene(i, { ...sc, shots: sc.shots.filter((_, j) => j !== k) })} />
              ); })}
              </AnimatePresence>
              <motion.li layout><button type="button" onClick={() => addShot(i)} className="grid h-full min-h-32 w-full cursor-pointer place-items-center rounded-2xl border-2 border-dashed border-line bg-transparent font-sans text-[13px] text-muted hover:border-accent hover:text-ink">+ shot</button></motion.li>
            </ul>
          </section>
        ))}
        <button className="btn ghost small-btn" onClick={addScene}>Add a scene</button>

        <H aside={`${sb.lines.length} lines · each one sits in its shot above`}>Script</H>
        <ol className="m-0 flex list-none flex-col gap-1 rounded-2xl bg-panel p-3 shadow-raise">
          <AnimatePresence initial={false}>
          {sb.lines.map((l) => (
            <motion.li key={l.id} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="grid grid-cols-[110px_minmax(0,1fr)_auto] items-start gap-2">
              <Field value={l.who} className={`${ed} text-[11px] font-bold tracking-wide uppercase`} onSave={(v) => setLine(l.id, { who: v })} />
              <Field multi value={l.text} className={`${ed} text-[13px]`} onSave={(v) => setLine(l.id, { text: v })} />
              <button className="linkish pt-1" onClick={() => removeLine(l.id)} title="Remove this line">✕</button>
            </motion.li>
          ))}
          </AnimatePresence>
        </ol>
        <button className="btn ghost small-btn mt-2" onClick={addLine}>Add a line</button>
      </>}
    </div>
  );
}

const SCORES: [keyof TopicCard["scores"], string, string][] = [["hook", "Hook", "How strong the curiosity is in the first 2 seconds"],
  ["style", "Style", "How well it suits this project's style"], ["demand", "Demand", "Evidence people want it now"]];
const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

/** Step 1 of the wizard: the topics Loranze Agent found, scored. Star the ones you like; use one to go on. */
function TopicBoard({ id, story, save, undo, err, setErr }: StoryTools & { id: string; story: Story }) {
  const [looking, setLooking] = useState(false);
  const b = story.brief;
  if (b.topic && !looking) return (
    <div className="h-full min-h-0 overflow-y-auto px-8 pt-6 pb-16">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[12px] font-bold tracking-wide text-accent uppercase">Step 1 · the topic</p>
          <h2 className="m-0 mt-1 font-serif text-[30px] leading-tight font-normal text-ink">What we're making</h2>
        </div>
        <button className="btn ghost" onClick={() => setLooking(true)} title="Have Loranze Agent look for other topics">Look for another topic</button>
        <button className="btn" onClick={() => save({ step: "story" })}>Write the story →</button>
      </div>
      {err && <p className="danger banner" onClick={() => setErr(null)}>{err}</p>}
      <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }} className="mt-5 rounded-2xl bg-panel p-5 shadow-raise">
        <p className="m-0 text-[16px] leading-relaxed text-ink">{b.topic}</p>
        {(b.catch || b.audience) && (
          <div className="mt-4 grid grid-cols-2 gap-4 border-0 border-t border-solid border-line pt-4">
            {b.catch && <div><p className="m-0 text-[11px] font-bold tracking-wide text-muted uppercase">The catch</p><p className="m-0 mt-1 text-[13.5px] text-ink">{b.catch}</p></div>}
            {b.audience && <div><p className="m-0 text-[11px] font-bold tracking-wide text-muted uppercase">Who's watching</p><p className="m-0 mt-1 text-[13.5px] text-ink">{b.audience}</p></div>}
          </div>
        )}
      </motion.section>
      <motion.section initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0, transition: { ...SPRING.soft, delay: 0.06 } }} className="mt-4 rounded-2xl bg-panel p-5 shadow-raise">
        <p className="m-0 text-[11px] font-bold tracking-wide text-muted uppercase">What Loranze Agent found</p>
        {b.research
          ? <p className="m-0 mt-2 text-[13.5px] leading-relaxed whitespace-pre-line text-ink-soft">{b.research}</p>
          : <p className="m-0 mt-2 text-[13.5px] text-muted">Loranze Agent gets to know the topic when the story starts: what it is, why it's trending now, who's watching and the facts, with their sources. It shows here.</p>}
      </motion.section>
    </div>
  );
  const topics = [...story.brief.topics].sort((a, b) => (b.starred ? 1 : 0) - (a.starred ? 1 : 0));
  const use = (t: TopicCard) => api.chooseTopic(id, t.id).catch((e) => setErr(e.message));
  return (
    <div className="board">
      <header className="board-head">
        <div><p className="muted small wizard-kicker">New video · step 1 of 3</p><h1>Find the topic</h1></div>
        <span className="grow" />
        <button className="btn ghost" onClick={undo} disabled={!story.undo} title="Put the topics back as they were before the last change">Undo{story.undo ? ` (${story.undo})` : ""}</button>
        {!!story.brief.topic && <button className="btn ghost" onClick={() => setLooking(false)} title="Keep the topic you have">Keep my topic</button>}
      </header>
      {err && <p className="danger banner" onClick={() => setErr(null)}>{err}</p>}
      {!topics.length && (
        <div className="topic-empty">
          <p>Tell Loranze Agent (on the right) what kind of videos you make, or just say “surprise me”.</p>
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
