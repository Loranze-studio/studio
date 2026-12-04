// Mission Control's other pages, beside the board (MissionControl.tsx Overview):
// - Activity: the project's whole log (production/events.jsonl), newest first, by day; each finished job with how
//   long it took and what the AI used; filters, search, and older pages on demand.
// - Usage: everything the video has used so far (production/state.json `spent`): the AI's tokens, cache, turns, time
//   and money, per stage, per model and per tool; the voice's characters; render time; and rough estimates.
// - Connections: is everything Loranze works with there and working (GET /api/connections), checked when opened.
// Written in Tailwind (tailwind.css), in the Sky design: white cards on the sky ground, pill filters, serif headings.
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { STAGE_NAMES } from "./StageBar.tsx";
import { AnimatePresence, Collapse, motion, Slider, SPRING } from "./motion.tsx";
import type { AiUsage, Check, Connections as ConnectionsT, LogName, LogTail, Production, ProductionEvent, Spent, Stage, TypeCheck, TypeReport } from "@loranze/core/types";

// ---------- shared bits ----------

const STAGES: Stage[] = ["story", "characters", "world", "animate", "studio"];
const card = "rounded-2xl border border-solid border-line bg-panel shadow-raise";
const kicker = "m-0 text-[11px] font-semibold uppercase tracking-[.09em] text-muted";
export const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(Math.round(n)));
export const usd = (n: number) => (n ? `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}` : "$0");
export const dur = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim() : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
};
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const day = (iso: string) => {
  const d = new Date(iso), t = new Date();
  const y = new Date(t); y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
};

/** A row of pill filters, the chosen one lit (it slides). */
function Pills<T extends string>({ value, options, onChange, group }: { value: T; options: [T, string][]; onChange: (v: T) => void; group: string }) {
  return (
    <div className="inline-flex flex-wrap gap-0.5 rounded-full bg-panel-soft p-[3px]" role="radiogroup">
      {options.map(([v, label]) => (
        <button key={v} role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`relative isolate cursor-pointer rounded-full border-0 bg-transparent px-3 py-[5px] font-sans text-[12.5px] transition-colors duration-150 ${value === v ? "font-semibold text-mark-text" : "text-ink-soft hover:text-ink"}`}>
          {value === v && <Slider group={group} className="absolute inset-0 -z-10 rounded-full bg-mark shadow-[0_1px_3px_rgba(120,110,0,.22)]" />}
          {label}
        </button>
      ))}
    </div>
  );
}

const STATUS_TAG: Record<string, string> = {
  done: "bg-tint-fresh text-fresh", failed: "bg-tint-danger text-danger", stopped: "bg-tint-warm text-warm", interrupted: "bg-tint-warm text-warm",
};
const STATUS_WORD: Record<string, string> = { done: "finished", failed: "failed", stopped: "stopped", interrupted: "interrupted" };

/** What an AI turn used, in one short line: tokens in / out, cache, money. */
function UsageLine({ u, ms }: { u: AiUsage; ms?: number }) {
  return (
    <span className="inline-flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-muted tabular-nums">
      <span title="Tokens sent to the model (not counting the cache)">↑ {tokens(u.input)}</span>
      <span title="Tokens the model wrote">↓ {tokens(u.output)}</span>
      {u.cacheRead > 0 && <span title="Tokens read from the cache (cheaper and faster)">cache {tokens(u.cacheRead)}</span>}
      {ms !== undefined && <span>{dur(ms)}</span>}
      <span title="What this would cost on the API">{usd(u.usd)}</span>
    </span>
  );
}

// ---------- Activity ----------

type Kind = "all" | "work" | "steps" | "changes";
const KIND: Record<Kind, string | undefined> = { all: undefined, work: undefined, steps: "step", changes: undefined };

