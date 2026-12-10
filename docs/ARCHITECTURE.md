# Architecture

Loranze is a hub around Blender. **Blender does the 3D**: models, materials, light, animation, rendering. **Loranze
does everything around it**: projects, the story, shots and scenes, styles, voice and music, the AI, and a simple UI.

**It is one program.** Loranze.app is Blender 4.5 LTS, unmodified, started with Loranze inside it. Loranze's core is
Python running in that Blender, and the studio (React) is shown in web views inside Blender's window. There is no
second process to start or keep alive. The only other programs are ones Loranze runs for a single job: your Claude
Code for an AI turn, and Blenders with no window that build or render.

```
┌─ Loranze.app = Blender (one process) ───────────────────────────────────────────────────────────┐
│  Blender's window: the 3D view in the middle, the studio's web panels around it                 │
│                                                                                                 │
│  main thread (Blender's)                    │  background threads (wait on I/O only)            │
│  · blender data, the bridge's commands      │  · loranze_core.server: the studio's API, live    │
│  · loranze_core.main pump (runs core jobs)  │    events (SSE), media files, on 127.0.0.1+token  │
│  · window watch: selection, frame, edits    │  · AI turns: reading Claude Code's stream         │
│  · keep the open shot saved                 │  · voice recording, trends, render/build waiting  │
│  · BlenderMCP's add-on (its own socket)     │                                                   │
└────────────▲────────────────────────────────┴───────────────┬───────────────────────────────────┘
             │ BlenderMCP's tools                             │ starts, one job each
   Claude Code (your subscription,                 Blender with no window: build a character,
   one session per project)                        make a set, assemble or render a shot
```

| Part | Job |
|---|---|
| `blender/loranze_core/server.py` | the studio's front door: its pages, a token (cookie or header), the API routes, the live event stream (`emit`), media files with byte ranges |
| `blender/loranze_core/routes.py` | every API route and the media files the studio may read |
| `blender/loranze_core/main.py` | run a job on Blender's main thread from another thread, and wait for its answer |
| `blender/loranze_core/shots.py` | Blender's window: which shot (or set, or character) is open, one thing at a time, every change undoable, the window watch, the AI's turns on a shot (scoped, held, fenced, one undo) |
| `blender/loranze_core/projects.py`, `library.py` | the project format (docs/PROJECT_FORMAT.md) and the shared library of characters and sets |
| `blender/loranze_core/story.py`, `characters.py`, `sets.py`, `animate.py`, `render.py` | the five stages (docs/PIPELINE.md) |
| `blender/loranze_core/voice.py`, `elevenlabs.py`, `rough.py` | the voice: ElevenLabs with word timings (the key from `~/Loranze/.env`), and a rough read with the Mac's own voice |
| `blender/loranze_core/ideas.py`, `trends.py` | "Surprise me": what's trending, scored and grouped, turned into video ideas by the AI |
| `blender/loranze_core/agent.py`, `briefs/` | running a Claude Code turn (stream, steps, cost, limits, sessions) and what the AI is told for each kind of turn |
| `blender/loranze_core/production.py`, `logs.py`, `connections.py` | what's running and what it cost (from the events), the logs, and the Connections checks |
| `blender/loranze_bridge` | inside Blender: the app start (`app.py`), the window, Loranze's look and the web panels (`window.py`, `theme.py`, `webpanel_mac.py`), and the commands that read and change a shot (`commands.py`: IDs, the manifest, changes, previews and picking, snapshots) |
| `blender/*.py` | the scripts Blenders with no window run: `build_character.py`, `new_set.py`, `assemble_shot.py`, `render_shot.py`, `join_shots.py` |
| `vendor/blender-mcp` | MCP for Blender (BlenderMCP) 2.4.1, unchanged (GPL-3.0-or-later): the AI's tools, its MCP server (run with `uv`) and its add-on, enabled in Loranze's Blender. See `vendor/blender-mcp/VENDORED.md` |
| `apps/studio` | the UI (React, built with Vite), and the shapes of what the core sends (`src/types.ts`) |
| `styles/<id>` | a style: STYLE.md (the look), story.md, director.md, its character template and kit |
| `formats/<id>` | a type of video (explainer, story short…): its length, pace, voice, hero frames and checks |
| `scripts/` | `build-mac-app.sh` (Loranze.app), `loranze-app` (the same from a checkout), `get_blender.py` (the checked download) |
| `~/Loranze` | projects, the library, logs, keys (`.env`), Loranze's own Blender preferences |

