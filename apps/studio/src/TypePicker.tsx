// SPDX-License-Identifier: GPL-3.0-or-later
// The new-video form's "Type of video": one card, the type's name with a lean drop-down in its header, then what it
// means, drawn rather than listed: its rhythm of shots, who speaks, the word budget, the hero frames, where it waits for you.
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, SPRING, Swap } from "./motion.tsx";
import type { Stage, VideoType } from "@loranze/core/types";

const VOICE: Record<VideoType["voice"], { label: string; narrator: number }> = {
  narrator: { label: "The narrator leads", narrator: 0.8 },
  characters: { label: "The characters speak", narrator: 0.15 },
  both: { label: "Narrator and characters, sparingly", narrator: 0.5 },
};
const STAGE: Record<Stage, string> = { story: "Story", characters: "Characters", world: "World", animate: "Animate", studio: "Studio" };
const secs = (s: number) => (s % 60 ? `${s} s` : `${s / 60} min`);

/** The drop-down: the type's name and its line; arrows, Enter and Escape work. */
function TypeMenu({ types, value, onChange }: { types: VideoType[]; value: VideoType; onChange: (t: VideoType) => void }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    setHi(Math.max(0, types.findIndex((t) => t.id === value.id)));
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("pointerdown", away);
    return () => removeEventListener("pointerdown", away);
  }, [open]);   // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (t: VideoType) => { onChange(t); setOpen(false); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { setOpen(false); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      setHi((i) => (i + (e.key === "ArrowDown" ? 1 : types.length - 1)) % types.length);
    } else if ((e.key === "Enter" || e.key === " ") && open) { e.preventDefault(); pick(types[hi]!); }
  };

  return (
    <div ref={root} className="relative flex-none" onKeyDown={key}>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} aria-label={`Type of video: ${value.name}`} onClick={() => setOpen((o) => !o)}
        className={`inline-flex cursor-pointer items-center gap-2 rounded-full border border-solid bg-panel py-1.5 pr-3 pl-4 font-sans text-[13px] font-medium text-ink shadow-raise transition-colors ${open ? "border-accent" : "border-line hover:border-accent"}`}>
        {value.name}
        <motion.svg animate={{ rotate: open ? 180 : 0 }} transition={SPRING.snappy} viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="m4 6 4 4 4-4" /></motion.svg>
      </button>
      <AnimatePresence>
        {open && (
          <motion.ul role="listbox" aria-label="Type of video"
            initial={{ opacity: 0, y: -6, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1, transition: SPRING.snappy }} exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
            className="absolute top-[calc(100%+6px)] right-0 z-30 m-0 min-w-[210px] origin-top-right list-none rounded-2xl border border-solid border-line bg-panel p-1.5 shadow-lift">
            {types.map((t, i) => {
              const on = t.id === value.id;
              return (
                <li key={t.id} role="option" aria-selected={on} onPointerEnter={() => setHi(i)} onClick={() => pick(t)}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] whitespace-nowrap text-ink ${i === hi ? "bg-panel-soft" : ""} ${on ? "font-semibold" : ""}`}>
                  <span className={`grid size-4 flex-none place-items-center rounded-full text-[10px] ${on ? "bg-mark text-mark-text" : ""}`} aria-hidden="true">{on ? "✓" : ""}</span>
                  {t.name}
                </li>
              );
            })}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The shots of a video of this type as a strip: one bar per shot, the hero frames lit. */
function Rhythm({ t, seconds }: { t: VideoType; seconds: number }) {
  const n = Math.max(4, Math.min(40, Math.round(seconds / t.pace.every)));
  // a gentle, repeatable variety of shot lengths within the type's range
  const widths = Array.from({ length: n }, (_, i) => 0.7 + 0.6 * Math.abs(Math.sin(i * 2.3 + t.id.length)));
  const hero = new Map<number, string>();
  if (t.heroFrames.length) t.heroFrames.forEach((h, k) => hero.set(t.heroFrames.length === 1 ? n - 2 : Math.round((k * (n - 1)) / (t.heroFrames.length - 1)), h));
  return (
    <div>
      <div className="flex h-9 items-end gap-[3px]" aria-hidden="true">
        {widths.map((w, i) => (
          <motion.span key={i} initial={{ scaleY: 0 }} animate={{ scaleY: 1, transition: { ...SPRING.soft, delay: i * 0.012 } }}
            style={{ flexGrow: w }} title={hero.get(i)}
            className={`h-full origin-bottom rounded-[4px] ${hero.has(i) ? "patch" : i % 2 ? "bg-accent/35" : "bg-accent/55"}`} />
        ))}
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-muted tabular-nums"><span>0 s</span><span>about {n} shots</span><span>{secs(seconds)}</span></div>
    </div>
  );
}

/** The type, as one card: its name with the drop-down in the header, then what it means. `seconds`: the length
 * chosen in the form (0: the type's own). */
export function TypePicker({ types, value, seconds, onChange }: { types: VideoType[]; value: VideoType; seconds: number; onChange: (t: VideoType) => void }) {
  const t = value, len = seconds || t.length;
  const [lo, hi] = [Math.round(t.wordsPerSecond[0] * len), Math.round(t.wordsPerSecond[1] * len)];
  const v = VOICE[t.voice];
  return (
    <div className="rounded-3xl border border-solid border-line bg-ground p-5">
      <div className="flex items-start gap-4">
        <Swap id={`head-${t.id}`} className="min-w-0 flex-1">
          <p className="m-0 font-serif text-[26px] leading-tight text-ink">{t.name}</p>
          <p className="m-0 mt-1 text-[13px] text-ink-soft">{t.about}</p>
        </Swap>
        <TypeMenu types={types} value={value} onChange={onChange} />
      </div>

      <Swap id={t.id} className="mt-5 grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-x-7 gap-y-5">
        <div className="flex flex-col gap-5">
          <div>
            <p className="m-0 mb-2 text-[12px] font-bold text-ink-soft">The rhythm · a new picture every ~{t.pace.every} s</p>
            <Rhythm t={t} seconds={len} />
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            {[["Words", `${lo}–${hi}`, `for ${secs(len)}`], ["Each shot", `${t.pace.shortest}–${t.pace.longest} s`, "shortest to longest"], ["Frame", t.frame, t.frame === "16:9" ? "landscape" : t.frame === "1:1" ? "square" : "vertical"]].map(([k, big, small]) => (
              <div key={k} className="rounded-2xl bg-panel px-3 py-2.5 shadow-raise">
                <p className="m-0 text-[11px] text-muted">{k}</p>
                <p className="m-0 text-[17px] font-semibold text-ink tabular-nums">{big}</p>
                <p className="m-0 text-[11px] text-muted">{small}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div>
            <p className="m-0 mb-2 text-[12px] font-bold text-ink-soft">Who speaks · {v.label.toLowerCase()}</p>
            <div className="flex h-2.5 overflow-hidden rounded-full bg-panel-soft" aria-hidden="true">
              <motion.span className="bg-accent" initial={{ width: 0 }} animate={{ width: `${v.narrator * 100}%`, transition: SPRING.soft }} />
              <motion.span className="bg-fresh" initial={{ width: 0 }} animate={{ width: `${(1 - v.narrator) * 100}%`, transition: SPRING.soft }} />
            </div>
            <div className="mt-1.5 flex justify-between text-[11px] text-muted"><span>Narrator</span><span>Characters</span></div>
          </div>
          {t.heroFrames.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-bold text-ink-soft">Built around</span>
              {t.heroFrames.map((h) => <span key={h} className="patch px-2.5 py-0.5 text-[12px] font-semibold text-on-mark">{h.toLowerCase()}</span>)}
            </div>
          )}
          {(t.checks.story?.length ?? 0) > 0 && (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {t.checks.story!.slice(0, 4).map((c) => (
                <li key={c} className="flex gap-2 text-[12.5px] text-ink-soft"><span className="font-bold text-fresh" aria-hidden="true">✓</span>{c}</li>
              ))}
            </ul>
          )}
        </div>
      </Swap>

      <p className="m-0 mt-5 border-0 border-t border-solid border-line pt-3 text-[12px] text-muted">
        {t.approval.length > 0 && <>Waits for your OK after {t.approval.map((s) => STAGE[s]).join(", ")}. </>}
        The type shapes the story: who speaks, the pace, what Loranze checks. The style below is the look; any type works with any style.
      </p>
    </div>
  );
}
