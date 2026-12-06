// SPDX-License-Identifier: GPL-3.0-or-later
// A shot's rough storyboard sketch, drawn like a director's pencil thumbnail. Loranze AI draws it as a few shapes in
// a 0-100 frame (types.ts SketchShape); a shot without one gets a rough one from its cast and its camera.
import { useId } from "react";
import type { SketchFill, SketchShape, StoryShot } from "@loranze/core/types";

/** The frame's shape from the project's ("9:16", "16:9", "1:1"). */
export const frameRatio = (frame?: string) => {
  const [w, h] = (frame ?? "16:9").split(":").map(Number);
  return w && h ? w / h : 16 / 9;
};

const FILL: Record<SketchFill, string> = {
  none: "none", accent: "var(--accent)", mark: "var(--mark)", warm: "var(--warm)", fresh: "var(--fresh)", ink: "var(--ink)",
};

/** A rough sketch for a shot Loranze AI hasn't drawn: the cast standing on the ground, big for a close-up, small for a wide. */
export function roughSketch(shot: StoryShot, names: Record<string, string> = {}): SketchShape[] {
  const cam = shot.camera.toLowerCase(), cast = shot.cast.slice(0, 4);
  const close = /close|cu\b|face|detail|insert/.test(cam), wide = /wide|establish|aerial|long|ws\b/.test(cam);
  const out: SketchShape[] = [];
  if (close && cast.length) {
    cast.slice(0, 2).forEach((c, i, all) => out.push({ t: "head", x: all.length === 1 ? 50 : 32 + i * 36, y: 52, r: all.length === 1 ? 28 : 20, label: names[c] ?? c, mood: "neutral" }));
  } else {
    out.push({ t: "ground", y: wide ? 72 : 82 });
    const h = wide ? 22 : 52;
    cast.forEach((c, i) => out.push({ t: "figure", x: ((i + 1) * 100) / (cast.length + 1), y: wide ? 72 : 82, h, label: names[c] ?? c, face: "front" }));
    if (!cast.length) out.push({ t: "box", x: 30, y: wide ? 44 : 38, w: 40, h: wide ? 28 : 44 }, { t: "sun", x: 82, y: 18 });
  }
  if (/push|dolly in|zoom in/.test(cam)) out.push({ t: "arrow", x1: 12, y1: 90, x2: 24, y2: 80 }, { t: "arrow", x1: 88, y1: 90, x2: 76, y2: 80 });
  else if (/pan|track|truck|follow/.test(cam)) out.push({ t: "arrow", x1: 30, y1: 93, x2: 70, y2: 93 });
  return out;
}