export function Activity({ id }: { id: string }) {
  const [events, setEvents] = useState<ProductionEvent[]>([]);
  const [total, setTotal] = useState(0);
  const [more, setMore] = useState(false);
  const [stage, setStage] = useState<Stage | "all">("all");
  const [kind, setKind] = useState<Kind>("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const opts = { stage: stage === "all" ? undefined : stage, kind: KIND[kind], q: q.trim() || undefined };
  const load = useCallback((before = 0) => {
    setLoading(true);
    return api.activity(id, { ...opts, before, limit: 200 }).then((a) => {
      setEvents((e) => (before ? [...e, ...a.events] : a.events)); setTotal(a.total); setMore(a.more);
    }).catch(() => {}).finally(() => setLoading(false));
  }, [id, stage, kind, q]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load(0); }, [load]);
  useEffect(() => onEvent((ev) => { if (ev.type === "production" && "project" in ev && ev.project === id) void load(0); }), [id, load]);

  // "work": starts and ends only; "changes": the story and the stage
  const shown = events.filter((e) => kind === "work" ? e.kind === "start" || e.kind === "end" : kind === "changes" ? e.kind === "stage" || e.kind === "story" : true);
  const days: [string, ProductionEvent[]][] = [];
  for (const e of shown) { const d = day(e.t); if (days.at(-1)?.[0] !== d) days.push([d, []]); days.at(-1)![1].push(e); }

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <Pills group="act-kind" value={kind} onChange={setKind} options={[["all", "Everything"], ["work", "Work"], ["steps", "AI steps"], ["changes", "Changes"]]} />
        <Pills group="act-stage" value={stage} onChange={setStage} options={[["all", "All stages"], ...STAGES.map((s) => [s, STAGE_NAMES[s]] as [Stage, string])]} />
        <span className="flex-1" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the log" aria-label="Search the log"
          className="w-60 rounded-full border border-solid border-line bg-panel px-3.5 py-[7px] font-sans text-[13px] text-ink" />
      </div>

      <section className={`${card} px-6 pt-4 pb-5`}>
        <div className="mb-1 flex items-baseline gap-3">
          <h2 className="m-0 font-serif text-[22px] font-normal">What happened</h2>
          <span className="text-[12px] text-muted">{total.toLocaleString("en-GB")} {total === 1 ? "entry" : "entries"} · kept in the project's production/events.jsonl</span>
        </div>
        {!shown.length ? <p className="py-6 text-[13px] text-muted">{loading ? "Reading the log…" : "Nothing here yet."}</p> : days.map(([d, list]) => (
          <div key={d}>
            <p className={`${kicker} sticky top-0 z-[1] bg-panel pt-4 pb-2`}>{d}</p>
            <ol className="m-0 list-none p-0">
              {list.map((e, i) => {
                const k = `${e.t}-${i}`, detail = e.kind === "end" && (e.usage || e.error);
                const dot = e.kind === "end" ? (e.status === "done" ? "bg-fresh" : e.status === "failed" ? "bg-danger" : "bg-warm") : e.kind === "start" ? "bg-accent" : e.kind === "step" ? "bg-line" : "bg-mark";
                return (
                  <li key={k} className="border-0 border-t border-solid border-line/60 first:border-t-0">
                    <button onClick={() => detail && setOpen(open === k ? null : k)} aria-expanded={detail ? open === k : undefined}
                      className={`grid w-full grid-cols-[74px_12px_1fr_auto] items-baseline gap-3 border-0 bg-transparent py-2 text-left font-sans text-ink ${detail ? "cursor-pointer hover:bg-panel-soft/60" : "cursor-default"} rounded-lg px-1`}>
                      <time className="text-[12px] text-muted tabular-nums">{time(e.t)}</time>
                      <span className={`size-2 translate-y-[-1px] rounded-full ${dot}`} />
                      <span className="min-w-0">
                        <span className={`text-[13.5px] ${e.kind === "step" ? "text-ink-soft" : e.kind === "end" || e.kind === "start" ? "font-medium" : ""}`}>{e.text}</span>
                        {e.kind === "end" && e.usage && <span className="mt-0.5 block"><UsageLine u={e.usage} ms={e.ms} /></span>}
                        {e.kind === "end" && !e.usage && e.ms !== undefined && <span className="mt-0.5 block text-[12px] text-muted">{dur(e.ms)}</span>}
                      </span>
                      <span className="flex items-center gap-1.5">
                        {e.tool && <span className="rounded-full bg-panel-soft px-2 py-px font-mono text-[10.5px] text-muted">{e.tool}</span>}
                        {e.status && <span className={`rounded-full px-2 py-px text-[10.5px] font-bold ${STATUS_TAG[e.status] ?? ""}`}>{STATUS_WORD[e.status] ?? e.status}</span>}
                        {e.stage && <span className="rounded-full bg-panel-soft px-2 py-px text-[10.5px] font-semibold text-muted">{STAGE_NAMES[e.stage]}</span>}
                      </span>
                    </button>
                    <Collapse open={open === k}>
                      {e.usage ? <UsageDetail u={e.usage} ms={e.ms} error={e.error} /> : e.error ? <p className="m-0 pb-3 pl-[98px] text-[12.5px] text-danger">{e.error}</p> : null}
                    </Collapse>
                  </li>
                );
              })}
            </ol>
          </div>
        ))}
        {more && <button className="btn ghost mt-3" disabled={loading} onClick={() => load(events.length)}>{loading ? "Reading…" : "Older entries"}</button>}
      </section>
    </div>
  );
}

