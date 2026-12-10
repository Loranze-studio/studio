// Loranze's core, in Blender (blender/loranze_core/server.py). The token rides along as a cookie or the app's header.
// Every call answers with the type the core sends (./types.ts).
import type { ActivityPage, IdeasAsk, IdeasRun, AnimateState, CastState, Connections, DashboardProject, LogName, LogTail, Look, Manifest, ManifestObject, Project, ProjectSummary, RenderEngine, RenderQuality, Production, RenderState, SetsState, ShotStatus, Stage, StageState, Story, StoryChange, StoryChatTurn, StoryShot, StyleCard, ThemeMode, VideoOptions, View, MusicState, Voice, VoiceState, TypeReport, VideoType } from "./types.ts";

async function call<T>(method: "GET" | "POST", url: string, body?: object): Promise<T> {
  const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data as T;
}
const shot = (p: string, s: string) => `/api/projects/${p}/shots/${s}`;

type Started = { started: true };
type Stopped = { stopped: boolean };
/** A look change: built straight away, or a question first (other videos use this character). */
export type LookAnswer = { ask: string[] } | { started: true; id: string; version: number } | { cancelled: true };
export type Scope = "everywhere" | "here";

export const api = {
  projects: () => call<ProjectSummary[]>("GET", "/api/projects"),
  view: () => call<View>("GET", "/api/view"),
  dashboard: () => call<DashboardProject[]>("GET", "/api/dashboard"),
  overview: (open: boolean) => call<View>("POST", "/api/overview", { open }),
  theme: () => call<{ mode: ThemeMode }>("GET", "/api/theme"),
  setTheme: (mode: ThemeMode) => call<{ mode: ThemeMode }>("POST", "/api/theme", { mode }),
  production: (p: string) => call<Production>("GET", `/api/projects/${p}/production`),
  activity: (p: string, o: { before?: number; limit?: number; stage?: string; kind?: string; q?: string } = {}) =>
    call<ActivityPage>("GET", `/api/projects/${p}/activity?${new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]))}`),
  connections: () => call<Connections>("GET", "/api/connections"),
  log: (name: LogName, lines = 400) => call<LogTail>("GET", `/api/logs/${name}?lines=${lines}`),
  revealLog: (name: LogName) => call<{ shown: boolean }>("POST", `/api/logs/${name}/reveal`),
  openView: (project: string | null, shot?: string | null, overview?: boolean) => call<View>("POST", "/api/view", { project, shot, overview }),
  createProject: (title: string, style?: string, frame?: string, options?: VideoOptions, videoType?: string) => call<ProjectSummary>("POST", "/api/projects", { title, style, frame, options, videoType }),
  formats: () => call<VideoType[]>("GET", "/api/formats"),
  typeReport: (p: string) => call<TypeReport>("GET", `/api/projects/${p}/type`),
  styles: () => call<StyleCard[]>("GET", "/api/styles"),
  openUrl: (url: string) => call<{ opened: boolean }>("POST", "/api/open-url", { url }),
  ideas: () => call<{ run: IdeasRun | null; region: string }>("GET", "/api/ideas"),
  startIdeas: (ask: Partial<IdeasAsk>) => call<IdeasRun>("POST", "/api/ideas", { ask }),
  moreIdeas: (id: string, message: string) => call<IdeasRun>("POST", `/api/ideas/${id}/more`, { message }),
  addIdeas: (id: string, n = 5) => call<IdeasRun>("POST", `/api/ideas/${id}/more`, { add: n }),
  stopIdeas: (id: string) => call<{ ok: boolean }>("POST", `/api/ideas/${id}/stop`),
  project: (p: string) => call<Project & { stages: StageState[] }>("GET", `/api/projects/${p}`),
  importShot: (p: string, from: string, id?: string) => call<{ shot: string }>("POST", `/api/projects/${p}/shots`, { from, id }),
  status: (p: string, s: string) => call<ShotStatus>("GET", shot(p, s)),
  manifest: (p: string, s: string) => call<Manifest>("GET", `${shot(p, s)}/manifest`),
  preview: (p: string, s: string, frame?: number, quick = false) => call<{ version: number; frame?: number }>("POST", `${shot(p, s)}/preview`, { frame, quick }),
  set: (p: string, s: string, id: string, props: object) => call<{ entry: ManifestObject; undo: number }>("POST", `${shot(p, s)}/set`, { id, props }),
  undo: (p: string, s: string) => call<{ undo: number; nothing?: boolean }>("POST", `${shot(p, s)}/undo`),
  window: (p: string, s: string, opts: { simple?: boolean; camera?: boolean }) => call<{ simple?: boolean }>("POST", `${shot(p, s)}/window`, opts),
  blenderWindow: (geometry: { x: number; y: number; w: number; h: number }) => call<{ running: boolean }>("POST", "/api/blender-window", geometry),
  select: (p: string, s: string, ids: string[], active: string | null, focus = false) => call<unknown>("POST", `${shot(p, s)}/select`, { ids, active, focus }),
  play: (p: string, s: string, on?: boolean) => call<{ playing: boolean }>("POST", `${shot(p, s)}/play`, { on }),
  edit: (p: string, s: string, op: string, params?: object) => call<{ result: unknown; undo: number }>("POST", `${shot(p, s)}/edit`, { op, params }),
  frame: (p: string, s: string, frame: number) => call<{ frame: number }>("POST", `${shot(p, s)}/frame`, { frame }),
  ai: (p: string, s: string, message: string, scope: string | null) => call<{ turn: string }>("POST", `${shot(p, s)}/ai`, { message, scope }),
  aiStop: (p: string, s: string) => call<Stopped>("POST", `${shot(p, s)}/ai/stop`),
  cameraToView: (p: string, s: string) => call<{ undo: number; note?: string }>("POST", `${shot(p, s)}/camera-to-view`),
  stage: (p: string, stage: Stage) => call<{ stage: Stage; stages: StageState[] }>("POST", `/api/projects/${p}/stage`, { stage }),
  story: (p: string) => call<Story>("GET", `/api/projects/${p}/story`),
  storyChat: (p: string) => call<StoryChatTurn[]>("GET", `/api/projects/${p}/story/chat`),
  writeStory: (p: string, update: StoryChange) => call<Story>("POST", `/api/projects/${p}/story`, update),
  chooseTopic: (p: string, id: string) => call<Story>("POST", `/api/projects/${p}/story/topic`, { id }),
  draftStory: (p: string) => call<Started>("POST", `/api/projects/${p}/story/draft`),
  chooseHook: (p: string, hook: string, from?: string) => call<{ story: Story; restored: boolean; reworking: boolean }>("POST", `/api/projects/${p}/story/hook`, { hook, from }),
  hookVersions: (p: string) => call<{ hook: string; active: boolean; version: boolean; first: StoryShot | null; shots: number; seconds: number }[]>("GET", `/api/projects/${p}/story/hooks`),
  kickoffStory: (p: string) => call<{ started: boolean }>("POST", `/api/projects/${p}/story/kickoff`),
  say: (text: string, who: string, speakers: string[]) => call<{ said: boolean }>("POST", "/api/say", { text, who, speakers }),
  sayStop: () => call<{ stopped: boolean }>("POST", "/api/say/stop"),
  voices: () => call<{ configured: boolean; voices: Voice[] }>("GET", "/api/voices"),
  voice: (p: string) => call<VoiceState>("GET", `/api/projects/${p}/voice`),
  setVoice: (p: string, who: string, voice: string) => call<VoiceState>("POST", `/api/projects/${p}/voice/cast`, { who, voice }),
  recordVoice: (p: string) => call<Started & { total: number; characters: number }>("POST", `/api/projects/${p}/voice/record`),
  stopVoice: (p: string) => call<Stopped>("POST", `/api/projects/${p}/voice/stop`),
  music: (p: string) => call<MusicState>("GET", `/api/projects/${p}/music`),
  makeMusic: (p: string) => call<Started & { seconds: number }>("POST", `/api/projects/${p}/music`, {}),
  cast: (p: string) => call<CastState>("GET", `/api/projects/${p}/cast`),
  sets: (p: string) => call<SetsState>("GET", `/api/projects/${p}/sets`),
  render: (p: string) => call<RenderState>("GET", `/api/projects/${p}/render`),
  renderAll: (p: string, opts: { engine: RenderEngine; quality: RenderQuality; fresh: boolean; scene?: string }) => call<RenderState>("POST", `/api/projects/${p}/render`, opts),
  stopRender: (p: string) => call<RenderState | { stopping: true }>("POST", `/api/projects/${p}/render/stop`),
  animate: (p: string) => call<AnimateState>("GET", `/api/projects/${p}/animate`),
  makeShots: (p: string) => call<{ started: number }>("POST", `/api/projects/${p}/animate/make`),
  animateAll: (p: string) => call<{ started: number }>("POST", `/api/projects/${p}/animate/all`),
  stopAnimateAll: (p: string) => call<{ stopping: boolean }>("POST", `/api/projects/${p}/animate/all/stop`),
  makeShot: (p: string, s: string, again = false) => call<{ made: true; kept?: true }>("POST", `/api/projects/${p}/animate/${s}/make`, { again }),
  openAnimateShot: (p: string, s: string) => call<View>("POST", `/api/projects/${p}/animate/${s}/open`),
  animateShot: (p: string, s: string, ask?: string) => call<{ turn: string }>("POST", `/api/projects/${p}/animate/${s}/ai`, { ask }),
  selectSet: (p: string, x: string) => call<SetsState>("POST", `/api/projects/${p}/sets/${x}/select`),
  buildAllSets: (p: string) => call<{ queued: string[] }>("POST", `/api/projects/${p}/sets/build-all`, {}),
  buildSet: (p: string, x: string, ask?: string) => call<{ turn: string }>("POST", `/api/projects/${p}/sets/${x}/build`, { ask }),
  keepSet: (p: string, x: string) => call<SetsState>("POST", `/api/projects/${p}/sets/${x}/keep`),
  useSet: (p: string, x: string, id: string) => call<SetsState>("POST", `/api/projects/${p}/sets/${x}/use`, { id }),
  setLook: (p: string, c: string, look: Partial<Look> | object, scope?: Scope | null) => call<LookAnswer>("POST", `/api/projects/${p}/cast/${c}/look`, { look, scope }),
  answerLook: (p: string, c: string, scope: Scope | "cancel") => call<LookAnswer>("POST", `/api/projects/${p}/cast/${c}/answer`, { scope }),
  useCharacter: (p: string, c: string, id: string) => call<CastState>("POST", `/api/projects/${p}/cast/${c}/use`, { id }),
  acceptCharacter: (p: string, c: string) => call<CastState>("POST", `/api/projects/${p}/cast/${c}/accept`),
  selectCharacter: (p: string, c: string) => call<CastState>("POST", `/api/projects/${p}/cast/${c}/select`),
  castAi: (p: string, message: string, say?: string) => call<Started>("POST", `/api/projects/${p}/cast/ai`, { message, say }),
  castAiStop: (p: string) => call<Stopped>("POST", `/api/projects/${p}/cast/ai/stop`),
  storyUndo: (p: string) => call<Story>("POST", `/api/projects/${p}/story/undo`),
  storyAi: (p: string, message: string) => call<Started>("POST", `/api/projects/${p}/story/ai`, { message }),
  storyAiStop: (p: string) => call<Stopped>("POST", `/api/projects/${p}/story/ai/stop`),
};
export const previewUrl = (p: string, s: string, file: string, v: number | string) => `/files/${p}/${s}/previews/${file}?v=${v}`;
