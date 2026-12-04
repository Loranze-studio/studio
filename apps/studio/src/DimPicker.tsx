// SPDX-License-Identifier: GPL-3.0-or-later
// The new-video form's "Video dimension" (2D or 3D), as two cards with a little sprite each, so the choice reads at a glance:
// 2D is a sheet of paper with a drawing that draws itself; 3D is a cube that turns in space.
import { motion, SPRING } from "./motion.tsx";
import type { Dim } from "@loranze/core/types";

const INK = "color-mix(in srgb, var(--ink) 80%, transparent)";

/** 2D: a flat sheet, and on it a character, a hill and a sun, drawn line by line each time 2D is picked. */
function Sheet({ on }: { on: boolean }) {
  const draw = (delay: number) => ({
    initial: false as const,
    animate: { pathLength: [on ? 0 : 1, 1], transition: on ? { duration: 0.55, delay, ease: [0.2, 0, 0, 1] as const } : { duration: 0 } },
  });
  return (
    <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true" className="overflow-visible">
      <g transform="rotate(-6 32 32)">
        <rect x="9" y="10" width="46" height="44" rx="4" fill="var(--panel)" stroke={INK} strokeWidth="1.6" />
        <g fill="none" stroke={INK} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <motion.path key={`hill-${on}`} d="M12 47c8-7 16-8 24-3s12 3 17-1" {...draw(0)} />
          <motion.circle key={`head-${on}`} cx="25" cy="27" r="6.5" fill="var(--accent)" fillOpacity="0.35" {...draw(0.15)} />
          <motion.path key={`body-${on}`} d="M19 44c1-7 3-10 6-10s5 3 6 10" {...draw(0.3)} />
          <motion.path key={`smile-${on}`} d="M22.5 28.5c1.5 1.5 3.5 1.5 5 0" {...draw(0.45)} />
          <motion.circle key={`sun-${on}`} cx="45" cy="21" r="4.5" fill="var(--mark)" {...draw(0.5)} />
        </g>
      </g>
      {/* the pencil, which nods while it draws */}
      <motion.g key={`pencil-${on}`} initial={false} animate={on ? { rotate: [0, -10, 6, -6, 0], x: [0, -3, 2, -1, 0] } : { rotate: 0, x: 0 }}
        transition={{ duration: 0.9, ease: "easeInOut" }} style={{ transformOrigin: "52px 52px" }}>
        <g transform="rotate(40 52 50)">
          <rect x="48.5" y="34" width="7" height="18" rx="1.5" fill="var(--warm)" stroke={INK} strokeWidth="1.4" />
          <path d="M48.5 52l3.5 6 3.5-6z" fill="var(--panel)" stroke={INK} strokeWidth="1.4" strokeLinejoin="round" />
        </g>
      </motion.g>
    </svg>
  );
}

/** 3D: a cube with real depth, which turns while 3D is picked (or the card is hovered). */
function Cube() {
  const face = "absolute inset-0 rounded-[3px] border-[1.5px] border-solid";
  const s = 30, h = s / 2;
  const faces: [string, string][] = [
    [`translateZ(${h}px)`, "color-mix(in srgb, var(--accent) 80%, white)"],
    [`rotateY(180deg) translateZ(${h}px)`, "var(--accent)"],
    [`rotateY(90deg) translateZ(${h}px)`, "color-mix(in srgb, var(--accent) 75%, black)"],
    [`rotateY(-90deg) translateZ(${h}px)`, "color-mix(in srgb, var(--accent) 90%, white)"],
    [`rotateX(90deg) translateZ(${h}px)`, "var(--mark)"],
    [`rotateX(-90deg) translateZ(${h}px)`, "color-mix(in srgb, var(--accent) 60%, black)"],
  ];
  return (
    <div className="relative grid size-16 place-items-center [perspective:220px]" aria-hidden="true">
      <div className="dim-cube relative" style={{ width: s, height: s }}>
        {faces.map(([t, bg]) => <span key={t} className={face} style={{ transform: t, background: bg, borderColor: INK }} />)}
      </div>
      <span className="absolute bottom-1 h-1.5 w-9 rounded-[50%] bg-ink/15 blur-[2px]" />
    </div>
  );
}

const DIMS: { id: Dim; big: string; word: string; about: string }[] = [
  { id: "2d", big: "2D", word: "Drawn", about: "Flat, hand-drawn characters and motion graphics, with Blender's Grease Pencil" },
  { id: "3d", big: "3D", word: "Built", about: "A world in 3D: modelled characters, lit and filmed with cameras" },
];

/** `styles`: how many styles each has (null while loading). */
export function DimPicker({ value, styles, onChange }: { value: Dim; styles: Record<Dim, number> | null; onChange: (d: Dim) => void }) {
  return (
    <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Video dimension">
      {DIMS.map((d) => {
        const on = d.id === value, n = styles?.[d.id];
        return (
          <motion.button key={d.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(d.id)} title={d.about}
            whileHover={{ y: -2, transition: SPRING.soft }} whileTap={{ scale: 0.985, transition: SPRING.snappy }}
            className={`dim-card group flex cursor-pointer items-center gap-3.5 rounded-3xl border border-solid p-3.5 pr-4 text-left font-sans transition-colors ${on ? "border-mark bg-mark text-mark-text shadow-raise" : "border-line bg-panel text-ink hover:border-accent"}`}>
            <span className={`grid size-[72px] flex-none place-items-center rounded-2xl ${on ? "bg-panel/70" : "bg-ground"}`}>
              {d.id === "2d" ? <Sheet on={on} /> : <Cube />}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-baseline gap-2">
                <strong className="font-serif text-[24px] leading-none">{d.big}</strong>
                <span className={`text-[13px] font-semibold ${on ? "" : "text-ink-soft"}`}>{d.word}</span>
                {n === 0 && <span className={`rounded-full px-2 py-px text-[11px] font-semibold ${on ? "bg-panel/70" : "bg-panel-soft text-muted"}`}>soon</span>}
              </span>
              <span className={`text-[12px] leading-snug ${on ? "opacity-85" : "text-muted"}`}>{d.about}</span>
            </span>
          </motion.button>
        );
      })}
    </div>
  );
}
