// The Story page's left side: Loranze Agent, the director's partner. The whole conversation is kept (story/chat.json);
// each turn shows what it did in a drop-down, and quick asks sit over the box. It writes onto the board on the right.
import { useEffect, useRef, useState } from "react";
import type { Story, StoryChatTurn, StoryStep } from "./types.ts";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { LogoMark, LoranzeLoading } from "./MissionControl.tsx";
import { AnimatePresence, Collapse, SPRING, motion } from "./motion.tsx";
import { useStory } from "./StoryBoard.tsx";

export const Bubble = ({ you, children }: { you?: boolean; children: React.ReactNode }) => (
  <div className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-line [overflow-wrap:anywhere] ${you ? "self-end rounded-br-md bg-mark text-mark-text" : "self-start rounded-bl-md bg-panel text-ink shadow-raise"}`}>{children}</div>
);

const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

/** Loranze Agent's words, read cleanly: **bold** as bold, [name](link) as a link, bare links shortened, and a closing
 * "Sources:" list as small chips under the words instead of a wall of addresses. */
export function Said({ text }: { text: string }) {
  const m = text.match(/\n\s*(?:\*\*)?sources:?(?:\*\*)?:?\s*\n([\s\S]*)$/i);
  const body = (m ? text.slice(0, m.index) : text).replace(/^#+\s*/gm, "").replace(/^\s*[-*]\s+/gm, "• ").trim();
  const sources = m ? [...m[1]!.matchAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)]+)/g)].map((x) => ({ name: x[1] ?? host(x[3]!), url: x[2] ?? x[3]! })) : [];
  const inline = (t: string, k: string): React.ReactNode[] => t.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s)]+)/g).map((part, i) => {
    if (/^\*\*[^*]+\*\*$/.test(part)) return <strong key={k + i} className="font-semibold">{part.slice(2, -2)}</strong>;
    const md = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (md) return <a key={k + i} href={md[2]} target="_blank" rel="noreferrer" className="text-accent-text underline decoration-accent/40">{md[1]}</a>;
    if (/^https?:\/\//.test(part)) return <a key={k + i} href={part} target="_blank" rel="noreferrer" className="text-accent-text underline decoration-accent/40">{host(part)}</a>;
    return part;
  });
  return (
    <>
      {inline(body, "b")}
      {sources.length > 0 && (
        <span className="mt-2.5 flex flex-wrap gap-1.5 border-0 border-t border-solid border-line pt-2.5 whitespace-normal">
          <span className="w-full text-[10.5px] font-bold tracking-wide text-muted uppercase">Sources</span>
          {sources.map((x, i) => (
            <a key={i} href={x.url} target="_blank" rel="noreferrer" title={x.url}
              className="max-w-full truncate rounded-full bg-panel-soft px-2.5 py-0.5 text-[11.5px] text-ink-soft no-underline hover:bg-accent/15 hover:text-ink">{x.name}</a>
          ))}
        </span>
      )}
    </>
  );
}

/** What Loranze Agent did in a turn, folded away once it's done. */
function Steps({ t, live, onStop }: { t: StoryChatTurn; live: boolean; onStop: () => void }) {
  const [open, setOpen] = useState(live);
  useEffect(() => { setOpen(live); }, [live]);
  if (!live && !t.steps.length) return null;
  const sum = live ? (t.steps.at(-1) ?? "Thinking…") : [`${t.steps.length} step${t.steps.length === 1 ? "" : "s"}`, t.ms && `${Math.round(t.ms / 1000)} s`].filter(Boolean).join(" · ");
  return (
    <div className="self-stretch rounded-2xl bg-panel shadow-raise">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 rounded-2xl border-0 bg-transparent px-3.5 py-2.5 text-left font-sans text-[12.5px] text-ink">
        {live ? <span className="grid flex-none"><LoranzeLoading size={16} /></span>
          : <span className="grid size-4 flex-none place-items-center rounded-full bg-fresh/20 text-[10px] font-bold text-fresh">✓</span>}
        <span className="min-w-0 flex-1 truncate"><strong className="font-semibold">{live ? "Working" : "Done"}</strong> <span className="text-muted">· {sum}</span></span>
        <motion.svg animate={{ rotate: open ? 180 : 0 }} transition={SPRING.snappy} viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none text-muted" aria-hidden="true"><path d="m4 6 4 4 4-4" /></motion.svg>
      </button>
      <Collapse open={open}>
        <ul className="m-0 flex list-none flex-col gap-0.5 border-0 border-t border-solid border-line px-3.5 pt-2.5 pb-3">
          {t.steps.map((x, i) => (
            <li key={i} className="flex min-w-0 items-baseline gap-1.5 text-[11.5px] text-ink-soft">
              <span className="w-4 flex-none text-center text-muted" aria-hidden="true">{x.startsWith("Searching") ? "⌕" : x.startsWith("Reading") ? "▤" : "·"}</span>
              <span className="min-w-0 truncate" title={x}>{x}</span>
            </li>
          ))}
          {live && <li className="pl-5.5 text-[11.5px] text-muted">Thinking…</li>}
          {live && <li><button type="button" className="linkish mt-1.5 text-[12px]" onClick={onStop}>Stop</button></li>}
        </ul>
      </Collapse>
    </div>
  );
}

/** The Story wizard's steps, on the left: where you are, what's done, and a click to go back or on. */
function Steps3({ project, story }: { project: string; story: Story }) {
  const step = story.brief.step;
  const at = ["topic", "story", "voice"].indexOf(step);
  const all: [StoryStep, string, string][] = [
    ["topic", "Topic", story.brief.topic || "Find what to make"],
    ["story", "Story", story.storyboard.scenes.length ? `${story.storyboard.scenes.flatMap((s) => s.shots).length} shots · ${story.storyboard.lines.length} lines` : "Hooks, script, storyboard"],
    ["voice", "Voice", "Record the script"],
  ];
  const can = (s: StoryStep) => s === "topic" || (s === "story" && !!story.brief.topic) || (s === "voice" && story.storyboard.lines.length > 0);
  return (
    <ol className="m-0 flex list-none flex-col gap-0.5 border-0 border-b border-solid border-line px-3 py-2.5">
      {all.map(([s, label, sub], i) => {
        const on = i === at, done = i < at || (s === "topic" && !!story.brief.topic && !on), open = !on && can(s);
        return (
          <li key={s}>
            <button type="button" disabled={!open} onClick={() => api.writeStory(project, { step: s }).catch(() => {})} aria-current={on ? "step" : undefined}
              className={`relative flex w-full items-center gap-2.5 rounded-xl border-0 bg-transparent px-2 py-1.5 text-left font-sans transition-colors ${on ? "text-mark-text" : "text-ink"} ${open ? "cursor-pointer hover:bg-panel" : "cursor-default"} disabled:opacity-100`}>
              {on && <motion.span layoutId="story-step" transition={SPRING.snappy} className="absolute inset-0 -z-0 rounded-xl bg-mark" aria-hidden="true" />}
              <span className={`relative grid size-6 flex-none place-items-center rounded-full text-[11.5px] font-bold ${on ? "bg-mark-text/15" : done ? "bg-fresh/20 text-fresh" : "bg-panel text-muted shadow-raise"}`}>{done ? "✓" : i + 1}</span>
              <span className="relative min-w-0 flex-1">
                <span className={`block text-[13px] font-semibold ${!on && !done && !open ? "text-muted" : ""}`}>{label}</span>
                <span className={`block truncate text-[11.5px] ${on ? "opacity-75" : "text-muted"}`} title={sub}>{sub}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Quick asks over the box: one click, Loranze Agent does it. */
const QUICK: [string, string][] = [
  ["Three new hooks", "Give me three new hooks, stronger than these: each the first 2 seconds, what we see and the first words."],
  ["Sketch every shot", "Redraw the sketch of every shot so each matches its words and reads clearly as a storyboard thumbnail: who's where, how big, and the movement."],
  ["Tighter", "Make it tighter: cut what doesn't earn its place, keep the length, and keep the hook."],
  ["Funnier", "Make it funnier without losing the facts: better gags in the action and sharper lines."],
  ["Sound pass", "Do a sound pass: give every shot its effects and the music's cues, so the rhythm builds to the end."],
];

export function StoryChat({ project }: { project: string }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<StoryChatTurn[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const { story } = useStory(project);
  const hookNow = useRef<string | undefined>(undefined);
  hookNow.current = story?.brief.hook || undefined;
  const step = story?.brief.step ?? "story";
  const empty = !story?.storyboard.scenes.length && !story?.storyboard.lines.length;
  const box = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const working = !!last && !last.done;
  const [away, setAway] = useState(false);
  const toLatest = () => box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" });

  useEffect(() => {
    setTurns([]);
    api.storyChat(project).then((t) => setTurns((now) => (now.length ? now : t))).catch(() => {});
    return onEvent((ev) => {
      if (ev.type !== "story-ai" || ev.project !== project) return;
      setTurns((ts) => {
        if (ev.phase === "start") return ts.at(-1)?.message === ev.message && !ts.at(-1)!.done ? ts : [...ts, { message: ev.message, at: new Date().toISOString(), steps: [], reply: "", hook: hookNow.current }];
        const t = ts.at(-1);
        if (!t) return ts;
        const up = (patch: Partial<StoryChatTurn>) => [...ts.slice(0, -1), { ...t, ...patch }];
        if (ev.phase === "step") return up({ steps: [...t.steps, ev.say] });
        if (ev.phase === "text") return up({ reply: ev.text });
        if (ev.phase === "done") return up({ reply: ev.text || t.reply, updated: ev.updated, error: ev.problem, done: true, ms: ev.ms });
        if (ev.phase === "error") return up({ error: ev.stopped ? "Stopped." : ev.limit ? `Your Claude plan's limit is reached for now. ${ev.message}` : ev.message, done: true });
        return ts;
      });
    });
  }, [project]);

  // a project that came with its topic: Loranze Agent gets to know it and drafts the story by itself (the core does it once)
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { setLoaded(false); api.storyChat(project).then(() => setLoaded(true)).catch(() => {}); }, [project]);
  useEffect(() => {
    if (loaded && story?.brief.topic && empty && !turns.length && !working) api.kickoffStory(project).catch((x) => setErr((x as Error).message));
  }, [loaded, !!story?.brief.topic, empty]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (!away) box.current?.scrollTo({ top: box.current.scrollHeight }); }, [turns]);   // eslint-disable-line react-hooks/exhaustive-deps

  const send = async (message: string) => {
    message = message.trim();
    if (!message || working) return;
    setErr(null);
    setTurns((ts) => [...ts, { message, at: new Date().toISOString(), steps: [], reply: "", hook: hookNow.current }]);
    setText("");
    try { await api.storyAi(project, message); }
    catch (x) { setTurns((ts) => [...ts.slice(0, -1), { ...ts.at(-1)!, error: (x as Error).message, done: true }]); }
  };
  const draft = () => { setErr(null); api.draftStory(project).catch((x) => setErr((x as Error).message)); };
  const stop = () => api.storyAiStop(project).catch(() => {});

  const hello = step === "topic" && story?.brief.topic
    ? "This video already has its topic. I'll get to know it (what it is, why it's trending, who's watching), then draft the story. Or ask me to look for another topic."
    : step === "topic"
    ? "What kind of videos do you make, and who watches? “History mysteries for teens”, “science that sounds fake”, or just “surprise me”. I'll look at what's doing well and put scored topics on the board."
    : empty && story?.brief.topic ? "Getting to know the topic first: a few searches for the facts, why it's trending and who's watching. Then I draft the hooks, the script and every shot, with a sketch and the sound for each."
    : empty ? "I'm your story partner. Press Draft the whole story and I'll write the hooks, the script and every shot, with a sketch of each and its sound. Or tell me what you have in mind first."
      : "You direct, I draft. Tell me what to change: a shot, the pace, a line, the ending. Every change lands on the board, and Undo takes it back.";

  return (
    <aside className="flex h-full min-h-0 flex-col border-0 border-r border-solid border-line bg-panel-soft/60">
      <header className="flex items-center gap-2.5 border-0 border-b border-solid border-line px-4 py-3">
        <LogoMark size={32} spin={working} />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[14px] font-semibold text-ink">Loranze Agent</p>
          <p className="m-0 flex items-center gap-1.5 text-[11.5px] text-muted"><span className={`size-1.5 rounded-full ${working ? "bg-accent" : "bg-fresh"}`} />{working ? "Working on the story…" : step === "topic" ? "Finding the topic · web search" : "Director mode · your Claude Code"}</p>
        </div>
      </header>
      {story && <Steps3 project={project} story={story} />}

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={box} onScroll={(e) => { const el = e.currentTarget; setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 60); }}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Bubble>{hello}</Bubble>
          {story?.brief.hook && turns.some((t) => t.hook && t.hook !== story.brief.hook) && (
            <p className="m-0 self-center rounded-full bg-mark/60 px-3 py-1 text-center text-[11.5px] text-mark-text" title={story.brief.hook}>
              The conversation for the active hook · <span className="font-semibold">“{story.brief.hook.slice(0, 40)}{story.brief.hook.length > 40 ? "…" : ""}”</span>
            </p>
          )}
          {turns.map((t, i) => (!t.hook || !story?.brief.hook || t.hook === story.brief.hook || (!t.done && i === turns.length - 1)) && (
            <motion.div key={i} className="flex flex-col gap-2.5" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }}>
              <Bubble you>{t.message}</Bubble>
              <Steps t={t} live={!t.done && i === turns.length - 1} onStop={stop} />
              <AnimatePresence>{t.reply && <motion.div key="r" className="flex flex-col" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }}><Bubble><Said text={t.reply} /></Bubble></motion.div>}</AnimatePresence>
              {t.updated && <motion.p className="m-0 self-start pl-1 text-[11.5px] text-fresh" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1, transition: SPRING.snappy }}>✓ The board is updated</motion.p>}
              {t.error && <p className="danger small m-0" role="alert">{t.error}</p>}
            </motion.div>
          ))}
          {err && <p className="danger small m-0" role="alert">{err}</p>}
        </div>
        <AnimatePresence>
          {away && (
            <motion.button type="button" onClick={toLatest} aria-label="Go to the latest"
              initial={{ opacity: 0, y: 8, x: "-50%" }} animate={{ opacity: 1, y: 0, x: "-50%", transition: SPRING.soft }} exit={{ opacity: 0, y: 8, x: "-50%", transition: { duration: 0.12 } }}
              className="absolute bottom-3 left-1/2 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-solid border-line bg-panel/70 px-3.5 py-1.5 font-sans text-[12.5px] font-semibold whitespace-nowrap text-ink shadow-lift backdrop-blur-xl backdrop-saturate-150 hover:bg-panel/90">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" /></svg>
              {working ? "Latest · working" : "Latest"}
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      <form className="flex flex-col gap-2 border-0 border-t border-solid border-line px-4 py-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        {step === "story" && (
          <div className="flex flex-wrap gap-1.5">
            {empty
              ? <button type="button" className="btn" disabled={working} onClick={draft}>Draft the whole story</button>
              : QUICK.map(([label, ask], i) => (
                <motion.button key={label} type="button" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0, transition: { ...SPRING.soft, delay: i * 0.04 } }} whileTap={{ scale: 0.95 }} disabled={working} onClick={() => send(ask)} title={ask}
                  className="cursor-pointer rounded-full border border-solid border-line bg-panel px-2.5 py-1 font-sans text-[11.5px] text-ink-soft hover:border-accent hover:text-ink disabled:cursor-default disabled:opacity-50">{label}</motion.button>
              ))}
          </div>
        )}
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={8000} disabled={working}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
          placeholder={step === "topic" ? "Your niche, an idea, or “surprise me”…" : "Direct it: “open on the bacterium”, “shot 3 closer”, “end on a question”…"}
          className="box-border w-full resize-none rounded-xl border border-solid border-line bg-panel px-3 py-2 font-sans text-[13px] text-ink focus:outline-2 focus:outline-accent/45" />
        <div className="flex items-center gap-2">
          <span className="flex-1 truncate text-[11px] text-muted">Enter to send · Shift+Enter for a new line</span>
          {working ? <button type="button" className="btn ghost" onClick={stop}>Stop</button> : <button className="btn" disabled={!text.trim()}>Send</button>}
        </div>
      </form>
    </aside>
  );
}
