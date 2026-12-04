// The five stages of a video (docs/PIPELINE.md): their names, and what the open one still needs. The stages
// themselves, with what each is doing, are Mission Control's rail (MissionControl.tsx).
import type { Stage, StageState } from "@loranze/core/types";

export const STAGE_NAMES: Record<Stage, string> = { story: "Story", characters: "Characters", world: "World", animate: "Animate", studio: "Studio" };

/** What the open stage still needs, in a line. */
export function StageNeeds({ stage, stages = [] }: { stage: Stage; stages?: StageState[] }) {
  const s = stages.find((x) => x.stage === stage);
  if (!s || s.done || !s.needs.length) return null;
  return <p className="muted small needs">Needs: {s.needs.join(", ")}</p>;
}