/** The pencil drawing. `w` is the width in pixels; the height follows the frame. */
export function Sketch({ shapes, frame, w = 220, faint = false, className = "" }: { shapes: SketchShape[]; frame?: string; w?: number; faint?: boolean; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const ratio = frameRatio(frame), W = 100 * ratio > 100 ? 100 * ratio : 100, H = 100 * ratio > 100 ? 100 : 100 / ratio;
  // the 0-100 frame stretched to the frame's shape: x across W, y down H
  const X = (x: number) => (x / 100) * W, Y = (y: number) => (y / 100) * H, S = Math.min(W, H) / 100;
  const ink = "var(--ink)", stroke = { stroke: ink, strokeWidth: 0.9 * S, fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  const fillOf = (f?: SketchFill) => (f && f !== "none" ? `url(#${uid}-h-${f})` : "none");
  const label = (x: number, y: number, t?: string) => t ? <text x={Math.max(2 * S + t.length * 1.3 * S, Math.min(W - 2 * S - t.length * 1.3 * S, X(x)))} y={y} fontSize={4.2 * S} textAnchor="middle" fill={ink} opacity={0.75} style={{ fontFamily: "var(--font-sans)" }}>{t}</text> : null;

  const draw = (s: SketchShape, i: number) => {
    switch (s.t) {
      case "ground": return <path key={i} d={`M0 ${Y(s.y)} Q ${W * 0.3} ${Y(s.y) - 1.2 * S} ${W * 0.55} ${Y(s.y) + 0.6 * S} T ${W} ${Y(s.y) - 0.5 * S}`} {...stroke} />;
      case "figure": {
        const h = (s.h / 100) * H, x = X(s.x), y = Y(s.y), r = h * 0.13, neck = y - h + 2 * r, hip = y - h * 0.42;
        const dir = s.face === "left" ? -1 : 1;
        const legs = s.pose === "walk" || s.pose === "run"
          ? `M${x} ${hip} L${x + dir * h * 0.2} ${y} M${x} ${hip} L${x - dir * h * 0.16} ${y}`
          : s.pose === "sit" ? `M${x} ${hip} L${x + dir * h * 0.22} ${hip} L${x + dir * h * 0.22} ${y}`
            : `M${x} ${hip} L${x - h * 0.09} ${y} M${x} ${hip} L${x + h * 0.09} ${y}`;
        const sh = neck + h * 0.06, arm = h * 0.26;
        const arms = s.pose === "cheer" ? `M${x} ${sh} L${x - arm * 0.6} ${sh - arm * 0.8} M${x} ${sh} L${x + arm * 0.6} ${sh - arm * 0.8}`
          : s.pose === "point" ? `M${x} ${sh} L${x + dir * arm * 1.1} ${sh - arm * 0.1} M${x} ${sh} L${x - dir * arm * 0.3} ${sh + arm * 0.8}`
            : s.pose === "run" ? `M${x} ${sh} L${x + dir * arm * 0.7} ${sh - arm * 0.4} M${x} ${sh} L${x - dir * arm * 0.7} ${sh + arm * 0.5}`
              : s.pose === "fall" ? `M${x} ${sh} L${x - arm} ${sh - arm * 0.5} M${x} ${sh} L${x + arm} ${sh - arm * 0.6}`
                : `M${x} ${sh} L${x - arm * 0.45} ${sh + arm * 0.85} M${x} ${sh} L${x + arm * 0.45} ${sh + arm * 0.85}`;
        const tilt = s.pose === "fall" ? 14 * dir : s.pose === "run" ? 8 * dir : 0;
        return (
          <g key={i} transform={tilt ? `rotate(${tilt} ${x} ${y})` : undefined}>
            <circle cx={x} cy={neck - r} r={r} {...stroke} fill="var(--panel)" />
            {s.face && s.face !== "front" && <circle cx={x + dir * r * 0.45} cy={neck - r * 1.1} r={0.6 * S} fill={ink} />}
            <path d={`M${x} ${neck} L${x} ${hip} ${legs} ${arms}`} {...stroke} />
            {label(s.x, y + 5 * S, s.label)}
          </g>
        );
      }
      case "head": {
        const x = X(s.x), y = Y(s.y), r = s.r * S, m = s.mood ?? "neutral";
        const mouth = m === "happy" ? `M${x - r * 0.35} ${y + r * 0.3} Q ${x} ${y + r * 0.6} ${x + r * 0.35} ${y + r * 0.3}`
          : m === "sad" || m === "scared" ? `M${x - r * 0.3} ${y + r * 0.5} Q ${x} ${y + r * 0.25} ${x + r * 0.3} ${y + r * 0.5}`
            : m === "angry" ? `M${x - r * 0.3} ${y + r * 0.42} L${x + r * 0.3} ${y + r * 0.42}` : "";
        const brows = m === "angry" ? `M${x - r * 0.5} ${y - r * 0.32} L${x - r * 0.15} ${y - r * 0.2} M${x + r * 0.5} ${y - r * 0.32} L${x + r * 0.15} ${y - r * 0.2}`
          : m === "surprised" || m === "scared" ? `M${x - r * 0.5} ${y - r * 0.38} Q ${x - r * 0.32} ${y - r * 0.48} ${x - r * 0.15} ${y - r * 0.38} M${x + r * 0.15} ${y - r * 0.38} Q ${x + r * 0.32} ${y - r * 0.48} ${x + r * 0.5} ${y - r * 0.38}` : "";
        return (
          <g key={i}>
            <path d={`M${x - r * 0.55} ${y + r * 0.85} L${x - r * 0.75} ${Y(100) + 2} M${x + r * 0.55} ${y + r * 0.85} L${x + r * 0.75} ${Y(100) + 2}`} {...stroke} />
            <ellipse cx={x} cy={y} rx={r * 0.88} ry={r} {...stroke} fill="var(--panel)" />
            <circle cx={x - r * 0.32} cy={y - r * 0.08} r={m === "surprised" || m === "scared" ? r * 0.11 : r * 0.07} fill={ink} />
            <circle cx={x + r * 0.32} cy={y - r * 0.08} r={m === "surprised" || m === "scared" ? r * 0.11 : r * 0.07} fill={ink} />
            {m === "surprised" ? <ellipse cx={x} cy={y + r * 0.42} rx={r * 0.12} ry={r * 0.16} {...stroke} /> : mouth && <path d={mouth} {...stroke} />}
            {brows && <path d={brows} {...stroke} />}
            {label(s.x, Math.min(H - 2 * S, y + r + 6 * S), s.label)}
          </g>
        );
      }
      case "box": return <g key={i}><rect x={X(s.x)} y={Y(s.y)} width={(s.w / 100) * W} height={(s.h / 100) * H} rx={0.8 * S} {...stroke} fill={fillOf(s.fill)} />{label(s.x + s.w / 2, Y(s.y + s.h / 2) + 1.5 * S, s.label)}</g>;
      case "circle": return <g key={i}><circle cx={X(s.x)} cy={Y(s.y)} r={s.r * S} {...stroke} fill={fillOf(s.fill)} />{label(s.x, Y(s.y) + 1.5 * S, s.label)}</g>;
      case "line": return <line key={i} x1={X(s.x1)} y1={Y(s.y1)} x2={X(s.x2)} y2={Y(s.y2)} {...stroke} />;
      case "arrow": {
        const x1 = X(s.x1), y1 = Y(s.y1), x2 = X(s.x2), y2 = Y(s.y2), a = Math.atan2(y2 - y1, x2 - x1), k = 3.2 * S;
        return <path key={i} d={`M${x1} ${y1} L${x2} ${y2} M${x2 - k * Math.cos(a - 0.5)} ${y2 - k * Math.sin(a - 0.5)} L${x2} ${y2} L${x2 - k * Math.cos(a + 0.5)} ${y2 - k * Math.sin(a + 0.5)}`} {...stroke} stroke="var(--accent)" strokeWidth={1.1 * S} />;
      }
      case "text": {
        // words on screen always fit the frame: squeezed if too long, moved in if they'd run off an edge
        const size = 5.5 * S, want = s.text.length * size * 0.6, w = Math.min(want, W - 4 * S);
        const x = Math.max(2 * S + w / 2, Math.min(W - 2 * S - w / 2, X(s.x)));
        return <text key={i} x={x} y={Math.max(size, Math.min(H - 2 * S, Y(s.y)))} fontSize={size} fontWeight={700} textAnchor="middle" fill={ink}
          {...(want > w ? { textLength: w, lengthAdjust: "spacingAndGlyphs" } : {})} style={{ fontFamily: "var(--font-sans)" }}>{s.text}</text>;
      }
      case "sun": { const x = X(s.x), y = Y(s.y), r = 5 * S; return <g key={i}><circle cx={x} cy={y} r={r} {...stroke} fill={`url(#${uid}-h-mark)`} />{[0, 1, 2, 3, 4, 5, 6, 7].map((k) => { const a = (k * Math.PI) / 4; return <line key={k} x1={x + Math.cos(a) * r * 1.4} y1={y + Math.sin(a) * r * 1.4} x2={x + Math.cos(a) * r * 1.9} y2={y + Math.sin(a) * r * 1.9} {...stroke} />; })}</g>; }
      case "cloud": { const x = X(s.x), y = Y(s.y), w = (s.w / 100) * W, r = w / 4; return <path key={i} d={`M${x - w / 2} ${y} a${r} ${r} 0 0 1 ${r * 1.2} ${-r * 0.8} a${r * 1.1} ${r * 1.1} 0 0 1 ${r * 1.8} ${-r * 0.2} a${r} ${r} 0 0 1 ${r} ${r} Z`} {...stroke} />; }
      case "path": return <path key={i} d={s.d} transform={`scale(${W / 100} ${H / 100})`} {...stroke} strokeWidth={(0.9 * S * 200) / (W + H)} fill={fillOf(s.fill)} />;
    }
  };

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={w} height={(w * H) / W} className={`block rounded-lg bg-panel ${className}`} style={{ opacity: faint ? 0.55 : 1 }} role="img" aria-label="Sketch of the shot">
      <defs>
        {/* pencil: a little wobble on every line */}
        <filter id={`${uid}-pencil`} x="-5%" y="-5%" width="110%" height="110%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="3" />
          <feDisplacementMap in="SourceGraphic" scale={0.9 * S} />
        </filter>
        {(Object.keys(FILL) as SketchFill[]).filter((f) => f !== "none").map((f) => (
          <pattern key={f} id={`${uid}-h-${f}`} width={2.4 * S} height={2.4 * S} patternUnits="userSpaceOnUse" patternTransform="rotate(40)">
            <rect width={2.4 * S} height={2.4 * S} fill={FILL[f]} opacity={0.18} />
            <line x1="0" y1="0" x2="0" y2={2.4 * S} stroke={FILL[f]} strokeWidth={0.6 * S} opacity={0.7} />
          </pattern>
        ))}
      </defs>
      <g filter={`url(#${uid}-pencil)`}>{shapes.map(draw)}</g>
    </svg>
  );
}
