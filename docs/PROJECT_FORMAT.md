# The Loranze project format (version 2)

A project is a folder ending in `.loranze`. Everything in it is a plain file: JSON, Markdown, `.blend`, audio,
images. You can read it, back it up and put it in git. How a project moves through its stages, and the shared
library its characters and sets can come from, are in [PIPELINE.md](PIPELINE.md).

```
My Video.loranze/
  loranze.json        format version, id, title, style, video type, frame (9:16 | 16:9 | 1:1), fps, stage, uses, created, options
  story/
    brief.json        the wizard's step, topic ideas, topic, audience, the catch, length, hook options, the chosen hook
    brief.md          the same, readable (written by Loranze)
    storyboard.json   scenes → shots, and the script's lines (below)
    script.md         the script, readable (written by Loranze)
    .history/<n>/     the story before each change, for undo
  cast/<id>/           this project's own characters (the rest are linked from the library: `uses`)
    character.json    name, look, voice
    character.blend   the character, linked into every shot it appears in
  sets/<id>/           this project's own sets
    set.json          name, what it is
    set.blend         the location and its props, linked into shots
  props/<id>/          this project's own props
  shots/<id>/
    shot.json         set, cast, timing, camera note, audio cues
    shot.blend        this shot: links the set and cast, adds camera, lights and animation
    manifest.json     the last scene list from the bridge
    previews/         frame.png, ids.png, ids.json, preview.mp4
    .history/<n>.blend  snapshots, for undo
  audio/
    lines/<line id>.mp3   each script line, spoken (the Voice step)
    timing.json           who speaks with which voice, and each line's recording: its words and their times
    music.mp3, sfx/
  production/          written by Loranze as the work happens (Mission Control reads it)
    state.json        running work (kind, stage, progress, what it's doing now), the last finished work (with how
                      long it ran and what the AI used), and `spent`: the AI's tokens in / out / cache, model turns,
                      time and money (all, by stage, by model, by tool), the voice's characters, render time
    events.jsonl      one line per thing that happened: work started, an AI step (with its tool), work ended (how it
                      ended, how long, the AI's tokens and cost), stage changed, story changed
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
{ "format": 2, "id": "p_…", "title": "Why the sky is blue", "style": "toon-shorts", "videoType": "explainer",
  "frame": "9:16", "fps": 24, "stage": "story",
  "uses": [ { "kind": "character", "id": "pip", "from": "library", "version": 3 } ],
  "created": "2026-12-01T10:00:00Z" }
```
- `stage`: `story` | `characters` | `world` | `animate` | `studio`, where the project is (any stage can be opened).
- `uses`: library items the project links (`from: "library"`) or has copied in (`from: "project"`).
- `options` (optional): what the new-video form asked for: `idea`, `dim` (`2d` | `3d`), `length` (seconds, 0 = let
  Loranze judge), `sound` (`voiceover`, `music`, `musicMood`, `sfx`) and `rules`. The idea, length and rules also
  start the story's brief. Music and sound effects are recorded here; nothing makes them yet.
- `videoType` (optional): the type of video, `formats/<id>/`. The **style** is the look; the **type** is the shape
  (who speaks, the pace, the word budget, what is checked). Any type works with any style. Videos made before types
  have none and follow their style alone.
- A type is `formats/<id>/`: `format.json` (`name`, `about`, `order`, `voice`: `narrator` | `characters` | `both`,
  `length` and `lengths` in seconds, `frame`, `pace` {`every`, `shortest`, `longest`} in seconds, `wordsPerSecond`
  [low, high], `heroFrames`, `approval`: the stages that wait for the user, `checks`: a checklist per stage), and the
  AI's prompts: `story.md` (writing the story), `characters.md` (designing the cast), `animate.md` (added to the
  prompt that acts each shot out in Animate: the pace, who leads, reactions, hero frames) and `director.md` (a short
  note for every other turn in Blender). Each is added after the style's.
- A style is `styles/<id>/`; its `style.json` (`name`, `about`, `dims`, `frame`, `colours`) is what the new-video form
  shows. A style without one isn't offered.
- **Format 1** projects have no `stage` or `uses`: they open on `animate` if they have shots (else `story`), and
  everything in them is their own.

## brief.json
```json
{ "topic": "Why the sky is blue", "audience": "curious kids", "catch": "Sunsets are the same light, the long way round.",
  "seconds": 60, "hooks": ["…", "…", "…"], "hook": "…",
  "step": "story",
  "topics": [ { "id": "sunset-colours", "title": "…", "angle": "…", "audience": "…", "why": "…",
                "scores": { "hook": 4, "style": 5, "demand": 3 }, "sources": ["https://…"], "starred": true } ] }
```
- `step`: the new-video wizard's step, `topic` (finding the topic) or `story`. A brief from before the wizard is on
  `story` if it has a topic.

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
- **Link, don't copy.** Shots link characters and sets from `cast/` and `sets/`, or from the shared library
  (`~/Loranze/library`, relative paths), so one change shows everywhere.
- **Loranze reads the manifest, not the `.blend` file.** Only the bridge opens Blender files.
- **Never in a project:** keys, passwords, or anything from someone else's video.
