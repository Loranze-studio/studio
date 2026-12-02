// The local Loranze service (packages/core/src/server.mjs). The token rides along as a cookie or the app's header.
async function call(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
const shot = (p, s) => `/api/projects/${p}/shots/${s}`;
export const api = {
  projects: () => call("GET", "/api/projects"),
  view: () => call("GET", "/api/view"),
  openView: (project, shot) => call("POST", "/api/view", { project, shot }),
  createProject: (title, style) => call("POST", "/api/projects", { title, style }),
  project: (p) => call("GET", `/api/projects/${p}`),
  importShot: (p, from, id) => call("POST", `/api/projects/${p}/shots`, { from, id }),
  status: (p, s) => call("GET", shot(p, s)),
  manifest: (p, s) => call("GET", `${shot(p, s)}/manifest`),
  preview: (p, s, frame, quick = false) => call("POST", `${shot(p, s)}/preview`, { frame, quick }),
  set: (p, s, id, props) => call("POST", `${shot(p, s)}/set`, { id, props }),
  undo: (p, s) => call("POST", `${shot(p, s)}/undo`),
  window: (p, s, opts) => call("POST", `${shot(p, s)}/window`, opts),
  blenderWindow: (geometry) => call("POST", "/api/blender-window", geometry),
  select: (p, s, ids, active, focus = false) => call("POST", `${shot(p, s)}/select`, { ids, active, focus }),
  play: (p, s, on) => call("POST", `${shot(p, s)}/play`, { on }),
  edit: (p, s, op, params) => call("POST", `${shot(p, s)}/edit`, { op, params }),
  frame: (p, s, frame) => call("POST", `${shot(p, s)}/frame`, { frame }),
  ai: (p, s, message, scope) => call("POST", `${shot(p, s)}/ai`, { message, scope }),
  aiStop: (p, s) => call("POST", `${shot(p, s)}/ai/stop`),
  cameraToView: (p, s) => call("POST", `${shot(p, s)}/camera-to-view`),
};
export const previewUrl = (p, s, file, v) => `/files/${p}/${s}/previews/${file}?v=${v}`;
