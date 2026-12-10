// The Characters stage (docs/PIPELINE.md): the story's characters, each built in Blender from the style's
// character template. Left: the cast as picture cards, and the shared library. Right: the selected character (how
// the storyboard uses them, their look by hand) and Loranze Agent (by asking). The middle is Blender itself.
// Same design language as the Story page: yellow for what's chosen, pills, the Loranze Agent panel, motion.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import { LogoMark, LoranzeLoading } from "./MissionControl.tsx";
import { AnimatePresence, SPRING, motion } from "./motion.tsx";
import { Sketch, roughSketch } from "./Sketch.tsx";
import { useStory } from "./StoryBoard.tsx";
import { Bubble, Said } from "./StoryChat.tsx";
import type { CastMember, CastState, Look, LookField, SketchShape } from "./types.ts";

export function useCast(id: string) {
  const [state, setState] = useState<CastState | null>(null);
  const [errors, setErrors] = useState<Record<string, string | null>>({});   // a failed build, per character
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setState(null);
    api.cast(id).then(setState).catch((e) => setErr(e.message));
    return onEvent((ev) => {
      if (ev.type !== "cast" || ev.project !== id) return;
      setState(ev.cast);
      const as = ev.as;
      if (!as) return;
      if (ev.phase === "error") setErrors((x) => ({ ...x, [as]: ev.message ?? "It couldn't be built." }));
      if (ev.phase === "building") setErrors((x) => ({ ...x, [as]: null }));
    });
  }, [id]);
  return { state, errors, err, setErr };
}

const thumb = (id: string, c: CastMember) => (c.item?.thumb ? `/thumbs/${id}/${c.id}.png?v=${c.item.version}` : undefined);
const status = (c: CastMember) => c.building ? "Building in Blender…" : c.pending ? "Waiting for your answer" : !c.item ? "Not made yet" : !c.item.built ? "Not built: try again" : null;

// ---------- shared bits ----------

const Kicker = ({ children }: { children: React.ReactNode }) => <p className="m-0 text-[11.5px] font-bold tracking-wide text-accent uppercase">{children}</p>;
const Label = ({ children }: { children: React.ReactNode }) => <p className="m-0 mb-1.5 text-[10.5px] font-bold tracking-wide text-muted uppercase">{children}</p>;
const Pill = ({ on, onClick, children, title, disabled }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string; disabled?: boolean }) => (
  <motion.button type="button" onClick={onClick} title={title} disabled={disabled} whileTap={{ scale: 0.95 }} aria-pressed={on}
    className={`cursor-pointer rounded-full border border-solid px-2.5 py-1 font-sans text-[12px] whitespace-nowrap transition-colors disabled:cursor-default disabled:opacity-50 ${on ? "border-mark bg-mark font-semibold text-mark-text" : "border-line bg-panel text-ink-soft hover:border-accent hover:text-ink"}`}>
    {children}
  </motion.button>
);

/** Where a character stands: not made, building, waiting for an answer, or ready. */
function Chip({ c }: { c: CastMember }) {
  if (c.building) return <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold text-accent-text"><LoranzeLoading size={12} />Building</span>;
  if (c.pending) return <span className="rounded-full bg-warm/25 px-2 py-0.5 text-[11px] font-semibold text-ink">Needs your answer</span>;
  if (!c.item) return <span className="rounded-full bg-panel-soft px-2 py-0.5 text-[11px] text-muted">Not made yet</span>;
  if (!c.item.built) return <span className="rounded-full bg-danger/15 px-2 py-0.5 text-[11px] font-semibold text-danger">Not built: try again</span>;
  return <span className="rounded-full bg-fresh/20 px-2 py-0.5 text-[11px] font-semibold text-fresh">✓ Ready</span>;
}

