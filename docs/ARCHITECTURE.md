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
       ▼ (127.0.0.1 + token)           ▼ with Loranze's MCP tools
  Blender (hidden or shown)        Claude Code session (one per project)
  + loranze_bridge add-on          tools: mcp__loranze__* → core → bridge
```

| Part | Job |
|---|---|
| `blender/loranze_bridge` | inside Blender: IDs, the manifest, changes, previews and picking, snapshots (Python, GPL) |
| `packages/blender` | find or install Blender, start it hidden or shown, the bridge client, the `loranze-bridge` CLI |
| `packages/core` | the project format (docs/PROJECT_FORMAT.md), reading and writing projects, undo |
| `packages/agent` | start and resume Claude Code sessions, stream their steps, wait out usage limits |
| `packages/mcp` | the AI's tools; each goes through core to the bridge, scoped and checked |
| `packages/audio` | narration with word timings, music, sound effects |
| `packages/memory` | the decisions a project has made |
| `apps/studio` | the UI |
| `apps/desktop` | the Mac / Windows app: first-run checks, installing Blender, keys in the keychain |
| `styles/<id>` | a style: STYLE.md (the look), director.md (how the AI builds it), recipes (Blender snippets) |

## Three rules
1. **The AI never talks to Blender directly.** It uses Loranze's tools, so every change can be fenced, logged and
   undone.
2. **Hidden and shown are the same bridge.** "Show in Blender" saves the shot, stops the hidden Blender and opens
   the window on the same file. "Hide" does the reverse, and Loranze reloads what changed.
3. **Click, then change only that.**
   - A click reads `ids.png` → an object ID. The inspector edits it directly, or the AI gets one turn scoped to it.
   - A snapshot is taken first. The manifest is compared afterwards, and anything outside the scope is undone.
