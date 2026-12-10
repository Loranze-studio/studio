// SPDX-License-Identifier: GPL-3.0-or-later
// The shapes Loranze's core (blender/loranze_core, Python in Blender) keeps on disk (docs/PROJECT_FORMAT.md) and
// sends to the studio. Types only: written by hand to match the core's JSON; keep them in step when the core changes.

export type Stage = "story" | "characters" | "world" | "animate" | "studio";
export type StoryStep = "topic" | "story" | "voice";
export type Kind = "character" | "set";

// ---------- a project ----------

/** What a project uses from the library (loranze.json `uses`). `as`: the id the story knows it by. */
export interface Use {
  kind: Kind;
  as: string;
  id: string;
  from: "library" | "project";
  version?: number;
}

/** loranze.json */
export interface ProjectMeta {
  format: number;
  id: string;
  title: string;
  style: string;
  frame: string;
  fps: number;
  stage: Stage;
  uses: Use[];
  created: string;
  /** What the new-video form asked for (the idea, 2D or 3D, length, sound, rules). */
  options?: VideoOptions;
  /** The video's type (formats/<id>: explainer, story-short…): its story shape, pace, voice and checks. None: older
   * videos, made before types, which follow their style alone. */
  videoType?: string;
  /** The title was made from the idea, not chosen: the story AI may name the video (until the user renames it). */
  titleAuto?: boolean;
}

/** 2D (drawn: Grease Pencil) or 3D (a lit 3D world filmed with cameras). */
export type Dim = "2d" | "3d";
/** styles/<id>/style.json, as the new-video form shows it. */
export interface StyleCard {
  id: string;
  name: string;
  about: string;
  dims: Dim[];
  /** a few of its colours, for the swatch */
  colours: string[];
}
/** Who speaks in a type of video. */
export type TypeVoice = "narrator" | "characters" | "both";
/** formats/<id>/format.json: a type of video. The style is the look; the type is the shape. Any type × any style. */
export interface VideoType {
  id: string;
  name: string;
  about: string;
  voice: TypeVoice;
  /** its usual length (s), and the lengths the form offers */
  length: number;
  lengths: number[];
  frame: string;
  /** a new picture about every `every` s; a shot lasts `shortest`–`longest` s */
  pace: { every: number; shortest: number; longest: number };
  /** spoken words a second, low–high: the script's budget */
  wordsPerSecond: [number, number];
  /** the hero frames the story must name in its shots ("OPENING: …"); none for most types */
  heroFrames: string[];
  /** the stages that wait for the user's approval (enforced from piece 5) */
  approval: Stage[];
  /** each stage's checklist */
  checks: Partial<Record<Stage, string[]>>;
}
/** One of the type's checks on the work so far. */
export interface TypeCheck { stage: Stage; name: string; state: "ok" | "warn" | "todo"; say: string }
/** GET /api/projects/:p/type: the video's type and how the work measures up to it. */
export interface TypeReport { type: VideoType | null; checks: TypeCheck[] }
/** A new video's sound: a narrator, a music track, sound effects. */
export interface VideoSound {
  voiceover: boolean;
  music: boolean;
  musicMood?: string;
  sfx: boolean;
}
export interface VideoOptions {
  idea: string;
  dim: Dim;
  /** seconds; 0 lets the AI judge it from the idea */
  length: number;
  sound: VideoSound;
  rules: string[];
}

/** shots/<id>/shot.json */
export interface ShotMeta {
  what?: string;
  imported?: string;
  created?: string;
  made?: string;
  from?: string;
  animated?: boolean;
  version?: number;
}

export interface ProjectSummary extends Partial<ProjectMeta> {
  id: string;
  uid?: string;
}

export interface Project extends ProjectMeta {
  uid: string;
  storyboard: Storyboard;
  shots: (ShotMeta & { id: string; hasPreview: boolean })[];
}

export interface StageState {
  stage: Stage;
  done: boolean;
  needs: string[];
  /** every stage before it is done: it can be opened (the work goes step by step) */
  open: boolean;
  /** when it can't: the first stage before it still to finish */
  waitsFor?: Stage;
}

