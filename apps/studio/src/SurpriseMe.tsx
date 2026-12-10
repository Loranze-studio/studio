// SPDX-License-Identifier: GPL-3.0-or-later
// "Surprise me" on the new-project form: a few questions (what kind of video, who for, a direction, where it goes,
// which country), then Loranze looks at what's trending (YouTube, Google Trends, Wikipedia, Hacker News: core
// trends.ts) and Loranze Agent turns it into idea cards (core ideas.ts). "Use this idea" fills the form.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { LogoMark, LoranzeLoading } from "./MissionControl.tsx";
import { ThemeToggle } from "./theme.tsx";
import { AnimatePresence, Collapse, motion, SPRING } from "./motion.tsx";
import type { IdeaCard, IdeasAsk, IdeasRun, SourceStatus, ThemeMode, VideoType } from "./types.ts";

/** The AI mark: a big four-pointed sparkle and a small one. */
export function Sparkle({ size = 16, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className={className}>
      <path d="M10 2.5c.5 3.9 2.6 6 6.5 6.5-3.9.5-6 2.6-6.5 6.5-.5-3.9-2.6-6-6.5-6.5 3.9-.5 6-2.6 6.5-6.5Z" fill="currentColor" />
      <path d="M18.5 13.5c.3 2 1.2 2.9 3.2 3.2-2 .3-2.9 1.2-3.2 3.2-.3-2-1.2-2.9-3.2-3.2 2-.3 2.9-1.2 3.2-3.2Z" fill="currentColor" opacity=".75" />
    </svg>
  );
}

/** The button by the form's title. It twinkles on hover. */
export function SurpriseButton({ onClick }: { onClick: () => void }) {
  return (
    <motion.button type="button" onClick={onClick} title="Loranze looks at what's trending and suggests ideas"
      whileHover="on" whileTap={{ scale: 0.97 }} initial="off"
      className="group inline-flex flex-none cursor-pointer items-center gap-2 rounded-full border border-solid border-mark bg-mark py-2 pr-4 pl-3 font-sans text-[14px] font-semibold text-mark-text shadow-raise">
      <motion.span variants={{ off: { rotate: 0, scale: 1 }, on: { rotate: [0, -18, 14, 0], scale: [1, 1.2, 1] } }} transition={{ duration: 0.6 }} className="grid place-items-center">
        <Sparkle size={18} />
      </motion.span>
      Surprise me
    </motion.button>
  );
}

// ---------- the questions ----------

/** A little drawing per type of video, in the picture-card style. */
const TYPE_ICON: Record<string, string> = {
  any: "",
  explainer: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3Z",
  "story-short": "M4 5a2 2 0 0 1 2-2h5v17H6a2 2 0 0 0-2 2V5Zm16 0a2 2 0 0 0-2-2h-5v17h5a2 2 0 0 1 2 2V5Z",
  "character-comedy": "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-4-7c1 2 2.5 3 4 3s3-1 4-3M9 9.5h.01M15 9.5h.01",
  documentary: "M3 7h12v10H3zM15 10l6-3v10l-6-3",
  cinematic: "M4 10h16v10H4zM4 10l2-5 14-1-1 5M8 5l2 4M13 4.5l2 4.5",
  "product-promo": "M3 8l9-5 9 5v8l-9 5-9-5V8Zm0 0 9 5 9-5M12 13v8",
  animation: "M15 4l5 5L9 20H4v-5L15 4ZM13 6l5 5",
};
function TypeGlyph({ id, on }: { id: string; on: boolean }) {
  return (
    <span className={`grid size-10 flex-none place-items-center rounded-xl ${on ? "bg-panel/70" : "bg-ground"}`}>
      {id === "any" ? <Sparkle size={20} className={on ? "" : "text-accent"} /> : (
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={TYPE_ICON[id] ?? TYPE_ICON.explainer} /></svg>
      )}
    </span>
  );
}

