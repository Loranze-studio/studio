# The Loranze pipeline: one flow from idea to render

Blender can do every part of making an animated video: modeling and sculpting, materials and textures, sets,
rigging, animation, lighting, rendering and editing. Loranze turns that into **one guided flow** for people who
don't know Blender, with Loranze Agent doing the work and the user steering:

```
 1 Story  ─▶  2 Characters  ─▶  3 World  ─▶  4 Animate  ─▶  5 Studio
 the idea      who's in it       where it      the shots      voice, music,
 and script    (+ their look)    happens       move           the render
                                 (+ textures)
```

Textures and materials aren't a stage of their own. They are made with the thing they belong to: a character's
skin and clothes in **Characters**, walls, floors and props in **World**.

## The stages

| # | Stage | The middle of the window | Loranze Agent | What it makes |
|---|---|---|---|---|
| 1 | **Story** | The board: brief, hooks, script, shot cards | Asks about the topic, the audience, the catch and the hook, then writes the script and splits it into scenes and shots | `story/brief.json` (+ `brief.md`), `story/storyboard.json` (+ `script.md`) |
| 2 | **Characters** | Blender's 3D view, one character at a time; the cast on the left | Builds each cast member in the style, with materials and textures. The user changes the look by clicking a part, or by asking | `cast/<id>`, or a link to `library/characters/<id>` |
| 3 | **World** | Blender's 3D view of a set; the sets on the left | Builds each set the script needs: layout, props, Poly Haven textures, light and sky | `sets/<id>`, or `library/sets/<id>`; materials in `library/materials` |
| 4 | **Animate** | Blender's 3D view of a shot, the timeline | Rigs the characters, then blocks each shot from its card: poses, faces, timing to the narration, camera | `shots/<id>/shot.blend`, which links its cast and set |
| 5 | **Studio** | Every shot in order, a play-through, the Render button | Voice, music and sound; fixes notes; renders at the quality chosen | `audio/`, `renders/final.mp4` |

### Rules for every stage
- **Guided, never locked.** The page bar across the top of the window has the project's pages in the work's order
  (Overview, then the five stages). Each stage tab shows its state: work running there, ready (✓), or still to do
  (its needs on hover). The Overview says what's next. The user can open any stage at any time.
- **Going back is safe.** If the story changes after shots exist, Loranze marks what's out of date. Nothing is deleted
  for you.
- **A stage is done** when the next stage has what it needs from it:
  - Story: a topic, a chosen hook, a script and at least one shot.
  - Characters: every cast id on the shot cards has a character.
  - World: every scene's set exists.
  - Animate: every shot card has a shot.
  - Studio: `renders/final.mp4` exists.
- In Characters, World and Animate, Loranze's usual rules hold (docs/ARCHITECTURE.md): select, then change only
  that; a snapshot before every change; one undo per request.
- **The window is an app** (the `frame` panel, docs/BRIDGE_PROTOCOL.md). Your projects, a project's Overview, Story
  and Studio fill the whole window. Characters, World and Animate are the editor: Blender's 3D view with the side
  panels and the timeline around it, under the page bar.

### 1 · Story (built)
A new video opens on a wizard of two steps.

**Step 1: find the topic.**
- "New video" needs no title. Loranze Agent asks what kind of videos you make (or takes "surprise me").
- It **searches the web** for what's doing well right now: similar shorts, questions people ask, topical hooks.
  Web search and reading pages are its only tools in this step (`blender/loranze_core/briefs/topic-brief.md`).
- It suggests about 5 topic cards on the board. Each has a title, the angle (the catch), the audience, why it should
  work, sources, and scores from 1 to 5 for **hook**, **style** (does it suit the project's style) and **demand**.
- Star the ones you like; asking for more or different keeps the starred ones.
- **Use this topic** names the video after it, fills in the brief's topic (plus the catch and audience, if still
  empty) and moves to step 2. "← Topics" goes back.

**Step 2: write the story.** The AI has **no tools** here. Picking a topic starts it straight away: Loranze Agent
**drafts the whole story in one go** (three hooks with the strongest picked, the script, every scene and shot), the way
MoneyPrinterTurbo writes its script in one click. The brief's **Requirements** (tone, style, must-haves) shape it, and
"Redraft the whole story" does it again from the brief. Then refine it in the chat or by hand.

**Step 3: the voice.** This is MoneyPrinterTurbo's step after the script: the narration comes before any picture,
and it becomes the clock.
- **Each speaker gets an ElevenLabs voice.** There's a sample button. The narrator defaults to ElevenLabs'
  explainer voices.
- **Record:** each line is spoken on its own, in the context of its neighbours, so it flows. The result is saved as
  `audio/lines/<id>.mp3` with the time of every word (`audio/timing.json`).
- **Only what changed is recorded again:** a new or edited line, or the lines of a speaker whose voice changed.
  Lines removed from the script lose their recordings.
- **The voice times the shots:** a shot with lines lasts as long as they take to say, plus a breath each.
- **Play the storyboard:** the cards in order, with the voice and word-by-word subtitles. You hear the pacing and
  the hook before any 3D.
- The key comes from `ELEVENLABS_API_KEY` in the environment or in `~/Loranze/.env`, never from a project or the
  repo. Open-source voices (Kokoro, Chatterbox) are the planned free option. It talks, and ends each answer that changes something with a