/** Everything an AI turn used, opened from its line in the log. */
function UsageDetail({ u, ms, error }: { u: AiUsage; ms?: number; error?: string }) {
  const rows: [string, string][] = [
    ["Tokens in", u.input.toLocaleString("en-GB")], ["Tokens out", u.output.toLocaleString("en-GB")],
    ["Read from the cache", u.cacheRead.toLocaleString("en-GB")], ["Written to the cache", u.cacheWrite.toLocaleString("en-GB")],
    ["Model turns", String(u.turns)], ["Time with the model", dur(u.apiMs)], ...(ms !== undefined ? [["Time in all", dur(ms)] as [string, string]] : []),
    ...(u.webSearches ? [["Web searches", String(u.webSearches)] as [string, string]] : []), ["On the API, this would cost", usd(u.usd)],
  ];
  return (
    <div className="grid gap-3 pb-4 pl-[98px] text-[12.5px]">
      {error && <p className="m-0 text-danger">{error}</p>}
      <dl className="m-0 grid grid-cols-[repeat(auto-fill,minmax(170px,1fr))] gap-x-6 gap-y-1.5">
        {rows.map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="m-0 font-medium tabular-nums">{v}</dd></div>)}
      </dl>
      {Object.keys(u.models).length > 0 && <p className="m-0 text-muted">Models: {Object.entries(u.models).map(([m, x]) => `${m} (${tokens(x.input + x.cacheRead + x.cacheWrite)} in, ${tokens(x.output)} out, ${usd(x.usd)})`).join(" · ")}</p>}
      {Object.keys(u.tools).length > 0 && <p className="m-0 text-muted">Tools: {Object.entries(u.tools).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} × ${n}`).join(" · ")}</p>}
    </div>
  );
}

// ---------- Usage ----------

function Tile({ label, value, sub, hint }: { label: string; value: string; sub?: string; hint?: string }) {
  return (
    <div className={`${card} grid content-start gap-1 px-4 py-3.5`} title={hint}>
      <span className={kicker}>{label}</span>
      <strong className="text-[22px] font-semibold tabular-nums">{value}</strong>
      {sub && <span className="text-[12px] text-muted">{sub}</span>}
    </div>
  );
}

function Bar({ part, whole, tone = "bg-accent" }: { part: number; whole: number; tone?: string }) {
  return (
    <span className="block h-1.5 overflow-hidden rounded-full bg-panel-soft">
      <motion.i className={`block h-full rounded-full ${tone}`} initial={{ width: 0 }} animate={{ width: `${whole ? Math.max(2, (part / whole) * 100) : 0}%` }} transition={SPRING.soft} />
    </span>
  );
}

export function Usage({ prod, shots }: { prod: Production; shots: number }) {
  const sp: Spent = prod.spent, a = sp.ai;
  const sent = a.input + a.cacheRead + a.cacheWrite;
  const cacheShare = sent ? Math.round((a.cacheRead / sent) * 100) : 0;
  const perTurn = a.aiTurns ? { usd: a.usd / a.aiTurns, tokens: (sent + a.output) / a.aiTurns } : null;
  const anim = sp.byStage.animate;
  const perShot = anim && anim.aiTurns && shots ? anim.usd / Math.min(anim.aiTurns, shots) : null;
  const stages = STAGES.map((s) => [s, sp.byStage[s]] as const).filter(([, x]) => x);
  const maxStage = Math.max(0, ...stages.map(([, x]) => x!.usd));
  const models = Object.entries(sp.byModel).sort((x, y) => y[1].usd - x[1].usd);
  const tools = Object.entries(sp.tools).sort((x, y) => y[1] - x[1]);
  const maxTool = tools[0]?.[1] ?? 0;
  const noTokens = a.aiTurns === 0;

  return (
    <div className="grid gap-5">
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
        <Tile label="AI cost" value={usd(sp.ai_usd)} sub="what it would cost on the API" hint="On a Claude subscription, turns aren't billed one by one: they count toward your plan's limits." />
        <Tile label="Tokens in" value={tokens(sent)} sub={noTokens ? "counted from now on" : `${cacheShare}% from the cache`} hint="Everything sent to the model: new tokens, plus those read from and written to the cache." />
        <Tile label="Tokens out" value={tokens(a.output)} sub={a.webSearches ? `${a.webSearches} web searches` : undefined} />
        <Tile label="AI turns" value={String(a.aiTurns)} sub={a.turns ? `${a.turns} model turns inside them` : undefined} />
        <Tile label="AI time" value={a.ms ? dur(a.ms) : "—"} sub={a.apiMs ? `${dur(a.apiMs)} with the model` : undefined} />
        <Tile label="Voice" value={`${sp.voice.characters.toLocaleString("en-GB")}`} sub={`characters spoken · ${sp.voice.lines} lines`} hint="ElevenLabs counts characters against your plan." />
        <Tile label="Render" value={sp.render.ms ? dur(sp.render.ms) : "—"} sub={`${sp.render.runs} finished · ${sp.render.shots} shots`} />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-5 max-[1100px]:grid-cols-1">
        <section className={`${card} px-6 pt-4 pb-5`}>
          <h2 className="m-0 mb-3 font-serif text-[22px] font-normal">By stage</h2>
          {!stages.length ? <p className="text-[13px] text-muted">No AI turns counted yet.</p> : (
            <table className="w-full border-collapse text-[13px] tabular-nums">
              <thead><tr className="text-left text-[11px] uppercase tracking-[.06em] text-muted">
                <th className="pb-2 font-semibold">Stage</th><th className="pb-2 font-semibold">Turns</th><th className="pb-2 font-semibold">In</th><th className="pb-2 font-semibold">Out</th><th className="pb-2 font-semibold">Time</th><th className="pb-2 text-right font-semibold">Cost</th>
              </tr></thead>
              <tbody>
                {stages.map(([s, x]) => (
                  <tr key={s} className="border-0 border-t border-solid border-line/60">
                    <td className="py-2 pr-3"><span className="font-medium">{STAGE_NAMES[s]}</span><span className="mt-1 block w-28"><Bar part={x!.usd} whole={maxStage} /></span></td>
                    <td className="py-2">{x!.aiTurns}</td><td className="py-2">{tokens(x!.input + x!.cacheRead + x!.cacheWrite)}</td><td className="py-2">{tokens(x!.output)}</td>
                    <td className="py-2">{dur(x!.ms)}</td><td className="py-2 text-right font-semibold">{usd(x!.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className={`${card} px-6 pt-4 pb-5`}>
          <h2 className="m-0 mb-3 font-serif text-[22px] font-normal">Estimates</h2>
          {!perTurn ? <p className="text-[13px] text-muted">These appear after the first AI turn is counted.</p> : (
            <dl className="m-0 grid gap-3 text-[13px]">
              <div className="flex justify-between gap-4"><dt className="text-ink-soft">An AI turn, on average</dt><dd className="m-0 font-semibold tabular-nums">{usd(perTurn.usd)} · {tokens(perTurn.tokens)} tokens</dd></div>
              {perShot !== null && <div className="flex justify-between gap-4"><dt className="text-ink-soft">Animating a shot, on average</dt><dd className="m-0 font-semibold tabular-nums">{usd(perShot)}</dd></div>}
              {perShot !== null && <div className="flex justify-between gap-4"><dt className="text-ink-soft">All {shots} shots at that rate</dt><dd className="m-0 font-semibold tabular-nums">≈ {usd(perShot * shots)}</dd></div>}
              <div className="flex justify-between gap-4"><dt className="text-ink-soft">Cache share of what's sent</dt><dd className="m-0 font-semibold tabular-nums">{cacheShare}%</dd></div>
              <p className="m-0 text-[12px] leading-snug text-muted">A rough guide from this video's own turns so far. The plan stage (coming) will estimate a video before it's made.</p>
            </dl>
          )}
        </section>

        <section className={`${card} px-6 pt-4 pb-5`}>
          <h2 className="m-0 mb-3 font-serif text-[22px] font-normal">By model</h2>
          {!models.length ? <p className="text-[13px] text-muted">No AI turns counted yet.</p> : (
            <ul className="m-0 grid list-none gap-2.5 p-0 text-[13px]">
              {models.map(([m, x]) => (
                <li key={m} className="grid gap-0.5">
                  <div className="flex items-baseline gap-3"><span className="font-mono text-[12px]">{m}</span><span className="flex-1" /><strong className="tabular-nums">{usd(x.usd)}</strong></div>
                  <span className="text-[12px] text-muted tabular-nums">{tokens(x.input)} in · {tokens(x.cacheRead)} cache read · {tokens(x.cacheWrite)} cache written · {tokens(x.output)} out</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={`${card} px-6 pt-4 pb-5`}>
          <h2 className="m-0 mb-3 font-serif text-[22px] font-normal">Tools the AI used</h2>
          {!tools.length ? <p className="text-[13px] text-muted">None counted yet.</p> : (
            <ul className="m-0 grid list-none gap-2 p-0 text-[13px]">
              {tools.slice(0, 12).map(([t, n]) => (
                <li key={t} className="grid grid-cols-[minmax(0,180px)_1fr_auto] items-center gap-3">
                  <span className="truncate font-mono text-[12px]">{t}</span><Bar part={n} whole={maxTool} tone="bg-fresh" /><span className="tabular-nums text-muted">{n}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {noTokens && sp.ai_usd > 0 && <p className="m-0 text-[12px] text-muted">This video's earlier AI turns recorded only their cost; tokens, time and tools are counted from 4 December 2026.</p>}
    </div>
  );
}

// ---------- Connections ----------

const DOT: Record<Check["state"], string> = { ok: "bg-fresh", warn: "bg-warm", error: "bg-danger", off: "bg-line" };
const WORD: Record<Check["state"], string> = { ok: "Working", warn: "Needs a look", error: "Not working", off: "Off" };
const WORD_TONE: Record<Check["state"], string> = { ok: "bg-tint-fresh text-fresh", warn: "bg-tint-warm text-warm", error: "bg-tint-danger text-danger", off: "bg-panel-soft text-muted" };

/** Which logs a check's card offers. */
const LOG_OF: Record<string, LogName[]> = { core: ["core"], claude: ["ai"], blender: ["blender"], bridge: ["bridge", "blender"], blendermcp: ["blender"] };
const LOG_LABEL: Record<LogName, string> = { core: "Loranze's log", bridge: "The bridge's log", blender: "Blender's log", ai: "The AI's log" };
const DOT_COLOR: Record<Check["state"], string> = { ok: "text-fresh bg-fresh", warn: "text-warm bg-warm", error: "text-danger bg-danger", off: "text-line bg-line" };

/** The state's light: pulsing while it works (slowly when it needs a look), still when it's off or broken. */
export function StatusDot({ state }: { state: Check["state"] }) {
  return <span aria-hidden="true" className={`size-3 flex-none rounded-full ${DOT_COLOR[state]} ${state === "ok" ? "beacon" : state === "warn" ? "beacon-slow" : ""}`} />;
}

/** A log's last lines, over the page: switch logs, filter, follow as it grows, copy, show it in Finder. */
function LogViewer({ first, onClose }: { first: LogName; onClose: () => void }) {
  const [name, setName] = useState<LogName>(first);
  const [t, setT] = useState<LogTail | null>(null);
  const [lines, setLines] = useState(400);
  const [q, setQ] = useState("");
  const [follow, setFollow] = useState(true);
  const [copied, setCopied] = useState(false);
  const [box, setBox] = useState<HTMLPreElement | null>(null);
  useEffect(() => {
    let gone = false;
    const read = () => api.log(name, lines).then((x) => { if (!gone) setT(x); }).catch(() => {});
    void read();
    const timer = follow ? setInterval(read, 2000) : undefined;
    return () => { gone = true; clearInterval(timer); };
  }, [name, lines, follow]);
  useEffect(() => { if (follow && box) box.scrollTop = box.scrollHeight; }, [t, follow, box]);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && onClose(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [onClose]);
  const words = q.trim().toLowerCase();
  const shown = (t?.lines ?? []).filter((l) => !words || l.toLowerCase().includes(words));
  const tone = (l: string) => /traceback|error|failed|exception/i.test(l) ? "text-danger" : /warn/i.test(l) ? "text-warm" : /^=== /.test(l) ? "font-semibold text-accent-text" : "";
  const copy = () => { void navigator.clipboard.writeText(shown.join("\n")).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); };

  return (
    <motion.div className="fixed inset-0 z-50 grid place-items-center bg-[rgb(8_20_40/.35)] p-6" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div role="dialog" aria-label="Logs" onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1, transition: SPRING.soft }} exit={{ opacity: 0, y: 8, scale: 0.98, transition: { duration: 0.14 } }}
        className={`${card} flex h-[min(760px,88vh)] w-[min(1100px,94vw)] flex-col overflow-hidden`}>
        <div className="flex flex-wrap items-center gap-3 border-0 border-b border-solid border-line px-5 py-3.5">
          <h2 className="m-0 font-serif text-[22px] font-normal">Logs</h2>
          <Pills group="log-name" value={name} onChange={setName} options={(Object.keys(LOG_LABEL) as LogName[]).map((l) => [l, LOG_LABEL[l]])} />
          <span className="flex-1" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter lines" aria-label="Filter lines"
            className="w-52 rounded-full border border-solid border-line bg-panel px-3.5 py-1.5 font-sans text-[13px] text-ink" />
          <button className="btn ghost" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2 text-[12px] text-muted">
          <span>{t?.about}</span>
          <span className="flex-1" />
          {t && <span className="tabular-nums">{t.size ? `${(t.size / 1e6).toFixed(1)} MB` : "empty"}{t.modified ? ` · changed ${new Date(t.modified).toLocaleTimeString("en-GB")}` : ""}</span>}
          <label className="inline-flex cursor-pointer items-center gap-1.5"><input type="checkbox" className="!m-0 !p-0" checked={follow} onChange={(e) => setFollow(e.target.checked)} />Follow</label>
          <select className="rounded-full border border-solid border-line bg-panel px-2 py-0.5 font-sans text-[12px] text-ink" value={lines} onChange={(e) => setLines(Number(e.target.value))} aria-label="How many lines">
            {[200, 400, 1000, 3000].map((n) => <option key={n} value={n}>last {n} lines</option>)}
          </select>
        </div>
        <pre ref={setBox} className="m-0 flex-1 overflow-auto bg-ground px-5 py-3 font-mono text-[12px] leading-[1.55] text-ink-soft">
          {!t ? "Reading…" : !shown.length ? (t.lines.length ? "No line matches." : "Nothing in this log yet.") : shown.map((l, i) => <div key={i} className={`whitespace-pre-wrap break-words ${tone(l)}`}>{l || " "}</div>)}
        </pre>
        <div className="flex flex-wrap items-center gap-2 border-0 border-t border-solid border-line px-5 py-3">
          <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted" title={t?.file}>{t?.file}</span>
          <span className="text-[11.5px] text-muted">Tokens and keys are blanked.</span>
          <button className="btn ghost" onClick={copy} disabled={!shown.length}>{copied ? "Copied" : "Copy"}</button>
          <button className="btn ghost" onClick={() => void api.revealLog(name)}>Show in Finder</button>
        </div>
      </motion.div>
    </motion.div>
  );
}

export function Connections() {
  const [c, setC] = useState<ConnectionsT | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [log, setLog] = useState<LogName | null>(null);
  const check = () => { setBusy(true); setErr(null); api.connections().then(setC).catch((e) => setErr(e.message)).finally(() => setBusy(false)); };
  useEffect(check, []);
  const bad = c?.checks.filter((x) => x.state === "error").length ?? 0, look = c?.checks.filter((x) => x.state === "warn").length ?? 0;

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h2 className="m-0 font-serif text-[26px] font-normal">Connections</h2>
          <p className="m-0 mt-0.5 text-[13px] text-muted">
            {!c ? "Checking…" : bad ? `${bad} not working${look ? `, ${look} to look at` : ""}.` : look ? `${look} to look at; the rest is working.` : "Everything Loranze needs is working."}
            {c && ` Checked at ${time(c.checked)}.`}
          </p>
        </div>
        <span className="flex-1" />
        <button className="btn ghost" onClick={() => setLog("core")}>Logs</button>
        <button className="btn ghost" disabled={busy} onClick={check}>{busy ? "Checking…" : "Check again"}</button>
      </div>
      {/* over the whole window, outside the page's moving parts */}
      {createPortal(<AnimatePresence>{log && <LogViewer key="logs" first={log} onClose={() => setLog(null)} />}</AnimatePresence>, document.body)}
      {err && <p className="m-0 text-[13px] text-danger">{err}</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(340px,1fr))] gap-4">
        <AnimatePresence initial={false}>
          {(c?.checks ?? []).map((x, i) => (
            <motion.section key={x.id} layout initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { delay: i * 0.04, duration: 0.35 } }}
              className={`${card} grid content-start gap-3 px-5 pt-4 pb-4.5`}>
              <div className="flex items-center gap-3">
                <StatusDot state={x.state} />
                <h3 className="m-0 flex-1 text-[15px] font-semibold tracking-normal text-ink normal-case">{x.name}</h3>
                <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${WORD_TONE[x.state]}`}>{WORD[x.state]}</span>
              </div>
              <p className="m-0 text-[13.5px] text-ink">{x.summary}</p>
              {x.details.length > 0 && (
                <dl className="m-0 grid grid-cols-[minmax(110px,auto)_1fr] gap-x-4 gap-y-1 text-[12.5px]">
                  {x.details.map(([k, v]) => [<dt key={`${k}-k`} className="text-muted">{k}</dt>, <dd key={`${k}-v`} className="m-0 min-w-0 break-words tabular-nums">{v}</dd>])}
                </dl>
              )}
              {x.fix && <p className="m-0 rounded-xl bg-panel-soft px-3 py-2 text-[12.5px] text-ink-soft"><strong className="font-semibold text-ink">To fix: </strong>{x.fix}</p>}
              {LOG_OF[x.id] && (
                <div className="flex gap-2">
                  {LOG_OF[x.id]!.map((l) => (
                    <button key={l} className="btn ghost inline-flex items-center gap-1.5 !px-3 !py-1 !text-[12px]" onClick={() => setLog(l)}>
                      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><path d="M3 3.5h10M3 6.5h10M3 9.5h7M3 12.5h5" /></svg>
                      {LOG_LABEL[l]}
                    </button>
                  ))}
                </div>
              )}
            </motion.section>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ---------- the video's type, and how the work measures up to it ----------

const CHECK_TONE: Record<TypeCheck["state"], string> = { ok: "bg-fresh", warn: "bg-warm", todo: "bg-line" };
const STAGE_WORD: Record<string, string> = { story: "Story", characters: "Characters", world: "World", animate: "Animate", studio: "Studio" };

/** The type card on the Board: the type, Loranze's own checks of the story against it, and the checklist for review. */
export function TypeCard({ id, report }: { id: string; report: TypeReport | null }) {
  const [open, setOpen] = useState(false);
  if (!report?.type) return null;
  const t = report.type;
  const measured = report.checks.filter((c) => c.state !== "todo" || !c.say.startsWith("To be looked at"));
  const review = report.checks.filter((c) => !measured.includes(c));
  const warn = measured.filter((c) => c.state === "warn").length;
  return (
    <section className="card" aria-labelledby={`type-${id}`}>
      <div className="card-head">
        <h3 id={`type-${id}`}>Type</h3>
        <span className="grow" />
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${warn ? "bg-tint-warm text-warm" : "bg-tint-fresh text-fresh"}`}>{warn ? `${warn} to fix` : "On track"}</span>
      </div>
      <p className="m-0 font-serif text-[20px] leading-tight">{t.name}</p>
      <p className="mt-1 mb-3 text-[12.5px] text-muted">{t.about}</p>
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
        {measured.map((c) => (
          <li key={c.name} className="flex gap-2.5">
            <span className={`mt-[6px] size-2 flex-none rounded-full ${CHECK_TONE[c.state]}`} aria-hidden="true" />
            <span className="min-w-0 text-[12.5px]"><strong className="font-semibold text-ink">{c.name}. </strong><span className="text-ink-soft">{c.say}</span></span>
          </li>
        ))}
      </ul>
      {review.length > 0 && (
        <>
          <button className="btn-text mt-3 text-[12.5px]" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Hide" : "Show"} the type's checklist ({review.length})</button>
          <Collapse open={open}>
            <ul className="m-0 mt-2 list-none p-0 text-[12.5px] text-ink-soft">
              {review.map((c) => <li key={`${c.stage}-${c.name}`} className="py-0.5"><span className="text-muted">{STAGE_WORD[c.stage] ?? c.stage} · </span>{c.name}</li>)}
            </ul>
            <p className="m-0 mt-1.5 text-[11.5px] text-muted">Reviewed after each stage, once reviews arrive (phase 5).</p>
          </Collapse>
        </>
      )}
    </section>
  );
}
