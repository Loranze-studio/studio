# The Loranze project format (version 1)

A project is a folder ending in `.loranze`. Everything in it is a plain file: JSON, Markdown, `.blend`, audio,
images. You can read it, back it up and put it in git.

```
My Video.loranze/
  loranze.json        format version, id, title, style, frame (9:16 | 16:9 | 1:1), fps, created
  story/
    brief.md          what the video is, who it's for (from the user)
    script.md         the narration and lines
    storyboard.json   scenes → shots (below)
  cast/<id>/
    character.json    name, look, voice
    character.blend   the character, linked into every shot it appears in
  sets/<id>/
    set.json          name, what it is
    set.blend         the location and its props, linked into shots
  shots/<id>/
    shot.json         set, cast, timing, camera note, audio cues
    shot.blend        this shot: links the set and cast, adds camera, lights and animation
    manifest.json     the last scene list from the bridge
    previews/         frame.png, ids.png, ids.json, preview.mp4
    .history/<n>.blend  snapshots, for undo
  audio/
    narration.mp3, timing.json (word timings), music.mp3, sfx/
  memory/
    decisions.jsonl   one line per decision that must hold ("Pip is blue", "no on-screen text")
  agent/
    session           the Claude Code session ID for this project
    runs.jsonl        one line per AI turn: time, tokens, cost
    transcript.md
  renders/
    final.mp4
```

## loranze.json
```json
{ "format": 1, "id": "p_…", "title": "Why the sky is blue", "style": "toon-shorts",
  "frame": "9:16", "fps": 24, "created": "2026-12-01T10:00:00Z" }
```

## storyboard.json
```json
{ "scenes": [
  { "id": "s1", "title": "The courtyard", "set": "courtyard",
    "shots": [
      { "id": "s1-01", "seconds": 3.5, "what": "Pip points at the clay pot, smug.",
        "cast": ["pip"], "camera": "slow push-in, chest height", "lines": ["n1"] } ] } ],
  "lines": [ { "id": "n1", "who": "narrator", "text": "This pot is 300 years old." } ] }
```

## Rules
- **IDs are stable.** Scene, shot, cast and set IDs are short slugs, and they never change once made. Object IDs
  inside Blender files follow the bridge's rules (docs/BRIDGE_PROTOCOL.md).
- **Link, don't copy.** Shots link characters and sets from `cast/` and `sets/`, so one change shows everywhere.
- **Loranze reads the manifest, not the `.blend` file.** Only the bridge opens Blender files.
- **Never in a project:** keys, passwords, or anything from someone else's video.