`loranze-story` block (JSON). Loranze checks the block (ids become slugs, unknown line ids are dropped, numbers
are clamped) and writes it to the board. The user edits the board by hand too. Every change, by the AI or by
hand, is snapshotted to `story/.history/<n>/`, which gives the Story its own Undo.

The conversation, from `blender/loranze_core/briefs/story-brief.md` plus the style's `story.md`:
1. Topic and audience.
2. The catch.
3. Three hook options for the first 2 seconds (the user picks or edits one).
4. Length.
5. The script.
6. Scenes and shots (about 3 s each, a camera note, the cast and the set).

The AI uses the project's one Claude session, so it still remembers the story when it builds the shots.

### 2 · Characters (planned)
- The cast comes from the shot cards' `cast` ids. Each has a turntable view in Blender's window.
- The AI builds the character from the style's director brief (`styles/<id>/director.md`): body, face marks, hair,
  clothes and their materials.
- The user clicks a part (shirt, hair, brows) and changes it in the inspector, or asks for a change.
- *Use from library* links an existing character in, instead of building a new one.

### 3 · World (planned)
- The sets come from the scenes' `set` ids. The AI builds each set from the scenes that happen there: layout, props
  (Poly Haven models), materials (Poly Haven textures, cached once in the library), the sun and the sky (HDRI).
- *Use from library* links an existing set, prop or material.

### 4 · Animate (planned; today's shot editing is its base)
- Rigging: the style's rig (for Toon Shorts, the standee rig: face-mark swaps and stick limbs; Rigify for
  full 3D characters).
- Each shot card becomes `shots/<id>/shot.blend`, linking its cast and set. The AI blocks the action from the card
  and the narration's word timings, then sets the camera from the card's note.

### 5 · Studio (planned)
- All shots in order with the narration, music and sound, played through.
- Notes go to the AI per shot. Then render, at Normal, Better or Best quality, with the time estimated first.
- Rendering locks the video (below), so it can't change by accident later.

## The shared library: reuse across videos

Characters, sets, props, materials and textures made for one video can be used in the next. They live once, in the
Loranze home:

```
~/Loranze/library/
  characters/<id>/  item.json  item.blend  thumb.png
  sets/<id>/        item.json  item.blend  thumb.png
  props/<id>/       item.json  item.blend  thumb.png
  materials/<id>/   item.json  item.blend  thumb.png     (one material per file)
  textures/<source>/<name>/   image files                 (e.g. Poly Haven, downloaded once)
  hdris/<name>.exr
```

`item.json`: `{ "id", "kind", "name", "style", "tags": [], "version": 3, "made_in": "<project id>", "updated" }`
(characters add `look` and `voice`).

- **Link, don't copy.** A shot links library `.blend` files with **relative paths**, so the whole `~/Loranze` folder
  can be moved or backed up as one. Library materials point at `library/textures` the same way.
- **A project records what it uses** in `loranze.json`:
  `"uses": [{ "kind": "character", "id": "pip", "from": "library", "version": 3 }]`
  (`from: "project"` means the project has its own copy).
- **Changing a library item inside a video asks each time:**
  - **Change everywhere.** The library item is updated and its version goes up. Other videos that use it show
    "Pip changed since you used it" and pick up the change when they are next opened.
  - **Just this video.** The item is copied into the project (`cast/`, `sets/` or `props/`), each shot's link is
    pointed at the copy, and the use becomes `from: "project"`. Other videos are untouched.
- **Locking a video** (at render, or on request) copies every library item it uses into the project, so a finished
  video never changes by accident.
- **Adding to the library.** Anything made in a project can be added with *Save to library*. New characters and
  sets go there by default, so they are ready for reuse.
- The AI reaches the library through Loranze's core, never directly (docs/ARCHITECTURE.md, rule 1).

## What's built
- **Built (2026-12-02):**
  - the stage bar and the stage ticks (replaced 2026-12-03 by the page bar);
  - the Story stage as a three-step wizard (topic with web research, story drafted in one go, voice with
    ElevenLabs and a play-through);
  - the centre panel in Blender's window (replaced 2026-12-03 by the app page);
  - project format 2.
- **Built (2026-12-03):** Loranze as an app inside Blender's window: the home page (new video, every project as a card
  with its picture, stages and what runs in it), each project's Overview (Mission Control: the stages, what's next,
  the shots, the script, the video, what runs now, finished work and the activity log, all read from `production/`),
  the page bar, and a light / dark switch for the studio and Blender together.
- **Built (2026-12-04):** the home page in two columns (Loranze and its menu on the left), the new-video form (the
  idea, 2D or 3D, a style from `styles/*/style.json`, frame, length, sound, rules: the idea, length and rules start
  the brief), a Light / Dark / System theme button, animations with Motion, and the studio's move to Tailwind
  (Home first; styles.css holds the screens not moved yet).
- **Built (2026-12-04, later):** Mission Control's Activity, Usage and Connections pages and the log viewer; and
  **types of video** (`formats/`): Explainer, Story short, Character comedy, Documentary, Cinematic, Product /
  promo and Animation. The new-video form asks for one; the AI is given its
  brief for the story, the characters and the shots; and the Board measures the story against it (words for the
  length, the pace, who speaks, hero frames) and lists the rest of its checklist for the reviews to come.
- **Next:** the library on disk and linking in the bridge, then Characters, World, Animate (on today's shot editing)
  and Studio. See docs/ROADMAP.md.