const AUDIENCES = ["Everyone", "Kids", "Teens", "Adults"];
const PLATFORMS = ["YouTube", "Shorts", "TikTok", "Instagram", "Facebook", "LinkedIn"];
const COUNTRIES: [string, string][] = [["US", "United States"], ["IN", "India"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["FR", "France"], ["ES", "Spain"], ["IT", "Italy"], ["BR", "Brazil"], ["MX", "Mexico"], ["JP", "Japan"], ["KR", "South Korea"], ["ID", "Indonesia"], ["PH", "Philippines"], ["NG", "Nigeria"], ["ZA", "South Africa"], ["AE", "UAE"], ["SG", "Singapore"], ["NZ", "New Zealand"]];
const ASK_KEY = "loranze:surprise-ask";

const Pill = ({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) =>
  <button type="button" className="pill" aria-pressed={on} onClick={onClick} title={title}>{children}</button>;

/** The questions, as Loranze Agent's first message in the left column. */
function Questions({ types, ask, set, region, onGo, busy }: { types: VideoType[]; ask: Partial<IdeasAsk>; set: (p: Partial<IdeasAsk>) => void; region: string; onGo: () => void; busy: boolean }) {
  const kinds = [{ id: "any", name: "Any type", about: "Loranze picks what suits each idea" }, ...types.map((t) => ({ id: t.id, name: t.name, about: t.about }))];
  const country = ask.region || region;
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-1.5 text-[12px] font-bold text-ink-soft">What kind of video?</legend>
        <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="What kind of video">
          {kinds.map((k) => {
            const on = (ask.type ?? "any") === k.id;
            return (
              <motion.button key={k.id} type="button" role="radio" aria-checked={on} onClick={() => set({ type: k.id === "any" ? null : k.id })} title={k.about}
                whileHover={{ y: -1, transition: SPRING.soft }} whileTap={{ scale: 0.98, transition: SPRING.snappy }}
                className={`flex cursor-pointer items-center gap-2 rounded-xl border border-solid p-1.5 pr-2 text-left font-sans transition-colors ${on ? "border-mark bg-mark text-mark-text shadow-raise" : "border-line bg-panel text-ink hover:border-accent"}`}>
                <TypeGlyph id={k.id} on={on} />
                <span className="min-w-0 truncate font-serif text-[14px] leading-tight">{k.name}</span>
              </motion.button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-1.5 text-[12px] font-bold text-ink-soft">Who's it for?</legend>
        <div className="pills">{AUDIENCES.map((a) => <Pill key={a} on={(ask.audience ?? "Everyone") === a} onClick={() => set({ audience: a === "Everyone" ? null : a })}>{a}</Pill>)}</div>
      </fieldset>
      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-1.5 text-[12px] font-bold text-ink-soft">Where will it go?</legend>
        <div className="pills">
          {PLATFORMS.map((p) => {
            const on = !!ask.platforms?.includes(p);
            return <Pill key={p} on={on} onClick={() => set({ platforms: on ? ask.platforms!.filter((x) => x !== p) : [...(ask.platforms ?? []), p] })}
              title={p === "Facebook" ? "Facebook has no open trends: Loranze Agent searches the web for what's doing well there" : undefined}>{p}</Pill>;
          })}
        </div>
      </fieldset>
      <div>
        <label htmlFor="sm-direction" className="mb-1.5 block text-[12px] font-bold text-ink-soft">A direction <span className="font-normal text-muted">(optional)</span></label>
        <input id="sm-direction" value={ask.direction ?? ""} maxLength={200} onChange={(e) => set({ direction: e.target.value })} onKeyDown={(e) => e.key === "Enter" && onGo()}
          placeholder="Space, money, cricket… or leave it to the trends"
          className="box-border w-full rounded-full border border-solid border-line bg-panel px-3.5 py-2 font-sans text-[13px] text-ink focus:outline-2 focus:outline-offset-1 focus:outline-accent/45" />
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor="sm-country" className="text-[12px] font-bold text-ink-soft">Trends from</label>
        <select id="sm-country" value={country} onChange={(e) => set({ region: e.target.value })}
          className="min-w-0 flex-1 cursor-pointer rounded-full border border-solid border-line bg-panel px-3 py-1.5 font-sans text-[13px] text-ink">
          {(COUNTRIES.some(([c]) => c === country) ? COUNTRIES : [[country, country] as [string, string], ...COUNTRIES]).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
        </select>
      </div>
      <button type="button" onClick={onGo} disabled={busy}
        className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-full border-0 bg-mark px-5 py-2.5 font-sans text-[14px] font-semibold text-mark-text shadow-raise hover:brightness-95 disabled:cursor-default disabled:opacity-50">
        <Sparkle size={16} />Find ideas
      </button>
    </div>
  );
}

// ---------- the research, as it happens ----------

function SourceRow({ s }: { s: SourceStatus }) {
  const mark = { waiting: "·", running: "", done: "✓", skipped: "–", failed: "!" }[s.state];
  return (
    <li className="flex items-center gap-3 rounded-xl bg-panel px-2.5 py-1.5">
      <span className={`grid size-6 flex-none place-items-center rounded-full text-[12px] font-bold ${s.state === "done" ? "bg-fresh/20 text-fresh" : s.state === "failed" ? "bg-warm/25 text-ink" : "bg-panel-soft text-muted"}`}>
        {s.state === "running" ? <motion.span className="block size-2 rounded-full bg-accent" animate={{ scale: [1, 1.6, 1], opacity: [1, 0.5, 1] }} transition={{ duration: 1, repeat: Infinity }} /> : mark}
      </span>
      <strong className="text-[12.5px] font-semibold text-ink">{s.name}</strong>
      <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted">
        {s.state === "done" ? `${s.count} found${s.note ? ` · ${s.note}` : ""}` : s.state === "running" ? "looking…" : s.state === "waiting" ? "waiting" : s.note}
      </span>
      {s.ms != null && s.state !== "skipped" && <span className="text-[11.5px] text-muted tabular-nums">{(s.ms / 1000).toFixed(1)} s</span>}
    </li>
  );
}


/** One turn's research, as a drop-down under what was asked: the sources (first turn), the strongest trends, and
 * every search and page Loranze Agent read. Open while it works; closed after, with a one-line summary. */
function Research({ run, turn, first, live }: { run: IdeasRun; turn: IdeasRun["log"][number]; first: boolean; live: boolean }) {
  const [open, setOpen] = useState(live);
  useEffect(() => { setOpen(live); }, [live]);
  const steps = turn.steps?.length ? turn.steps : live ? run.steps : [];
  const searches = steps.filter((x) => x.startsWith("Searching")).length, reads = steps.filter((x) => x.startsWith("Reading")).length;
  const found = run.sources.filter((x) => x.state === "done").length;
  const sum = live
    ? (run.phase === "sources" ? "Gathering what's trending…" : `Researching · ${searches} search${searches === 1 ? "" : "es"}${reads ? `, ${reads} page${reads === 1 ? "" : "s"}` : ""}…`)
    : [first && `${found} sources`, first && run.top?.length && `${run.top.length} trends`, `${searches} search${searches === 1 ? "" : "es"}`, reads && `${reads} page${reads === 1 ? "" : "s"}`, turn.ms && `${Math.round(turn.ms / 1000)} s`].filter(Boolean).join(" · ");
  if (!first && !live && !steps.length) return null;
  const H = ({ children }: { children: React.ReactNode }) => <p className="m-0 mt-2.5 mb-1 text-[11px] font-bold tracking-wide text-muted uppercase first:mt-0">{children}</p>;
  return (
    <div className="self-stretch rounded-2xl bg-panel shadow-raise">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="flex w-full cursor-pointer items-center gap-2 rounded-2xl border-0 bg-transparent px-3.5 py-2.5 text-left font-sans text-[12.5px] text-ink">
        {live ? <span className="grid flex-none"><LoranzeLoading size={16} /></span>
          : <span className="grid size-4 flex-none place-items-center rounded-full bg-fresh/20 text-[10px] font-bold text-fresh">✓</span>}
        <span className="min-w-0 flex-1 truncate"><strong className="font-semibold">Research</strong> <span className="text-muted">· {sum}</span></span>
        <motion.svg animate={{ rotate: open ? 180 : 0 }} transition={SPRING.snappy} viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none text-muted" aria-hidden="true"><path d="m4 6 4 4 4-4" /></motion.svg>
      </button>
      <Collapse open={open}>
        <div className="border-0 border-t border-solid border-line px-3.5 pt-2.5 pb-3">
          {first && <>
            <H>Sources</H>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">{run.sources.map((x) => <SourceRow key={x.id} s={x} />)}</ul>
          </>}
          {first && !!run.top?.length && <>
            <H>Strongest trends</H>
            <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
              {run.top.map((t, i) => (
                <li key={i} className="min-w-0">
                  <a href={t.url} target="_blank" rel="noreferrer" title={`${t.title} · ${t.label}`} className="flex min-w-0 items-baseline gap-1.5 rounded-md px-1 py-0.5 text-[11.5px] text-ink-soft no-underline hover:bg-panel-soft">
                    <span className="w-4 flex-none text-right text-muted tabular-nums">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate"><span className="text-ink">{t.title}</span> <span className="text-muted">· {t.label}</span></span>
                    {t.also > 0 && <span className="flex-none rounded bg-mark/70 px-1 text-[10px] font-bold text-mark-text" title={`also in ${t.also} other source${t.also > 1 ? "s" : ""}`}>+{t.also}</span>}
                    <span className="flex-none rounded bg-panel-soft px-1 text-[10px] text-muted">{t.source}</span>
                  </a>
                </li>
              ))}
            </ol>
          </>}
          {(steps.length > 0 || live) && <>
            <H>Loranze Agent</H>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              <AnimatePresence initial={false}>
                {steps.map((x, i) => {
                  const search = x.startsWith("Searching the web: "), read = x.startsWith("Reading ");
                  return (
                    <motion.li key={`${i}-${x}`} initial={{ opacity: 0, y: 3 }} animate={{ opacity: 1, y: 0 }} className="flex min-w-0 items-baseline gap-1.5 text-[11.5px] text-ink-soft">
                      <span className="w-4 flex-none text-center text-muted" aria-hidden="true">{search ? "⌕" : read ? "▤" : "·"}</span>
                      <span className="min-w-0 truncate" title={x}>{search ? <>Searched <span className="text-ink">“{x.slice(19)}”</span></> : read ? <>Read <span className="text-ink">{x.slice(8)}</span></> : x}</span>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
              {live && <li className="pl-5.5 text-[11.5px] text-muted">{run.phase === "sources" ? "Asking the sources…" : "Thinking…"}</li>}
            </ul>
          </>}
          {live && <button type="button" className="linkish mt-2 text-[12px]" onClick={() => api.stopIdeas(run.id).catch(() => {})}>Stop</button>}
        </div>
      </Collapse>
    </div>
  );
}

// ---------- the ideas ----------

const secs = (s: number) => (s % 60 ? `${s} s` : `${s / 60} min`);
function Meter({ label, n }: { label: string; n: number }) {
  return (
    <span className="flex items-center gap-1.5 text-[11px] whitespace-nowrap text-muted" title={`${label}: ${n} of 5`}>
      {label}
      <span className="flex gap-[2px]" aria-hidden="true">{[1, 2, 3, 4, 5].map((i) => <i key={i} className={`block h-2 w-1.5 rounded-[2px] ${i <= n ? "bg-accent" : "bg-panel-soft"}`} />)}</span>
    </span>
  );
}

function Idea({ c, types, onUse }: { c: IdeaCard; types: VideoType[]; onUse: () => void }) {
  const type = types.find((t) => t.id === c.type);
  return (
    <motion.article layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }}
      className="flex min-w-0 flex-col gap-2.5 rounded-3xl border border-solid border-line bg-panel p-5 shadow-raise">
      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-semibold">
        <span className="rounded-full bg-panel-soft px-2 py-0.5 text-ink-soft">{type?.name ?? c.type}</span>
        <span className="rounded-full bg-panel-soft px-2 py-0.5 text-ink-soft">{secs(c.seconds)}</span>
        {c.audience && <span className="truncate text-muted">for {c.audience}</span>}
      </div>
      <h3 className="m-0 font-serif text-[21px] leading-snug font-normal tracking-normal text-ink normal-case">{c.title}</h3>
      {c.angle && <p className="m-0 text-[13.5px] leading-snug text-ink-soft">{c.angle}</p>}
      {c.why && <p className="m-0 text-[12.5px] leading-snug text-muted"><strong className="font-semibold text-ink-soft">Why now · </strong>{c.why}</p>}
      {c.evidence.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {c.evidence.map((e) => (
            <li key={e.url} className="min-w-0">
              <a href={e.url} target="_blank" rel="noreferrer" title={e.url}
                className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[12px] text-ink-soft no-underline hover:bg-panel-soft">
                <span className="flex-none rounded bg-mark/70 px-1.5 text-[10.5px] font-bold text-mark-text">{e.source}</span>
                <span className="truncate">{e.label}</span>
                <span aria-hidden="true" className="flex-none text-muted">↗</span>
              </a>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto flex flex-col gap-3 border-0 border-t border-solid border-line pt-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Meter label="Hook" n={c.scores.hook} /><Meter label="Fit" n={c.scores.fit} /><Meter label="Demand" n={c.scores.demand} />
        </div>
        <button type="button" onClick={onUse} title="Fill the form with this idea: what it is, why it's trending, who's watching"
          className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-full border-0 bg-mark px-4 py-2 font-sans text-[13.5px] font-semibold whitespace-nowrap text-mark-text shadow-raise hover:brightness-95">
          Use this idea <span aria-hidden="true">→</span>
        </button>
      </div>
    </motion.article>
  );
}

/** A card's place while Loranze is still looking. */
function Ghost({ i }: { i: number }) {
  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: [0.45, 0.85, 0.45] }} transition={{ duration: 1.8, repeat: Infinity, delay: (i % 6) * 0.15 }}
      className="flex h-[230px] flex-col gap-3 rounded-3xl border border-dashed border-line p-4.5" aria-hidden="true">
      <span className="h-4 w-24 rounded-full bg-panel-soft" /><span className="h-6 w-4/5 rounded-full bg-panel-soft" /><span className="h-3 w-full rounded-full bg-panel-soft" /><span className="h-3 w-3/5 rounded-full bg-panel-soft" />
    </motion.div>
  );
}

/** The last tile: five more ideas, added after these. Its sparkle turns and the +5 pops on hover. */
function MoreTile({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <motion.button type="button" onClick={onClick} disabled={disabled} initial="off" whileHover={disabled ? undefined : "on"} whileTap={disabled ? undefined : { scale: 0.985 }}
      variants={{ off: { y: 0 }, on: { y: -3, transition: SPRING.soft } }}
      title="Loranze Agent looks again and adds 5 new ideas, different from these"
      className="flex min-h-[230px] cursor-pointer flex-col items-center justify-center gap-3 rounded-3xl border-2 border-dashed border-line bg-transparent p-5 font-sans text-ink transition-colors hover:border-accent hover:bg-panel disabled:cursor-default disabled:opacity-50">
      <span className="relative grid size-16 place-items-center rounded-2xl bg-panel shadow-raise">
        <motion.span variants={{ off: { rotate: 0, scale: 1 }, on: { rotate: 90, scale: 1.12 } }} transition={SPRING.soft} className="grid text-accent"><Sparkle size={30} /></motion.span>
        <motion.span variants={{ off: { scale: 1 }, on: { scale: [1, 1.25, 1] } }} transition={{ duration: 0.35 }}
          className="absolute -top-2 -right-2 rounded-full bg-mark px-1.5 py-px text-[12px] font-bold text-mark-text shadow-raise">+5</motion.span>
      </span>
      <strong className="font-serif text-[22px] leading-none font-normal">More ideas</strong>
      <span className="max-w-[220px] text-center text-[12.5px] leading-snug text-muted">Five new ones, different from these: other trends, other angles</span>
    </motion.button>
  );
}

// ---------- the view ----------

const Bubble = ({ you, children }: { you?: boolean; children: React.ReactNode }) => (
  <div className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-line ${you ? "self-end rounded-br-md bg-mark text-mark-text" : "self-start rounded-bl-md bg-panel text-ink shadow-raise"}`}>{children}</div>
);

/** Full window: Loranze Agent and its research on the left, the ideas on the right. `onUse`: fill the form from an idea. */
export function SurprisePanel({ types, theme, onClose, onUse }: { types: VideoType[]; theme: ThemeMode; onClose: () => void; onUse: (c: IdeaCard) => void }) {
  const [ask, setAsk] = useState<Partial<IdeasAsk>>(() => { try { return JSON.parse(localStorage.getItem(ASK_KEY) ?? "{}"); } catch { return {}; } });
  const set = (p: Partial<IdeasAsk>) => setAsk((a) => { const n = { ...a, ...p }; try { localStorage.setItem(ASK_KEY, JSON.stringify(n)); } catch { /* fine */ } return n; });
  const [run, setRun] = useState<IdeasRun | null>(null);
  const [asking, setAsking] = useState(true);
  const [region, setRegion] = useState("US");
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  /** the More ideas tile was pressed: show where the new cards will go */
  const [adding, setAdding] = useState(false);
  /** the ideas are scrolled: the header turns frosted */
  const [scrolled, setScrolled] = useState(false);
  const log = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.ideas().then((r) => {
      setRegion(r.region);
      // the last run, if it's recent and still useful
      if (r.run && Date.now() - Date.parse(r.run.created) < 12 * 3600_000 && (r.run.ideas.length || r.run.phase === "sources" || r.run.phase === "thinking")) { setRun(r.run); setAsking(false); }
    }).catch(() => {});
    return onEvent((ev) => { if (ev.type === "ideas") setRun((cur) => (!cur || cur.id === ev.run.id ? ev.run : cur)); });
  }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  /** scrolled up from the latest: new steps don't pull the chat down, and the Latest button shows */
  const [away, setAway] = useState(false);
  const toLatest = () => log.current?.scrollTo({ top: log.current.scrollHeight, behavior: "smooth" });
  useEffect(() => { if (!away) toLatest(); }, [run?.steps.length, run?.log?.length, run?.phase, asking]);   // eslint-disable-line react-hooks/exhaustive-deps

  const busy = !!run && (run.phase === "sources" || run.phase === "thinking");
  const go = async () => {
    setErr(null);
    try { const r = await api.startIdeas({ ...ask, type: ask.type ?? null, region: ask.region || region }); setRun(r); setAsking(false); }
    catch (x) { setErr((x as Error).message); }
  };
  const more = () => {
    const m = msg.trim();
    if (!m || !run || busy) return;
    setMsg(""); setErr(null);
    api.moreIdeas(run.id, m).then(setRun).catch((x) => setErr((x as Error).message));
  };
  const addMore = () => {
    if (!run || busy) return;
    setErr(null); setAdding(true);
    api.addIdeas(run.id, 5).then(setRun).catch((x) => { setAdding(false); setErr((x as Error).message); });
  };
  useEffect(() => { if (!busy) setAdding(false); }, [busy]);
  const used = run?.sources.filter((s) => s.state === "done" && s.count).map((s) => s.name) ?? [];
  const ideas = run && !asking ? run.ideas : [];

  return (
    <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { duration: 0.18 } }} exit={{ opacity: 0, transition: { duration: 0.15 } }}
      className="fixed inset-0 z-50 grid grid-cols-[minmax(320px,380px)_minmax(0,1fr)] bg-ground" role="dialog" aria-modal="true" aria-label="Surprise me">

      {/* left: Loranze Agent, like the editor's AI panel */}
      <aside className="flex min-h-0 flex-col border-0 border-r border-solid border-line bg-panel-soft/60">
        <header className="flex items-center gap-2.5 border-0 border-b border-solid border-line px-4 py-3">
          <LogoMark size={32} spin={busy} />
          <div className="min-w-0 flex-1">
            <p className="m-0 text-[14px] font-semibold text-ink">Loranze Agent</p>
            <p className="m-0 flex items-center gap-1.5 text-[11.5px] text-muted"><span className={`size-1.5 rounded-full ${busy ? "bg-accent" : "bg-fresh"}`} />{busy ? "Researching…" : "Your Claude Code · web search"}</p>
          </div>
          {run && !asking && <button type="button" className="linkish text-[12px]" onClick={() => setAsking(true)} disabled={busy}>New search</button>}
        </header>

        <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={log} onScroll={(e) => { const el = e.currentTarget; setAway(el.scrollHeight - el.scrollTop - el.clientHeight > 60); }}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <Bubble>What are you in the mood for? Skip anything you like: I'll look at what's doing well right now on YouTube, Google and Wikipedia, and turn it into ideas.</Bubble>
          {asking ? (
            <div className="rounded-2xl bg-panel p-3.5 shadow-raise"><Questions types={types} ask={ask} set={set} region={region} onGo={go} busy={busy} /></div>
          ) : run && (
            <>
              {(() => {
                const turns = run.log?.length ? run.log : [{ you: [run.ask.type ? types.find((t) => t.id === run.ask.type)?.name ?? run.ask.type : "Any type", run.ask.audience, run.ask.direction, run.ask.platforms.join(", "), `trends in ${run.ask.region}`].filter(Boolean).join(" · "), ai: run.say, at: run.created }];
                return turns.map((t, i) => (
                  <div key={i} className="flex flex-col gap-2.5">
                    <Bubble you>{t.you}</Bubble>
                    <Research run={run} turn={t} first={i === 0} live={busy && i === turns.length - 1} />
                    {t.ai && <Bubble>{t.ai}</Bubble>}
                  </div>
                ));
              })()}
              {run.error && (run.phase === "error" || run.phase === "done") && <p className="danger small m-0" role="alert">{run.error}</p>}
              {run.phase === "stopped" && <p className="m-0 text-[12px] text-muted">Stopped.</p>}
            </>
          )}
          {err && <p className="danger small m-0" role="alert">{err}</p>}
        </div>
        <AnimatePresence>
          {away && (
            <motion.button type="button" onClick={toLatest} aria-label="Go to the latest"
              initial={{ opacity: 0, y: 8, x: "-50%" }} animate={{ opacity: 1, y: 0, x: "-50%", transition: SPRING.soft }} exit={{ opacity: 0, y: 8, x: "-50%", transition: { duration: 0.12 } }}
              className="absolute bottom-3 left-1/2 z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-solid border-line bg-panel/70 px-3.5 py-1.5 font-sans text-[12.5px] font-semibold whitespace-nowrap text-ink shadow-lift backdrop-blur-xl backdrop-saturate-150 hover:bg-panel/90">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 3v10M4 9l4 4 4-4" /></svg>
              {busy ? "Latest · working" : "Latest"}
            </motion.button>
          )}
        </AnimatePresence>
        </div>

        {run && !asking && (
          <form className="flex flex-col gap-2 border-0 border-t border-solid border-line px-4 py-3" onSubmit={(e) => { e.preventDefault(); more(); }}>
            <textarea value={msg} onChange={(e) => setMsg(e.target.value)} rows={2} maxLength={2000} disabled={busy || !run.ideas.length}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); more(); } }}
              placeholder={run.ideas.length ? "More like the 2nd, funnier, for teens, about sport…" : "Ask once the ideas are in"}
              className="box-border w-full resize-none rounded-xl border border-solid border-line bg-panel px-3 py-2 font-sans text-[13px] text-ink focus:outline-2 focus:outline-accent/45" />
            <div className="flex items-center gap-2">
              <span className="flex-1 truncate text-[11px] text-muted">
                {used.length ? `From ${used.join(", ")}` : ""}{run.spent.usd > 0 ? ` · ~$${run.spent.usd.toFixed(2)}` : ""}
              </span>
              <button className="btn" disabled={busy || !msg.trim()}>Ask</button>
            </div>
          </form>
        )}
      </aside>

      {/* right: the ideas */}
      <main className="min-h-0 overflow-y-auto px-8 pb-10" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}>
        {/* pinned: clear at the top, frosted once the cards scroll under it */}
        <div className={`sticky top-0 z-10 -mx-8 mb-1 flex items-start gap-4 border-0 border-b border-solid px-8 pt-6 pb-4 transition-[background-color,border-color,box-shadow] duration-200 ${scrolled ? "border-line bg-ground/70 shadow-raise backdrop-blur-xl backdrop-saturate-150" : "border-transparent bg-transparent"}`}>
          <div className="min-w-0 flex-1">
            <p className="m-0 flex items-center gap-1.5 text-[12px] font-bold tracking-wide text-accent uppercase"><Sparkle size={14} />Surprise me</p>
            <h2 className="m-0 mt-1 font-serif text-[32px] leading-tight font-normal text-ink">
              {ideas.length ? `${ideas.length} ideas worth making now` : busy ? "Finding ideas…" : "Ideas will appear here"}
            </h2>
            <p className="m-0 mt-1 text-[13px] text-muted">
              {ideas.length ? "Built on real numbers from the last days and weeks. Pick one and the form fills itself in." : "Answer on the left, or just press Find ideas."}
            </p>
          </div>
          <div className="flex flex-none items-center gap-2">
            <button type="button" className="btn ghost" onClick={onClose} aria-label="Close Surprise me">Close</button>
            <ThemeToggle mode={theme} labelled />
          </div>
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] items-stretch gap-4">
          {ideas.length ? ideas.map((c) => <Idea key={c.id} c={c} types={types} onUse={() => onUse(c)} />)
            : Array.from({ length: busy ? 12 : 6 }, (_, i) => <Ghost key={i} i={i} />)}
          {ideas.length > 0 && (adding && busy ? Array.from({ length: 5 }, (_, i) => <Ghost key={`more-${i}`} i={i} />) : <MoreTile onClick={addMore} disabled={busy} />)}
        </div>
      </main>
    </motion.div>
  );
}
