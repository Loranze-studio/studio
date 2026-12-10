// The Studio stage (docs/PIPELINE.md): the whole video. "Render all" renders every shot in the story's order in a
// Blender with no window (picture and voice), then joins them into one MP4 that plays here. Each scene can also be
// rendered on its own, to see how it looks before the whole video. Pick the engine and how good; shots that haven't
// changed since their last render at the same settings are reused (by the scenes and the whole video alike).
import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { onEvent } from "./events.ts";
import type { RenderEngine, RenderQuality, RenderState, SceneRender } from "./types.ts";

const ENGINE: Record<RenderEngine, { name: string; note: string }> = {
  eevee: { name: "EEVEE", note: "The real look, quickly. Best for checking the video." },
  cycles: { name: "Cycles", note: "Ray-traced light: the best look, and much slower." },
  workbench: { name: "Workbench", note: "Flat colours, no lighting, almost real time: checks timing and framing only." },
};
const QUALITY: Record<RenderQuality, { name: string; note: string }> = {
  draft: { name: "Draft", note: "half size, few samples" },
  normal: { name: "Normal", note: "full size" },
  best: { name: "Best", note: "full size, most samples" },
};
const mins = (s: number | null | undefined) => (s == null ? "" : s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim());

const entries = <K extends string, V>(o: Record<K, V>) => Object.entries(o) as [K, V][];

