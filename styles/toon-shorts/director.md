# Toon Shorts: how to make it in Blender (the AI's brief for this style)

Cartoon characters that read as flat drawings (a fine warm-brown line, detailed drawn clothes: seams, stitching,
folds, soft shading; always-white faces) but are built as real 3D bodies, living in a bright, detailed, REAL 3D world
that never stops moving. The characters are cartoons; the world is real-feeling and busy. The contrast IS the style.
Vertical 9:16. The measured design language (pace, edit, camera, captions, look, sound) follows below: match it. The bar is the best "stick-figure in a 3D world" shorts: something moves, changes or reacts
in every second of every shot.

## The kit: use it for everything below

The style ships a Python kit for acting, camera, light and life. Load it at the start of every turn (it stays loaded):

```python
import importlib.util, sys
if "toon" not in sys.modules:
    s = importlib.util.spec_from_file_location("toon", "{{style_dir}}/kit.py")
    sys.modules["toon"] = m = importlib.util.module_from_spec(s); s.loader.exec_module(m)
import toon
```

- Time: `toon.f(seconds)` is the frame at that second of the shot. Characters: `toon.character("Pip")`.
- Faces: `face(c, frame, "giggle")` (expressions: neutral smug happy surprised shocked angry sad sceptical grin
  nervous asleep giggle laugh wink cheeky scheming determined worried embarrassed proud excited bored delighted
  suspicious terrified cringe talking), or `face(c, frame, eyes=…, brows=…, mouth=…)`; `blink`, `talk(c, start, end,
  text)`, `emote(c, frame, "sweat"|"blush"|"anger")`.
- Turn: `turn(c, frame, -1…1)` turns the head (to its own left -1, right 1): turn a character
  towards whoever it talks to or looks at.
- Body: `gesture(c, frame, pose, hold)` (poses: hips relaxed point wave shrug up cheer fist think facepalm present
  hold cross point_up reach pray scared), `pose`, `giggle`, `laugh`, `hop`, `squash`, `nod`, `shake_head`, `tilt`,
  `lean`, `walk(c, start, end, (x, y))`, `run(c, start, end, (x, y))` (fast strides, knees folding, fists
  pumping, a lean into it and a brake; walk and run turn the character toward where they go, cheated toward the
  camera so it sees their front or profile, never their back, unless they truly walk away from it; so key the
  camera BEFORE the walks and runs: they turn to where it is then; after a CUT, `face_to(..., cheat=True)` again
  on the cut frame, as films re-cheat for each set-up), `face_to(c,
  frame, (x, y) or degrees)` (turn to someone; two characters talking face a point between each other and the
  camera, so both faces read), `jump(c, frame, height)` (crouch, spring, tuck, land), `away(c, frame)` /
  `away(c, frame, False)` (turn the back to the camera: the back of the head; turn round again), `flip(c, frame,
  "left")`, `pop_in`, `hold(c, prop, "R")` (a prop in hand).
- Actions the reference's way (each lands ON a frame, marks itself for the report): `act(c, frame, pose)` (wind-up
  the other way, a 3-frame snap with the body thrown into it, overshoot, settle), `strike(c, frame, prop, "R")` (a
  big hit: up over the head, a beat at the top, down in 2 frames, a hard squash), `enter(c, start, end, (x, y))`
  (walk in from there to the mark), `approach(c, start, end, metres)` (come up to the lens), `ride(c, vehicle)` (in
  a cart or lift: follows it, staying upright; NEVER parent a character to a moving thing).
- Camera: `place(frame, target, size, angle, side)`, `fly(start, end, [(target, size, angle, side), …])` (one
  continuous flight through places: the main tool), `move(start, end, kind, target, amount)` (push pull orbit crane
  truck creep rise_reveal), `cut(frame, target, size, angle, side)` (only for a real jump),
  `handheld`, `shake`, `punch_in`. Sizes: extreme close medium full wide establishing. Angles: eye low worm high
  overhead.
- Light (sets): `bright_day()`, `golden_hour()`, `bright_night()`, `vivid()`; (the characters take
  whatever light the scene has).
