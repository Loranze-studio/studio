# Loranze

**Blender for people who don't know Blender.** Pick a style, describe a video, and Loranze's AI builds it in Blender
for you: the story, the shots, the sets, the characters, the voice and the music. Then click anything in the preview
and change just that, by hand or by asking.

- **Free and open source** (GPL-3.0), and it runs on your own computer.
- **One window.** Loranze is Blender's own window, in Loranze's colours: the shot in the middle exactly as it will
  render, your projects and what's in the shot on the left, the timeline below, the inspector and the AI on the
  right. Click "Full Blender" any time for all of it.
- **The AI is your own Claude Code.** Loranze gives it the tools, the styles and the know-how, and it does the work in
  Blender.

> Status: early. Mac first (Apple Silicon); Windows next.

## How it fits together
```
Loranze app (UI + core) ──bridge──▶ Blender's window (the 3D view) + loranze_bridge add-on
        │
        └── runs your Claude Code ──BlenderMCP's tools──▶ Blender
```
- `apps/desktop`: the Electron app.
- `apps/studio`: the UI.
- `packages/core`: the project format and store.
- `packages/blender`: finds or installs Blender and talks to it.
- `packages/agent`: runs Claude Code sessions.
- `vendor/blender-mcp`: MCP for Blender (BlenderMCP), the tools the AI uses (GPL-3.0-or-later, unchanged).
- `packages/audio`: voice, music and sound.
- `packages/memory`: what a project has decided.
- `blender/`: the Python add-on that runs inside Blender, the app template and the themes.
- `styles/`: what a style looks like, and how the AI builds it.

The details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/ROADMAP.md](docs/ROADMAP.md), [docs/PROJECT_FORMAT.md](docs/PROJECT_FORMAT.md)
and [docs/BRIDGE_PROTOCOL.md](docs/BRIDGE_PROTOCOL.md).

## Requirements
- Blender 4.2 or later. 4.5 LTS is recommended, and the app can install it.
- [Claude Code](https://claude.com/claude-code), signed in. Loranze runs it as your AI. Check Anthropic's terms for your
  plan.
- Optional: an ElevenLabs key, for the voice. Put `ELEVENLABS_API_KEY=…` in `~/Loranze/.env`; it's never stored in
  a project or the repo.

## Licence
GPL-3.0-or-later. See [LICENSE](LICENSE). Blender is a trademark of the Blender Foundation; Loranze is not made by or
affiliated with it. Third-party assets and fonts keep their own licences ([NOTICE.md](NOTICE.md)).