// ---------- the story ----------

export interface TopicCard {
  id: string;
  title: string;
  angle: string;
  audience: string;
  why: string;
  scores: { hook: number; style: number; demand: number };
  sources: string[];
  starred?: boolean;
}

export interface Brief {
  topic: string;
  audience: string;
  catch: string;
  seconds: number | null;
  notes: string;
  /** A long idea from the new-project form (notes, a pasted script), kept whole: the story is built on it. */
  research?: string;
  hooks: string[];
  hook: string;
  topics: TopicCard[];
  step: StoryStep;
}

/** A character or a place in the story. */
export interface Entry {
  id: string;
  name: string;
  about: string;
}

export interface StoryShot {
  id: string;
  seconds: number;
  what: string;
  cast: string[];
  camera: string;
  lines: string[];
  /** a shot somewhere other than its scene's set */
  set?: string | null;
  /** a rough sketch of the shot, drawn by Loranze Agent: a few shapes in a 0-100 frame (the Story page draws them in pencil) */
  sketch?: SketchShape[];
  /** the words or the camera were changed by hand since the sketch was drawn: it's out of date (not sent to the
   * builders) until Loranze Agent redraws it */
  sketchStale?: boolean;
  /** what we hear besides the lines: effects, the music's cue ("door creaks; music drops out") */
  sound?: string;
}

/** One shape of a shot's sketch. x and y go 0-100 across and down the frame, whatever its shape. */
export type SketchShape =
  | { t: "ground"; y: number }
  | { t: "figure"; x: number; y: number; h: number; label?: string; pose?: "stand" | "walk" | "run" | "point" | "cheer" | "sit" | "fall"; face?: "left" | "right" | "front" }
  | { t: "head"; x: number; y: number; r: number; label?: string; mood?: "happy" | "sad" | "surprised" | "neutral" | "angry" | "scared" }
  | { t: "box"; x: number; y: number; w: number; h: number; label?: string; fill?: SketchFill }
  | { t: "circle"; x: number; y: number; r: number; label?: string; fill?: SketchFill }
  | { t: "line" | "arrow"; x1: number; y1: number; x2: number; y2: number }
  | { t: "text"; x: number; y: number; text: string }
  | { t: "sun"; x: number; y: number }
  | { t: "cloud"; x: number; y: number; w: number }
  | { t: "path"; d: string; fill?: SketchFill };
export type SketchFill = "none" | "accent" | "mark" | "warm" | "fresh" | "ink";

export interface Scene {
  id: string;
  title: string;
  set?: string | null;
  shots: StoryShot[];
}

export interface Line {
  id: string;
  who: string;
  text: string;
}

export interface Storyboard {
  cast: Entry[];
  sets: Entry[];
  scenes: Scene[];
  lines: Line[];
}

/** One exchange with Loranze Agent on the Story page, kept in story/chat.json. */
export interface StoryChatTurn {
  message: string;
  /** the hook that was active: each hook is a version of the story with its own conversation */
  hook?: string;
  at: string;
  steps: string[];
  reply: string;
  /** it changed the board */
  updated?: boolean;
  error?: string | null;
  ms?: number;
  done?: boolean;
}

export interface Story {
  brief: Brief;
  storyboard: Storyboard;
  undo: number;
}

/** A change to the story, as the board (or the AI's block) sends it: every part optional; the core checks it all. */
export interface StoryChange {
  brief?: Partial<Pick<Brief, "topic" | "audience" | "catch" | "seconds" | "notes">>;
  hooks?: string[];
  hook?: string;
  /** replaces the board; `cast` / `sets` left out: kept as they are */
  storyboard?: Omit<Storyboard, "cast" | "sets"> & Partial<Pick<Storyboard, "cast" | "sets">>;
  topics?: (Partial<TopicCard> & { title: string })[];
  star?: { id: string; on: boolean };
  step?: StoryStep;
}

// ---------- the library ----------

