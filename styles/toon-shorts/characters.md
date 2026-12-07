# Toon Shorts: characters

**Who a character is and how it is drawn are two different things.** The story says who it is (a smug nanoplastic
bead, a nervous kid, a rival owner) and what it does. The design is how this style draws it: the flat cartoon (a
plain white face of simple marks, a bean body in drawn, detailed clothes, a fine warm-brown ink line) built as a real
3D body that still reads as the drawing: a white ball head with the face laid on its front, a round bean with every
drawn seam and stitch laid onto it, ball hands, rounded shoes, an ink line round it from any side. It stands and
turns in the real 3D world, casting a real shadow; its head is cheated towards the lens, so the face always reads. Design for the acting the story needs,
not just a costume. Props and the world are never drawn: they are real 3D objects.

- **The template:** a huge white circle head (about a third of the height, plain white: never shaded round or
  textured, with a soft glow of its own so it always reads), swappable face marks, a bean-shaped body in drawn clothes, stick arms and legs with joints,
  ball hands that can hold props, painted hair or a cap. Every character is built from it, so they belong together.
- **Silhouette and colour first:** tell them apart at a glance in a 9:16 phone frame, small in a wide shot: a
  different hair or hat shape, a different build and height, clearly different strong clothing colours (keep two
  characters' main colours far apart). Then one stand-out detail each (glasses, a moustache, a tie, a name tag, a cap).
- **Detail is drawn, not textured.** What makes this style's characters look rich is construction you could sew: a
  waist seam with stitching and buttons, a bib with a stitched edge, a pocket, a sewn-on patch, belt loops and a
  buckle, curved fold creases where cloth bunches, a cap with stitched panels and a stitched brim, soft rounded
  shading on every piece of cloth. The template draws all of it from the look: give each character the details that
  say who they are (`shirt.details`: bib, patch, pocket, tie, buttons, stripe, nametag).
- **Design the cloth and its decoration from who they are** (nothing is preset: you choose every value):
  - *Surface* (`shirt.gloss`, `shirt.sheen`, same for `lower`): what the cloth is made of, read by how it takes
    light. Rough working cloth stays at 0 (matte paint); polished cotton or silk has a little gloss; satin a lot;
    velvet, brushed wool and knits have sheen. Wealth and ceremony shine; work and poverty don't.
  - *Ornaments* (a list of marks): compose decoration from simple marks the way a costume designer would. Decide
    what the decoration SAYS first (rank, a festival, a clan, a craft, a home region), then build it: a border
    along the hem or neckline, a motif scattered over the chest, one emblem on the front. Combine marks for richer
    things (a wave with leaves along it is a vine, a ring with a star inside a crest, a band with dots a braid).
  - *Materials of the marks:* metal (gold, silver, brass) only where the character would own it: it mirrors the
    light and glints, so it draws the eye. Metal THREAD reads at roughness 0.35-0.5 (its fibres scatter the light);
    polished studs and buckles 0.15-0.25 only flash at the right angle and otherwise mirror the dark room. Thread
    or paint for everyday decoration. A mark has to be big enough to read on a phone: thin strokes want size 1.5+. Pick
    each mark's colour against the cloth (contrast for a bold border, a shade of the cloth for a quiet one).
  - *Restraint:* 1-3 ornament items for most people, more only for the grandest; the silhouette and colour still
    tell characters apart first. Two characters never share the same decoration.
- **Women and girls:** `outfit: "dress"` (one dress: a scooped neckline and a flared skirt with pleats),
  `hair.style: "long"` (a centre parting, locks framing the face onto the shoulders, the length falling behind to
  mid-back and over the back when they turn away), `extras: ["lashes"]`. Mix freely: long hair with a robe, a bun
  with a dress.
- **Knights and soldiers in armour:** `extras: ["helmet"]` draws an open steel helmet above the brows (a gold rim, a ridge and
  rivets that turn with the head) with a plume in `extra_colour` that always trails behind the face, whichever way they
  look. Pair it with a robe in the house colours (a surcoat) and a metal ornament on the chest (a cross, a star).
  The plume and the cap's brim are mirrored by the view rig: anything a hat sticks out to one side must follow the face.
- **Period and costume:** for history (samurai camps, castles, old armies, villages) dress them the period's way:
  `outfit: "robe"` (one long tunic, legs straight out under it, a crossed collar), a woven `shirt.pattern`
  (`pinstripe` for plain working robes, `lacing` for armour: rows of coloured bands studded with knots, `checks`),
  a `strap` across the chest or a `sash` with a bow (`shirt.details`), `hair.style: "topknot"` (strands, a forehead
  band with a stud, a knot pierced by a pin). Ordinary people get plain colours and a pattern; leaders get
  stronger colours and a sash.
- **Fabric:** pick `shirt.fabric` and `lower.fabric` for who they are (a worker: cotton shirt and denim; a smart
  rival: linen jacket and wool trousers; a sporty one: knit; a farmer: corduroy). The fabric is a real scanned cloth
  kept very quiet under the paint, so the clothes feel made of something without looking noisy.
- **Faces that act:** the attitude comes from brows and mouth. Pick a resting face that says who they are (smug
  half-lids and a smirk, eager raised brows and a smile, nervous sad brows and a wavy mouth); in the shots they
  will giggle, wink, laugh, sweat and blush, so keep the head clear (hair and hats above the brows).
- **A resting pose that reads:** hands on hips, a wave, a point. Avoid a pose that hides the hands in front of the
  body (crossed arms read as two balls on the belly).
- **Who is drawn as a cartoon, and who is real 3D:** only the characters who play a part in the story (who act,
  speak, react or drive the plot) get this cartoon design, people or animals (a talking dog, a lion with a part to
  play). Everything else is real, intricately modelled 3D: props, sets, vehicles and any animal that is not a
  character (a knight's horse, a cart's ox, birds, a crowd's dogs). A mount is a 3D model the character sits
  `astride()` (rigged, animated, textured). Never make a 3D thing cartoonish to make it easier.
- **Design it as a drawing, it is built as a body:** the look is drawn flat (front view) and `build()` turns it into
  volumes (`body3d.py`): the bean's silhouette from the front is exactly the drawn one, so design the front view.
  What sticks out to one side in the drawing (a plume, a ponytail) trails behind the head on the body. The back of
  the body shows the cloth's colour; the back of the head shows hair (or plain white when bald). `"form": "card"` in
  a look builds the old flat card instead (only when asked for).
- **Not a person?** The template only draws people for now. Get as close as it allows (a round build, a colour that
  says what it is, a cap or hair shape as a hint) and say in one short line what kind of character it really is
  (a bead, a microbe, an animal) so Loranze can build it properly later.
