// The World stage (docs/PIPELINE.md): the story's places, each a set Loranze AI builds in Blender's window (watched
// live), then changed like a shot: click anything, change it by hand or by asking, undo. Sets go into the library.
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import type { SetPlace, SetsState } from "@loranze/core/types";

export const SET_PREFIX = "set--";
export const isSet = (shot: string | null | undefined) => String(shot ?? "").startsWith(SET_PREFIX);

export function useSets(id: string) {
  const [state, setState] = useState<SetsState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setState(null);
    api.sets(id).then(setState).catch((e) => setErr(e.message));
    return onEvent((ev) => { if (ev.type === "sets" && ev.project === id) setState(ev.sets); });
  }, [id]);
  return { state, err, setErr };
}

const thumbOf = (id: string, x: SetPlace) => (x.item?.thumb ? `/set-thumbs/${id}/${x.id}.png?v=${x.item.version}` : undefined);

/** Left: the places. */
export function SetsList({ id }: { id: string; openShot?: string | null }) {
  const { state, err, setErr } = useSets(id);
  if (!state) return <p className="muted small">{err ?? "Opening the places…"}</p>;
  const pick = (x: SetPlace) => api.selectSet(id, x.id).catch((e) => setErr(e.message));   // gets it ready and opens it
  return (
    <>
      <h3>The places <span className="muted">{state.sets.length}</span></h3>
      {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
      {!state.sets.length && <p className="muted small">The story has no places yet. Give its scenes a set in the Story stage.</p>}
      <ul className="cast-list sets">
        {state.sets.map((x) => (
          <li key={x.id} className={state.selected === x.id ? "on" : ""}>
            <button onClick={() => pick(x)}>
              {thumbOf(id, x) ? <img src={thumbOf(id, x)} alt="" /> : <span className="cast-blank">{x.name[0]}</span>}
              <span className="cast-text">
                <strong>{x.name}</strong>
                <span className="muted small">{x.starting ? "Getting it ready…" : x.item?.thumb ? `${x.scenes.length} scene${x.scenes.length === 1 ? "" : "s"} · ${x.shots.length} shots` : x.use ? "Started, not built yet" : "Not built yet"}</span>
                {!!x.others.length && <span className="muted small">Also in: {x.others.map((o) => o.title).join(", ")}</span>}
                {x.use?.from === "project" && <span className="muted small">Just this video's copy</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!!state.library.length && <SetLibrary id={id} state={state} />}
    </>
  );
}

function SetLibrary({ id, state }: { id: string; state: SetsState }) {
  const [as, setAs] = useState<Record<string, string>>({});
  return (
    <>
      <h3>Sets in your library <span className="muted">{state.library.length}</span></h3>
      <ul className="cast-list library">
        {state.library.map((i) => (
          <li key={i.id}><div className="lib-row">
            {i.thumb ? <img src={`/library/sets/${i.id}/thumb.png?v=${i.version}`} alt="" /> : <span className="cast-blank">{(i.name ?? i.id)[0]}</span>}
            <span className="cast-text"><strong>{i.name ?? i.id}</strong>
              {!!i.usedBy.length && <span className="muted small">In: {i.usedBy.map((u) => u.title).join(", ")}</span>}
              <span className="lib-use">
                <select value={as[i.id] ?? ""} onChange={(e) => setAs({ ...as, [i.id]: e.target.value })}>
                  <option value="">Use as…</option>
                  {state.sets.map((x) => <option key={x.id} value={x.id}>{x.name}{x.use ? " (replaces)" : ""}</option>)}
                </select>
                <button className="btn ghost small-btn" disabled={!as[i.id]} onClick={() => api.useSet(id, as[i.id], i.id).catch(() => {})}>Use</button>
              </span></span>
          </div></li>
        ))}
      </ul>
    </>
  );
}

/** Right, above the editor: which place this is, building it with Loranze AI, and sharing. */
export function SetHead({ id }: { id: string; shot?: string | null }) {
  const { state, setErr, err } = useSets(id);
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const as = state?.selected;   // the place picked (Blender's window opens it as soon as it's ready)
  const x = state?.sets.find((s) => s.id === as);
  if (!x) return null;
  const build = async () => {
    setBusy(true);
    try { await api.buildSet(id, x.id, ask.trim()); setAsk(""); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const built = !!x.item?.thumb;
  return (
    <div className="set-head">
      <h2>{x.name}</h2>
      {x.about && <p className="muted small">{x.about}</p>}
      {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
      {!!x.others.length && (
        <div className="ask">
          <p>This set is also in {x.others.map((o) => `“${o.title}”`).join(", ")}. What you change here changes it there too.</p>
          <div className="row-end"><button className="btn ghost" onClick={() => api.keepSet(id, x.id).catch((e) => setErr(e.message))}>Keep a copy just for this video</button></div>
        </div>
      )}
      {!built && (
        <div className="ask">
          <p>Loranze AI builds {x.name} here in Blender, live: the ground, buildings and props (Poly Haven models and textures), the light and the sky, for the {x.shots.length} shots that happen here. It takes a few minutes.</p>
          <textarea rows={2} placeholder="Anything to add? (optional) e.g. “snow on the ground, a full moon”" value={ask} onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          <div className="row-end"><button className="btn" disabled={busy || x.starting} onClick={build}>{busy || x.starting ? "Getting it ready…" : `✦ Build ${x.name} with Loranze AI`}</button></div>
        </div>
      )}
      {built && <p className="muted small">Click anything in the set to change it, by hand below or by asking Loranze AI.</p>}
    </div>
  );
}
