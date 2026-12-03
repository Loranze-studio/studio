# Plan: the missing pieces (Mission Control, video types, character design)

Written 2026-12-03, after reading OpenMontage (github.com/OpenMontageInc/OpenMontage) end to end.

**The idea in one line:** Loranze already has the hands: Blender, BlenderMCP, ElevenLabs and a renderer that makes
good pictures. What it lacks is OpenMontage's *production system*: knowing what kind of video it is making, a plan
the user approves, a defined output for every stage, a review after every stage, a check of the finished video, and
one board that shows all of it truthfully. We borrow those ideas (not code: OpenMontage is AGPL-3.0) and drive them
with Blender and APIs.

## What OpenMontage gets right (and Loranze doesn't have)

| OpenMontage idea | What it does | Loranze today |
|---|---|---|
| **Pipelines** (`pipeline_defs/*.yaml`) | A video *type* (explainer, cinematic, animation, documentary…) decides the stages, the approval gates, the review checklist and the shot grammar | One flow for every video; only a *style* (Toon Shorts) |
| **Proposal + delivery promise** | 3–5 concepts, a production plan, a cost estimate and a music plan, approved before anything is made; the promise ("real motion, no slideshow") is locked | Topic cards, then the story is drafted straight away; no plan, no estimate, no music plan |
| **Canonical artifacts** | Every stage writes one JSON file, checked against a schema; the next stage reads only that | Files exist (brief, storyboard, cast, sets, shots) but nothing checks them and live state also lives in the server, the bridge and BlenderMCP |
| **Checkpoints** | `in_progress → awaiting_human → completed`, approval enforced in code, every old version kept | Stage ticks are computed from what files exist; no "waiting for you", no history except Story undo |
| **Reviewer** | After every stage: the stage's checklist, each problem with a concrete fix, at most 2 rounds | None |
| **Character design** | Per character: role, silhouette, emotions and actions the script needs, views, props, constraints; approved before building | A look is built straight from the cast brief |
| **Scene plan grammar** | Per shot: framing, movement, intent, hero moment, character actions, transitions; checks for variety | A shot card: cast, set, camera note, lines |
| **Sample first** | A 10–15 s proof is approved before full production | Everything is animated, then rendered |
| **Final review** | Probe the file, look at sampled frames, check audio and duration, check the promise | Render all, then hope |
| **Decision log** | Every choice (voice, music, look, engine) with the options considered; changes are appended, never overwritten | `memory/decisions.jsonl` exists, barely used |
| **Backlot board** | Read-only; built *only* from files on disk plus an event log, so it can never disagree with the work | Several live parts each keep their own idea of the truth (the shot mismatch bug) |

What we keep from Loranze that OpenMontage doesn't have: real 3D characters that act, a live editable Blender scene,
the shared library, and voice-timed shots.

## The design

### 1 · The project folder is the only truth (built 2026-12-03)
Every stage writes its result to the project folder; the server, the bridge, BlenderMCP and the studio *read* it.
- `production/state.json`: the running work (kind, stage, progress "shot 4 of 12", what it is doing now), the last
  30 finished jobs (`done | failed | stopped | interrupted`) and the AI money spent. Written from the events the stages
  already send, so no stage had to change.
- `production/events.jsonl`: one line per thing that happened (work started, an AI step, work ended, stage or story
  changed).
- `GET /api/projects/:p/production`: all of it, plus each stage's ticks and what Blender's window holds.
- **Blender's window is held during an AI turn:** BlenderMCP edits whatever file is open, so while a turn runs nothing
  may open another file, and a turn that opens one itself is undone. This was the bridge/BlenderMCP mismatch.
- **Restarts:** work left running is marked `interrupted`; the window reopens the video and shot that were open
  (`~/Loranze/.state/view.json`).
- Still to come, with the gates (piece 5): per-stage `waiting-for-you` / `stale`, `production/history/` of each
  stage's output, and `production/decisions.jsonl`.

### 2 · Video types ("formats"), separate from styles
`formats/<id>/format.json` + a director brief per stage, like OpenMontage's manifest + director skills:

| Format | For | Its rules |
|---|---|---|
| **explainer** | Teach one idea (the current Toon Shorts default) | Narrator-led; a visual change every ~3 s; on-screen labels allowed; script word count fits the length |
| **story-short** | A short with a plot and characters (cinematic) | Dialogue-led; hero frames named (opening, reveal, final); fewer, longer shots; camera always motivated |
| **character-comedy** | Sketches, reactions, banter | Two or three characters, one set; timing and faces matter most; lip sync required |
| **documentary** | History or real events retold | Narrator; maps, dates, title cards; archival-style sets |
| **product / promo** | Show a thing off | Hero object, turntable and push-ins; no cast needed |

