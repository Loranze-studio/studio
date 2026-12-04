// The new-video form, as the Loranze web app's: the idea, the type of video (formats/), 2D or 3D, a style, the frame, the length, the sound and
// the rules. Starting makes the project and opens its Story with this as the brief (server.ts newVideo).
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./api.ts";
import { DimPicker } from "./DimPicker.tsx";
import { TypePicker } from "./TypePicker.tsx";
import { SurpriseButton, SurprisePanel } from "./SurpriseMe.tsx";
import { AnimatePresence, Collapse, motion, SPRING, Swap } from "./motion.tsx";
import type { Dim, IdeaCard, ThemeMode, StyleCard, VideoOptions, VideoSound, VideoType } from "@loranze/core/types";

interface Draft {
  idea: string;
  type: string;
  dim: Dim;
  style: string;
  frame: string;
  length: number;
  sound: VideoSound;
  rules: string[];
}
const FRESH: Draft = { idea: "", type: "explainer", dim: "3d", style: "toon-shorts", frame: "9:16", length: 0, sound: { voiceover: true, music: false, sfx: true }, rules: [] };
/** What's written so far, kept in this page so leaving (or a reload) doesn't lose it. */
const DRAFT_KEY = "loranze:new-video";

const EXAMPLES = [
  { label: "Why the sky is blue", text: "Why is the sky blue? A curious kid asks their grandad on a sunny walk, and he explains light scattering with a prism and a glass of milk. For 8–12 year olds; ends on a sunset." },
  { label: "The man who sold the Eiffel Tower", text: "The true story of Victor Lustig, the con man who sold the Eiffel Tower twice in 1925. Funny, fast, for adults; ends on how he was finally caught." },
  { label: "How a seed becomes a tree", text: "How a seed becomes a tree: a tiny acorn wakes up underground and grows into an oak over the seasons. Gentle, for young children." },
];
const FRAMES = [
  { v: "9:16", label: "Vertical", hint: "9:16 · Shorts, Reels, TikTok" },
  { v: "16:9", label: "Landscape", hint: "16:9 · YouTube" },
  { v: "1:1", label: "Square", hint: "1:1 · feeds" },
];
const LENGTHS = [
  { s: 0, label: "Auto", hint: "The type's usual length" },
  { s: 30, label: "30 s", hint: "A short clip" },
  { s: 45, label: "45 s", hint: "A tight short" },
  { s: 60, label: "1 min", hint: "A short" },
  { s: 90, label: "90 s", hint: "A longer short" },
  { s: 180, label: "3 min", hint: "Room to explain properly" },
];
const secs = (s: number) => (s % 60 ? `${s} s` : `${s / 60} min`);
const MOODS = ["Auto", "Upbeat", "Calm", "Playful", "Dramatic", "Mysterious"];
const RULE_IDEAS = ["Keep on-screen text under 6 words", "Explain it for 10-year-olds", "End on one clear takeaway", "No villains, keep it kind"];

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const MIC = "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5 11a7 7 0 0 0 14 0M12 18v3";
const MUSIC = "M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm11-2a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z";
const WAVE = "M2 12h2l2-6 4 13 4-16 3 9h5";

function Swatch({ colours }: { colours: string[] }) {
  return <span className="nv-swatch" aria-hidden="true">{colours.slice(0, 4).map((c, i) => <i key={i} style={{ background: c }} />)}</span>;
}

/** A toggle pill: lit when on. */
function Pill({ on, onClick, title, children, disabled }: { on: boolean; onClick: () => void; title?: string; children: React.ReactNode; disabled?: boolean }) {
  return <button type="button" className="pill" aria-pressed={on} onClick={onClick} title={title} disabled={disabled}>{children}</button>;
}

