# Roadmap

## Done
- **Blender, hidden:** the bridge (IDs, the scene list, changes, snapshots/undo, previews with an exact click map,
  keyframes), one Blender for the whole app, a checked install of Blender 4.5 LTS, Blender's output logged to
  `~/Loranze/logs/blender.log`.
- **Live sync:** the studio's 3D view follows Blender as it changes (3D and Grease Pencil 2D), only what changed is
  sent.
- **The studio:** live through the shot camera or a free camera, Blender's keys and handles, inspector, object tree,
  a real timeline (keys you can add, drag and delete), render only when asked.
- **Loranze AI:** the user's own Claude Code changes the shot through Loranze's tools, scoped to what was clicked,
  watched live, one undo per request; a style brief per project (Toon Shorts first).
- **Proof:** two Toon Shorts made end to end in Blender by Loranze AI ("The Old Pot"; part 1 of "The Prisoner Who
  Tunneled Into a Bank").

## Next
1. **Render quality options:** Normal / Better / Best (samples, shadows, volumetric light, resolution), with a render
   progress bar ("frame 312 of 538 · 4 min left") and the time estimated before you start. Preview renders always fast.
2. **Characters:** faces read clean white (lit, never grey); proportions and arm lengths checked automatically against
   the style; brows that read at a distance.
3. **Camera:** in Toon Shorts the camera never stays still: every shot gets a creep, push or glide, and the AI checks it.
4. **Story → finished video:** one prompt to a storyboard, shots built by the AI, voice and music, the final MP4, timed
   and costed (step 5 of the plan).
5. **The desktop app:** one download for Mac (Blender and Claude Code set up for you), then Windows.
6. **2D:** a draw and erase tool for Grease Pencil in the studio.
