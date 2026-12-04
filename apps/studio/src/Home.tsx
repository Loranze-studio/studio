// The home page, in two columns. Left: Loranze's name and the way round the page; the theme top right. Right: a new video
// (NewVideo.tsx) or, from the left menu, every project as a card (a picture, its stages, what runs in it), newest first. A card opens
// the project on its overview.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { STAGE_NAMES } from "./StageBar.tsx";
import { ago, Brand } from "./MissionControl.tsx";
import { NewVideo } from "./NewVideo.tsx";
import { ThemeToggle } from "./theme.tsx";
import { AnimatePresence, Item, motion, Slider, SPRING, Stagger, Swap } from "./motion.tsx";
import type { DashboardProject, ThemeMode } from "@loranze/core/types";

const STYLE_NAMES: Record<string, string> = { "toon-shorts": "Toon Shorts" };
const styleName = (s: string) => STYLE_NAMES[s] ?? s.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function Card({ p, onOpen }: { p: DashboardProject; onOpen: () => void }) {
  const live = p.running.length > 0;
  const done = p.stages.filter((s) => s.done).length;
  const tall = p.frame === "9:16";
  return (
    <Item lift>
      <button className="proj" onClick={onOpen}>
        <span className={`proj-pic ${tall ? "tall" : ""}`}>
          {p.poster ? (
            <>
              <img className="proj-blur" src={p.poster} alt="" aria-hidden="true" />
              <img className="proj-img" src={p.poster} alt="" loading="lazy" />
            </>
          ) : <span className="proj-empty">No picture yet</span>}
          {live ? <span className="proj-badge live"><span className="live-dot" />{STAGE_NAMES[p.running[0].stage]}</span>
            : done === p.stages.length ? <span className="proj-badge ready">Ready</span> : null}
        </span>
        <span className="proj-body">
          <strong className="proj-title clamp2">{p.title}</strong>
          <span className="muted small">{styleName(p.style)} · {p.frame}{p.shots ? ` · ${p.shots} ${p.shots === 1 ? "shot" : "shots"}` : ""}</span>
          <span className="proj-rail" aria-label={`${done} of ${p.stages.length} stages ready`}>
            {p.stages.map((s) => <i key={s.stage} className={p.running.some((w) => w.stage === s.stage) ? "working" : s.done ? "ready" : ""} title={`${STAGE_NAMES[s.stage]}: ${s.done ? "ready" : "to do"}`} />)}
          </span>
          <span className="proj-foot muted small">
            <span>{live ? p.running[0].label : `In ${STAGE_NAMES[p.stage]}`}</span>
            <span className="nowrap">{ago(p.updated)}</span>
          </span>
        </span>
      </button>
    </Item>
  );
}

/**
 * A left-menu item. The open one is large and bold, its tick and words on the yellow highlighter (it slides from
 * item to item); the others are smaller, and a pale patch of the highlighter grows in under the pointer.
 */
function SideItem({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button aria-current={on ? "page" : undefined} onClick={onClick}
      className={`group relative isolate flex min-h-[58px] cursor-pointer items-center rounded-xl border-0 bg-transparent py-3.5 pr-4 pl-3 text-left font-sans leading-tight
        transition-[color,font-size] duration-[240ms] ease-enter ${on ? "text-[22px] font-bold text-ink" : "text-[17px] font-medium text-ink-soft hover:text-ink"}`}>
      <span className={`relative z-0 inline-flex items-center gap-2.5 ${on ? "text-on-mark" : ""}
        before:absolute before:inset-[-.22em_-.4em_-.2em_-.38em] before:-z-20 before:origin-left before:content-[''] before:patch
        before:scale-x-[.85] before:opacity-0 before:transition-[opacity,scale] before:duration-300 before:ease-enter
        ${on ? "" : "group-hover:before:scale-x-100 group-hover:before:opacity-40 group-active:before:opacity-70"}`}>
        {on && <Slider group="side-nav" className="absolute inset-[-.22em_-.4em_-.2em_-.38em] -z-10 patch drop-shadow-[0_0_1.5px_rgba(246,240,59,.75)]" />}
        <span className="grid size-6 flex-none place-items-center" aria-hidden="true">
          <AnimatePresence initial={false}>
            {on && (
              <motion.svg className="size-6" viewBox="0 0 20 20" initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0, transition: { ...SPRING.snappy, delay: 0.08 } }} exit={{ scale: 0, transition: { duration: 0.12 } }}>
                <circle cx="10" cy="10" r="10" fill="#16a34a" />
                <motion.path d="M5.6 10.4l3 3 5.8-6.4" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
                  initial={{ pathLength: 0 }} animate={{ pathLength: 1, transition: { duration: 0.28, delay: 0.16, ease: "easeOut" } }} />
              </motion.svg>
            )}
          </AnimatePresence>
        </span>
        <span className="min-w-0">{children}</span>
      </span>
    </button>
  );
}