export interface Item {
  kind: Kind;
  id: string;
  name?: string;
  about?: string;
  style?: string;
  look?: Look;
  by?: string;
  version: number;
  updated: string;
  built: boolean;
  thumb: boolean;
}

// ---------- characters ----------

/** A character's look: whatever fields its style's template reads (declared in styles/<style>/character.json). Loranze
 *  checks it against those fields and never needs to know what they mean. */
export type Look = Record<string, unknown>;

/** One field of a style's look, as its character.json declares it. `list` is the choices or the name of one of the
 *  vocabulary's lists ("eyes"); "palette" as a colour's default picks from the style's palette per character. A
 *  "preset" sets several fields at once from a named table (`from`, e.g. expressions -> [eyes, brows, mouth]). */
export interface LookField {
  path: string;
  kind: "one" | "many" | "colour" | "range" | "preset" | "list";
  group: string;
  /** what the field is for (shown to the AI) */
  about?: string;
  /** a "list": the fields of each item (checked like a look's own), and at most `max` items */
  fields?: LookField[];
  label?: string;
  list?: string[] | string;
  default?: unknown;
  optional?: boolean;
  min?: number;
  max?: number;
  step?: number;
  from?: string;
  keys?: string[];
  /** shown folded away in the editor (fine control under a preset) */
  detail?: boolean;
}

/** styles/<style>/character.json: what the style's character template can build. */
export interface Vocabulary {
  style: string;
  about?: string;
  /** one whole look in the exact shape the style's template reads (shown to the AI) */
  example?: unknown;
  fields: LookField[];
  /** other ways a look may be written (the AI's words): "colours.top" -> "shirt.colour" */
  aliases?: Record<string, string>;
  palette?: string[];
  /** starting looks, one per character in turn, so no two start the same */
  starters?: Look[];
  /** the style's named lists and tables (eyes, poses, expressions…), referred to by fields */
  [list: string]: unknown;
}

export interface OtherVideo {
  id: string;
  title?: string;
}

export interface CastMember extends Entry {
  shots: string[];
  use: Use | null;
  item: Item | null;
  newer: boolean;
  others: OtherVideo[];
  libraryVersion: number | null;
  building: boolean;
  pending: Look | null;
  starter?: Look;
}

export interface LibraryEntry {
  id: string;
  name?: string;
  about?: string;
  version: number;
  thumb: boolean;
  built?: boolean;
  usedBy: OtherVideo[];
}

export interface CastState {
  cast: CastMember[];
  /** the style's look fields and its named lists (for the editor) */
  vocab: { fields: LookField[]; palette?: string[]; about?: string; [list: string]: unknown };
  library: LibraryEntry[];
  selected: string | null;
  ai: boolean;
}

// ---------- sets ----------

export interface SetPlace extends Entry {
  use: Use | null;
  item: Item | null;
  scenes: { id: string; title: string }[];
  shots: string[];
  others: OtherVideo[];
  starting: boolean;
  open: boolean;
}

export interface SetsState {
  sets: SetPlace[];
  selected: string | null;
  library: LibraryEntry[];
}

// ---------- voice ----------

export interface Word {
  text: string;
  start: number;
  end: number;
}

export interface LineRecording {
  key: string;
  voice: string;
  model: string;
  seconds: number;
  words: Word[];
}

/** audio/timing.json */
export interface Timing {
  cast: Record<string, string>;
  lines: Record<string, LineRecording>;
}

export interface VoiceLine extends Line {
  status: "recorded" | "changed" | "new";
  seconds?: number;
  words?: Word[];
}

export interface VoiceState {
  configured: boolean;
  cast: Record<string, string | null>;
  lines: VoiceLine[];
  toRecord: number;
  characters: number;
  seconds: number;
  recording: { done: number; total: number } | null;
}

/** The video's music, composed by ElevenLabs to the style's vibe (blender/loranze_core/sound.py). */
export interface MusicState {
  file: string | null;
  made: { at: string; model: string; seconds: number; prompt: string } | null;
  making: boolean;
  configured: boolean;
  seconds: number;
  prompt: string;
}