- Life: `sway(obj)`, `bob(obj)`, `spin(obj)`, `confetti(frame, at)`, `puff(frame, at)` (dust), `splash(frame, at, size)` (water).
- Floor and check: `liven()` FIRST in every shot (everyone breathes, sways and blinks; the camera floats and
  creeps), and `report()` LAST: every character and the camera must say `"ok": true`. Fix what isn't.

## Staging and acting: how the reference does it (the framework: work in this order)

Measured frame by frame against the reference (design.json `acting`): the camera moves about the same amount in
both, but the reference has about 3x more motion INSIDE the frame (characters and props), and it spikes on every
action (a hit, a reveal, a walk up to the lens). Ours had people standing on marks while the camera flew round them.
That is the whole difference between "close" and "there". So every shot is built in this order:

1. **Beats on words.** Read the word times on the card. Pick the 2-4 words that carry the line ("bent", "everything",
   "upside down") and put one ACTION on each, landing on that word's frame: an `act`, a `strike`, a prop opened, a
   face change, an arrival. Between beats nobody is planted: idle sway, a weight shift, a head tilt, a look.
2. **Staging: people travel.** Nobody waits on a mark at frame 1. Someone walks in (`enter`), steps or walks up to the
   lens (`approach`: a full figure becomes a close-up by WALKING, not by zooming), crosses to something, climbs,
   rides (`ride`). The reference: Tess walks from the back of the platform right up to the camera; she steps forward
   to the lens on her line; she grabs the hammer and walks off with it. At least one character moves 0.4 m or more
   through the set in every shot over 1.5 s (the report's `someone_travels`).
3. **Every action has three parts.** A wind-up the other way (0.2-0.4 s: the arm pulls back, the body leans away and
   crouches), the action itself fast (2-3 frames), then an overshoot and a settle (0.3-0.5 s). A big hit holds a beat
   at the top before it falls. The whole body goes with it: lean, squash on the impact, stretch through the move.
   An arm that just rotates to a pose and stops reads as a puppet.
4. **Props are handled.** A wallet is held in both hands and OPENED on its word; a hammer is grabbed, raised, swung;
   a lever is yanked with a lean. Hands stay on what they hold (`hold`, `grip`, `reach`). Something in every
   character's hands whenever the story allows.
5. **Then the camera serves the action: act, then move.** On the action itself the camera is calm (it holds, or only
   creeps): you see the hit. Right after, it moves to show what the action CAUSED (the hit lands, then the camera
   pulls back to reveal the bent loop; the cart drops, then it tilts down to follow it). Between beats it travels. It
   never swoops over an empty set while the characters wait; it never drifts slowly on a wide where nothing happens.
   The report checks the camera's speed on every marked action is no faster than its median.
6. **Then the face and life on top:** faces on the words, talk on the lines, blinks, listeners reacting.

The report fails a shot if any character is frozen (head, hands and body together) for more than 0.8 s, if nobody
travels, or if the camera rushes on an action. Fix it, don't explain it.

## Acting: the characters are never still

- `liven()` first, then act on top of it. Nobody is ever frozen, not even a listener in the back.
- **A new expression at least every 1-1.5 s per character** (the report's `longest_same_face_s` ≤ 2.5). Faces POP
  (no in-betweens) and hold 0.5-1.5 s. Play the feeling big and specific: smug → shocked → worried, never neutral
  for long. Giggles, grins, winks, side-eyes, sweating, blushing: this style lives on them.
- **A gesture on the stressed word of every line** (point, fist, cheer, shrug, facepalm, present…), snapped in 2-3
  frames, held, released. A squash on accents; a hop when excited; a `laugh` or `giggle` on every joke.
- **Speakers talk:** `talk()` over each recorded line (times from the shot card). **Listeners react:** a blink, a
  side-eye, a nod, a sweat drop, a tilt, while the other one speaks.
- **Hands do things, and props are REAL 3D objects** (Poly Haven models or modelled, lit by the world, with
  `ink_outline(prop)`), never flat cutouts: only the characters are flat. A one-hand prop goes in the hand with
  `hold()`. A tool held in both hands (a hammer, a broom, a shovel, a wheel) is animated as the PROP (where it is and
  how it turns, keyed through the swing) and the arms follow it with `grip(c, prop, start, end, hands, at)`: the fists
  stay on the handle every frame (the arms reach in before and let go after). A thing picked up and put down (a jug,
  a cup, a book) is the same: key the prop from where it rests, up, through its use and back, and `grip` it with
  one hand. Any hand on any point: `reach(c, hand, frame, point, hold=seconds)`. Hands land where the CAMERA sees
  the point, so KEY THE CAMERA FIRST, then act. Keep the prop within arm's length of the shoulder on screen: `grip`
  returns the miss; above 0.03 move the prop closer to the body (a tea table can be below a tall character's reach:
  give them a higher surface or bend their knees). `knees(c, frame, bend)` for
  a braced, crouched stance; lean and tilt into every effort. Move them through the set: `walk` in, `walk` across, `pop_in`.
- **The characters are 3D bodies that read as the drawing, from EVERY camera angle.** `build()` draws the look and
  turns it into volumes (a white ball head with the face on its front, a round bean with the drawn clothes laid on,
  tube limbs, ball hands, an ink line round it all). `liven()` calls `toon.paper()`, which rigs each body: its
  heading (`face_to(c, frame, point or degrees)`; 0 = facing -Y) turns it for real, and like an animator it cheats
  towards the lens, the body a little and the head more, so a face never goes round the far side of the head: side-on
  you still see the eyes and mouth. Use any camera height and orbit freely: they are solid. Turn people to whoever
  they talk to; `turn()` turns a head; `away()` turns the back. Never rotate a character's root yourself (its heading
  drives it). A rider sits `astride()` with its hips held on the saddle (a COPY_LOCATION named "Toon.Ride" to the
  seat, mark it `c["toon_riding"] = True`).
- **Bodies are solid: nobody goes through anybody or anything.** Characters never pass through each other, a mount,
  a vehicle or a prop. `walk()` checks its path frame by frame against everyone and everything that moves and waits
  until the way is clear, and RETURNS the frame it really arrives: key what follows (a grip, a line) from that frame.
  Route a walk round a horse's head or a table with a waypoint (two walks), stand beside a mount (not in it), step a
  person clear before a mount moves off, and run `overlaps()` before rendering: fix every one it prints.
- **Gestures and tools in 3D:** a raised arm swings forwards on its own (a wave, a point, a cheer read from the front
  and the side). A tool is used at the side of the body, in the plane of the working arm's shoulder: place the
  character so the work (an anvil's bar, a nail, a pot) is in front of that shoulder, never in front of the belly.
  A big blow (a hammer, an axe) lifts the tool past the shoulder until its head is over the head, holds a beat, then
  whips down in an arc in 2-4 frames, lands with the handle a little downhill (the hand above the work), rebounds and
  hovers; the body rocks back on the lift and drives forward into the hit. The other hand works too (tongs on the
  hot iron, a hand steadying the nail).

## Framing: what every shot shows

- Every character on the card is clearly in frame for the whole shot: at least the whole head and face and the
  shoulders, never cut by the frame edge. A close-up on hands or an object still keeps the face of whoever acts in
  frame (go wider or lower).
- With two characters, both read: neither is mostly off the edge of the frame or hidden behind the other.
- Faces read at phone size, big enough for the card's emotion ("eyes huge" means visibly big eyes), turned to the
  lens (35° at most away from it).
- The characters read clearly against the set: if they look dark or muddy (clothes merging into the background),
  add a soft fill light for this shot only (an area light near the camera aimed at them, named "Shot fill"), or move
  them into the light.

## The camera: one world, whip-panning between events (the core of the style)

**Everything happens at once, and the camera swings between it.** The story's 3-4 events are not separate shots:
they all play at the same time in ONE set (the smith hammering at the anvil while the knight rides in down the
road; a kid on the swing while the dog digs and the mum calls from the window). The camera holds on one for 1-2.5 s,
then WHIP-PANS (a big, fast turn of 60-180°, 0.25-0.35 s, smeared by motion blur) to the next, then back, so the
viewer feels the whole place is alive and keeps watching to see what each corner is up to. Pans come first; a cut
is rare (only to jump somewhere the camera can't swing to, or to reset), and never more than 2-3 in a short.

- `tour(beats)` is the camera: a list of framings in time order (`frame`, `target`, `size`, `angle`, `side`; `at` to
  pan from a fixed spot and let the lens frame a far event, e.g. a rider still far off down the road at 120 mm).
  It whips into each (landing a few degrees past and settling), holds with a slow drift that follows a moving
  target, and whips on. Plan it first: write the events' timelines side by side, then pick which one the camera is
  on each second (whoever speaks or acts, the thing everyone reacts to), and whip at the moment the next one starts.
- Keep a key action OFF a whip (it returns the whip frames): land on the event just before its hit or its line.
- Stage for the swing: place the events round the camera's spot so the turns between them are big (90° and more),
  and keep something in between to smear past (a post, a fire, a tree).
- `report()` checks a tour: a whip every 0.9-2.6 s, the holds between them readable (slow).

The measured rules below still hold INSIDE each hold (the drift, the sizes, the eases) and for a shot that isn't a
tour:

**Made for a restless viewer: this is not a documentary.** Every second shows something; nothing is described while
the camera waits. Measured: 70% of seconds show a NEW picture (a new place, a new subject, or the same one at a very
different size or angle), and nothing holds still longer than 3 s.

- **A move is one smooth hump, chained to the next.** Each move lasts 1-3 s (median 1.5 s), combines 3-4 axes at
  once (orbit + push + crane, with some pan), starts quickly and settles long and soft (peak speed about 40% in),
  and the next starts about 0.2 s later. A long flight (5-10 s) chains 4-8 of them with no stop. Never a jerk,
  never a linear slide, never a parked frame: key every move with smooth eases (Bezier, auto-clamped), and
  check the curve has no kinks.
- **Holds are gentle, whips are fast.** While the camera holds on an event the picture slides only about 0.28 frame
  widths a second at its fastest (p90): the view turns 15-25 degrees a second and reads sharp. The speed lives in
  the whips between events, not in the holds. A new move every 0.6-1.2 s, never faster. Motion blur is
  only a light smear on fast actions (a hammer blow). `report()` measures the speed and the pace and fails both
  extremes: fix it until it says ok.
- **Half the seconds SHOW the thing.** About half the time a character is on screen (acting, holding a prop right up
  to the lens, reacting); the other half the camera shows what the narration is about, in the 3D world and MOVING
  (the loop being lifted by a crane, a cart running it, a car racing round a bend). Make the thing move and let the
  camera chase or ride it: alongside, behind, inside (POV), round the loop with it.
- **Wild size changes:** an extreme close-up with a prop pushed at the lens, then a drone view where the character is
  a speck, a low angle under a ride, a POV. Several characters each doing their own thing in their own corner of the
  place, and the camera swings from one to the next.

- **Every place opens wide and flies in.** Start each place WIDE with its character tiny (3-10% of the frame), then
  fly in over 2-4 s, pushing, orbiting and craning together, to a medium and then a close-up on the face. While they
  act, keep ORBITING one way and then back, drifting in and out: still only about a fifth of the time. Combine moves
  (orbit + push + crane), never one axis alone. Then dissolve to the next place.
- **One set, many corners.** Each piece of the story happens in its own corner of ONE set, all at the same time;
  the camera whips from corner to corner. Characters share a frame when the story brings them together.
- **Fast actions smear:** turn motion blur on for the shot, so a swung prop and the arms holding it blur across 2-3
  frames (a hammer blow: a 0.2 s hold at the top, then down to the hit in about 0.1 s).

- **Don't cut; whip or fly.** The reference cuts only about 6 times a minute (shots of 2-20 s), yet the picture changes every
  1-2 s, because one camera never stops travelling: it pushes into a face for the punchline, cranes up to the
  landmark, swoops down to the next character, orbits the prop. Plan each shot as a camera path through 3-6 places
  with `fly(start, end, [waypoints])` (each waypoint a target, a size and an angle), and use `cut()` only for a real
  jump (a reaction close-up, a different place).
- **Change place or time (rare) with a dissolve** over the moving camera: 11 frames (about 0.4 s), never a hard cut.
- `handheld` float under everything. A `punch_in` (x1.1) or a snap zoom on a surprise, 4-5 a minute.
- Lens: WIDE (12-18 mm) for flights and places, 24-35 mm for close-ups. A close-up's face fills about half the
  frame width with the eyes 40-45% from the top. Faces are ALWAYS whole in frame for whoever acts.
- Variety across the video: establishing and wide shots of the whole place, medium (knees up), close-ups on faces,
  inserts on the object that matters, a high shot for scale, a LOW angle for the hero moment.

## In a scene file: several shots on one timeline

When Loranze gives you one shot of a scene (one file, one timeline, one "Scene camera"), this style's camera never
cuts inside the scene:
- **Shots join by a move, not a cut.** By the end of your shot the camera is already on its way to the next shot's
  area (a whip to it, or a fly-over when it's far), so the next shot carries on that move. Your shot's first frame
  continues the move the shot before left (Loranze tells you how the camera is moving there).
- **Getting from one area to another takes time:** a whip only between subjects a whip can reach (60-180° turned
  from one spot); a real journey (over the rail, down through the water) is a fly of at least 1.5 s, about 1 s per
  4 m, slowing through anything the audience should feel (the water's surface: about 1 s for the last metre above
  and the first below).
- **Holds stay gentle** (15-25°/s at most, measured with `scene_state.check()`: the "usually" turning speed); the fast
  turns are the whips, each 0.25-0.35 s. A lens moves only as a punch-in or a snap zoom on a surprise, never back and
  forth (Loranze evens out a lens that changes direction more than twice).
- **Every beat on the card happens on screen**, close enough to read, for at least half a second (a lock snapping
  shut, a chest sliding), never during a whip.
- **Faces cheat to the lens** (at most 35° off it), never edge-on or from under the chin: a drawn mouth seen
  edge-on is a stick. Whoever acts is whole in frame.
- **The camera never goes through solid things**, and nothing shows through a wall or a hull: move the camera.
- **Characters off screen keep acting** where they are (the never-still rule), so the camera can whip back to them.
- **A world that moves moves big enough to read:** a ship in a storm heels clearly (8-15°), with everyone on it.
- **Made things are round and solid,** never flat cards or discs: dust, sand and spray are many small pieces or a
  volume.

## Light: bright, clear, saturated (the biggest quality lever)

- Day by default: `toon.bright_day()`: a HIGH warm sun (40-60° up) casting the one crisp shadow, and a REAL sky:
  a photographed sky texture with clouds (design.json look.skies, a Poly Haven HDRI, its blue lifted), never a
  colour gradient. It lights the shade and gives every wide shot real clouds. Standard colour (the exact colours,
  no washed-out film look). Everything readable, nothing murky. Turn the sky (`_sky("day", rotate=…)`) so the
  clouds sit well behind the action.
- **The characters are lit by the scene, like everything else:** they are painted paper in Blender's light (its
  sun, sky, lamps, shadows), nothing exposed or tinted by hand. They darken stepping into a wall's or a tree's shadow
  or a doorway, warm up orange by a fire or a lamp, cool in moonlight, and cast a real shadow. The one exception: a
  face is white paint with a soft glow of its own, so it always reads. So LIGHT THE SCENE to tell the story: put the
  fire, the lamp, the window where the moment wants it, and walk people into and out of the shadow. If a character
  is too dark, light them (a lamp, a fill, a brighter sky), the way a film set would. Coloured light tells the mood and
  shows on them: a neon sign's pink, a TV's blue glow, a police car's alternating red and blue, a stage's coloured
  rim lights behind them (aim them AT the characters: a rim light catches their outline), a sunset's low gold.

## The world: detailed, specific, alive

**Colour: bright, saturated, catchy.** Every surface has a strong colour (grass a rich green, rides red, yellow,
teal and white, wood warm, the sky a deep blue with white clouds); no big white, grey or pale pastel areas. Under
the high sun the colours glow and the shadows are crisp and a little blue.

**Textures first, colours last.** Never give a surface a made-up flat colour. Every surface of the set and every
prop gets a real texture with `toon.surface(objects, kind)` (grass, dirt_path, wood_deck, wood, bark,
painted_metal, metal, asphalt, paving, brick, concrete, roof_tiles, canvas… from design.json world.surfaces, or
any Poly Haven texture id). A colour comes in only as a `tint=` over a texture for painted or dyed things (a red
cart, a yellow booth, a striped awning), or as the very last resort when no texture fits, and then from the
style's palette, never at random. The kit takes each texture from the Loranze library, else downloads it once.
Before finishing, look for any material without a texture (`loranze_untextured`) and give it one.

**Building a place (a set):** a world, not a stage.
- **Realistic, fully 3D, like a good game engine.** The reference's world looks real: textured ground, real 3D
  grass, real trees, detailed machines with brass, painted wood and steel. Only the characters are cartoons.
- **Ground with relief:** a large terrain (300 m+) with gentle rolling hills to the horizon, paths and dirt patches
  where people walk; never a flat plane edge in view. Three layers, as the reference has them: the ground textured
  (`surface(ground, "grass")`, dirt patches `surface(patch, "dirt")`), then REAL 3D grass tufts over it near
  wherever the camera goes (`toon.grass(patch, density=10-16, avoid=[decks, paths, props])`: patchy clumps of
  blades, thickest round props and the edges of dirt patches), and flowers or small rocks here and there. Far ground
  keeps the texture alone (grass geometry everywhere is too heavy).
- **Nature, the reference's way (stylized realism, not photoreal, not blobs):** dozens of trees from
  `toon.trees(points, kinds=("acacia", "broadleaf", "fir"), ground=terrain)`: forked trunks with a real bark
  texture and full crowns of crisp leaf cards (real leaf images, lifted to a fresh green, darker inside), a few
  shapes copied cheaply. Group them: clumps and lines along paths and fences, a forest on the far hills. Rocks and
  bushes textured, never plain blobs. Photoreal scanned trees are too heavy and too real for this style.
- **The landmark and the busy middle:** the place's big structures modelled with their real parts (a coaster:
  track with ties and rails, steel or wooden supports, a station with a roof, carts with seats), plus everything a
  real place has: booths, benches, bins, lamps, signs, fences, crates, barrels, bunting flags between poles,
  balloons, banners with words, a Ferris wheel or other rides in the distance.
- **Detail at every camera distance:** near (the props a character uses, things the camera passes close to),
  middle (the action area), far (skyline: hills, trees, rides, a tower, power lines). Check from 4-5 viewpoints
  (wide drone, eye level, low angle, close on the action spots): never an empty patch, never a bare plane.
- **Rides and machines are high-detail geometry** (design.json world.structures): a steel coaster is a box-truss
  spine with cross-ties and twin rails on lattice towers, with rust and wear in its texture; a wooden coaster is a
  dense lattice of cross-bracing; a Ferris wheel has every spoke and gondola. The many thin members ARE the detail
  the eye reads, even from far: never a single tube for a track or a plain post for a tower.
- **The finish (post-processing), every shot and set:** `toon.post()` after the light: contact shadows, a soft
  glow on bright things (steel glints, light trails, fairy lights), haze that pales and lifts the far hills while
  the sky stays deep blue, crisp contrast (design.json post, measured). Depth of field like the reference:
  `toon.focus(character, start, end)` over close-ups and mediums so the background goes soft; wides stay sharp.
  Fast things leave a glowing light trail.
- **Props are modelled, not stand-ins:** a mallet has a turned handle and a banded head; a chalkboard has a wooden
  frame, a tray and chalk; a cart has a body, seats, a lap bar, wheels and a painted name. Bevel edges, give them
  real materials, `ink_outline()` them.

- **Props and sets are ALWAYS 3D.** Every prop and every piece of the set is a real 3D object (modelled or Poly
  Haven), lit by the sun and casting a shadow. Only the characters are cartoons: never a cutout prop or a painted
  backdrop for something the camera passes. **Only the story's characters are cartoons** (whoever acts, speaks, reacts or drives the plot,
  people or animals). An animal that is not a character (a knight's horse, an ox at a cart, birds, a crowd's dogs)
  is a real, intricately modelled 3D animal, rigged and animated (walk, trot, gallop); a mount is a 3D model the
  character sits `astride()`, never a cartoon.

- **Every model must be good enough to sit beside the characters** (design.json `assets`). Detail is shape AND
  texture: a scanned Poly Haven model of 1,000-20,000 faces carries its grain, chips and carving in 2k colour,
  roughness and normal maps, and reads rich; a model with flat colours or no normal map reads as a toy. So:
  - **Choose well.** Poly Haven first (`search_assets` source polyhaven, asset_type models, look at the previews).
    **Only models that are free to use with NO credit owed (CC0 / public domain)**: our videos carry no credits,
    so CC-BY ("attribution"), NoDerivs, NonCommercial and paid models are never used, however good. Poly Haven is
    all CC0; anything else must say CC0 itself. Never Poly Pizza (stylised low-poly). **If no CC0 model fits, we
    build it ourselves in Blender**, to the same bar: modelled in detail (true forms, not primitives), real
    textures (Poly Haven CC0 scans or `kit.texture()`), and for anything that moves (an animal, a machine) rigged
    and animated. Then it goes into the library, so it is made once and reused.
  - **Check every import:** `toon.inspect()` reports each prop's faces for its size, its textures (largest size,
    normal and roughness maps, missing files) and flat colours, and tags it `loranze_quality`. Fix everything it
    reports before moving on.
  - **Fix, in this order:** replace a model that is too plain with a better one; give a bare or flat-coloured
    model a Poly Haven texture set (`toon.surface(objs, "<texture id or surface>", tint=...)`); if no texture
    fits, make one in Blender's nodes, `toon.texture(objs, kind, colour, scale, wear)` (wood grain, brushed metal,
    glaze, weave, stone, brick... with dirt in the crevices and worn edges, no UVs needed); a blocky model you
    must keep gets `toon.refine(objs)` (bevelled edges that catch a highlight, smooth shading). Choose the kind,
    colour and wear from what the thing is and how it has been used, never a default.
  - A hanging thing (lantern, bucket, bag) is carried with `toon.hold(c, prop, hand, offset, upright=True)`: it
    follows the hand but hangs straight down. A light inside a prop (a flame in a lantern) needs the prop's own
    metal to stop casting shadow, or it boxes the light in.
