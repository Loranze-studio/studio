// How Loranze moves: Motion (motion.dev, MIT) with one set of durations, easings and springs, the same as the
// Loranze web app's (LORANZE apps/web/src/lib/motion.ts). Things arrive softly from below, leave quickly, and
// controls answer with springs. Reduced motion (the Mac's setting) drops the movement and keeps the fades.
import { AnimatePresence, MotionConfig, motion, type HTMLMotionProps, type Transition, type Variants } from "motion/react";

/** Seconds: fast = hovers and presses, base = most UI, slow = content arriving. */
export const DUR = { fast: 0.14, base: 0.22, slow: 0.42 } as const;
export const EASE = { standard: [0.2, 0, 0, 1], enter: [0.16, 1, 0.3, 1], exit: [0.4, 0, 1, 1] } as const satisfies Record<string, [number, number, number, number]>;
/** soft = surfaces that move or resize, snappy = small controls (sliding highlights, toggles). */
export const SPRING = {
  soft: { type: "spring", stiffness: 260, damping: 28, mass: 0.9 },
  snappy: { type: "spring", stiffness: 520, damping: 38 },
} as const satisfies Record<string, Transition>;

const rise: Variants = { hidden: { opacity: 0, y: 14 }, shown: { opacity: 1, y: 0, transition: { duration: DUR.slow, ease: EASE.enter } } };
const stagger: Variants = { hidden: {}, shown: { transition: { staggerChildren: 0.05, delayChildren: 0.04 } } };

type DivProps = Omit<HTMLMotionProps<"div">, "variants" | "initial" | "animate">;

export function MotionProvider({ children }: { children: React.ReactNode }) {
  return <MotionConfig reducedMotion="user" transition={{ duration: DUR.base, ease: EASE.standard }}>{children}</MotionConfig>;
}

/** Content that swaps in place (a page for another): the old one fades out fast, the new one rises in. */
export function Swap({ id, children, ...props }: DivProps & { id: string }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div key={id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: { duration: DUR.slow, ease: EASE.enter } }}
        exit={{ opacity: 0, y: -4, transition: { duration: DUR.fast, ease: EASE.exit } }} {...props}>
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

/** Opens and closes by height. */
export function Collapse({ open, children, ...props }: DivProps & { open: boolean }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1, transition: { height: SPRING.soft, opacity: { duration: DUR.base, delay: 0.04 } } }}
          exit={{ height: 0, opacity: 0, transition: { height: { duration: DUR.base, ease: EASE.exit }, opacity: { duration: DUR.fast } } }}
          style={{ overflow: "hidden" }} {...props}>
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** A list whose items arrive one after another. */
export function Stagger({ children, className }: { children: React.ReactNode; className?: string }) {
  return <motion.ul className={className} variants={stagger} initial="hidden" animate="shown">{children}</motion.ul>;
}
/** One item of a Stagger; `lift`: rises a little under the pointer, on a spring. */
export function Item({ children, lift, className }: { children: React.ReactNode; lift?: boolean; className?: string }) {
  return (
    <motion.li className={className} variants={rise} layout="position"
      {...(lift ? { whileHover: { y: -4, transition: SPRING.soft }, whileTap: { scale: 0.985, transition: SPRING.snappy } } : {})}>
      {children}
    </motion.li>
  );
}

/** The lit background behind the chosen one of a row of tabs: slides from tab to tab. `group` names the row. */
export function Slider({ group, className = "slider" }: { group: string; className?: string }) {
  return <motion.span layoutId={group} className={className} transition={SPRING.snappy} aria-hidden="true" />;
}

/** Light ↔ dark without a jolt: the whole page cross-fades (View Transitions), where the page can. */
export function smoothly(change: () => void) {
  const d = document as Document & { startViewTransition?: (f: () => void) => unknown };
  if (d.startViewTransition && !matchMedia("(prefers-reduced-motion: reduce)").matches) d.startViewTransition(change);
  else change();
}

export { AnimatePresence, motion };