export function NewVideo({ onMade, theme }: { onMade: (id: string) => void; theme: ThemeMode }) {
  const [d, setD] = useState<Draft>(() => {
    try { return { ...FRESH, ...JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") }; } catch { return FRESH; }
  });
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }));
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)); } catch { /* not kept: fine */ } }, [d]);
  const [styles, setStyles] = useState<StyleCard[] | null>(null);
  const [types, setTypes] = useState<VideoType[] | null>(null);
  const [voices, setVoices] = useState<boolean | null>(null);
  const [rule, setRule] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [surprise, setSurprise] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    api.styles().then(setStyles).catch(() => setStyles([]));
    api.formats().then(setTypes).catch(() => setTypes([]));
    api.voices().then((v) => setVoices(v.configured)).catch(() => setVoices(null));
  }, []);

  const shown = (styles ?? []).filter((s) => s.dims.includes(d.dim));
  const style = shown.find((s) => s.id === d.style);
  const pickStyle = (s: StyleCard) => set({ style: s.id, frame: s.frame });
  // a 2D/3D switch keeps the style if it has both, else takes the first of the other kind
  useEffect(() => { if (styles && !style && shown[0]) pickStyle(shown[0]); }, [styles, d.dim]);   // eslint-disable-line react-hooks/exhaustive-deps

  const type = types?.find((t) => t.id === d.type) ?? types?.[0];
  const addRule = (t: string) => { t = t.trim(); if (t && !d.rules.includes(t)) set({ rules: [...d.rules, t] }); setRule(""); };
  const ready = !!style && d.idea.trim().length >= 12 && !busy;
  const go = async () => {
    if (!ready) return;
    setBusy(true); setErr(null);
    const options: VideoOptions = { idea: d.idea.trim(), dim: d.dim, length: d.length, sound: d.sound, rules: d.rules };
    try {
      const p = await api.createProject("", style!.id, d.frame, options, type?.id);
      try { localStorage.removeItem(DRAFT_KEY); } catch { /* fine */ }
      onMade(p.id);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  /** An idea from Surprise me: what it is, why it's trending, who's watching; its type; its length (Auto when it's
   * the type's own, else the nearest). The next step (the story) researches the facts. */
  const takeIdea = (c: IdeaCard) => {
    const t = types?.find((x) => x.id === c.type);
    const near = LENGTHS.filter((l) => l.s).reduce((a, b) => (Math.abs(b.s - c.seconds) < Math.abs(a.s - c.seconds) ? b : a));
    const text = [c.idea.trim(), c.why && `Why now: ${c.why}`, c.audience && `Who's watching: ${c.audience}`].filter(Boolean).join("\n\n");
    set({ idea: text, type: t ? t.id : d.type, ...(t ? { frame: t.frame } : {}), length: t && c.seconds === t.length ? 0 : near.s });
    setSurprise(false);
    requestAnimationFrame(() => { box.current?.scrollIntoView({ block: "center", behavior: "smooth" }); box.current?.focus(); });
  };
  const snd = d.sound;
  const setSound = (p: Partial<VideoSound>) => set({ sound: { ...snd, ...p } });

  return (
    <section id="new" className="book nv" aria-labelledby="nv-title">
      <span className="book-tab"><span className="hl">New project</span></span>
      <div className="flex items-start gap-4">
        <h1 id="nv-title" className="min-w-0 flex-1">What do you want to make?</h1>
        {types && types.length > 0 && <SurpriseButton onClick={() => setSurprise(true)} />}
      </div>
      {/* full window, so it's drawn at the page's top level */}
      {createPortal(<AnimatePresence>{surprise && types && <SurprisePanel types={types} theme={theme} onClose={() => setSurprise(false)} onUse={takeIdea} />}</AnimatePresence>, document.body)}
      <p className="muted nv-lede">Loranze writes the story, builds the characters and the world in Blender, animates every shot and renders it. You check each step.</p>

      <div className="nv-field">
        <label htmlFor="nv-idea" className="label">What should the video show?</label>
        <textarea id="nv-idea" ref={box} value={d.idea} maxLength={20000} onChange={(e) => set({ idea: e.target.value })}
          onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && go()}
          placeholder="What it explains or the story it tells, who it's for, and how it ends. Or paste a script." />
        <div className="nv-tries">
          <span className="muted small">Try:</span>
          {EXAMPLES.map((x) => (
            <button key={x.label} type="button" className="pill sm" aria-pressed={d.idea === x.text} onClick={() => { set({ idea: x.text }); box.current?.focus(); }}>{x.label}</button>
          ))}
        </div>
      </div>

      <fieldset className="nv-field">
        <legend className="label">Type of video</legend>
        {!types || !type ? <p className="muted small">Loading the types…</p> : (
          <TypePicker types={types} value={type} seconds={d.length} onChange={(t) => set({ type: t.id, frame: t.frame })} />
        )}
      </fieldset>

      <fieldset className="nv-field">
        <legend className="label">Video dimension</legend>
        <DimPicker value={d.dim} onChange={(dim) => set({ dim })}
          styles={styles && { "2d": styles.filter((s) => s.dims.includes("2d")).length, "3d": styles.filter((s) => s.dims.includes("3d")).length }} />
      </fieldset>

      <fieldset className="nv-field">
        <legend className="label">Style</legend>
        <Swap id={`${d.dim}-${!!styles}`}>
        {!styles ? <p className="muted small">Loading the styles…</p> : !shown.length ? (
          <div className="nv-none">
            <strong>No {d.dim.toUpperCase()} styles yet.</strong>
            <span className="muted small">{d.dim === "2d" ? "2D styles draw with Blender's Grease Pencil; the first one is on its way. Pick 3D for now." : "Add one in styles/ (start from styles/_template)."}</span>
          </div>
        ) : (
          <div className="nv-styles" role="radiogroup" aria-label="Style">
            {shown.map((s) => (
              <motion.button key={s.id} type="button" role="radio" aria-checked={s.id === d.style} className={`nv-style ${s.id === d.style ? "on" : ""}`} onClick={() => pickStyle(s)}
                whileHover={{ y: -2, transition: SPRING.soft }} whileTap={{ scale: 0.985, transition: SPRING.snappy }}>
                <span className="nv-style-head"><Swatch colours={s.colours} /><strong>{s.name}</strong><span className="tag">{s.frame}</span></span>
                <span className="muted small">{s.about}</span>
              </motion.button>
            ))}
          </div>
        )}
        </Swap>
      </fieldset>

      <div className="nv-row">
        <fieldset className="nv-field">
          <legend className="label">Frame</legend>
          <div className="pills">
            {FRAMES.map((f) => <Pill key={f.v} on={d.frame === f.v} onClick={() => set({ frame: f.v })} title={f.hint}><span className={`nv-frame f${f.v.replace(":", "x")}`} aria-hidden="true" />{f.label}</Pill>)}
          </div>
          <Collapse open={!!style && d.frame !== style!.frame}><p className="muted small nv-note">{style?.name} is made for {style?.frame}; other frames work, but its cameras are tuned for {style?.frame}.</p></Collapse>
        </fieldset>
        <fieldset className="nv-field">
          <legend className="label">Length</legend>
          <div className="pills">
            {LENGTHS.map((l) => <Pill key={l.s} on={d.length === l.s} onClick={() => set({ length: l.s })} title={l.s || !type ? l.hint : `${l.hint}: ${secs(type.length)} for ${type.name}`}>{l.s || !type ? l.label : `Auto · ${secs(type.length)}`}</Pill>)}
          </div>
        </fieldset>
      </div>

      <div className="nv-row">
        <fieldset className="nv-field">
          <legend className="label">Sound</legend>
          <div className="pills">
            <Pill on={snd.voiceover} onClick={() => setSound({ voiceover: !snd.voiceover })} title="A narrator and the characters' voices (ElevenLabs); the shots are timed to the voice"><Icon d={MIC} />Voice-over</Pill>
            <Pill on={snd.music} onClick={() => setSound({ music: !snd.music })} title="A music track under everything"><Icon d={MUSIC} />Music</Pill>
            <Pill on={snd.sfx} onClick={() => setSound({ sfx: !snd.sfx })} title="Sounds for what's on screen: steps, doors, a bee's buzz"><Icon d={WAVE} />Sound effects</Pill>
          </div>
          <Collapse open={snd.music}>
            <div className="pills nv-sub" role="group" aria-label="Music mood">
              {MOODS.map((m) => <button key={m} type="button" className="pill sm" aria-pressed={(snd.musicMood ?? "Auto") === m} onClick={() => setSound({ musicMood: m === "Auto" ? undefined : m })}>{m}</button>)}
            </div>
          </Collapse>
          <Collapse open={snd.voiceover && voices === false}><p className="muted small nv-note">Voices need ElevenLabs: add ELEVENLABS_API_KEY to ~/Loranze/.env, then restart Loranze. You can still write the story now.</p></Collapse>
        </fieldset>

        <fieldset className="nv-field">
          <legend className="label">Rules Loranze must follow</legend>
          <ul className="nv-rules">
            <AnimatePresence initial={false}>
              {d.rules.map((r) => (
                <motion.li key={r} layout initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto", transition: SPRING.soft }}
                  exit={{ opacity: 0, height: 0, paddingTop: 0, paddingBottom: 0, transition: { duration: 0.16 } }} style={{ overflow: "hidden" }}>
                  <span>{r}</span><button type="button" className="btn-text" onClick={() => set({ rules: d.rules.filter((x) => x !== r) })} aria-label={`Remove the rule: ${r}`}>✕</button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          <div className="nv-add">
            <input value={rule} maxLength={2000} onChange={(e) => setRule(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addRule(rule))} placeholder="e.g. Use our colours: navy and coral" aria-label="A rule" />
            <button type="button" className="btn ghost" disabled={!rule.trim()} onClick={() => addRule(rule)}>Add</button>
          </div>
          <div className="pills nv-sub">
            <AnimatePresence initial={false} mode="popLayout">
              {RULE_IDEAS.filter((r) => !d.rules.includes(r)).map((r) => (
                <motion.button key={r} layout type="button" className="pill sm" onClick={() => addRule(r)}
                  initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.12 } }} transition={SPRING.soft}>+ {r}</motion.button>
              ))}
            </AnimatePresence>
          </div>
        </fieldset>
      </div>

      <div className="nv-foot">
        {err && <p className="danger small" role="alert">{err}</p>}
        <span className="grow" />
        {!ready && d.idea.trim() && d.idea.trim().length < 12 && <span className="muted small">A few more words, please</span>}
        <button className="btn btn-lg" disabled={!ready} onClick={go} title="⌘ Enter">{busy ? "Starting…" : "Write the story"}</button>
      </div>
    </section>
  );
}
