// The Story stage's conversation with Loranze AI: it asks about the topic, the audience, the catch and the hook,
// then writes the script and the shots onto the board (the centre). No Blender here.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { useStory } from "./StoryBoard.tsx";

/** One exchange in the chat, as it's shown. */
interface ChatTurn { message: string; steps?: string[]; reply: string; error?: string | null; updated?: boolean; done?: boolean }

export function StoryChat({ project }: { project: string }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const { story } = useStory(project);
  const topicStep = story?.brief.step === "topic";
  const box = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const working = !!last && !last.done;

  useEffect(() => {
    setTurns([]);
    return onEvent((ev) => {
      if (ev.type !== "story-ai" || ev.project !== project) return;
      setTurns((ts) => {
        if (ev.phase === "start") return ts.at(-1)?.message === ev.message && !ts.at(-1)!.done ? ts : [...ts, { message: ev.message, steps: [], reply: "" }];
        const t = ts.at(-1);
        if (!t) return ts;
        const up = (patch: Partial<ChatTurn>) => [...ts.slice(0, -1), { ...t, ...patch }];
        if (ev.phase === "step") return up({ steps: [...(t.steps ?? []), ev.say] });
        if (ev.phase === "text") return up({ reply: ev.text });
        if (ev.phase === "done") return up({ reply: ev.text || t.reply, updated: ev.updated, error: ev.problem, done: true });
        if (ev.phase === "error") return up({ error: ev.limit ? `Your Claude plan's limit is reached for now. ${ev.message}` : ev.message, done: true });
        return ts;
      });
    });
  }, [project]);

  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [turns]);

  const ask = async (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || working) return;
    setTurns((ts) => [...ts, { message, steps: [], reply: "" }]);
    setText("");
    try { await api.storyAi(project, message); }
    catch (x) { setTurns((ts) => [...ts.slice(0, -1), { ...ts.at(-1)!, error: (x as Error).message, done: true }]); }
  };

  return (
    <div className="ai-panel story-chat">
      <h3>Loranze AI · {topicStep ? "Find the topic" : "Story"}</h3>
      <div className="ai-log" ref={box}>
        {turns.map((t, i) => (
          <div className="ai-turn" key={i}>
            <p className="ai-ask">{t.message}</p>
            {!!t.steps?.length && <ul className="ai-steps">{t.steps.map((s, k) => <li key={k}>{s}</li>)}</ul>}
            {t.reply && <p className="ai-reply">{t.reply}</p>}
            {t.updated && <p className="muted small">The board is updated.</p>}
            {t.error && <p className="danger small">{t.error}</p>}
          </div>
        ))}
        {working && <p className="busy small">{topicStep ? "Researching…" : "Thinking…"} <button type="button" className="linkish" onClick={() => api.storyAiStop(project)}>Stop</button></p>}
        {!turns.length && (topicStep
          ? <p className="muted small">What kind of videos do you make, and who watches? “History mysteries for teens”, “science that sounds fake”, or just “surprise me”. Loranze AI looks at what's doing well right now and puts scored topics on the board.</p>
          : <p className="muted small">Now the story. Loranze AI asks about the catch and the hook, then writes the script and the shots on the board.</p>)}
      </div>
      <form onSubmit={ask} className="ai-form">
        <textarea rows={3} placeholder={topicStep ? "Your niche, an idea, or “surprise me”…" : "Tell Loranze AI about the video…"} value={text} disabled={working}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) ask(e); e.stopPropagation(); }} />
        <div className="row-end"><button className="btn" disabled={working || !text.trim()}>{working ? "Thinking…" : "Send"}</button></div>
      </form>
    </div>
  );
}