export interface Voice {
  id: string;
  name: string;
  about: string;
  preview?: string;
  auto?: boolean;
}

// ---------- animate ----------

export interface AnimateLine {
  id: string;
  who?: string;
  text?: string;
  start: number;
  seconds: number | null;
  /** each spoken word's time from the SHOT's start (from the recording), so actions can land on words */
  words?: Word[];
}

export interface AnimateShot {
  id: string;
  scene: string;
  sceneTitle: string;
  set: string | null;
  setName: string | null;
  cast: { id: string; name: string }[];
  what: string;
  camera: string;
  seconds: number;
  /** the storyboard sketch in words (who's where, how big, facing, moods, movement): the director's framing */
  storyboard: string;
  /** what we hear besides the words */
  sound: string;
  lines: AnimateLine[];
  made: boolean;
  making: boolean;
  animated: boolean;
  preview: boolean;
  version: number;
  missing: string[];
}

export interface AnimateQueue {
  current: string | null;
  done: number;
  total: number;
  stopping: boolean;
}

export interface AnimateState {
  shots: AnimateShot[];
  fps: number;
  queue: AnimateQueue | null;
  /** the video's music file (audio/music.*), heard when a shot plays and in the render; null: no music */
  music?: string | null;
}

// ---------- the Studio stage: Render all ----------

export type RenderEngine = "eevee" | "cycles" | "workbench";
export type RenderQuality = "draft" | "normal" | "best";

export interface RenderShot {
  id: string;
  what: string;
  status: "waiting" | "rendering" | "done" | "reused";
  frame: number;
  frames: number | null;
}

export interface RenderJobState {
  /** a scene rendered on its own (its id), or null: the whole video */
  scene: string | null;
  sceneTitle: string | null;
  engine: RenderEngine;
  quality: RenderQuality;
  startedAt: number;
  current: string | null;
  eta: number | null;
  error: string | null;
  skipped: string[];
  shots: RenderShot[];
}

/** renders/final.json */
export interface FinalInfo {
  engine: RenderEngine;
  quality: RenderQuality;
  at: string;
  shots: number;
  skipped: string[];
  seconds: number;
}

/** a scene of the story, and its own video (renders/scenes/<id>.mp4) */
export interface SceneRender {
  id: string;
  title: string | null;
  shots: number;
  /** how many of its shots are made (Animate) */
  made: number;
  /** `changed`: one of its shots was saved after this render */
  video: (Partial<FinalInfo> & { url: string; changed: boolean }) | null;
}

export interface RenderState extends Partial<RenderJobState> {
  running: boolean;
  engine: RenderEngine;
  quality: RenderQuality;
  shots: RenderShot[];
  final: (Partial<FinalInfo> & { url: string }) | null;
  scenes: SceneRender[];
  engines: RenderEngine[];
  qualities: RenderQuality[];
  error?: string | null;
  stopped?: boolean;
}

// ---------- a shot in Blender (the bridge's manifest) ----------

export type Vec3 = [number, number, number];

/** An object's keyframes, by kind (blender/loranze_bridge/commands.py _keyframes). */
export interface Keyframes {
  from: number;
  to: number;
  count: number;
  frames: number[];
  groups: Record<string, number[]>;
  paths: string[];
  bones?: Record<string, number[]>;
}

/** One object Loranze knows (it has a loranze_id), as the bridge's manifest describes it. */
export interface ManifestObject {
  id: string;
  role: string;
  role_source: string;
  name: string;
  type: string;
  parent: string | null;
  collections: string[];
  location: Vec3;
  rotation: Vec3;
  scale: Vec3;
  hidden: boolean;
  animation: Keyframes | null;
  materials?: { name: string; color: number[] | null }[];
  camera?: { lens: number; active: boolean };
  light?: { kind: string; energy: number; color: Vec3 };
}