A video goes through five stages, Story → Characters → World → Animate → Studio (docs/PIPELINE.md).

## How it starts
1. `Loranze.app` runs Blender with Loranze's own preferences (`~/Loranze/blender-config`) and `loranze_bridge`.
2. The bridge covers the window with Loranze's start screen, makes BlenderMCP's port, and lays out the window.
3. `loranze_core` opens the studio's front door on 127.0.0.1 with a fresh token, marks work left running last time as
   interrupted, and starts writing down what happens.
4. The studio's panels are put in the window, and Loranze goes back to the video and shot that were open
   (`~/Loranze/.state/view.json`). BlenderMCP's server is made ready for the first AI turn.

## Threads: the one rule
Blender's data may only be touched on Blender's main thread, and Python shares one lock with Blender's drawing. So:
- **Anything that touches Blender** is a job handed to the main thread (`main.call`), done between frames.
- **Background threads only wait**: on a socket (the studio, ElevenLabs, the trends), or on another program (Claude
  Code, a hidden Blender). Nothing CPU-heavy runs on them: measured, it slowed playback from 20 to 5 fps.
- **Heavy work is another process**: building a character, making a set, assembling and rendering shots each run in a
  Blender with no window, one at a time, and are read back as files.
- **One thing at a time in Blender's window**: every shot operation holds one lock, in order, so opening a shot,
  changing it and an AI turn never interleave.

## Six rules
1. **The AI never changes the shot behind Loranze's back.** It uses BlenderMCP's tools in a turn Loranze starts, so
   every change is fenced, logged and undone as one step.
2. **One window, Blender's; Blender draws.** Loranze never copies the scene: Blender's own 3D view is in the middle,
   so what you see is what renders. The studio is inside the same window, around it: projects, shots and what's in the
   shot on the left, the timeline below, the inspector and the AI on the right (web views over areas Blender keeps
   free). Blender wears Loranze's colours, font, top bar and tool bar; full Blender is one click away. Closing the
   window quits Loranze, and the open shot is kept saved, so quitting is always safe.
3. **Select, then change only that.**
   - The selection is the same in both: click in Blender and the studio shows it; pick in the studio and Blender
     selects it. A timer on Blender's main thread looks at the window five times a second and pushes what moved on
     (selection, frame, changes made by hand, mode) to the studio as events.
   - The inspector edits the selection directly, or the AI gets one turn scoped to it.
   - A snapshot is taken first. The manifest is compared afterwards, and anything outside the scope is undone.
   - Loranze's Undo puts back its own last change (and anything done by hand since). Each Loranze change is also one
     step in Blender's Ctrl+Z.
4. **The AI is the user's Claude Code with BlenderMCP's tools** (scene info, look, Python in Blender, assets). Loranze
   adds its brief and the project's style, snapshots before each turn, and checks the scope afterwards. BlenderMCP
   works on whatever file Blender has open, so **a turn holds Blender's window on its shot**: until it ends, nothing
   may open another file; the studio is told "Loranze Agent is working on shot s3. Wait for it to finish, or stop it."
   If the turn opens another file itself, it is undone. Loranze never uses an API key: it removes `ANTHROPIC_*` from
   the AI's environment, so turns run on the user's subscription.
5. **The shot's structure is clear to people and to the AI.** Every object has a role (character, part, set, prop,
   helper, camera, light), guessed from Blender's collections and parents until someone sets it; the studio shows the
   shot by role or as Blender's layers, and its timeline follows characters and every kind of key.
6. **The project folder is the truth.** Every event goes through one place (`emit`): listeners write down what is
   being made (running work, progress, what finished, failed or was interrupted, money spent) in the project's
   `production/` folder, then the studio's panels hear it. Mission Control reads only that.

## Tests
`pnpm test` runs the Python tests (`blender/tests`): the core with stand-ins for Claude Code, ElevenLabs and Blender,
and the bridge's commands in a real Blender with no window (skipped if none is installed). `pnpm typecheck` checks the
studio.
