// The five stages of a video (docs/PIPELINE.md): where the project is, what each still needs. Any stage can be
// opened at any time; the ticks only say what's ready.
import type { Stage, StageState } from "@loranze/core/types";

export const STAGE_NAMES: Record<Stage, string> = { story: "Story", characters: "Characters", world: "World", animate: "Animate", studio: "Studio" };

export function StageBar({ stage, stages = [], onPick, busy }: { stage: Stage; stages?: StageState[]; onPick: (s: Stage) => void; busy?: boolean }) {
  return (
    <nav className="stage-bar" aria-label="Stages">
      {stages.map((s, i) => (
        <button key={s.stage} className={`stage ${s.stage === stage ? "on" : ""} ${s.done ? "done" : ""}`} disabled={busy}
          onClick={() => s.stage !== stage && onPick(s.stage)}
          title={s.done ? `${STAGE_NAMES[s.stage]}: ready` : s.needs.length ? `${STAGE_NAMES[s.stage]} needs: ${s.needs.join(", ")}` : STAGE_NAMES[s.stage]}>
          <span className="stage-n">{s.done ? "✓" : i + 1}</span>{STAGE_NAMES[s.stage]}
        </button>
      ))}
    </nav>
  );
}

/** What the open stage still needs, in a line. */
export function StageNeeds({ stage, stages = [] }: { stage: Stage; stages?: StageState[] }) {
  const s = stages.find((x) => x.stage === stage);
  if (!s || s.done || !s.needs.length) return null;
  return <p className="muted small needs">Needs: {s.needs.join(", ")}</p>;
}