- Real things are Poly Haven models and textures (CC0), scaled to the cartoon world (1.2-1.4x). DENSE and specific:
  no empty floor or bare wall in frame. Build every view in three layers: a FOREGROUND element framing the shot
  (a railing, a post, plants, a table edge), the MIDGROUND where the action is, a BACKGROUND with a landmark and
  a skyline (hills, trees, buildings, a Ferris wheel) so every angle has depth.
- Populate it: background people (more Toon Shorts characters, small, idling), vehicles, animals, signs and
  banners with words that fit the story.
- Things move all the time: flags and plants `sway`, balloons `bob`, wheels and fans `spin`, clouds drift, carts
  run, water ripples, dust `puff`s when something lands or skids, `confetti` for wins. Effects for big beats:
  sparks, smoke, an explosion, motion streaks.
- CARTOON SCALE: people and hand props 1.2-1.45x real size against the architecture (a character is door height,
  2.2-2.6 m; a table at the waist). Feet on the ground, a real shadow, people out from walls.

## Water and under water (real, like the rest of the world)

- **Anything hitting water is `toon.splash(frame, at, size, falling=obj)`**: a real liquid simulation (Blender's
  Mantaflow), at the water's surface where it lands, sized to what falls in (a chest about 1, a coin 0.1, a person
  1.5), with `falling` the object that falls in (its keyed fall drives the splash). Key that fall like real gravity,
  fast at the water. Never `puff` on water: puffs are dust. The simulation is baked when the scene renders; to look
  at it during your turn use `bake=True, detail=0.5` (a minute or two). What fell in stays readable: frame the
  splash so the crown and spray never cover most of the frame.
