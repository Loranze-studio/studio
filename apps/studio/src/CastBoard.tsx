// The Characters stage (docs/PIPELINE.md): the story's characters, each built in Blender from the style's
// character template. Left: the cast and the shared library. Right: the selected character's look (by hand) and
// Loranze AI (by asking). The middle is Blender itself, showing the selected character.
import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import type { CastMember, CastState, Look } from "@loranze/core/types";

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

// ---------- left: the cast, and the library ----------

export function CastList({ id }: { id: string }) {
  const { state, err } = useCast(id);
  if (!state) return <div className="part-body"><p className="muted small">{err ?? "Opening the cast…"}</p></div>;
  const missing = state.cast.filter((c) => !c.item);
  const pick = (c: CastMember) => api.selectCharacter(id, c.id).catch(() => {});
  const make = () => api.castAi(id, missing.length === state.cast.length
    ? "Design every character in the story."
    : `Design the characters who aren't made yet: ${missing.map((c) => c.name).join(", ")}.`, "Make the characters").catch(() => {});
  return (
    <div className="part-body">
      <h3>The cast <span className="muted">{state.cast.length}</span></h3>
      {!state.cast.length && <p className="muted small">The story has no on-screen characters yet. Add them in the Story stage.</p>}
      {!!missing.length && (
        <button className="btn wide" disabled={state.ai} onClick={make}
          title="Loranze AI designs a look for each from the story, and Loranze builds them in Blender">
          {state.ai ? "Loranze AI is designing…" : missing.length === state.cast.length ? "✦ Make them with Loranze AI" : `✦ Make the other ${missing.length} with Loranze AI`}</button>
      )}
      <ul className="cast-list">
        {state.cast.map((c) => (
          <li key={c.id} className={c.id === state.selected ? "on" : ""}>
            <button onClick={() => pick(c)}>
              {thumb(id, c) ? <img src={thumb(id, c)} alt="" /> : <span className="cast-blank">{c.name[0]}</span>}
              <span className="cast-text">
                <strong>{c.name}</strong>
                <span className="muted small">{status(c) ?? `In ${c.shots.length} shot${c.shots.length === 1 ? "" : "s"}`}</span>
                {!!c.others.length && <span className="muted small">Also in: {c.others.map((o) => o.title).join(", ")}</span>}
                {c.use?.from === "project" && <span className="muted small">Just this video's copy</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <Library id={id} state={state} />
    </div>
  );
}

function Library({ id, state }: { id: string; state: CastState }) {
  const [as, setAs] = useState<Record<string, string>>({});
  if (!state.library.length) return <p className="muted small">Characters you make go into your library (~/Loranze/library), so later videos can use them too.</p>;
  return (
    <>
      <h3>Your library <span className="muted">{state.library.length}</span></h3>
      <ul className="cast-list library">
        {state.library.map((i) => (
          <li key={i.id}>
            <div className="lib-row">
              {i.thumb ? <img src={`/library/characters/${i.id}/thumb.png?v=${i.version}`} alt="" /> : <span className="cast-blank">{(i.name ?? i.id)[0]}</span>}
              <span className="cast-text">
                <strong>{i.name ?? i.id}</strong>
                {!!i.usedBy.length && <span className="muted small">In: {i.usedBy.map((u) => u.title).join(", ")}</span>}
                <span className="lib-use">
                  <select value={as[i.id] ?? ""} onChange={(e) => setAs({ ...as, [i.id]: e.target.value })}>
                    <option value="">Use as…</option>
                    {state.cast.map((c) => <option key={c.id} value={c.id}>{c.name}{c.item ? " (replaces)" : ""}</option>)}
                  </select>
                  <button className="btn ghost small-btn" disabled={!as[i.id]} onClick={() => api.useCharacter(id, as[i.id], i.id).catch(() => {})}>Use</button>
                </span>
              </span>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---------- right: the selected character's look, and Loranze AI ----------

export function CastPanel({ id }: { id: string }) {
  const { state, errors, err, setErr } = useCast(id);
  if (!state) return <div className="part-body"><p className="muted small">{err ?? "Opening the cast…"}</p></div>;
  const c = state.cast.find((x) => x.id === state.selected);
  return (
    <>
      <div className="part-body">
        {!c && <p className="muted">The story has no characters yet.</p>}
        {c && (
          <>
            <header className="cast-head">
              <h2>{c.name}</h2>
              {c.about && <p className="muted small">{c.about}</p>}
            </header>
            {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
            {errors[c.id] && <p className="danger small">{errors[c.id]}</p>}
            {c.pending && (
              <div className="ask">
                <p><strong>{c.name}</strong> is also in {c.others.map((o) => `“${o.title}”`).join(", ")}. Change it there too?</p>
                <div className="row-end">
                  <button className="btn ghost" onClick={() => api.answerLook(id, c.id, "cancel")}>Cancel</button>
                  <button className="btn ghost" onClick={() => api.answerLook(id, c.id, "here")} title="A copy just for this video; the others keep the old look">Just this video</button>
                  <button className="btn" onClick={() => api.answerLook(id, c.id, "everywhere")}>Change everywhere</button>
                </div>
              </div>
            )}
            {c.newer && !c.pending && (
              <div className="ask">
                <p>{c.name} was changed in another video. This video uses the new look now.</p>
                <div className="row-end"><button className="btn ghost" onClick={() => api.acceptCharacter(id, c.id)}>OK</button></div>
              </div>
            )}
            {!c.item && (
              <div className="ask">
                <p>{c.name} isn't designed yet. Loranze AI can design {c.name} from the story{c.about ? ` (“${c.about}”)` : ""}, or set the look below by hand.</p>
                <div className="row-end"><button className="btn" disabled={state.ai || c.building}
                  onClick={() => api.castAi(id, `Design ${c.name}. Make them clearly different from the other characters.`, `Design ${c.name}`).catch((e) => setErr(e.message))}>
                  {state.ai ? "Loranze AI is designing…" : `✦ Design ${c.name} with Loranze AI`}</button></div>
              </div>
            )}
            <LookEditor key={`${c.id}:${c.item?.version ?? 0}:${c.pending ? 1 : 0}`} c={c} vocab={state.vocab} busy={c.building}
              onBuild={(look) => api.setLook(id, c.id, look).catch((e) => setErr(e.message))} />
          </>
        )}
      </div>
      <CastChat id={id} name={c?.name} />
    </>
  );
}

const DEFAULT: Look = { build: "regular", height: 1, hair: { style: "bowl", colour: "#3b2416" }, shirt: { colour: "#f2551e", sleeves: "short", details: [] },
  lower: { kind: "shorts", colour: "#2b3a55" }, extras: [], extra_colour: "#c0392b", face: { eyes: "dots", brows: "flat", mouth: "smirk" }, pose: "hips" };
const NAMES: Record<string, string> = { halflid: "half-lidded", o: "“O”", hips: "hands on hips", up: "arms up" };
const label = (s: string) => NAMES[s] ?? s;

/** A field of a look by its dotted path ("hair.colour"): the editor's controls are made from paths. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tree = Record<string, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const at = (look: Look, path: string): any => path.split(".").reduce<Tree | undefined>((o, k) => o?.[k], look as unknown as Tree);

function LookEditor({ c, vocab, busy, onBuild }: { c: CastMember; vocab: CastState["vocab"]; busy: boolean; onBuild: (look: Look) => void }) {
  const start: Look = c.pending ?? c.item?.look ?? c.starter ?? DEFAULT;
  const [look, setLook] = useState<Look>(structuredClone(start));
  const changed = JSON.stringify(look) !== JSON.stringify(start) || !c.item?.built;
  const set = (path: string, v: unknown) => setLook((l) => {
    const n = structuredClone(l) as unknown as Tree;
    const keys = path.split(".");
    let o = n;
    for (const k of keys.slice(0, -1)) o = o[k] ??= {};
    o[keys.at(-1)!] = v;
    return n as unknown as Look;
  });
  const toggle = (path: string, v: string) => {
    const list: string[] = at(look, path) ?? [];
    set(path, list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  };
  const expression = Object.entries(vocab.expressions).find(([, [e, b, m]]) => e === look.face.eyes && b === look.face.brows && m === look.face.mouth)?.[0] ?? "";
  const Sel = ({ path, list }: { path: string; list: string[] }) => (
    <select value={at(look, path) ?? ""} onChange={(e) => set(path, e.target.value)}>
      {list.map((x) => <option key={x} value={x}>{label(x)}</option>)}
    </select>
  );
  const Colour = ({ path, title }: { path: string; title: string }) => <input type="color" title={title} value={at(look, path) ?? "#000000"} onChange={(e) => set(path, e.target.value)} />;
  const Checks = ({ path, list }: { path: string; list: string[] }) => (
    <span className="checks">{list.map((x) => {
      const on = ((at(look, path) ?? []) as unknown as string[]).includes(x);
      return <button type="button" key={x} className={`chip ${on ? "on" : ""}`} onClick={() => toggle(path, x)}>{x}</button>;
    })}</span>
  );

  return (
    <div className="look">
      <div className="look-grid">
        <span>Body</span><span className="look-row">{Sel({ path: "build", list: vocab.look.build })}
          <input type="range" min={vocab.look.height[0]} max={vocab.look.height[1]} step="0.05" value={look.height} onChange={(e) => set("height", Number(e.target.value))} title={`Height ×${look.height}`} /></span>
        <span>Hair</span><span className="look-row">{Sel({ path: "hair.style", list: vocab.look.hair })}{Colour({ path: "hair.colour", title: "Hair colour" })}</span>
        <span>Shirt</span><span className="look-row">{Colour({ path: "shirt.colour", title: "Shirt colour" })}{Sel({ path: "shirt.sleeves", list: vocab.look.sleeves })}
          <label className="small"><input type="checkbox" checked={!!look.shirt.collar} onChange={(e) => set("shirt.collar", e.target.checked ? "#ffffff" : undefined)} /> collar</label>
          {look.shirt.collar && Colour({ path: "shirt.collar", title: "Collar colour" })}</span>
        <span />{Checks({ path: "shirt.details", list: vocab.look.details })}
        <span>Below</span><span className="look-row">{Sel({ path: "lower.kind", list: vocab.look.lower })}{Colour({ path: "lower.colour", title: "Colour" })}</span>
        <span>Extras</span><span className="look-row">{Checks({ path: "extras", list: vocab.look.extras })}{(look.extras.includes("cap") || look.shirt.details.includes("tie")) && Colour({ path: "extra_colour", title: "Cap and tie colour" })}</span>
        <span>Face</span><span className="look-row">
          <select value={expression} onChange={(e) => { const [ey, br, mo] = vocab.expressions[e.target.value]; set("face", { eyes: ey, brows: br, mouth: mo }); }}>
            {!expression && <option value="">custom</option>}
            {Object.keys(vocab.expressions).map((x) => <option key={x} value={x}>{x}</option>)}
          </select></span>
        <span /><span className="look-row">{Sel({ path: "face.eyes", list: vocab.eyes })}{Sel({ path: "face.brows", list: vocab.brows })}{Sel({ path: "face.mouth", list: vocab.mouths })}</span>
        <span>Pose</span><span className="look-row">{Sel({ path: "pose", list: vocab.poses })}</span>
      </div>
      <div className="row-end">
        {changed && c.item && <button className="btn ghost" disabled={busy} onClick={() => setLook(structuredClone(start))}>Reset</button>}
        <button className="btn" disabled={busy || !changed || !!c.pending} onClick={() => onBuild(look)}
          title="Loranze builds the character in Blender with this look (a few seconds)">
          {busy ? "Building…" : c.item ? `Rebuild ${c.name}` : `Make ${c.name} with this look`}</button>
      </div>
    </div>
  );
}

interface CastTurn { message: string; reply: string; made?: string[]; error?: string | null; done?: boolean }

function CastChat({ id, name }: { id: string; name?: string }) {
  const [text, setText] = useState("");
  const [turns, setTurns] = useState<CastTurn[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const working = !!last && !last.done;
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
        if (ev.phase === "error") return up({ error: ev.limit ? `Your Claude plan's limit is reached for now. ${ev.message}` : ev.message, done: true });
        return ts;
      });
    });
  }, [id]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [turns]);
  const ask = async (e?: { preventDefault(): void }) => {
    e?.preventDefault();
    const message = text.trim();
    if (!message || working) return;
    setText("");
    setTurns((ts) => [...ts, { message, reply: "" }]);
    try { await api.castAi(id, message); }
    catch (x) { setTurns((ts) => [...ts.slice(0, -1), { ...ts.at(-1)!, error: (x as Error).message, done: true }]); }
  };
  return (
    <div className="ai-panel">
      <h3>Loranze AI · Characters</h3>
      <div className="ai-log" ref={box}>
        {turns.map((t, i) => (
          <div className="ai-turn" key={i}>
            <p className="ai-ask">{t.message}</p>
            {t.reply && <p className="ai-reply">{t.reply}</p>}
            {!!t.made?.length && <p className="muted small">Building {t.made.length === 1 ? "it" : `all ${t.made.length}`} in Blender…</p>}
            {t.error && <p className="danger small">{t.error}</p>}
          </div>
        ))}
        {working && <p className="busy small">Designing… <button type="button" className="linkish" onClick={() => api.castAiStop(id)}>Stop</button></p>}
        {!turns.length && <p className="muted small">Ask for a change in your words: “make {name ?? "him"} older, with a grey moustache”, “give them very different colours”.</p>}
      </div>
      <form onSubmit={ask} className="ai-form">
        <textarea rows={2} placeholder={name ? `Change ${name}, or anyone…` : "Describe the characters…"} value={text} disabled={working}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) ask(e); e.stopPropagation(); }} />
        <div className="row-end"><button className="btn" disabled={working || !text.trim()}>{working ? "Designing…" : "Send"}</button></div>
      </form>
    </div>
  );
}