/** The open file, as the bridge's "manifest" reports it. */
export interface Manifest {
  bridge: string | number;
  file: string;
  scene: {
    name: string; frame_start: number; frame_end: number; fps: number; frame: number;
    resolution: [number, number]; engine: string; camera: string | null;
  };
  objects: ManifestObject[];
  collections: CollectionTree;
}

/** Blender's layers, as the outliner shows them: the objects directly in each collection (ids), and its children. */
export interface CollectionTree {
  name: string;
  objects: string[];
  hidden?: boolean;
  children?: CollectionTree[];
}

/** What the bridge reports about Blender's window ("state"). */
export interface WindowState {
  active: string | null;
  selected: string[];
  frame: number;
  playing: boolean;
  rev: number;
  mode: string;
  simple: boolean;
}

export interface View {
  project: string | null;
  shot: string | null;
  /** The project's overview (Mission Control) is the page shown, not its stage. */
  overview?: boolean;
}
/** A project on the home page. */
export interface DashboardProject {
  id: string;
  title: string;
  style: string;
  frame: string;
  stage: Stage;
  stages: StageState[];
  shots: number;
  running: { label: string; stage: Stage }[];
  last: { label: string; status: WorkStatus } | null;
  poster: string | null;
  updated: string;
  spent: number;
}
/** One of Connections' checks: off = not set up or not running (and that's fine), warn = works but needs a look. */
export type CheckState = "ok" | "warn" | "error" | "off";
export interface Check {
  id: string;
  name: string;
  state: CheckState;
  /** in a line, for a person */
  summary: string;
  /** label → value */
  details: [string, string][];
  /** what to do about it */
  fix?: string;
}
/** GET /api/connections */
export interface Connections { checked: string; checks: Check[] }
/** The logs Mission Control can show (~/Loranze/logs). */
export type LogName = "core" | "bridge" | "blender" | "ai";
/** GET /api/logs/:name: its last lines (tokens and keys blanked). `cut`: there is more before them. */
export interface LogTail { name: LogName; file: string; about: string; size: number; modified: string | null; lines: string[]; cut: boolean }

/** Light or dark, for the studio and Blender; "system" follows the Mac. */
export type ThemeMode = "light" | "dark" | "system";

export interface ShotStatus {
  open: boolean;
  blender: number;
  mode: "hidden" | "shown";
  undo: number;
  version: number;
}

// ---------- production/: what is being made, as the project folder records it ----------

/** A kind of work Loranze does for a project (one AI turn, one render, one recording…). */
export type WorkKind = "shot-ai" | "story-ai" | "cast-ai" | "voice" | "render" | "animate-all" | "make-shot" | "build-character" | "build-set";
/** `interrupted`: Loranze stopped (or crashed) while it ran; nothing finished it. */
export type WorkStatus = "running" | "done" | "failed" | "stopped" | "interrupted";
export interface Work {
  /** kind and target, e.g. "shot-ai:s3", "render", "build-character:alfie" (one of each runs at a time) */
  id: string;
  kind: WorkKind;
  stage: Stage;
  label: string;
  status: WorkStatus;
  started: string;
  ended?: string;
  progress?: { done: number; total: number };
  /** what it is doing now ("Working in Blender", "shot s4") */
  note?: string;
  error?: string;
  /** dollars, when the AI reports them */
  cost?: number;
  /** what the AI used (AI turns only) */
  usage?: AiUsage;
  /** how long it ran, ms */
  ms?: number;
  /** the AI steps it took (a count; each one is a line in events.jsonl) */
  steps?: number;
}
/**
 * What one AI turn used, as Claude Code reports it (its final `result`): tokens in and out, the cached part of the
 * input (read from the cache, or written to it), web searches, the turns inside it, its time with the model, and the
 * money: what it would cost on the API (on a Claude subscription nothing is charged per turn; it counts against the
 * plan's limits instead).
 */