/** A character's picture: their build, or a pencil figure until they're made. */
function Face({ id, c, size = 56 }: { id: string; c: CastMember; size?: number }) {
  const src = thumb(id, c);
  const shape: SketchShape[] = [{ t: "ground", y: 92 }, { t: "figure", x: 50, y: 92, h: 78, face: "front", pose: "stand" }];
  return src
    ? <img src={src} alt="" className="block flex-none rounded-xl bg-panel-soft object-cover" style={{ width: size, height: size }} />
    : <span className="block flex-none overflow-hidden rounded-xl" style={{ width: size, height: size }}><Sketch shapes={shape} frame="1:1" w={size} faint /></span>;
}

// ---------- left: the cast, and the library ----------

export function CastList({ id }: { id: string }) {
  const { state, err } = useCast(id);
  if (!state) return <div className="p-4"><p className="m-0 text-[12.5px] text-muted">{err ?? "Opening the cast…"}</p></div>;
  const missing = state.cast.filter((c) => !c.item);
  const ready = state.cast.filter((c) => c.item?.built).length;
  const pick = (c: CastMember) => api.selectCharacter(id, c.id).catch(() => {});
  const make = () => api.castAi(id, missing.length === state.cast.length
    ? "Design every character in the story."
    : `Design the characters who aren't made yet: ${missing.map((c) => c.name).join(", ")}.`, "Make the characters").catch(() => {});
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto px-3.5 pt-4 pb-6 [scrollbar-width:thin]">
      <Kicker>Characters</Kicker>
      <p className="m-0 mt-0.5 font-serif text-[22px] leading-tight text-ink">The cast</p>
      <p className="m-0 mt-0.5 mb-3 text-[12px] text-muted">{state.cast.length ? `${ready} of ${state.cast.length} ready · from the story` : "The story has no on-screen characters yet."}</p>
      {!!missing.length && (
        <motion.button type="button" onClick={make} disabled={state.ai} whileTap={{ scale: 0.97 }}
          title="Loranze Agent designs a look for each from the story and its storyboard, and Loranze builds them in Blender"
          className="mb-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-full border-0 bg-accent px-4 py-2 font-sans text-[13px] font-semibold text-on-accent shadow-raise hover:brightness-105 disabled:cursor-default disabled:opacity-70">
          {state.ai ? <LoranzeLoading size={18} /> : <LogoMark size={18} />}
          {state.ai ? "Loranze Agent is designing…" : missing.length === state.cast.length ? "Make them with Loranze Agent" : `Make the other ${missing.length} with Loranze Agent`}
        </motion.button>
      )}
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {state.cast.map((c, i) => {
          const on = c.id === state.selected;
          return (
            <motion.li key={c.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: { ...SPRING.soft, delay: i * 0.04 } }}>
              <motion.button type="button" onClick={() => pick(c)} whileHover={{ y: -2 }} whileTap={{ scale: 0.98 }} aria-pressed={on}
                className={`relative flex w-full cursor-pointer items-center gap-3 rounded-2xl border-0 p-2 text-left font-sans shadow-raise ${on ? "text-mark-text" : "bg-panel text-ink"}`}>
                {on && <motion.span layoutId="cast-on" transition={SPRING.snappy} className="absolute inset-0 rounded-2xl bg-mark" aria-hidden="true" />}
                <span className="relative"><Face id={id} c={c} /></span>
                <span className="relative flex min-w-0 flex-1 flex-col gap-1">
                  <strong className="truncate text-[14px] font-semibold">{c.name}</strong>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Chip c={c} />
                    <span className={`text-[11.5px] ${on ? "opacity-75" : "text-muted"}`}>In {c.shots.length} shot{c.shots.length === 1 ? "" : "s"}</span>
                  </span>
                  {!!c.others.length && <span className={`truncate text-[11px] ${on ? "opacity-70" : "text-muted"}`}>Also in {c.others.map((o) => o.title).join(", ")}</span>}
                  {c.use?.from === "project" && <span className={`text-[11px] ${on ? "opacity-70" : "text-muted"}`}>This video's own copy</span>}
                </span>
              </motion.button>
            </motion.li>
          );
        })}
      </ul>
      <Library id={id} state={state} />
    </div>
  );
}

