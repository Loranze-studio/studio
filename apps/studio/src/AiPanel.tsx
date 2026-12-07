// Ask Loranze AI: the user's own Claude Code changes the shot. With something selected, the request is about only
// that (and its parts) — the tools refuse anything else, and if anything outside it changed, the whole turn is put
// back. The steps show as they happen; the changes show in Blender's window as they are made. The whole turn is one
// Undo.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { Said } from "./StoryChat.tsx";
import type { AiOutcome, StudioEvent } from "@loranze/core/types";

/** A turn's end, as the panel keeps it: done or failed, with what changed (if it got that far). */
type Outcome = Partial<AiOutcome> & { ms?: number };
/** One turn, as the panel shows it. */
interface TurnView { message: string; scope: string | null; steps: string[]; reply: string; outcome?: Outcome; error?: string }
export type AiEnd = Extract<StudioEvent, { type: "ai"; phase: "done" | "error" }>;

export function AiPanel({ project, shot, selected, selectedName, onDone, onUndo }: {
  project: string; shot: string; selected: string | null; selectedName?: string;
  onDone?: (ev: AiEnd) => void; onUndo?: () => void;
}) {
  const [text, setText] = useState("");
  const [whole, setWhole] = useState(false);              // ignore the selection: the whole shot
  const [turn, setTurn] = useState<TurnView | null>(null);
  const [history, setHistory] = useState<TurnView[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const scope = whole ? null : selected;
  const working = !!turn && !turn.outcome && !turn.error;

  useEffect(() => {
    return onEvent((ev) => {
      if (ev.type !== "ai" || ev.project !== project || ev.shot !== shot) return;
      setTurn((t): TurnView | null => {
        if (ev.phase === "start") return { message: ev.message, scope: ev.scope, steps: [], reply: "" };
        if (!t) return t;
        if (ev.phase === "step") return { ...t, steps: [...t.steps, ev.say] };
        if (ev.phase === "text") return { ...t, reply: ev.text };
        if (ev.phase === "done") return { ...t, reply: ev.text || t.reply, outcome: ev };
        if (ev.phase === "error" && ev.stopped) return { ...t, error: ev.message, outcome: ev };
        if (ev.phase === "error") return { ...t, error: ev.limit ? `Your Claude plan's limit is reached for now. ${ev.message}` : ev.message, outcome: ev };
        return t;
      });
      if (ev.phase === "done" || ev.phase === "error") onDone?.(ev);
    });
  }, [project, shot]);

  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [turn]);

  const ask = async (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || working) return;
    if (turn?.outcome) setHistory((h) => [...h, turn]);
    setTurn({ message, scope, steps: [], reply: "" });
    setText("");
    try { await api.ai(project, shot, message, scope); }
    catch (x) { setTurn((t) => t && ({ ...t, error: (x as Error).message, outcome: {} })); }
  };

  const Turn = ({ t, last }: { t: TurnView; last?: boolean }) => (
    <div className="ai-turn">
      <p className="ai-ask">{t.message}{t.scope ? <span className="chip">only {t.scope === selected ? selectedName : t.scope}</span> : <span className="chip">whole shot</span>}</p>
      {t.steps.length > 0 && <ul className="ai-steps">{t.steps.map((s, i) => <li key={i}>{s}</li>)}</ul>}
      {t.reply && <p className="ai-reply"><Said text={t.reply} /></p>}
      {t.error && <p className="danger small">{t.error}</p>}
      {t.outcome?.reverted && <p className="danger small">It changed something outside what you selected, so the whole change was undone.</p>}
      {last && t.outcome && !t.error && !t.outcome.reverted && (t.outcome.changed?.length ? (
        <p className="muted small">Changed {t.outcome.changed.length} thing{t.outcome.changed.length > 1 ? "s" : ""} · {((t.outcome.ms ?? 0) / 1000).toFixed(0)} s
          {" · "}<button className="linkish" onClick={onUndo}>Undo this</button></p>
      ) : <p className="muted small">Nothing changed.</p>)}
    </div>
  );

  return (
    <div className="ai-panel">
      <h3>Ask Loranze AI</h3>
      <div className="ai-log" ref={box}>
        {history.slice(-3).map((t, i) => <Turn key={i} t={t} />)}
        {turn && <Turn t={turn} last />}
        {working && <p className="busy small">Working in Blender… <button type="button" className="linkish" onClick={() => api.aiStop(project, shot)} title="Stop the AI (what it already changed stays; Undo puts it back)">Stop</button></p>}
        {!turn && !history.length && <p className="muted small">{selected ? `Ask for a change to ${selectedName}: “make it bigger”, “turn it to face the door”, “make it bounce twice”.` : "Select something in Blender to change just that, or ask about the whole shot: “make it sunset”, “add a crate by the door”."}</p>}
      </div>
      <form onSubmit={ask} className="ai-form">
        <div className="ai-scope">
          {selected ? (
            <>
              <span className={`chip ${whole ? "" : "on"}`}>{whole ? "Whole shot" : `Only: ${selectedName}`}</span>
              <button type="button" className="linkish" onClick={() => setWhole(!whole)}>{whole ? `just ${selectedName}` : "whole shot instead"}</button>
            </>
          ) : <span className="chip">Whole shot</span>}
        </div>
        <textarea rows={2} placeholder={scope ? `What should change about ${selectedName}?` : "What should change in the shot?"} value={text}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) ask(e); e.stopPropagation(); }} disabled={working} />
        <div className="row-end">
          <button className="btn" disabled={working || !text.trim()}>{working ? "Working…" : "Ask"}</button>
        </div>
      </form>
    </div>
  );
}