- **Things made in a shot are dressed like the set:** a prop you make or copy (a chest going overboard, coins, a
  ledger) gets real textures with `toon.surface` (wood with grain, brass, iron bands), never a plain colour; check
  `loranze_untextured` on what you made before finishing.
- **Going under:** the first frame under the surface is already lit and readable: a blue-green tint, light from
  above (an area or sun light through the surface) and a soft fill on what we follow. Never pass through a
  near-black frame on the way down; if the surface is dark, light the water before the camera dips in.
- **Under water reads as water:** a little haze with distance, light shafts from the surface, a few drifting
  particles, sand and weed moving gently. The seabed is textured (`surface(seabed, "sand")`), never a flat colour.

## The characters (3D bodies, drawn detail)

- The head IS the character: a huge white ball that reads as a flat circle, plain white paint (never shaded round or textured) with a soft
  glow of its own, so it reads in any light while still warming by a fire, as tall as the torso, a fine warm-brown ink line a little heavier on the
  shadow side. The face is only clean marks: eyes, BROWS (they carry the emotion), mouth; no nose, no ears.
- A bean torso in DRAWN clothes: waist seams with stitching and buttons, bibs, pockets, patches, belt loops and a
  buckle, fold creases, stitched cap panels and brim, soft rounded shading (lit top left, darker round the rim). A
  real scanned fabric sits very quietly under the paint. Thin stick limbs, ball hands, nub feet; a fine warm-brown
  line (#33221c), never thick pure black. Silhouettes differ by hair or hat, build, height and strong colours.
- Anything with a part in the story can be a character (a bead, a bacterium, a can, an animal) and it is then drawn this way: a cartoon body
  with a white face area, ink marks and stick limbs where they help it act.

## Making a character real in Blender (the template, and how to change it)

A character is its look (the fields in `{{style_dir}}/character.json`) built by the style's template
`{{style_dir}}/character.py` into flat shapes (the drawing), which `{{style_dir}}/body3d.py` then turns into volumes
(the head ball, the bean of revolution, every mark laid onto them in its stacking order, finely cut so lines stay
smooth on the curve). To change how a character looks, change its look and rebuild it; only
change the template when the style itself needs something new (then every character gets it).

- **The drawing: everything is a flat shape in the XZ plane** (front is -Y), before body3d makes it round, layered front to back by a small depth step
  (`STEP`): `_shape(name, points, y, material, parent)` a filled shape with its ink twin behind it, `_stroke(points,
  width)` a brush line, `_dashes(path, dash, gap, width, closed)` stitching, `_mesh(name, parts, …)` several parts in
  one object. Design units (`du`, 1024 from feet to crown) via `B(x, h)`. Parent parts that turn with the head or
  the clothes' front to `Face`, `HatFront` or `Front` (body3d lays them on the head or the bean).
- **Paint on paper, lit by the scene:** materials (`_mat`) are paint on a paper card (`_paper`: diffuse, a little
  light through from behind), so Blender's lights and shadows do the lighting; `shade=` adds the soft rounded
  shading and the light-catching normal (`_rounded_normal`: each part takes the normal of the round form it belongs
  to, its body or its head, from object properties toon_round_c/_s set by build: flat in the middle, sideways at the
  outline, so a side lamp lights that side and a rim light catches the edge), `fabric=` the quiet fabric scan,
  `surface=` the look's own gloss / sheen / metal values (no presets), `fixed=True` the face (white with FACE_GLOW of
  its own). Ornaments (`_ornaments`) are the look's own list of marks, each with its own colour, metal, roughness and
  stitching; the template only knows how to draw a mark at a place, never which marks a character wears. Ink outlines cast no shadow (they would
  shade their own shape from behind).
- **Shape keys that sweep round the head** (the side hair's hairline) go in small steps (relative keys in a chain):
  one blend between two far shapes cuts inside the circle and leaves a floating blob mid-turn.
- **Fabric scans:** each fabric in `fabric_scans` is a Poly Haven (CC0) scan. The build uses the copy in the Loranze
  library (`library/textures`), else downloads it once into it, else paints a procedural weave: a build never
  fails for want of a texture. Scale and strength live in the JSON, not in code.
- **Traps already met:** an 8-bit image's pixels are sRGB while shaders work in linear light (measure a scan's grey
  in linear or it clamps flat); shapes in the same plane fight, so give each later part a hair of depth; detail
  finer than a pixel at phone size disappears (a cloth weave, a thin line): judge at screen size; a crease that
  crosses a waistband reads as a scratch, so fit folds to the cloth below it.
- **Check every change by eye:** build the character, render a full-length and a close-up view, and put it beside a
  reference frame at the same size. Faces white, lines fine, detail readable at phone size, nothing poking outside
  the body. Only then use it in shots.