function Library({ id, state }: { id: string; state: CastState }) {
  if (!state.library.length) return <p className="m-0 mt-5 text-[12px] text-muted">Characters you make go into your library, so later videos can use them too.</p>;
  return (
    <>
      <div className="mt-6 mb-2 flex items-baseline gap-2"><Kicker>Your library</Kicker><span className="text-[11.5px] text-muted">{state.library.length} · from other videos</span></div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {state.library.map((i) => (
          <li key={i.id} className="flex gap-3 rounded-2xl bg-panel p-2 shadow-raise">
            {i.thumb ? <img src={`/library/characters/${i.id}/thumb.png?v=${i.version}`} alt="" className="size-14 flex-none rounded-xl bg-panel-soft object-cover" />
              : <span className="grid size-14 flex-none place-items-center rounded-xl bg-panel-soft text-[18px] text-muted">{(i.name ?? i.id)[0]}</span>}
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <strong className="truncate text-[13.5px] font-semibold text-ink">{i.name ?? i.id}</strong>
              {!!i.usedBy.length && <span className="truncate text-[11px] text-muted">In {i.usedBy.map((u) => u.title).join(", ")}</span>}
              {!!state.cast.length && (
                <span className="flex flex-wrap gap-1">
                  {state.cast.map((c) => (
                    <Pill key={c.id} on={c.use?.id === i.id} onClick={() => api.useCharacter(id, c.id, i.id).catch(() => {})}
                      title={c.item ? `Use ${i.name ?? i.id} as ${c.name} (replaces ${c.name}'s look)` : `Use ${i.name ?? i.id} as ${c.name}`}>as {c.name}</Pill>
                  ))}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------- right: the selected character, and Loranze Agent ----------

const Ask = ({ children, tone = "mark" }: { children: React.ReactNode; tone?: "mark" | "accent" }) => (
  <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }}
    className={`flex flex-col gap-2.5 rounded-2xl p-3.5 text-[13px] leading-snug text-ink ${tone === "mark" ? "bg-mark/35" : "bg-accent/10"}`}>{children}</motion.div>
);

/** How the storyboard uses this character: the sketches of the shots they're in. */
function InTheStory({ id, c }: { id: string; c: CastMember }) {
  const { story } = useStory(id);
  const sb = story?.storyboard;
  if (!sb || !c.shots.length) return null;
  const names = Object.fromEntries(sb.cast.map((k) => [k.id, k.name]));
  const all = sb.scenes.flatMap((sc) => sc.shots);
  const shots = all.filter((sh) => c.shots.includes(sh.id));
  return (
    <section>
      <Label>In the story · {shots.length} shot{shots.length === 1 ? "" : "s"}</Label>
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1.5 [scrollbar-width:thin]">
        {shots.map((sh) => (
          <figure key={sh.id} className="m-0 flex w-28 flex-none flex-col gap-1" title={sh.what}>
            <span className="relative">
              <Sketch shapes={sh.sketch?.length && !sh.sketchStale ? sh.sketch : roughSketch(sh, names)} frame="4:3" w={112} faint={!sh.sketch?.length || !!sh.sketchStale} className="border border-solid border-line" />
              <span className="absolute top-1 left-1 rounded bg-ink/80 px-1 text-[10px] font-bold text-panel tabular-nums">{all.indexOf(sh) + 1}</span>
            </span>
            <figcaption className="line-clamp-2 text-[11px] leading-tight text-ink-soft">{sh.what}</figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

export function CastPanel({ id }: { id: string }) {
  const { state, errors, err, setErr } = useCast(id);
  if (!state) return <div className="p-4"><p className="m-0 text-[12.5px] text-muted">{err ?? "Opening the cast…"}</p></div>;
  const c = state.cast.find((x) => x.id === state.selected);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-5 [scrollbar-width:thin]">
        {!c && <p className="m-0 text-[13px] text-muted">The story has no characters yet.</p>}
        <AnimatePresence mode="wait" initial={false}>
        {c && (
          <motion.div key={c.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }} exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }} className="flex flex-col gap-4">
            <header className="flex items-start gap-3">
              <Face id={id} c={c} size={64} />
              <div className="min-w-0 flex-1">
                <Kicker>Character</Kicker>
                <h2 className="m-0 truncate font-serif text-[26px] leading-tight font-normal text-ink">{c.name}</h2>
                <div className="mt-1"><Chip c={c} /></div>
              </div>
            </header>
            {c.about && <p className="m-0 rounded-2xl bg-panel p-3 text-[13px] leading-relaxed text-ink-soft shadow-raise">{c.about}</p>}
            {err && <p className="danger small m-0" onClick={() => setErr(null)}>{err}</p>}
            {errors[c.id] && <p className="danger small m-0">{errors[c.id]}</p>}
            {c.pending && (
              <Ask>
                <p className="m-0"><strong>{c.name}</strong> is also in {c.others.map((o) => `“${o.title}”`).join(", ")}. Change it there too?</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <button className="btn ghost" onClick={() => api.answerLook(id, c.id, "cancel")}>Cancel</button>
                  <button className="btn ghost" onClick={() => api.answerLook(id, c.id, "here")} title="A copy just for this video; the others keep the old look">Just this video</button>
                  <button className="btn" onClick={() => api.answerLook(id, c.id, "everywhere")}>Change everywhere</button>
                </div>
              </Ask>
            )}
            {c.newer && !c.pending && (
              <Ask tone="accent">
                <p className="m-0">{c.name} was changed in another video. This video uses the new look now.</p>
                <div className="flex justify-end"><button className="btn ghost" onClick={() => api.acceptCharacter(id, c.id)}>OK</button></div>
              </Ask>
            )}
            {!c.item && (
              <Ask tone="accent">
                <p className="m-0">{c.name} isn't designed yet. Loranze Agent designs them from the story and how the storyboard uses them, or set the look below by hand.</p>
                <motion.button type="button" whileTap={{ scale: 0.97 }} disabled={state.ai || c.building}
                  onClick={() => api.castAi(id, `Design ${c.name}. Make them clearly different from the other characters, and able to play every shot they're in.`, `Design ${c.name}`).catch((e) => setErr(e.message))}
                  className="flex cursor-pointer items-center justify-center gap-2 self-end rounded-full border-0 bg-accent px-4 py-2 font-sans text-[13px] font-semibold text-on-accent shadow-raise hover:brightness-105 disabled:cursor-default disabled:opacity-70">
                  {state.ai ? <LoranzeLoading size={16} /> : <LogoMark size={16} />}{state.ai ? "Loranze Agent is designing…" : `Design ${c.name} with Loranze Agent`}
                </motion.button>
              </Ask>
            )}
            <InTheStory id={id} c={c} />
            <LookEditor key={`${c.id}:${c.item?.version ?? 0}:${c.pending ? 1 : 0}`} c={c} vocab={state.vocab} busy={c.building}
              onBuild={(look) => api.setLook(id, c.id, look).catch((e) => setErr(e.message))} />
          </motion.div>
        )}
        </AnimatePresence>
      </div>
      <CastChat id={id} name={c?.name} ai={state.ai} />
    </div>
  );
}

const NAMES: Record<string, string> = { halflid: "half-lidded", o: "“O”", hips: "hands on hips", up: "arms up" };
const label = (s: string) => NAMES[s] ?? s;

/** A field of a look by its dotted path ("hair.colour"): the editor is made from the style's declared fields. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tree = Record<string, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const at = (look: Look, path: string): any => path.split(".").reduce<Tree | undefined>((o, k) => o?.[k], look as Tree);
const listOf = (f: LookField, vocab: CastState["vocab"]): string[] => {
  const l = typeof f.list === "string" ? vocab[f.list] : f.list;
  return Array.isArray(l) ? l.map(String) : [];
};

function LookEditor({ c, vocab, busy, onBuild }: { c: CastMember; vocab: CastState["vocab"]; busy: boolean; onBuild: (look: Look) => void }) {
  const start: Look = c.pending ?? c.item?.look ?? c.starter ?? {};
  const [look, setLook] = useState<Look>(structuredClone(start));
  const changed = JSON.stringify(look) !== JSON.stringify(start) || !c.item?.built;
  const set = (path: string, v: unknown) => setLook((l) => {
    const n = structuredClone(l) as Tree;
    const keys = path.split(".");
    let o = n;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)!] = v;
    return n;
  });
  const toggle = (path: string, v: string) => {
    const list: string[] = at(look, path) ?? [];
    set(path, list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  };
  const One = ({ path, list }: { path: string; list: string[] }) => (
    <div className="flex flex-wrap gap-1.5">{list.map((x) => <Pill key={x} on={at(look, path) === x} onClick={() => set(path, x)}>{label(x)}</Pill>)}</div>
  );
  const Many = ({ path, list }: { path: string; list: string[] }) => (
    <div className="flex flex-wrap gap-1.5">{list.map((x) => <Pill key={x} on={((at(look, path) ?? []) as string[]).includes(x)} onClick={() => toggle(path, x)}>{label(x)}</Pill>)}</div>
  );
  const Swatch = ({ path, title }: { path: string; title: string }) => (
    <label title={title} className="relative inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-muted">
      <span className="block size-7 rounded-full border-2 border-solid border-panel shadow-raise ring-1 ring-line" style={{ background: at(look, path) ?? "#000000" }} />
      <input type="color" value={at(look, path) ?? "#000000"} onChange={(e) => set(path, e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" />
      {title}
    </label>
  );
  const Part = ({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) => (
    <section className="flex flex-col gap-2 rounded-2xl bg-panel p-3 shadow-raise">
      <div className="flex flex-wrap items-center gap-2"><p className="m-0 flex-1 text-[10.5px] font-bold tracking-wide text-muted uppercase">{title}</p>{aside}</div>
      {children}
    </section>
  );
  /** one control per declared field */
  const Field = ({ f }: { f: LookField }) => {
    if (f.kind === "one") return <One path={f.path} list={listOf(f, vocab)} />;
    if (f.kind === "many") return <Many path={f.path} list={listOf(f, vocab)} />;
    if (f.kind === "range") return (
      <div className="flex items-center gap-2 text-[11.5px] text-muted tabular-nums">
        <input type="range" min={f.min} max={f.max} step={f.step ?? 0.05} value={Number(at(look, f.path) ?? f.default ?? 1)} onChange={(e) => set(f.path, Number(e.target.value))} className="w-full accent-[var(--accent)]" aria-label={f.label ?? f.path} />
        {f.label ?? f.path} ×{Number(at(look, f.path) ?? 1).toFixed(2)}
      </div>
    );
    if (f.kind === "list") {   // items the AI composes (each shown by its values; remove one with ×)
      const items = (at(look, f.path) as Record<string, unknown>[] | undefined) ?? [];
      return (
        <div className="flex flex-wrap gap-1.5">
          {items.length === 0 && <span className="text-[11.5px] text-muted">none: ask Loranze Agent to add some</span>}
          {items.map((it, i) => (
            <Pill key={i} on onClick={() => set(f.path, items.filter((_, j) => j !== i))}>
              {Object.values(it).filter((x) => typeof x === "string" && !x.startsWith("#")).join(" ")} ×
            </Pill>
          ))}
        </div>
      );
    }
    if (f.kind === "preset") {
      const table = (vocab[f.from ?? ""] ?? {}) as Record<string, string[]>;
      const keys = f.keys ?? [];
      const now = Object.entries(table).find(([, vals]) => keys.every((k, i) => at(look, `${f.path}.${k}`) === vals[i]))?.[0] ?? "";
      return (
        <div className="flex flex-wrap gap-1.5">
          {Object.keys(table).map((x) => <Pill key={x} on={now === x} onClick={() => set(f.path, Object.fromEntries(keys.map((k, i) => [k, table[x]![i]])))}>{x}</Pill>)}
          {!now && <span className="self-center text-[11.5px] text-muted">custom</span>}
        </div>
      );
    }
    return null;
  };
  const groups = [...new Set(vocab.fields.map((f) => f.group))];
  const parts = groups.map((g) => {
    const fs = vocab.fields.filter((f) => f.group === g);
    const colours = fs.filter((f) => f.kind === "colour");
    const main = fs.filter((f) => f.kind !== "colour" && !f.detail);
    const fine = fs.filter((f) => f.kind !== "colour" && f.detail);
    const aside = colours.map((f) => f.optional ? (
      <span key={f.path} className="flex items-center gap-2">
        <Pill on={!!at(look, f.path)} onClick={() => set(f.path, at(look, f.path) ? undefined : (f.default as string) ?? "#ffffff")}>{f.label ?? f.path}</Pill>
        {at(look, f.path) && <Swatch path={f.path} title="" />}
      </span>
    ) : <Swatch key={f.path} path={f.path} title={f.label ?? ""} />);
    return (
      <Part key={g} title={g} aside={aside.length ? <>{aside}</> : undefined}>
        {main.map((f) => <Field key={f.path} f={f} />)}
        {fine.length > 0 && (
          <details className="text-[12px] text-muted">
            <summary className="cursor-pointer">{g} one part at a time</summary>
            <div className="mt-2 flex flex-col gap-2">{fine.map((f) => <Field key={f.path} f={f} />)}</div>
          </details>
        )}
      </Part>
    );
  });

  return (
    <div className="flex flex-col gap-2.5">
      <Label>The look · by hand</Label>
      {parts}
      <div className="sticky bottom-0 -mx-1 flex justify-end gap-2 bg-gradient-to-t from-ground via-ground/90 to-transparent px-1 pt-4 pb-1">
        {changed && c.item && <button className="btn ghost" disabled={busy} onClick={() => setLook(structuredClone(start))}>Reset</button>}
        <motion.button type="button" whileTap={{ scale: 0.97 }} disabled={busy || !changed || !!c.pending} onClick={() => onBuild(look)}
          title="Loranze builds the character in Blender with this look (a few seconds)"
          className="flex cursor-pointer items-center gap-2 rounded-full border-0 bg-accent px-4 py-2 font-sans text-[13px] font-semibold text-on-accent shadow-raise hover:brightness-105 disabled:cursor-default disabled:opacity-50">
          {busy && <LoranzeLoading size={16} />}{busy ? "Building…" : c.item ? `Rebuild ${c.name}` : `Make ${c.name} with this look`}
        </motion.button>
      </div>
    </div>
  );
}

interface CastTurn { message: string; reply: string; made?: string[]; error?: string | null; done?: boolean }

const QUICK: [string, string][] = [
  ["More different", "Make the characters more clearly different from each other: shapes, colours and silhouettes."],
  ["Bolder colours", "Give them bolder, more readable colours that still suit the style."],
  ["Fit the storyboard", "Check every character can play the shots they're in (their poses, moods and sizes in the storyboard) and fix their looks where they can't."],
];

/** Loranze Agent for the characters: the same panel as the Story page's, under the selected character. */
function CastChat({ id, name, ai }: { id: string; name?: string; ai: boolean }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<CastTurn[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const working = (!!last && !last.done) || ai;
  useEffect(() => {
    setTurns([]);
    return onEvent((ev) => {
      if (ev.type !== "cast-ai" || ev.project !== id) return;
      setTurns((ts) => {
        if (ev.phase === "start") return ts.at(-1)?.message === ev.message && !ts.at(-1)!.done ? ts : [...ts, { message: ev.message, reply: "" }];
        const t = ts.at(-1);
        if (!t) return ts;
        const up = (patch: Partial<CastTurn>) => [...ts.slice(0, -1), { ...t, ...patch }];
        if (ev.phase === "text") return up({ reply: ev.text });
        if (ev.phase === "done") return up({ reply: ev.text || t.reply, made: ev.made, error: ev.problem, done: true });
        if (ev.phase === "error") return up({ error: ev.stopped ? "Stopped." : ev.limit ? `Your Claude plan's limit is reached for now. ${ev.message}` : ev.message, done: true });
        return ts;
      });
    });
  }, [id]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" }); }, [turns]);
  const send = async (message: string) => {
    message = message.trim();
    if (!message || working) return;
    setText("");
    setTurns((ts) => [...ts, { message, reply: "" }]);
    try { await api.castAi(id, message); }
    catch (x) { setTurns((ts) => [...ts.slice(0, -1), { ...ts.at(-1)!, error: (x as Error).message, done: true }]); }
  };
  return (
    <aside className="flex max-h-[46%] min-h-[220px] flex-none flex-col border-0 border-t border-solid border-line bg-panel-soft/60">
      <header className="flex items-center gap-2.5 px-4 pt-3 pb-2">
        <LogoMark size={26} spin={working} />
        <div className="min-w-0 flex-1">
          <p className="m-0 text-[13.5px] font-semibold text-ink">Loranze Agent</p>
          <p className="m-0 flex items-center gap-1.5 text-[11px] text-muted"><span className={`size-1.5 rounded-full ${working ? "bg-accent" : "bg-fresh"}`} />{working ? "Designing…" : "Characters · your Claude Code"}</p>
        </div>
        {working && <button type="button" className="linkish text-[12px]" onClick={() => api.castAiStop(id)}>Stop</button>}
      </header>
      <div ref={box} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {!turns.length && <Bubble>Ask in your words: “make {name ?? "them"} older, with a grey moustache”, “give them very different colours”. I design from the story and the storyboard, and Loranze builds each one in Blender.</Bubble>}
        {turns.map((t, i) => (
          <motion.div key={i} className="flex flex-col gap-2" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0, transition: SPRING.soft }}>
            <Bubble you>{t.message}</Bubble>
            {!t.done && !t.reply && <span className="flex items-center gap-2 self-start pl-1 text-[12px] text-muted"><LoranzeLoading size={14} />Designing…</span>}
            {t.reply && <Bubble><Said text={t.reply} /></Bubble>}
            {!!t.made?.length && <p className="m-0 self-start pl-1 text-[11.5px] text-fresh">✓ Building {t.made.length === 1 ? "it" : `all ${t.made.length}`} in Blender</p>}
            {t.error && <p className="danger small m-0" role="alert">{t.error}</p>}
          </motion.div>
        ))}
      </div>
      <form className="flex flex-col gap-2 px-4 pt-1 pb-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <div className="flex flex-wrap gap-1.5">
          {QUICK.map(([l, ask]) => (
            <button key={l} type="button" disabled={working} onClick={() => send(ask)} title={ask}
              className="cursor-pointer rounded-full border border-solid border-line bg-panel px-2.5 py-1 font-sans text-[11.5px] text-ink-soft hover:border-accent hover:text-ink disabled:cursor-default disabled:opacity-50">{l}</button>
          ))}
        </div>
        <div className="flex items-end gap-2">
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} disabled={working} placeholder={name ? `Change ${name}, or anyone…` : "Describe the characters…"}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
            className="box-border min-w-0 flex-1 resize-none rounded-xl border border-solid border-line bg-panel px-3 py-2 font-sans text-[13px] text-ink focus:outline-2 focus:outline-accent/45" />
          <button className="btn" disabled={working || !text.trim()}>Send</button>
        </div>
      </form>
    </aside>
  );
}
