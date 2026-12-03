// The Studio stage (docs/PIPELINE.md): the whole video. "Render all" renders every shot in the story's order in a
// Blender with no window (picture and voice), then joins them into one MP4 that plays here. Pick the engine and how
// good; shots that haven't changed since their last render at the same settings are reused.
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { onEvent } from "./events.js";

const ENGINE = {
  eevee: { name: "EEVEE", note: "The real look, quickly. Best for checking the video." },
  cycles: { name: "Cycles", note: "Ray-traced light: the best look, and much slower." },
  workbench: { name: "Workbench", note: "Flat colours, no lighting, almost real time: checks timing and framing only." },
};
const QUALITY = {
  draft: { name: "Draft", note: "half size, few samples" },
  normal: { name: "Normal", note: "full size" },
  best: { name: "Best", note: "full size, most samples" },
};
const mins = (s) => (s == null ? "" : s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim());

export function StudioBoard({ id, title }) {
  const [r, setR] = useState(null);
  const [err, setErr] = useState(null);
  const [engine, setEngine] = useState("eevee");
  const [quality, setQuality] = useState("draft");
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
  const go = () => { setErr(null); api.renderAll(id, { engine, quality, fresh }).then(setR).catch((e) => setErr(e.message)); };
  const done = r.shots.filter((s) => s.status === "done" || s.status === "reused").length;
  const now = r.shots.find((s) => s.status === "rendering");
  const pct = r.shots.length ? Math.round(((done + (now?.frames ? now.frame / now.frames : 0)) / r.shots.length) * 100) : 0;
  const elapsed = r.running ? Math.round((Date.now() - r.startedAt) / 1000) : null;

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
          {Object.entries(ENGINE).map(([k, v]) => (
            <button key={k} className={`chip ${engine === k ? "on" : ""}`} disabled={r.running} onClick={() => setEngine(k)}>{v.name}</button>
          ))}
          <span className="muted small">{ENGINE[engine].note}</span>
        </div>
        <div className="render-row">
          <span className="render-label">Quality</span>
          {Object.entries(QUALITY).map(([k, v]) => (
            <button key={k} className={`chip ${quality === k ? "on" : ""}`} disabled={r.running} onClick={() => setQuality(k)} title={v.note}>{v.name}</button>
          ))}
          <span className="muted small">{QUALITY[quality].note}</span>
        </div>
        <div className="render-row">
          {r.running
            ? <button className="btn ghost" onClick={() => api.stopRender(id).catch((e) => setErr(e.message))}>Stop</button>
            : <button className="btn" onClick={go}>▶ Render all</button>}
          <label className="muted small render-fresh"><input type="checkbox" checked={fresh} disabled={r.running} onChange={(e) => setFresh(e.target.checked)} /> Render every shot again (don't reuse unchanged ones)</label>
        </div>
        {err && <p className="danger small" onClick={() => setErr(null)}>{err}</p>}
      </section>

      {r.running && (
        <section className="render-box">
          <p><strong>{r.current === "joining" ? "Joining the shots into one video…" : now ? `Rendering ${now.id}${now.frames ? ` · frame ${now.frame} of ${now.frames}` : " · starting Blender"}` : "Starting…"}</strong></p>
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

      {r.final ? (
        <section className="render-video">
          <video key={r.final.url} src={r.final.url} controls playsInline preload="auto" />
          <p className="muted small">
            {ENGINE[r.final.engine]?.name ?? r.final.engine} · {QUALITY[r.final.quality]?.name ?? r.final.quality}
            {r.final.at ? ` · rendered ${new Date(r.final.at).toLocaleString()}` : ""}{r.final.seconds != null ? ` in ${mins(r.final.seconds)}` : ""}
            {r.final.skipped?.length ? ` · not in it yet (not made): ${r.final.skipped.join(", ")}` : ""}
          </p>
        </section>
      ) : !r.running && <p className="muted">No video yet. Press <strong>Render all</strong>: every shot, in order, with the voice. EEVEE · Draft is the quick one.</p>}
    </div>
  );
}
