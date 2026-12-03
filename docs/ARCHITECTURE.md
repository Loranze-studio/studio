# Architecture

Loranze is a hub around Blender. **Blender does the 3D**: models, materials, light, animation, rendering. **Loranze
does everything around it**: projects, the story, shots and scenes, memory, styles, voice and music, the AI, and a
simple UI.

```
┌─ Loranze app (Electron) ─────────────────────────────────────────────┐
│ apps/studio  UI: projects · storyboard · shot viewer (click to pick) │
│              · inspector · timeline · AI chat                        │
│ core service: project store · snapshots/undo · Blender manager ·     │
│              agent runner · audio · memory                           │
└──────┬───────────────────────────────┬───────────────────────────────┘
       │ bridge protocol               │ runs the user's Claude Code
       ▼ (127.0.0.1 + token)           ▼ with BlenderMCP's tools
  Blender's window (the 3D view)   Claude Code session (one per project)
  + loranze_bridge add-on          tools: mcp__blender__* (MCP for Blender's server)
  + MCP for Blender's add-on ◀──────────── its own socket (127.0.0.1, a port of Loranze's own)
```

| Part | Job |
|---|---|
| `blender/loranze_bridge` | inside Blender: IDs, the manifest, changes, previews and picking, snapshots (Python) |
| `packages/blender` | find or install Blender, start it with its window (or hidden, for the CLI and tests), the bridge client, the `loranze-bridge` CLI |
| `packages/core` | the project format (docs/PROJECT_FORMAT.md), reading and writing projects, undo, the stages and the Story (docs/PIPELINE.md) |
| `packages/agent` | start and resume Claude Code sessions, stream their steps, wait out usage limits; a Blender turn (BlenderMCP's tools) or a story turn (no tools) |
| `vendor/blender-mcp` | MCP for Blender (BlenderMCP) 2.4.1, unchanged (GPL-3.0-or-later): the AI's tools, its MCP server (run with `uv`) and its add-on, enabled in Loranze's Blender. See `vendor/blender-mcp/VENDORED.md` |
| `packages/audio` | voices: ElevenLabs text to speech with word timings (the key from `~/Loranze/.env`); later music, sound effects and open-source voices |
| `packages/memory` | the decisions a project has made |
| `apps/studio` | the UI |
| `apps/desktop` | the Mac / Windows app: first-run checks, installing Blender, keys in the keychain |
| `styles/<id>` | a style: STYLE.md (the look), story.md (what makes a good story in it), director.md (how the AI builds it), recipes (Blender snippets) |
| `~/Loranze/library` | characters, sets, props, materials and textures shared by every project (planned: docs/PIPELINE.md) |

A video goes through five stages, Story → Characters → World → Animate → Studio (docs/PIPELINE.md). In Story the AI
has no tools: it answers with a `loranze-story` block, which the core checks and writes to the project's board.

## Six rules
1. **The AI never talks to Blender directly.** It uses Loranze's tools, so every change can be fenced, logged and
   undone.
2. **One window, Blender's; Blender draws.** Loranze never copies the scene: Blender's own 3D view is in the middle,
   so what you see is what renders (node materials, modifiers, Grease Pencil, EEVEE light). The studio is inside the
   same window, around it: projects, shots and what's in the shot on the left, the timeline below, the inspector
   and the AI on the right (web views over areas Blender keeps free). Blender wears Loranze's colours, font, top bar
   and tool bar; full Blender is one click away. Closing the window quits Loranze. (`LORANZE_HUB=0`: the studio in a
   browser instead, beside Blender's window.)
5. **The shot's structure is clear to people and to the AI.** Every object has a role (character, part, set, prop,
   helper, camera, light), guessed from Blender's collections and parents until someone sets it; the studio shows
   the shot by role or as Blender's layers, folds copies ("Steam_Puff ×9"), and its timeline follows characters and
   every kind of key (bones, face shapes, shown / hidden…). The AI reads the same structure, and keeps it tidy.
3. **Select, then change only that.**
   - The selection is the same in both: click in Blender and the studio shows it; pick in the studio and Blender
     selects it. The core asks Blender for its `state` several times a second and streams what moved on (selection,
     frame, changes made by hand) to the studio.
   - The inspector edits the selection directly, or the AI gets one turn scoped to it.
   - A snapshot is taken first. The manifest is compared afterwards, and anything outside the scope is undone.
   - Loranze's Undo puts back its own last change (and anything done by hand since). Each Loranze change is also one
     step in Blender's Ctrl+Z.
4. **The AI is the user's Claude Code with BlenderMCP's tools** (scene info, look, Python in Blender, assets). Loranze
   adds its brief and the project's style, snapshots before each turn, and checks the scope afterwards.
   BlenderMCP works on whatever file Blender has open, so **a turn holds Blender's window on its shot**: until it
   ends, nothing may open another file (another shot, a set, a character, Make again); the studio is told "Loranze
   AI is working on shot s3. Wait for it to finish, or stop it." If the turn opens another file itself, it is undone.
6. **The project folder is the truth.** What is being made (running work and its progress, what finished, failed or
   was interrupted, money spent) is written to the project's `production/` folder as it happens, from the events the
   stages already send; Mission Control reads only that. When Loranze starts, work left running is marked
   interrupted, and the window goes back to the video and shot that were open (`~/Loranze/.state/view.json`).