export function StudioBoard({ id, title, frame }: { id: string; title: string; frame?: string }) {
  const [r, setR] = useState<RenderState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [engine, setEngine] = useState<RenderEngine>("eevee");
  const [quality, setQuality] = useState<RenderQuality>("draft");
  const [fresh, setFresh] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => {
    setR(null);
    api.render(id).then((x) => { setR(x); if (x.engine) setEngine(x.engine); if (x.quality) setQuality(x.quality); }).catch((e) => setErr(e.message));
    return onEvent((ev) => {
      if (ev.type !== "render" || ev.project !== id) return;
      setR(ev.render);
      if (ev.render.error) setErr(ev.render.error);
    });
  }, [id]);
  useEffect(() => { if (!r?.running) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [r?.running]);

  if (!r) return <div className="board"><p className="muted">{err ?? "Opening the Studio…"}</p></div>;
  const go = (scene?: string) => { setErr(null); api.renderAll(id, { engine, quality, fresh, scene }).then(setR).catch((e) => setErr(e.message)); };
  const done = r.shots.filter((s) => s.status === "done" || s.status === "reused").length;
  const now = r.shots.find((s) => s.status === "rendering");
  const pct = r.shots.length ? Math.round(((done + (now?.frames ? now.frame / now.frames : 0)) / r.shots.length) * 100) : 0;
  const elapsed = r.running && r.startedAt ? Math.round((Date.now() - r.startedAt) / 1000) : null;

  return (
    <div className="board studio-board">
      <header className="board-head">
        <div><p className="muted small wizard-kicker">Studio · the whole video</p><h1>{title}</h1></div>
        <span className="grow" />
        {r.final && !r.running && <a className="btn ghost" href={r.final.url} download="video.mp4">Download MP4</a>}
      </header>

      <section className="render-box">
        <div className="render-row">
          <span className="render-label">Engine</span>
          {entries(ENGINE).map(([k, v]) => (
            <button key={k} className={`chip ${engine === k ? "on" : ""}`} disabled={r.running} onClick={() => setEngine(k)}>{v.name}</button>
          ))}
          <span className="muted small">{ENGINE[engine].note}</span>
        </div>
        <div className="render-row">
          <span className="render-label">Quality</span>
          {entries(QUALITY).map(([k, v]) => (
            <button key={k} className={`chip ${quality === k ? "on" : ""}`} disabled={r.running} onClick={() => setQuality(k)} title={v.note}>{v.name}</button>
          ))}
          <span className="muted small">{QUALITY[quality].note}</span>
        </div>
        <div className="render-row">
          {r.running
            ? <button className="btn ghost" onClick={() => api.stopRender(id).catch((e) => setErr(e.message))}>Stop</button>
            : <button className="btn" onClick={() => go()}>▶ Render all</button>}
          <label className="muted small render-fresh"><input type="checkbox" checked={fresh} disabled={r.running} onChange={(e) => setFresh(e.target.checked)} /> Render every shot again (don't reuse unchanged ones)</label>
        </div>
        {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
      </section>

      {r.running && (
        <section className="render-box">
          <p><strong>{r.scene ? `${sceneName(r.scenes, r.scene, r.sceneTitle)} · ` : ""}{r.current === "joining" ? `Joining the shots into one ${r.scene ? "scene" : "video"}…` : now ? `Rendering ${now.id}${now.frames ? ` · frame ${now.frame} of ${now.frames}` : " · starting Blender"}` : "Starting…"}</strong></p>
          <div className="progress"><i style={{ width: `${pct}%` }} /></div>
          <p className="muted small">{done} of {r.shots.length} shots · {mins(elapsed)} so far{r.eta != null && r.current !== "joining" ? ` · about ${mins(r.eta)} left` : ""}</p>
          <ol className="render-shots">
            {r.shots.map((s) => (
              <li key={s.id} className={s.status}>
                <strong>{s.id}</strong> <span className="small clamp">{s.what}</span>
                <span className="small muted">{s.status === "rendering" ? (s.frames ? `${Math.round((s.frame / s.frames) * 100)}%` : "…") : s.status === "reused" ? "unchanged ✓" : s.status === "done" ? "✓" : ""}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <Scenes r={r} onRender={go} wide={(frame ?? "9:16") !== "9:16"} />

      {r.final ? (
        <section className="render-video">
          <video key={r.final.url} src={r.final.url} controls playsInline preload="auto" />
          <p className="muted small">
            {r.final.engine ? ENGINE[r.final.engine]?.name ?? r.final.engine : ""} · {r.final.quality ? QUALITY[r.final.quality]?.name ?? r.final.quality : ""}
            {r.final.at ? ` · rendered ${new Date(r.final.at).toLocaleString()}` : ""}{r.final.seconds != null ? ` in ${mins(r.final.seconds)}` : ""}
            {r.final.skipped?.length ? ` · not in it yet (not made): ${r.final.skipped.join(", ")}` : ""}
          </p>
        </section>
      ) : !r.running && <p className="muted">No video yet. Press <strong>Render all</strong>: every shot, in order, with the voice. EEVEE · Draft is the quick one.</p>}
    </div>
  );
}

const sceneName = (scenes: SceneRender[], sc: string, title?: string | null) => {
  const i = scenes.findIndex((x) => x.id === sc);
  return `Scene ${i + 1}${title ? `: ${title}` : ""}`;
};

/** Every scene of the story with its own video: render one to see how it looks, without waiting for the whole video. */
function Scenes({ r, onRender, wide }: { r: RenderState; onRender: (scene: string) => void; wide: boolean }) {
  if (!r.scenes.length) return null;
  return (
    <section className="render-scenes-box">
      <h2 className="render-h">Scenes</h2>
      <p className="muted small">Render one scene to see how it looks. What it renders is kept, so the whole video reuses it.</p>
      <div className={`render-scenes ${wide ? "wide" : ""}`}>
        {r.scenes.map((sc, i) => {
          const here = r.running && r.scene === sc.id;
          const done = r.shots.filter((s) => s.status === "done" || s.status === "reused").length;
          const now = r.shots.find((s) => s.status === "rendering");
          const pct = here && r.shots.length ? Math.round(((done + (now?.frames ? now.frame / now.frames : 0)) / r.shots.length) * 100) : 0;
          const v = sc.video;
          return (
            <article key={sc.id} className={`render-scene ${here ? "on" : ""}`}>
              <header>
                <span className="muted small">Scene {i + 1}</span>
                <strong>{sc.title ?? sc.id}</strong>
                <span className="muted small">{sc.shots} shot{sc.shots === 1 ? "" : "s"}{sc.made < sc.shots ? ` · ${sc.made} made` : ""}</span>
              </header>
              {v && !here
                ? <video key={v.url} src={`${v.url}#t=0.1`} controls playsInline preload="metadata" />
                : <div className="render-scene-empty muted small">
                    {here ? <>{r.current === "joining" ? "Joining…" : now ? `Rendering ${now.id}` : "Starting…"}<div className="progress"><i style={{ width: `${pct}%` }} /></div></>
                      : sc.made ? "Not rendered yet" : "No shots made yet (Animate)"}
                  </div>}
              {v && !here && (
                <p className="muted small">{v.engine ? ENGINE[v.engine]?.name ?? v.engine : ""} · {v.quality ? QUALITY[v.quality]?.name ?? v.quality : ""}
                  {v.changed ? <span className="render-changed"> · changed since</span> : ""}
                  {v.skipped?.length ? ` · not made yet: ${v.skipped.join(", ")}` : ""}</p>
              )}
              <button className="btn ghost small" disabled={r.running || !sc.made} onClick={() => onRender(sc.id)}>
                {v ? "▶ Render again" : "▶ Render scene"}
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