A format sets: the stages it uses, which stages wait for approval, the review checklist per stage, shot length and
camera rules, narration vs dialogue, music and SFX expectations, default length and frame. **Style** (Toon Shorts,
later others) stays what it is: the look. Any format × any style.

### 3 · Mission Control
One board, read-only, built only from `production/` (and the stage files): the stages in a row with their real
status, "waiting for you" items as buttons, what is happening now (from events), the decision log, time and money
spent vs the estimate, the sample and final renders, and every open problem with its proposed fix. It replaces the
stage bar's ticks and becomes the left panel's top section; the full board covers the 3D view when opened.

### 4 · The flow with gates
```
0 Plan  →  1 Story  →  2 Characters  →  3 World  →  4 Animate  →  5 Studio
type,       script,     design sheet,    sets          sample first,   music/SFX, render,
topic,      shot plan,  build, turnaround              then all shots  final review, publish
concept,    voice       & expression check
estimate
```
Each stage: write `working` → do the work → automatic checks + AI review (≤ 2 rounds, every problem with a fix) →
`waiting-for-you` (if the format gates it) → `done`. Changing an earlier stage marks later ones `stale`, never
deletes them.

### 5 · Character design sheet
Before building, the AI writes `cast/<id>/design.json` from the script: role, silhouette notes, the emotions and
actions the shots actually need, props, constraints (from the style). After building, Blender renders a turnaround
(front, ¾, side) and an expression sheet (every needed emotion), the AI looks at them, and the user approves the sheet.

### 6 · Checks that use Blender and APIs (the reviewer's eyes)
- **Story:** words per second vs length; every shot has cast and set; hook in the first 2 s; format rules.
- **Characters:** turnaround and expression renders; proportions against the style; faces lit.
- **World:** a still from each shot's camera; nothing intersecting the ground; the cast fits.
- **Animate:** each character visible in frame at its lines; camera moves (Toon Shorts rule); mouth moves when
  speaking; no frozen holds longer than the format allows.
- **Final:** duration = voice + breaths; audio loudness; no black or empty frames; a contact sheet the AI looks at.

### 7 · APIs worth adding (each optional, each behind a key, chosen at Plan with its cost shown)
- **Lip sync:** Rhubarb (free, local) → visemes from `audio/lines/*.mp3` → face-mark swaps or shape keys.
- **Music and SFX:** ElevenLabs music + sound effects (already have the key path), or a local library.
- **Body motion:** Meshy rigging + text-to-motion for full 3D characters (Toon Shorts' standee rig doesn't need it).
- **Props:** Poly Haven (already planned); text-to-3D (Meshy / Tripo) for unique hero props.

## Build order: piece by piece

Each piece ends working, tested (`pnpm typecheck`, the test suite, and the app driven by hand) and committed.

| # | Piece | Done when |
|---|---|---|
| **1** ✅ | **The truth on disk:** `production/` state, events and history; the open shot as a file; fix the bridge/BlenderMCP shot mismatch | Restarting any part never changes what the app shows; tests cover it |
| **2** | **Mission Control board** (read-only) on top of piece 1, replacing the stage ticks | The board matches the folder exactly, live, for the current video |
| **3** | **Formats:** `formats/` with explainer and story-short first; picked in the new-video wizard; stored in `loranze.json` | Two different videos get different shot rules and checklists |
| **4** | **Plan stage:** concepts, production plan, time/cost estimate, music plan, approval | Nothing is generated before the plan is approved |
| **5** | **Gates + reviewer:** per-stage checks and AI review, `waiting-for-you`, stale marking | Each stage shows its problems with fixes; approval is required where the format says so |
| **6** | **Character design sheet** + turnaround and expression renders | A character is approved from its sheet before shots use it |
| **7** | **Shot plan grammar + sample first** | A 10–15 s sample is approved before the rest is animated |
| **8** | **Final review** after render (+ resume a stopped render) | A bad render is caught before it's shown |
| **9** | **Sound:** lip sync (Rhubarb), music, SFX | Characters' mouths move with their lines; the video has music |
| **10** | **Publish:** title, description, thumbnail, captions | One folder ready to upload |

Then the remaining formats (character-comedy, documentary, product) and the optional APIs.

## Research notes
- Meshy has rigging, a text-to-motion API and an animation API (motion clips applied to a rigged character; generated
  clips are kept 3 days; meshy-7 3D generation retires 2026-12-31). docs.meshy.ai/api/text-to-motion
- Rhubarb Lip Sync gives 9 mouth shapes (A–H, X) from audio; several Blender add-ons map them to shape keys.
- 2026 practice for agent-made films: Blender for previs, camera and timing, driven by an agent through Blender MCP;
  locked character sheets and a numbered shot list with locked parameters; human gates at plan, selection and rough
  cut (fal.ai blog, StoryBlender arXiv 2604.03315, AnimAgents arXiv 2511.17906).