export interface AiUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  webSearches: number;
  /** model turns inside the AI turn */
  turns: number;
  /** time spent waiting on the model, ms */
  apiMs: number;
  usd: number;
  /** the same, per model ("claude-opus-4-…": a turn can use more than one) */
  models: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number; usd: number }>;
  /** BlenderMCP's / the web's tools it called, by name, and how often */
  tools: Record<string, number>;
}
/** Totals: everything the AI used, the voice's characters, Blender's render time. */
export interface Spent {
  ai_usd: number;
  ai: Omit<AiUsage, "models" | "tools"> & { aiTurns: number; ms: number };
  /** the same per stage and per model */
  byStage: Partial<Record<Stage, { usd: number; input: number; output: number; cacheRead: number; cacheWrite: number; aiTurns: number; ms: number }>>;
  byModel: Record<string, { usd: number; input: number; output: number; cacheRead: number; cacheWrite: number }>;
  tools: Record<string, number>;
  /** ElevenLabs characters spoken, and lines recorded */
  voice: { characters: number; lines: number };
  /** renders finished, and Blender's time rendering, ms */
  render: { runs: number; shots: number; ms: number };
}
/** production/state.json */
export interface ProductionState {
  updated: string;
  running: Work[];
  /** the last finished work, newest first */
  recent: Work[];
  spent: Spent;
}
/** One line of production/events.jsonl. */
export interface ProductionEvent {
  t: string;
  /** "start" | "end" | "step" | "stage" | "story" | "note" */
  kind: string;
  stage?: Stage;
  work?: string;
  text: string;
  /** end: how it ended, how long it took (ms), and what the AI used */
  status?: WorkStatus;
  ms?: number;
  usage?: AiUsage;
  /** step: the tool called */
  tool?: string;
  error?: string;
}
/** GET /api/projects/:p/activity: the full log, newest first, a page at a time. */
export interface ActivityPage { events: ProductionEvent[]; total: number; more: boolean }
/** GET /api/projects/:p/production: everything Mission Control shows, read from the project folder. */
export interface Production extends ProductionState {
  stage: Stage;
  stages: StageState[];
  /** the newest last */
  events: ProductionEvent[];
  /** what Blender's window holds, and what holds it (an AI turn), if anything */
  blender: { open: View; held: string | null };
}

// ---------- what the studio hears (/api/events) ----------

/** How an AI turn on a shot ended: what changed, and whether the fence put it all back. */
export interface AiOutcome { changed: string[]; outside: string[]; reverted: boolean; undo: number }

/** Loranze Agent working on a shot or a set (the shot's own stream; the studio's adds project and shot). */
export type AiTurnEvent = { type: "ai"; turn: string } & (
  | { phase: "start"; scope: string | null; message: string }
  | { phase: "step"; say: string; tool: string }
  | { phase: "text"; text: string }
  | ({ phase: "done"; text: string; cost?: number; ms: number; usage?: AiUsage } & AiOutcome)
  | ({ phase: "error"; message: string; limit?: boolean; stopped?: boolean } & Partial<AiOutcome>)
);

/** What happens in one shot: Blender's window, and the AI's turns on it. */
export type ShotEvent =
  | AiTurnEvent
  | { type: "selection"; selected: string[]; active: string | null }
  | { type: "frame"; frame: number; playing: boolean }
  | { type: "changed"; rev: number }
  | { type: "window"; mode: string; simple: boolean }
  | { type: "blender"; phase: "closed" };

type ChatPhases<Done> =
  | { phase: "start"; message: string }
  | { phase: "step"; say: string }
  | { phase: "text"; text: string }
  | ({ phase: "done"; text: string; problem: string | null; ms?: number; cost?: number; usage?: AiUsage } & Done)
  | { phase: "error"; message: string; limit?: boolean; stopped?: boolean };

export type AnimatePhase = "making" | "made" | "animating" | "animated" | "queue" | "queue-done" | "error";

