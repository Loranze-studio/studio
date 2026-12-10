# Roadmap

## Done
- **The bridge:** IDs, the scene list, changes, snapshots/undo, previews with an exact click map, keyframes; one
  Blender for the whole app, a checked install of Blender 4.5 LTS, Blender's output logged to
  `~/Loranze/logs/blender.log`.
- **One window: Loranze is Blender's window (2026-12-02):** Blender's own 3D view in the middle, the studio inside
  the same window around it (projects and what's in the shot left, timeline below, inspector and AI right), Blender
  in Loranze's colours, font, top bar and tool bar, its own preferences (no first-run setup); full Blender one click
  away. The selection, the frame and playback are the same everywhere; changes made by hand in Blender show in the
  studio. This replaced the studio's three.js copy of the scene, which could never look like Blender.
- **The shot's structure:** roles worked out from Blender's collections and parents (characters with their parts,
  the set, props, helpers), changeable in the inspector and by the AI; the object list by role or as Blender's
  layers, copies folded; a timeline by character, with every kind of key (bones, face shapes, shown / hidden, colour,
  settings, material).
- **Loranze Agent:** the user's own Claude Code changes the shot through Loranze's tools, scoped to what was selected,
  watched live in Blender's window, one undo per request (also one step in Blender's Ctrl+Z); it reads the whole
  picture (modifiers, materials, collections, world, the user's selection and view); a style brief per project
  (Toon Shorts first).
- **Proof:** two Toon Shorts made end to end in Blender by Loranze Agent ("The Old Pot"; part 1 of "The Prisoner Who
  Tunneled Into a Bank").

- **The flow, stage 1 (2026-12-02):** the five stages (Story → Characters → World → Animate → Studio, see
  docs/PIPELINE.md) on a stage bar with ticks and "needs"; the Story stage: a conversation with Loranze Agent (no
  tools) about the topic, the audience, the catch and three hooks, writing the script and the shot cards onto a board
  that covers Blender's 3D view; the board editable by hand, with its own undo. Project format 2.

## Next
0. **The flow, stages 2-5** (docs/PIPELINE.md): the shared library (`~/Loranze/library`: characters, sets, props,
   materials, textures, linked with relative paths; "change everywhere" or "just this video"; locking a finished
   video), then Characters (with their materials), World (with its textures), Animate (rigging, then shots from the
   cards) and Studio (play-through, audio, render).
1. **Render quality options:** Normal / Better / Best (samples, shadows, volumetric light, resolution), with a render
   progress bar ("frame 312 of 538 · 4 min left") and the time estimated before you start. Preview renders always fast.
2. **Characters:** faces read clean white (lit, never grey); proportions and arm lengths checked automatically against
   the style; brows that read at a distance.
3. **Camera:** in Toon Shorts the camera never stays still: every shot gets a creep, push or glide, and the AI checks it.
4. **Story → finished video:** the flow above, end to end: voice and music, the final MP4, timed and costed.
5. **The desktop app:** one download for Mac (Blender and Claude Code set up for you, Loranze's icon and name), then
   Windows (the studio's panels there use WebView2).
6. **2D:** Grease Pencil drawing in Blender's window, with Loranze's tool bar.
