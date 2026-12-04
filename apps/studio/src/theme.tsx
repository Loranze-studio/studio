// Light, dark or system: one choice for every panel and for Blender (the core keeps it: ~/Loranze/.state/theme.json).
// "system" follows the Mac. The page's colours come from styles.css through <html data-theme>.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { AnimatePresence, motion, smoothly, SPRING } from "./motion.tsx";
import type { ThemeMode } from "@loranze/core/types";

const dark = () => matchMedia("(prefers-color-scheme: dark)").matches;
function apply(mode: ThemeMode) {
  document.documentElement.dataset.theme = mode === "system" ? (dark() ? "dark" : "light") : mode;
}

/** Keeps <html data-theme> in step with the choice (and the Mac, while it's "system"). Call once per page. */
export function useTheme() {
  const [mode, setMode] = useState<ThemeMode>("system");
  useEffect(() => {
    apply("system");
    api.theme().then((t) => { setMode(t.mode); apply(t.mode); }).catch(() => {});
    const stop = onEvent((ev) => { if (ev.type === "theme") { setMode(ev.mode); apply(ev.mode); } });
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => setMode((m) => { apply(m); return m; });
    mq.addEventListener("change", follow);
    return () => { stop(); mq.removeEventListener("change", follow); };
  }, []);
  return mode;
}

const ICONS: Record<ThemeMode, React.ReactNode> = {
  light: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
    </svg>
  ),
  dark: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z" />
    </svg>
  ),
  system: (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="12.5" rx="2" /><path d="M8.5 20.5h7M12 16.5v4" />
    </svg>
  ),
};
const NAMES: Record<ThemeMode, string> = { light: "Light", dark: "Dark", system: "System" };
const ORDER: ThemeMode[] = ["light", "dark", "system"];
const choose = (m: ThemeMode) => { smoothly(() => apply(m)); api.setTheme(m).catch(() => {}); };

/** One button for the theme: each click moves on, Light → Dark → System (follows the Mac). Its icon is the theme now. */
export function ThemeToggle({ mode, labelled }: { mode: ThemeMode; labelled?: boolean }) {
  const next = ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length];
  return (
    <button className={labelled ? "inline-flex cursor-pointer items-center gap-[7px] rounded-full border border-solid border-line bg-panel py-[7px] pr-3.5 pl-[11px] font-sans text-[13px] font-medium text-ink shadow-raise transition-colors duration-150 ease-standard hover:border-accent" : "icon-btn"} onClick={() => choose(next)} title={`Theme: ${NAMES[mode]}. Click for ${NAMES[next]}.`} aria-label={`Theme: ${NAMES[mode]}. Switch to ${NAMES[next]}.`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={mode} className="theme-icon" initial={{ opacity: 0, rotate: -90, scale: 0.6 }} animate={{ opacity: 1, rotate: 0, scale: 1, transition: SPRING.snappy }}
          exit={{ opacity: 0, rotate: 90, scale: 0.6, transition: { duration: 0.12 } }}>{ICONS[mode]}</motion.span>
      </AnimatePresence>
      {labelled && <motion.span layout="position" key={`n-${mode}`} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }}>{NAMES[mode]}</motion.span>}
    </button>
  );
}