/** About a whole project: the story, a stage's state, the AI's conversation, renders, the voice. */
export type ProjectEvent = { project: string } & (
  | { type: "stage"; stage?: Stage; stages: StageState[] }
  | { type: "story"; by: string; story: Story; stages: StageState[]; title?: string }
  | ({ type: "story-ai" } & ChatPhases<{ updated: boolean }>)
  | { type: "cast"; cast: CastState; stages: StageState[]; phase?: "building" | "built" | "error"; as?: string; message?: string }
  | ({ type: "cast-ai" } & ChatPhases<{ made: string[] }>)
  | { type: "sets"; sets: SetsState; stages: StageState[]; phase?: "building" | "picturing" | "built"; as?: string }
  | { type: "animate"; animate: AnimateState; stages: StageState[]; phase?: AnimatePhase; shot?: string | null; message?: string }
  | { type: "render"; render: RenderState }
  | { type: "voice"; voice: VoiceState | null }
  | { type: "voice-record"; phase: "start" | "line" | "done" | "error"; total: number; done?: number; line?: string;
      characters?: number; timed?: number; stopped?: boolean; message?: string }
  | { type: "music"; phase: "start" | "done" | "error"; seconds?: number; took?: number; message?: string }
  | { type: "production" }   // production/ changed: Mission Control reads it again
);

/** Every event the studio hears on /api/events: a shot's (with its project and shot), a project's, or what's open. */
export type StudioEvent =
  | (ShotEvent & { project: string; shot: string })
  | ProjectEvent
  | { type: "open"; project: string | null; shot: string | null; overview?: boolean }
  | { type: "theme"; mode: ThemeMode }
  | { type: "ideas"; run: IdeasRun };

// ---------- ideas: "Surprise me" (trends → topics, before a project exists) ----------

/** Where trend signals come from (blender/loranze_core/trends.py). */
export type TrendSourceId = "youtube" | "google-trends" | "wikipedia" | "hacker-news";
/** One thing that did well: a video, a search, an article, a post, with its number. */
export interface TrendSignal {
  source: TrendSourceId;
  title: string;
  url: string;
  /** ISO date, when the source gives one */
  published?: string;
  /** views, searches, reads or points */
  metric: number;
  /** the number in words: "8.5M views this month" */
  label: string;
  /** a channel, a news headline… */
  note?: string;
  /** 0..1 within its own source, after freshness and relevance */
  score: number;
}
/** The same story seen in one or more sources. */
export interface TrendCluster { id: string; title: string; score: number; sources: TrendSourceId[]; signals: TrendSignal[] }
export type SourceState = "waiting" | "running" | "done" | "skipped" | "failed";
export interface SourceStatus { id: TrendSourceId; name: string; state: SourceState; count?: number; ms?: number; note?: string }

/** What the user said they're after. Everything is optional except the region. */
export interface IdeasAsk {
  /** a video type (formats/<id>), or null: any */
  type: string | null;
  audience: string | null;
  direction: string;
  platforms: string[];
  /** two-letter country code */
  region: string;
}
export interface IdeaCard {
  id: string;
  title: string;
  /** the catch: the one surprising question or fact */
  angle: string;
  /** what goes in the new-project form's idea box */
  idea: string;
  type: string;
  seconds: number;
  audience: string;
  /** why now: the evidence in a sentence */
  why: string;
  scores: { hook: number; fit: number; demand: number };
  evidence: { source: string; label: string; url: string }[];
}
export type IdeasPhase = "sources" | "thinking" | "done" | "error" | "stopped";
/** One "Surprise me" run: ~/Loranze/ideas/<id>/run.json */
export interface IdeasRun {
  id: string;
  created: string;
  ask: IdeasAsk;
  phase: IdeasPhase;
  sources: SourceStatus[];
  /** how many clusters went to the AI */
  clusters: number;
  /** the AI's steps, in words */
  steps: string[];
  ideas: IdeaCard[];
  /** the AI's words after its ideas (the last turn's) */
  say: string;
  /** the conversation: what the user asked each time, and what Loranze Agent said back */
  log: { you: string; ai?: string; at: string; steps?: string[]; ms?: number }[];
  /** the strongest trends the AI was given, for the research log */
  top?: { title: string; source: string; label: string; url: string; also: number }[];
  error?: string;
  /** every AI turn of this run, added up */
  spent: { usd: number; ms: number; input: number; output: number; turns: number };
}
