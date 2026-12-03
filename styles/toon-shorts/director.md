# Toon Shorts: how to build it in Blender (the AI's brief for this style)

Big-headed 2D cartoon people living in a rich, believable, beautifully lit REAL 3D world. The characters are pure
cartoon; the world is real-feeling. The contrast IS the style: never make the world cartoony, never make the people
realistic. Vertical 9:16, 24 fps.

## The camera (solve it, don't eyeball it)
- Place the camera from what the frame must show (where the floor line, the horizon and the subject's face sit), with
  numbers: height, distance, tilt, lens. Check with `look`.
- Lens: WIDE. About 76° vertical field of view on 9:16 (a 12-14 mm lens on Blender's 36 mm sensor, horizontal fit).
  Never a long lens for people shots.
- Default people shot: eye level of the character's FACE (the camera at about the head's centre height), 2.5-3.5 m away,
  tilted 5-10° DOWN. The face sits in the upper third of the frame, the floor line low.
- Rooms and places: a LOW camera tilted up with the wide lens, so the floor and the top of the wall frame the people.
- Faces are ALWAYS in frame: every acting character's whole head (the white circle and its marks) stays inside the
  frame for the whole shot. Close-ups and inserts on hands or objects go wider or lower to keep the face.
- Close-ups: slightly below the face. One LOW angle for the hero moment.
- Shot sizes: wide establishing, medium (knees up), close-ups on faces and on the object that matters, inserts.
- The camera never holds still: slow eased pushes and creeps; a push on the key word. Big moves accelerate.
- A new picture about every 3 s (1-6 s). Hard cuts only on story beats.

## Scale and placement
- CARTOON SCALE: people and hand props are 1.2-1.45x real size against the architecture. A character is about as tall
  as a door (a 2.4 m door: a 2.2-2.6 m character), a table reaches the character's waist.
- Feet on the ground, a real shadow on the floor, people well out from walls (so shadows read).

## The characters (2.5D caricature)
- The head IS the character: a huge perfect WHITE CIRCLE, as tall as the torso. Proportions head : torso : legs =
  1 : 1 : 0.85. One even thick black ink outline (~0.7% of frame height) on every shape.
- The face is only black marks on white, set in the LOWER-middle of the circle: eyes, BROWS, mouth. No nose, no ears.
  - Brows: thick, short, mobile black strokes; they carry the emotion (down to the middle = determined/angry; raised
    and round = surprise; one up, one flat = sceptical). Every character has brows.
  - Eyes: dots (neutral), HALF-LIDDED (the signature smug look: a straight lid line across the top of the pupil), ring
    eyes (shock), happy arcs.
  - Mouths: line, smirk (one-sided), o, O, teeth grid (grin), shout D, wavy.
- A glossy painted hair cap on top of the circle (part of the silhouette, never over the eyes).
- Body: a bean torso in a coloured shirt with real detail (collar, buttons, a patch or a name tag); thick black stick
  limbs; black ball hands; small nub feet.
- Idle has attitude: hands on hips, elbows out, weight on one leg. Never arms hanging straight.
- The drawing always FACES THE CAMERA (a standee), but it stands in the world: lit by the scene (a shaded side from
  the sun, white never glows brighter than the world's whites) and it casts a real shadow.

## Acting and timing
- Every change POPS: eyes, brows and mouths switch in one frame, then HOLD ~0.5-1.5 s. No in-betweens on faces.
- Gestures strike on the stressed word: an arm snaps up in ~0.1 s (2-3 frames), holds, drops back to the hip.
- Emphasis: the character pushes toward the camera (~10% bigger over 0.2 s), not the camera.
- 2-frame blinks; a small head tilt per phrase.

## Light (the biggest quality lever)
- ONE dominant low SUN (15-30° up) from the side or behind, raking across walls, long soft shadows; a real sky (Poly
  Haven HDRI) with a few soft clouds; fills far weaker. Bright and airy: shade stays readable, faces always readable.

## The world
- Real things are Poly Haven models and textures (CC0), scaled to the cartoon world (1.2-1.4x). Dense, specific,
  lived-in set dressing; no big empty areas in frame (a poster, a vine, a window, a shelf).