export function Home({ onOpen, theme }: { onOpen: (id: string, overview: boolean) => void; theme: ThemeMode }) {
  const [list, setList] = useState<DashboardProject[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const read = () => api.dashboard().then(setList).catch((e) => setErr(e.message));
    read();
    const stop = onEvent((ev) => { if (ev.type === "production" || ev.type === "stage" || ev.type === "story") read(); });
    const t = setInterval(read, 60_000);
    return () => { stop(); clearInterval(t); };
  }, []);

  const words = q.trim().toLowerCase();
  const shown = (list ?? []).filter((p) => !words || p.title.toLowerCase().includes(words));
  const live = (list ?? []).filter((p) => p.running.length).length;
  const [page, setPage] = useState<"new" | "projects">("new");

  return (
    <div className="mx-auto grid min-h-full w-full max-w-[1400px] grid-cols-[270px_minmax(0,1fr)] gap-7 px-8 max-[900px]:grid-cols-1 max-[900px]:gap-0">
      <aside className="sticky top-0 flex h-screen flex-col gap-[22px] pt-10 pb-7 max-[900px]:static max-[900px]:h-auto">
        <Brand big />
        <nav className="mt-[18px] grid gap-1.5" aria-label="Home">
          <SideItem on={page === "new"} onClick={() => setPage("new")}>New video</SideItem>
          <SideItem on={page === "projects"} onClick={() => setPage("projects")}>Your projects</SideItem>
        </nav>
        {live > 0 && <p className="m-0 flex items-center gap-2 px-3 text-xs text-ink-soft"><span className="live-dot" />{live === 1 ? "1 video working" : `${live} videos working`}</p>}
      </aside>

      <div className="min-w-0 pt-6 pb-20 max-[900px]:pt-3 max-[900px]:pb-15">
        <div className="mb-[18px] flex h-10 justify-end"><ThemeToggle mode={theme} labelled /></div>
        <Swap id={page}>
        {page === "new" ? <NewVideo onMade={(id) => onOpen(id, false)} /> : (
        <section id="projects" className="home-projects">
          <div className="home-head">
            <h2>Your projects</h2>
            {list && <span className="muted">{list.length === 1 ? "1 project" : `${list.length} projects`}{live ? ` · ${live} working now` : ""}</span>}
            <span className="grow" />
            {list && list.length > 3 && <input className="home-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search projects" aria-label="Search projects" />}
          </div>
          {err && <p className="danger small">{err}</p>}
          {!list ? <p className="muted">Loading…</p> : !list.length ? (
            <div className="home-empty"><p><strong>No projects yet.</strong></p><p className="muted"><button className="btn-text" onClick={() => setPage("new")}>Start your first video</button></p></div>
          ) : (
            <Stagger key={words} className="proj-grid">{shown.map((p) => <Card key={p.id} p={p} onOpen={() => onOpen(p.id, true)} />)}</Stagger>
          )}
        </section>
        )}
        </Swap>
      </div>
    </div>
  );
}
