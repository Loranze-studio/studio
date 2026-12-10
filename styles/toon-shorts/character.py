# SPDX-License-Identifier: GPL-3.0-or-later
"""The Toon Shorts character template: one recipe every character is built from.

A character is a flat cartoon standee (every part a flat shape in the XZ plane, facing -Y), turned to the camera, in
flat unshaded paint (the exact colours, whatever the world's light) and casting a real shadow
(styles/toon-shorts/director.md). Shots animate it with styles/toon-shorts/kit.py. Each shape has an ink twin: a slightly
larger black copy just behind it, which is the outline. The structure is always the same, so Loranze, the AI and
the animation all know where everything is:

    <Name>                 empty, role "character": move it to move the character (turned to the camera)
      <Name>.Body          empty: leans the upper body
        Shirt, Collar.L/R, details (Buttons, Pocket, Tie, Stripe, NameTag), Lower (shorts/trousers/skirt)
        <Name>.Head        empty: tilts the head
          Head, Hair…, Glasses, Moustache, Hat
          face sets: Eyes_<kind>, Brows_<kind>, Mouth_<kind>  (one of each shown; switch with set_face)
        <Name>.Arm.L/R     empty at the shoulder (rotate to swing the arm)
          UpperArm, Sleeve, <Name>.Fore.L/R (empty at the elbow) → Forearm, Hand, <Name>.Hand.L/R (prop socket)
        face extras (hidden until an emote): Fx_sweat, Fx_blush, Fx_anger
      <Name>.Leg.L/R       empty at the hip (rotate about Y to swing the leg) → Leg, Foot

`build(spec)` makes one from a look (below); `set_face` and `set_pose` change the expression and the pose.
Units are metres; a character is about door height (2.2-2.6 m), cartoon scale.

spec: { "id", "name", "height": 1.0 (0.8-1.2), "build": "slim"|"regular"|"round",
        "hair": {"style": "bowl"|"side"|"spiky"|"bun"|"curly"|"bald", "colour": "#3b2416"},
        "shirt": {"colour": "#f2551e", "collar": "#ffffff" (optional), "sleeves": "short"|"long",
                  "details": ["buttons", "pocket", "tie", "stripe", "nametag"]},
        "lower": {"kind": "shorts"|"trousers"|"skirt", "colour": "#2b3a55"},
        "extras": ["glasses", "moustache", "cap" | "helmet"], "extra_colour": "#c0392b" (the cap, or the helmet's plume),
        "face": {"eyes": "dots", "brows": "flat", "mouth": "smirk"}, "pose": "hips" }
"""
import json
import math
import os

import bpy
from mathutils import Vector

# the vocabulary, shared with Loranze's core and the studio (character.json)
VOCAB = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "character.json")))
TEMPLATE = VOCAB["template"]
EYES, BROWS, MOUTHS, POSES = (tuple(VOCAB[k]) for k in ("eyes", "brows", "mouths", "poses"))
EXPRESSIONS = {k: tuple(v) for k, v in VOCAB["expressions"].items()}   # the style's acting: name -> (eyes, brows, mouth)
INK = 0.016          # outline width (m): the reference's line is fine, about 0.5% of a medium shot's height
STEP = 0.012         # how far apart the layers are, front to back
ROLE_PART = {"loranze_role": "part", "loranze_role_source": "set"}


# ---------- materials ----------

def _hex(c, default):
    c = (c or default).lstrip("#")
    if len(c) != 6:
        c = default.lstrip("#")
    srgb = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in srgb) + (1.0,)


# 2.5D shading, painted into the colour (never lit by the world): "cloth" darkens from the light corner (top left)
# to the shadow corner (bottom right) and carries a fine weave; "skin" keeps a soft grey crescent round the rim, away
# from the light. The reference's characters are flat cards with exactly this soft painted roundness.
SHADES = {"cloth": (0.6, 0.56, 0.72), "skin": (0.74, 0.73, 0.8), "denim": (0.62, 0.6, 0.72), "felt": (0.58, 0.52, 0.6),
          "hair": (0.55, 0.5, 0.5)}


def _fabric(nt, L, kind):
    """The texture painted inside a flat shape (in the shape's own space, metres), as a 0-1 multiplier: "cloth" a
    fine plain weave, fabric grain and soft folds; "denim" a diagonal twill with light flecks and folds; "felt" (a cap)
    a soft grain and a sheen; "hair" strand streaks. The shapes stay flat drawings: this is the paint, not light."""
    tc = _node(nt, "ShaderNodeTexCoord", -2600, -200)
    obj = tc.outputs["Object"]
    mul = []

    def wave(x, y, scale, rot=0.0, distort=0.0, lo=0.9, hi=1.0, kind_="BANDS", direction="X"):
        v = obj
        if rot:
            vr = _node(nt, "ShaderNodeVectorRotate", x - 200, y, rotation_type="Y_AXIS")
            vr.inputs["Angle"].default_value = rot
            L(obj, vr.inputs["Vector"])
            v = vr.outputs[0]
        w = _node(nt, "ShaderNodeTexWave", x, y, wave_type=kind_, bands_direction=direction)
        w.inputs["Scale"].default_value = scale
        w.inputs["Distortion"].default_value = distort
        w.inputs["Detail"].default_value = 1.0
        L(v, w.inputs["Vector"])
        mr = _node(nt, "ShaderNodeMapRange", x + 200, y, clamp=True)
        L(w.outputs["Fac"], mr.inputs["Value"])
        mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = lo, hi
        return mr.outputs["Result"]

    def noise(x, y, scale, lo, hi, a=0.35, b=0.65, detail=2.0):
        n = _node(nt, "ShaderNodeTexNoise", x, y)
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        L(obj, n.inputs["Vector"])
        mr = _node(nt, "ShaderNodeMapRange", x + 200, y, clamp=True)
        L(n.outputs["Fac"], mr.inputs["Value"])
        mr.inputs["From Min"].default_value, mr.inputs["From Max"].default_value = a, b
        mr.inputs["To Min"].default_value, mr.inputs["To Max"].default_value = lo, hi
        return mr.outputs["Result"]

    # sizes are for a 2.4 m character seen in a 9:16 frame: a weave about 1.2 cm, a twill about 1.8 cm, folds 30 cm
    if kind == "cloth":
        mul += [wave(-2300, 0, 26, lo=0.88, direction="X"), wave(-2300, -250, 26, lo=0.88, direction="Z"),
                noise(-2300, -500, 70, 0.9, 1.0), noise(-2300, -750, 3.2, 0.76, 1.0, 0.38, 0.68, 3.0)]
    elif kind == "denim":
        mul += [wave(-2300, 0, 17, rot=0.8, lo=0.78, direction="X"), noise(-2300, -250, 80, 0.88, 1.0),
                noise(-2300, -500, 3.0, 0.74, 1.0, 0.38, 0.68, 3.0)]
        fleck = noise(-2300, -750, 45, 1.0, 1.2, 0.6, 0.72, 1.0)   # the denim's light flecks
        mul.append(fleck)
    elif kind == "felt":
        mul += [noise(-2300, 0, 60, 0.86, 1.0), noise(-2300, -250, 4.0, 0.84, 1.0, 0.4, 0.7, 2.0)]
    elif kind == "hair":
        mul += [wave(-2300, 0, 22, distort=1.5, lo=0.95, direction="X")]
    out = None
    for i, m in enumerate(mul):
        if out is None:
            out = m
            continue
        k = _node(nt, "ShaderNodeMath", -1900, -200 * i, operation="MULTIPLY")
        L(out, k.inputs[0])
        L(m, k.inputs[1])
        out = k.outputs[0]
    return out


def _scan_image(fabric):
    """The real scanned fabric for `fabric` (character.json's fabric_scans): the copy already in the Loranze library
    (library/textures), else fetched once from Poly Haven (CC0) into it. None if it can't be had: the caller then
    paints its own procedural weave. Returns (image, tile_m, contrast, mean grey)."""
    spec = (VOCAB.get("fabric_scans") or {}).get(fabric)
    if not isinstance(spec, dict) or not spec.get("polyhaven"):
        return None
    pid = spec["polyhaven"]
    home = os.environ.get("LORANZE_HOME") or os.path.join(os.path.expanduser("~"), "Loranze")
    folder = os.path.join(home, "library", "textures")
    path = os.path.join(folder, f"{pid}_diff_1k.jpg")
    if not os.path.exists(path):
        try:
            import urllib.request
            req = lambda u: urllib.request.Request(u, headers={"User-Agent": "Loranze"})
            files = json.load(urllib.request.urlopen(req(f"https://api.polyhaven.com/files/{pid}"), timeout=20))
            url = files["Diffuse"]["1k"]["jpg"]["url"]
            os.makedirs(folder, exist_ok=True)
            data = urllib.request.urlopen(req(url), timeout=60).read()
            with open(path + ".part", "wb") as f:
                f.write(data)
            os.replace(path + ".part", path)
            print(f"[toon] fetched the {fabric} scan ({pid}) from Poly Haven")
        except Exception as e:   # offline or gone: the procedural weave stands in
            print(f"[toon] no {fabric} scan ({pid}): {e}; painting a procedural weave")
            return None
    key = f"Toon.Fabric.{pid}"
    img = bpy.data.images.get(key)
    if img is None:
        img = bpy.data.images.load(path)
        img.name = key
        img.colorspace_settings.name = "sRGB"
        img.pack()   # the character file carries its own fabric
    n = len(img.pixels) // 4
    import array
    a = array.array("f", [0.0]) * (n * 4)
    img.pixels.foreach_get(a)
    lin = lambda x: x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4   # an 8-bit image's pixels are sRGB;
    g = [0.2126 * lin(a[i]) + 0.7152 * lin(a[i + 1]) + 0.0722 * lin(a[i + 2])   # the shader sees linear light
         for i in range(0, len(a), 4 * 13)]
    grey = max(0.02, sum(g) / len(g))
    sd = max(1e-3, (sum((x / grey - 1) ** 2 for x in g) / len(g)) ** 0.5)   # the scan's own contrast
    return img, float(spec.get("tile_m", 1.6)), float(spec.get("strength", 0.13)) / sd, grey


def _scan_tex(nt, L, fabric):
    """The scanned fabric as a multiplier around 1 (its own grey removed, so the look's colour stays the
    colour), tiled in the shape's own space (metres, X across and Z up). None if there's no scan."""
    got = _scan_image(fabric)
    if not got:
        return None
    img, tile, contrast, grey = got
    tc = _node(nt, "ShaderNodeTexCoord", -2900, -200)
    mp = _node(nt, "ShaderNodeMapping", -2700, -200)
    L(tc.outputs["Object"], mp.inputs["Vector"])
    mp.inputs["Rotation"].default_value = (1.5708, 0, 0)   # the card's XZ plane onto the image's XY
    mp.inputs["Scale"].default_value = (1 / tile, 1 / tile, 1 / tile)
    it = _node(nt, "ShaderNodeTexImage", -2450, -200, image=img, interpolation="Cubic")
    L(mp.outputs["Vector"], it.inputs["Vector"])
    bw = _node(nt, "ShaderNodeRGBToBW", -2150, -200)
    L(it.outputs["Color"], bw.inputs["Color"])
    # (grey / mean - 1) * contrast + 1: the weave's light and dark around the paint colour
    a = _node(nt, "ShaderNodeMath", -1950, -200, operation="DIVIDE")
    L(bw.outputs["Val"], a.inputs[0]); a.inputs[1].default_value = grey
    b = _node(nt, "ShaderNodeMath", -1750, -200, operation="MULTIPLY_ADD")
    L(a.outputs[0], b.inputs[0]); b.inputs[1].default_value = contrast; b.inputs[2].default_value = 1 - contrast
    c = _node(nt, "ShaderNodeClamp", -1550, -200)
    L(b.outputs[0], c.inputs["Value"]); c.inputs["Min"].default_value = 0.4; c.inputs["Max"].default_value = 1.5
    return c.outputs[0]


# The characters are painted paper in the scene: Blender's own lights, shadows, sky and bounce light them like any
# other surface (a shadow darkens them, a fire warms them, the sky tints the shade), nothing exposed or tinted by hand.
# Paper lets a little light through, so a card lit from behind still glows a little.
PAPER_SHOW_THROUGH = 0.3   # how much of the light behind the card comes through it (thin paper)
FACE_GLOW = 0.45           # the face's own glow (white paint that reads in any light): the one thing not left to the scene


ROUND = 0.97  # how far the light-catching normal leans out at the very edge of the form a part belongs to (its body,
              # its head): nearly sideways, so a rim light behind catches the outline and a lamp to one side lights
              # that side, as on a round body. It leans with the cube of the distance from the middle, so most of the
              # drawing faces the camera and reads as flat paint. 0: a flat card.


def _rounded_normal(nt, L, bump=None):
    """The normal of the round form this part belongs to, in world space: every part records its form's centre and
    half-size in its own coordinates (object properties toon_round_c, toon_round_s, set by build), so a stripe or a
    stitch takes the light where it sits on the body, not as a little form of its own. `bump` (a height socket) adds
    stitches or a weave."""
    tc = _node(nt, "ShaderNodeTexCoord", -1500, -500)
    o = _node(nt, "ShaderNodeSeparateXYZ", -1350, -500)
    L(tc.outputs["Object"], o.inputs[0])
    cen = _node(nt, "ShaderNodeAttribute", -1500, -700, attribute_type="OBJECT", attribute_name="toon_round_c")
    siz = _node(nt, "ShaderNodeAttribute", -1500, -850, attribute_type="OBJECT", attribute_name="toon_round_s")
    c = _node(nt, "ShaderNodeSeparateXYZ", -1350, -700)
    sz = _node(nt, "ShaderNodeSeparateXYZ", -1350, -850)
    L(cen.outputs["Vector"], c.inputs[0]); L(siz.outputs["Vector"], sz.inputs[0])
    M = lambda op, x, y, a=None, b=None, v=None: _node(nt, "ShaderNodeMath", x, y, operation=op)
    t = []
    for i, (ax, cax, sax) in enumerate((("X", "X", "X"), ("Z", "Y", "Y"))):
        d = M("SUBTRACT", -1200, -500 - 150 * i); L(o.outputs[ax], d.inputs[0]); L(c.outputs[cax], d.inputs[1])
        h = M("MAXIMUM", -1200, -560 - 150 * i); L(sz.outputs[sax], h.inputs[0]); h.inputs[1].default_value = 1e-4
        q = M("DIVIDE", -1050, -500 - 150 * i); L(d.outputs[0], q.inputs[0]); L(h.outputs[0], q.inputs[1])
        qc = _node(nt, "ShaderNodeClamp", -980, -500 - 150 * i)
        L(q.outputs[0], qc.inputs["Value"]); qc.inputs["Min"].default_value, qc.inputs["Max"].default_value = -1.0, 1.0
        cube = M("POWER", -940, -500 - 150 * i); L(qc.outputs[0], cube.inputs[0]); cube.inputs[1].default_value = 3.0
        k = M("MULTIPLY", -900, -500 - 150 * i); L(cube.outputs[0], k.inputs[0]); k.inputs[1].default_value = ROUND
        cl = _node(nt, "ShaderNodeClamp", -760, -500 - 150 * i)
        L(k.outputs[0], cl.inputs["Value"]); cl.inputs["Min"].default_value, cl.inputs["Max"].default_value = -ROUND, ROUND
        t.append(cl)
    sq = []
    for i, cl in enumerate(t):
        p2 = M("MULTIPLY", -620, -600 - 80 * i); L(cl.outputs[0], p2.inputs[0]); L(cl.outputs[0], p2.inputs[1]); sq.append(p2)
    s2 = M("ADD", -500, -640); L(sq[0].outputs[0], s2.inputs[0]); L(sq[1].outputs[0], s2.inputs[1])
    rest = M("SUBTRACT", -400, -640); rest.inputs[0].default_value = 1.0; L(s2.outputs[0], rest.inputs[1])
    fl = M("MAXIMUM", -300, -640); L(rest.outputs[0], fl.inputs[0]); fl.inputs[1].default_value = 0.04
    y = M("SQRT", -200, -640); L(fl.outputs[0], y.inputs[0])
    ny = M("MULTIPLY", -100, -640); L(y.outputs[0], ny.inputs[0]); ny.inputs[1].default_value = -1.0   # the front is -Y
    n = _node(nt, "ShaderNodeCombineXYZ", 0, -560)
    L(t[0].outputs[0], n.inputs["X"]); L(ny.outputs[0], n.inputs["Y"]); L(t[1].outputs[0], n.inputs["Z"])
    tw = _node(nt, "ShaderNodeVectorTransform", 150, -560, vector_type="NORMAL", convert_from="OBJECT", convert_to="WORLD")
    L(n.outputs[0], tw.inputs[0])
    un = _node(nt, "ShaderNodeVectorMath", 300, -560, operation="NORMALIZE")
    L(tw.outputs[0], un.inputs[0])
    if bump is None:
        return un.outputs["Vector"]
    b = _node(nt, "ShaderNodeBump", 450, -560)
    b.inputs["Strength"].default_value = 0.6
    b.inputs["Distance"].default_value = 0.002
    L(bump, b.inputs["Height"]); L(un.outputs["Vector"], b.inputs["Normal"])
    return b.outputs["Normal"]


def _stitches(nt, L, scale=260.0):
    """Satin-stitch threads (a height): fine diagonal bands with a little irregularity, about 4 mm apart."""
    tc = _node(nt, "ShaderNodeTexCoord", -1300, -800)
    w = _node(nt, "ShaderNodeTexWave", -1100, -800, wave_type="BANDS", bands_direction="DIAGONAL", wave_profile="SIN")
    w.inputs["Scale"].default_value = scale
    w.inputs["Distortion"].default_value = 1.5
    w.inputs["Detail"].default_value = 1.0
    L(tc.outputs["Object"], w.inputs["Vector"])
    return w.outputs["Fac"]


def _paper(nt, L, colour, glow=0.0, surface=None, normal=None):
    """A painted paper surface of `colour`: lit from the front, a little from behind, plus `glow` of its own.
    `surface` (the look's values: gloss, sheen, metal, roughness, each 0-1) makes it a real cloth or metal surface;
    all 0 (or none) is plain paint. `normal` is the light-catching normal."""
    sf = {k: float(v) for k, v in (surface or {}).items() if isinstance(v, (int, float))}
    gloss, sheen, metal = sf.get("gloss", 0.0), sf.get("sheen", 0.0), sf.get("metal", 0.0)
    if gloss > 0 or sheen > 0 or metal > 0:
        front = _node(nt, "ShaderNodeBsdfPrincipled", 0, 300)
        L(colour, front.inputs["Base Color"])
        front.inputs["Roughness"].default_value = sf.get("roughness", 1.0 - 0.8 * gloss)
        front.inputs["Metallic"].default_value = metal
        front.inputs["Specular IOR Level"].default_value = max(gloss, 0.5 * metal)
        front.inputs["Sheen Weight"].default_value = sheen
        if normal is not None:
            L(normal, front.inputs["Normal"])
        if metal >= 0.5:   # metal lets no light through
            return front.outputs[0]
    else:
        front = _node(nt, "ShaderNodeBsdfDiffuse", 0, 160)
        L(colour, front.inputs["Color"])
        if normal is not None:
            L(normal, front.inputs["Normal"])
    back = _node(nt, "ShaderNodeBsdfTranslucent", 0, 0)
    L(colour, back.inputs["Color"])
    mix = _node(nt, "ShaderNodeMixShader", 160, 100)
    mix.inputs["Fac"].default_value = PAPER_SHOW_THROUGH
    L(front.outputs[0], mix.inputs[1]); L(back.outputs[0], mix.inputs[2])
    if not glow:
        return mix.outputs[0]
    em = _node(nt, "ShaderNodeEmission", 160, -120)
    L(colour, em.inputs["Color"]); em.inputs["Strength"].default_value = glow
    add = _node(nt, "ShaderNodeAddShader", 300, 60)
    L(mix.outputs[0], add.inputs[0]); L(em.outputs[0], add.inputs[1])
    return add.outputs[0]


def _ornament_mat(name, rgba, metal, roughness, stitched):
    """An ornament's material from its own values: its colour, how metallic, how rough, stitched or flat."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    L = nt.links.new
    rg = _node(nt, "ShaderNodeRGB", -300, 300)
    rg.outputs[0].default_value = rgba
    out = _node(nt, "ShaderNodeOutputMaterial", 540, 100)
    surface = dict(metal=metal, roughness=roughness, gloss=1.0 - roughness)
    L(_paper(nt, L, rg.outputs[0], surface=surface, normal=_rounded_normal(nt, L, _stitches(nt, L) if stitched else None)), out.inputs["Surface"])
    m.diffuse_color = rgba
    return m


def _mat(name, rgba, shade=None, fixed=False, fabric=None, surface=None, **_):
    """Cartoon paint on a paper card (_paper), lit by the scene like any surface. `shade` paints a soft 2.5D roundness
    into it ("cloth" or "skin", above) and gives it a rounded light-catching normal; `surface` its gloss, sheen, metal (_paper);
    `fixed` is the face: plain white with its own glow (FACE_GLOW)."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    L = nt.links.new
    if fixed:   # the face: plain white paint (never shaded round or textured), glowing a little so it always reads
        rg = _node(nt, "ShaderNodeRGB", -300, 100)
        rg.outputs[0].default_value = rgba
        out = _node(nt, "ShaderNodeOutputMaterial", 540, 100)
        L(_paper(nt, L, rg.outputs[0], FACE_GLOW), out.inputs["Surface"])
        m.diffuse_color = rgba
        return m
    paint = _node(nt, "ShaderNodeRGB", -420, 100)
    paint.outputs[0].default_value = rgba
    colour = paint.outputs[0]
    if shade in SHADES:
        # the shape's own 0-1 box (Generated): X across, Z up
        tc = _node(nt, "ShaderNodeTexCoord", -1900, 500)
        xyz = _node(nt, "ShaderNodeSeparateXYZ", -1700, 500)
        L(tc.outputs["Generated"], xyz.inputs[0])
        math_ = lambda op, x, y, a=None, b=None, c=None: _node(nt, "ShaderNodeMath", x, y, operation=op)
        if shade != "skin":
            t1 = math_("MULTIPLY_ADD", -1500, 560)
            L(xyz.outputs["X"], t1.inputs[0]); t1.inputs[1].default_value = 0.55; t1.inputs[2].default_value = 0.45
            t = math_("MULTIPLY_ADD", -1300, 560)
            L(xyz.outputs["Z"], t.inputs[0]); t.inputs[1].default_value = -0.45; L(t1.outputs[0], t.inputs[2])
            lo, hi = 0.45, 1.0
        else:
            comb = _node(nt, "ShaderNodeCombineXYZ", -1500, 560)
            L(xyz.outputs["X"], comb.inputs["X"]); L(xyz.outputs["Z"], comb.inputs["Y"])
            d = _node(nt, "ShaderNodeVectorMath", -1300, 560, operation="DISTANCE")
            L(comb.outputs[0], d.inputs[0]); d.inputs[1].default_value = (0.42, 0.6, 0)
            t = d
            lo, hi = 0.36, 0.72
        fac = _node(nt, "ShaderNodeMapRange", -1100, 560, clamp=True)
        L(t.outputs[0] if shade != "skin" else t.outputs["Value"], fac.inputs["Value"])
        fac.inputs["From Min"].default_value, fac.inputs["From Max"].default_value = lo, hi
        sm = _node(nt, "ShaderNodeMix", -900, 500, data_type="RGBA", blend_type="MIX")
        L(fac.outputs["Result"], sm.inputs["Factor"])
        sm.inputs["A"].default_value = (1, 1, 1, 1)
        sm.inputs["B"].default_value = SHADES[shade] + (1,)
        if shade == "skin":   # the sun's warm rim on the lit edge (top left), as the reference's heads have
            dc = _node(nt, "ShaderNodeVectorMath", -1300, 760, operation="DISTANCE")
            L(comb.outputs[0], dc.inputs[0]); dc.inputs[1].default_value = (0.5, 0.5, 0)
            edge = _node(nt, "ShaderNodeMapRange", -1100, 760, clamp=True)
            L(dc.outputs["Value"], edge.inputs["Value"])
            edge.inputs["From Min"].default_value, edge.inputs["From Max"].default_value = 0.4, 0.5
            side = _node(nt, "ShaderNodeMapRange", -1100, 960, clamp=True)
            L(xyz.outputs["X"], side.inputs["Value"])
            side.inputs["From Min"].default_value, side.inputs["From Max"].default_value = 0.5, 0.1
            rim = _node(nt, "ShaderNodeMath", -900, 860, operation="MULTIPLY")
            L(edge.outputs["Result"], rim.inputs[0]); L(side.outputs["Result"], rim.inputs[1])
            warm = _node(nt, "ShaderNodeMix", -750, 600, data_type="RGBA", blend_type="MIX")
            L(rim.outputs[0], warm.inputs["Factor"])
            L(sm.outputs["Result"], warm.inputs["A"])
            warm.inputs["B"].default_value = (1.0, 0.62, 0.32, 1)
            sm = warm
        if shade != "skin":   # the rounded volume: a soft shadow round the rim, heaviest away from the light
            comb2 = _node(nt, "ShaderNodeCombineXYZ", -1500, 300)
            L(xyz.outputs["X"], comb2.inputs["X"]); L(xyz.outputs["Z"], comb2.inputs["Y"])
            dr = _node(nt, "ShaderNodeVectorMath", -1300, 300, operation="DISTANCE")
            L(comb2.outputs[0], dr.inputs[0]); dr.inputs[1].default_value = (0.4, 0.62, 0)
            rim = _node(nt, "ShaderNodeMapRange", -1100, 300, clamp=True)
            L(dr.outputs["Value"], rim.inputs["Value"])
            rim.inputs["From Min"].default_value, rim.inputs["From Max"].default_value = 0.3, 0.72
            rim.inputs["To Max"].default_value = 1.0
            rm = _node(nt, "ShaderNodeMix", -850, 300, data_type="RGBA", blend_type="MIX")
            L(rim.outputs["Result"], rm.inputs["Factor"])
            L(sm.outputs["Result"], rm.inputs["A"])
            rm.inputs["B"].default_value = tuple(c * 0.62 for c in SHADES[shade]) + (1,)
            sm = rm
            # and a soft light on the lit shoulder (top left)
            dl = _node(nt, "ShaderNodeVectorMath", -1300, 100, operation="DISTANCE")
            L(comb2.outputs[0], dl.inputs[0]); dl.inputs[1].default_value = (0.25, 0.85, 0)
            lit = _node(nt, "ShaderNodeMapRange", -1100, 100, clamp=True)
            L(dl.outputs["Value"], lit.inputs["Value"])
            lit.inputs["From Min"].default_value, lit.inputs["From Max"].default_value = 0.0, 0.35
            lit.inputs["To Min"].default_value, lit.inputs["To Max"].default_value = 0.35, 0.0
            lm = _node(nt, "ShaderNodeMix", -800, 120, data_type="RGBA", blend_type="SCREEN")
            L(lit.outputs["Result"], lm.inputs["Factor"])
            L(sm.outputs["Result"], lm.inputs["A"])
            lm.inputs["B"].default_value = (1, 0.97, 0.9, 1)
            sm = lm
        if shade != "skin":   # the fabric's texture, painted in
            tex = (_scan_tex(nt, L, fabric) if fabric else None) or _fabric(nt, L, shade)
            mw = _node(nt, "ShaderNodeMix", -700, 500, data_type="RGBA", blend_type="MULTIPLY")
            mw.inputs["Factor"].default_value = 1.0
            L(sm.outputs["Result"], mw.inputs["A"])
            L(tex, mw.inputs["B"])
            sm = mw
        sh = _node(nt, "ShaderNodeMix", -300, 300, data_type="RGBA", blend_type="MULTIPLY")
        sh.inputs["Factor"].default_value = 1.0
        L(colour, sh.inputs["A"]); L(sm.outputs["Result"], sh.inputs["B"])
        colour = sh.outputs["Result"]
    out = _node(nt, "ShaderNodeOutputMaterial", 440, 100)
    normal = _rounded_normal(nt, L) if shade in SHADES and shade != "skin" else None
    L(_paper(nt, L, colour, surface=surface, normal=normal), out.inputs["Surface"])
    m.diffuse_color = rgba
    return m


def _node(nt, kind, x, y, **props):
    n = nt.nodes.new(kind)
    n.location = (x, y)
    for k, v in props.items():
        setattr(n, k, v)
    return n


# ---------- flat shapes (in the XZ plane, front = -Y) ----------

def _ellipse(cx, cz, rx, rz, n=64, a0=0.0, a1=2 * math.pi):
    full = abs(a1 - a0 - 2 * math.pi) < 1e-6
    k = n if full else n + 1
    return [(cx + rx * math.cos(a0 + (a1 - a0) * i / n), cz + rz * math.sin(a0 + (a1 - a0) * i / n)) for i in range(k)]


def _offset(pts, d):
    """The outline of a closed shape pushed out by d (its ink twin); d may be a function of the point (x, z), for a
    brush line that swells and thins."""
    n = len(pts)
    area = sum(pts[i][0] * pts[(i + 1) % n][1] - pts[(i + 1) % n][0] * pts[i][1] for i in range(n))
    s = 1 if area > 0 else -1   # counter-clockwise: outward is to the right of each edge
    out = []
    for i in range(n):
        p0, p1, p2 = Vector(pts[i - 1]), Vector(pts[i]), Vector(pts[(i + 1) % n])
        e0, e1 = (p1 - p0).normalized(), (p2 - p1).normalized()
        n0, n1 = Vector((e0.y, -e0.x)) * s, Vector((e1.y, -e1.x)) * s
        m = n0 + n1
        if m.length < 1e-6:
            m = n1
        m.normalize()
        k = min(3.0, 1.0 / max(0.3, m.dot(n1)))   # mitre, capped at sharp corners
        q = p1 + m * (d(p1.x, p1.y) if callable(d) else d) * k
        out.append((q.x, q.y))
    return out


def _wobble(x, z):
    """A hand-drawn line's swell and thin, 0.75-1.25, the same wherever the same point is drawn."""
    return 1.0 + 0.25 * math.sin(x * 31.0 + z * 17.0) * math.sin(x * 11.0 - z * 37.0 + 1.3)


_EVEN = [False]   # face marks are drawn with an even, clean line (no brush wobble: teeth and eyes stay crisp)


def _stroke(pts, w):
    """A thick line through points, with round ends: (vertices, faces) in 2D. The width swells and thins a little
    along it, like a brush."""
    verts, faces = [], []
    w0 = w
    for i, p in enumerate(pts):
        w = w0 if _EVEN[0] else w0 * (0.85 + 0.3 * (_wobble(*p) - 0.75) * 2)
        a = Vector(pts[max(i - 1, 0)])
        b = Vector(pts[min(i + 1, len(pts) - 1)])
        t = (b - a).normalized()
        nrm = Vector((-t.y, t.x)) * (w / 2)
        q = Vector(p)
        verts += [tuple(q + nrm), tuple(q - nrm)]
        if i:
            j = 2 * i
            faces.append((j - 2, j - 1, j + 1, j))
    w = w0
    for p in (pts[0], pts[-1]):   # round caps
        c = len(verts)
        verts += [p] + [(p[0] + w / 2 * math.cos(2 * math.pi * k / 12), p[1] + w / 2 * math.sin(2 * math.pi * k / 12)) for k in range(12)]
        faces += [(c, c + 1 + k, c + 1 + (k + 1) % 12) for k in range(12)]
    return verts, faces


def _mesh(name, parts, y, mat, parent, hide=False, mats=None):
    """A flat mesh at depth y from parts: each part is ("poly", points) or ("raw", verts, faces) or
    ("ring", cx, cz, r_out, r_in). `mats`: a material per part (else `mat` for all)."""
    verts, faces, fmat = [], [], []
    slots = []
    y0 = y
    for k, part in enumerate(parts):
        m = (mats[k] if mats else mat)
        if m not in slots:
            slots.append(m)
        mi = slots.index(m)
        c = len(verts)
        y = y0 - k * 0.0005 if mats else y0   # several colours in one shape: each later part a hair nearer the front
        if part[0] == "poly":
            pts = part[1]
            verts += [(x, y, z) for x, z in pts]
            faces.append(tuple(range(c, c + len(pts))))
            fmat.append(mi)
        elif part[0] == "raw":
            verts += [(x, y, z) for x, z in part[1]]
            for f in part[2]:
                faces.append(tuple(c + i for i in f))
                fmat.append(mi)
        elif part[0] == "ring":
            _, cx, cz, ro, ri = part
            n = 48
            for i in range(n):
                a = 2 * math.pi * i / n
                verts += [(cx + ro * math.cos(a), y, cz + ro * math.sin(a)), (cx + ri * math.cos(a), y, cz + ri * math.sin(a))]
            for i in range(n):
                j = (i + 1) % n
                faces.append((c + 2 * i, c + 2 * j, c + 2 * j + 1, c + 2 * i + 1))
                fmat.append(mi)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    for m in slots:
        me.materials.append(m)
    for poly, mi in zip(me.polygons, fmat):
        poly.material_index = mi
    me.update()
    ob = bpy.data.objects.new(name, me)
    _COL[0].objects.link(ob)
    ob.parent = parent
    for k, v in ROLE_PART.items():
        ob[k] = v
    ob.hide_render = ob.hide_viewport = hide
    return ob


def _shape(name, pts, y, mat, parent, ink=True, hide=False, w=None):
    """A filled shape and, just behind it, its ink twin (`w`: the ink's width, else INK)."""
    ob = _mesh(name, [("poly", pts)], y, mat, parent, hide)
    if ink:
        base = (w or INK) * 0.68   # a fine line: the inner detail (seams, stitching, folds) must read through it
        ink_ = _mesh(f"{name}_ink", [("poly", _offset(pts, lambda x, z: base * _wobble(x, z)))], y + STEP / 3, _M["ink"], parent, hide)
        ink_.visible_shadow = False   # the outline is drawn, not a body: it never shades its own shape from behind
    return ob


def _empty(name, loc, parent):
    ob = bpy.data.objects.new(name, None)
    ob.empty_display_type = "PLAIN_AXES"
    ob.empty_display_size = 0.08
    _COL[0].objects.link(ob)
    ob.parent = parent
    ob.location = loc
    ob["loranze_role"] = "helper"
    ob["loranze_role_source"] = "set"
    return ob


_COL = [None]
_M = {}


# ---------- the parts ----------

def _hair(spec, head, cx, cz, r, y):
    style = (spec.get("hair") or {}).get("style", "bowl")
    if style == "bald":
        return
    hair, hi = _M["hair"], _M["hair_hi"]
    R = r * 1.05
    if style in ("bowl", "side", "bun"):
        fringe = cz + r * (0.38 if style == "bowl" else 0.3)
        a0 = math.asin(max(-1, min(1, (fringe - cz) / R)))
        top = _ellipse(cx, cz, R, R, 40, a0, math.pi - a0)
        if style == "side":   # a side parting: the fringe sweeps down to one side
            pts = top + [(cx - R * 0.55, fringe - r * 0.08), (cx + R * 0.2, fringe + r * 0.12)]
        else:
            pts = top
        if style == "bun":
            _shape("Hair.Bun", _ellipse(cx, cz + R * 1.08, r * 0.34, r * 0.3, 40), y + STEP * 0.5, hair, head)
        _shape("Hair", pts, y, hair, head)
    elif style == "spiky":
        a0 = math.asin(0.3)
        base = _ellipse(cx, cz, R, R, 8, a0, math.pi - a0)
        spikes = []
        for i, (px, pz) in enumerate(base):
            spikes.append((px, pz))
            if i < len(base) - 1:
                qx, qz = base[i + 1]
                mx, mz = (px + qx) / 2, (pz + qz) / 2
                d = Vector((mx - cx, mz - cz)).normalized() * r * 0.32
                spikes.append((mx + d.x, mz + d.y))
        _shape("Hair", spikes, y, hair, head)
    elif style == "topknot":
        # the reference's period hair: a dark cap of hair drawn in strands down to a straight hairline, a band across
        # the forehead with a metal stud, and a little knot on the crown pierced by a pin
        fringe = cz + r * 0.4
        a0 = math.asin(max(-1, min(1, (fringe - cz) / R)))
        _shape("Hair", _ellipse(cx, cz, R, R, 40, a0, math.pi - a0), y, hair, head)
        strands = []
        for k in range(-4, 5):
            x1 = cx + k * R * 0.19
            z1 = cz + math.sqrt(max(0.0, R * R - (x1 - cx) ** 2)) * 0.96
            strands.append(("raw", *_stroke(_quad((cx + k * R * 0.05, cz + R * 0.98), (cx + k * R * 0.14, (z1 + fringe) / 2 + r * 0.12), (x1, fringe + r * 0.03), 8), r * 0.022)))
        _mesh("Hair.Strands", strands, y - STEP * 0.4, hi, head)
        band = []
        for zz in (fringe - r * 0.035, fringe + r * 0.075):
            hw = math.sqrt(max(0.0, R * R - (zz - cz) ** 2)) * 0.995
            band.append((hw, zz))
        (w0, z0_), (w1, z1_) = band
        _shape("Hair.Band", [(-w0, z0_), (w0, z0_), (w1, z1_), (-w1, z1_)], y - STEP * 0.6, _M["ink"], head, ink=False)
        _mesh("Hair.Stud", [("poly", _ellipse(cx, (z0_ + z1_) / 2, r * 0.05, r * 0.045, 16))], y - STEP * 0.8, _M["gold"], head)
        kz = cz + R * 0.98 + r * 0.1
        _shape("Hair.Knot", _ellipse(cx, kz, r * 0.15, r * 0.12, 32), y + STEP * 0.5, hair, head)
        _shape("Hair.Pin", [(cx - r * 0.3, kz - r * 0.025), (cx + r * 0.3, kz - r * 0.025), (cx + r * 0.3, kz + r * 0.025), (cx - r * 0.3, kz + r * 0.025)], y + STEP * 0.2, _M["gold"], head, w=INK * 0.8)
        for sx in (-1, 1):
            _mesh(f"Hair.Pin.End{'L' if sx < 0 else 'R'}", [("poly", _ellipse(cx + sx * r * 0.32, kz, r * 0.045, r * 0.045, 12))], y + STEP * 0.15, _M["gold"], head)
    elif style == "long":
        # long hair: a centre parting, locks framing the face down past the chin onto the shoulders, and the length
        # falling behind the body to the middle of the back (seen from behind, it falls over the back instead)
        a_t = math.radians(-12)   # the temples
        top = _ellipse(cx, cz, R, R, 44, a_t, math.pi - a_t)
        part_ = (cx, cz + R * 0.74)
        lt, rt = top[-1], top[0]
        line = _quad(lt, (cx - R * 0.5, cz + R * 0.52), part_, 10)[1:] + _quad(part_, (cx + R * 0.5, cz + R * 0.52), rt, 10)[1:-1]
        _shape("Hair", top + line, y, hair, head)
        for sx in (-1, 1):   # the locks: over the head's edge from the temple, down onto the shoulder
            outer = _quad((cx + sx * R * 0.99, cz - R * 0.2), (cx + sx * R * 1.16, cz - R * 0.95), (cx + sx * R * 1.06, cz - R * 1.75), 12)
            inner = _quad((cx + sx * R * 0.9, cz - R * 1.68), (cx + sx * R * 0.9, cz - R * 0.9), (cx + sx * R * 0.8, cz - R * 0.1), 12)
            tip = [(cx + sx * R * 0.98, cz - R * 1.82)]
            _shape(f"Hair.Lock{'L' if sx < 0 else 'R'}", outer + tip + inner, y, hair, head)
            _mesh(f"Hair.Lock{'L' if sx < 0 else 'R'}.Strands", [("raw", *_stroke(_quad((cx + sx * R * (0.93 + 0.06 * k), cz - R * 0.35), (cx + sx * R * (1.0 + 0.06 * k), cz - R * 1.0), (cx + sx * R * (0.95 + 0.05 * k), cz - R * 1.6), 10), r * 0.018)) for k in range(2)],
                  y - STEP * 0.4, hi, head)
        strands = []
        for k in (-3, -2, -1, 1, 2, 3):   # from the parting, each ending inside the cap (between hairline and crown)
            ex_ = k * R * 0.29
            ez_ = ((math.sqrt(max(0.0, R * R - ex_ * ex_))) + (R * 0.74 - 0.95 * abs(ex_))) / 2
            strands.append(("raw", *_stroke(_quad(part_, (cx + ex_ * 0.55, cz + R * 0.86 - abs(k) * R * 0.04), (cx + ex_, cz + ez_), 8), r * 0.02)))
        _mesh("Hair.Strands", strands, y - STEP * 0.4, hi, head)
        # the length behind: round over the head, widening over the shoulders, a soft wavy end at mid-back
        fall = _ellipse(cx, cz, R * 1.04, R * 1.04, 30, 0.0, math.pi)
        fall += _quad((cx - R * 1.04, cz), (cx - R * 1.32, cz - R * 1.3), (cx - R * 1.14, cz - R * 2.5), 12)[1:]
        fall += [(cx + R * 1.14 * (1 - 2 * i / 12), cz - R * 2.5 - R * 0.08 * math.sin(i * math.pi / 2)) for i in range(1, 12)]
        fall += _quad((cx + R * 1.14, cz - R * 2.5), (cx + R * 1.32, cz - R * 1.3), (cx + R * 1.04, cz), 12)[:-1]
        _shape("Hair.Long", fall, y + STEP * 8.5, hair, head)
        _mesh("Hair.Long.Strands", [("raw", *_stroke(_quad((cx + sx * R * 1.08, cz - R * 0.4), (cx + sx * R * 1.24, cz - R * 1.3), (cx + sx * R * (1.02 + 0.06 * k), cz - R * 2.35), 10), r * 0.02))
                                    for sx in (-1, 1) for k in range(2)], y + STEP * 8.3, hi, head)
        # seen from behind (the kit shows it when the back turns to the camera): the same length, over the back
        _shape("Hair.LongBack", fall, y + STEP * 2, hair, head)
    elif style == "curly":
        for k, a in enumerate((25, 55, 90, 125, 155)):
            t = math.radians(a)
            _shape(f"Hair.Curl{k}", _ellipse(cx + R * 0.9 * math.cos(t), cz + R * 0.9 * math.sin(t), r * 0.3, r * 0.3, 32), y - k * 0.001, hair, head)
    # the back of the head (hidden; the kit's `away` shows it when the character turns its back): all hair, drawn in
    # strands that meet at the crown, covering the face
    back = _ellipse(cx, cz, R * 1.0, R * 1.0, 48)
    _mesh("Back_hair", [("poly", back)], y - STEP * 1.6, hair, head, hide=True)
    lines = [("raw", *_stroke(_quad((cx, cz + R * 0.9), (cx + R * 0.55 * math.cos(a), cz + R * 0.5 * math.sin(a) + r * 0.1), (cx + R * 0.93 * math.cos(a), cz + R * 0.93 * math.sin(a)), 8), r * 0.022))
             for a in [math.radians(d) for d in range(-150, 40, 18)]]
    _mesh("Back_strands", lines, y - STEP * 1.7, hi, head, hide=True)
    # the painted shine
    if style not in ("curly", "topknot"):
        _mesh("HairShine", [("poly", _ellipse(cx - r * 0.35, cz + r * 0.78, r * 0.18, r * 0.07, 24))], y - STEP / 2, hi, head)


def _face_sets(head, cx, cz, r, y, show):
    ink, white, dark = _M["ink"], _M["white"], _M["mouth"]
    ex, ez = r * 0.27, cz - r * 0.04   # eyes: close together, just under the middle (the reference's)
    bz = ez + r * 0.27
    mz = cz - r * 0.43
    w = r * 0.07                        # line weight of the marks

    def put(kind, name, parts, mats=None):
        _mesh(f"{kind}_{name}", parts, y, ink, head, hide=(name != show[kind]), mats=mats)

    dot = lambda x: ("poly", _ellipse(x, ez, r * 0.085, r * 0.125, 24))   # tall ovals
    put("Eyes", "dots", [dot(-ex), dot(ex)])
    lid = lambda x: [("raw", *_stroke([(x - r * 0.14, ez + r * 0.02), (x + r * 0.14, ez + r * 0.02)], w)),
                     ("poly", _ellipse(x, ez, r * 0.11, r * 0.07, 16, math.pi, 2 * math.pi))]
    put("Eyes", "halflid", lid(-ex) + lid(ex))
    ring = lambda x: [("poly", _ellipse(x, ez + r * 0.03, r * 0.16, r * 0.19, 32)), ("ring", x, ez + r * 0.03, r * 0.2, r * 0.16), ("poly", _ellipse(x, ez + r * 0.03, r * 0.05, r * 0.06, 16))]
    put("Eyes", "ring", ring(-ex) + ring(ex), mats=[white, ink, ink] * 2)
    arc = lambda x, a0, a1, rz: ("raw", *_stroke(_ellipse(x, ez - rz * 0.4, r * 0.13, rz, 10, a0, a1), w))
    put("Eyes", "happy", [arc(-ex, 0.15, math.pi - 0.15, r * 0.12), arc(ex, 0.15, math.pi - 0.15, r * 0.12)])
    put("Eyes", "closed", [arc(-ex, math.pi + 0.2, 2 * math.pi - 0.2, r * 0.08), arc(ex, math.pi + 0.2, 2 * math.pi - 0.2, r * 0.08)])

    brow = lambda pts: ("raw", *_stroke(pts, w * 1.3))
    L, R_ = -ex, ex
    put("Brows", "flat", [brow([(L - r * 0.13, bz), (L + r * 0.13, bz)]), brow([(R_ - r * 0.13, bz), (R_ + r * 0.13, bz)])])
    put("Brows", "up", [brow(_ellipse(L, bz, r * 0.15, r * 0.07, 8, 0.2, math.pi - 0.2)), brow(_ellipse(R_, bz, r * 0.15, r * 0.07, 8, 0.2, math.pi - 0.2))])
    put("Brows", "angry", [brow([(L - r * 0.14, bz + r * 0.06), (L + r * 0.13, bz - r * 0.06)]), brow([(R_ - r * 0.13, bz - r * 0.06), (R_ + r * 0.14, bz + r * 0.06)])])
    put("Brows", "sad", [brow([(L - r * 0.14, bz - r * 0.05), (L + r * 0.13, bz + r * 0.06)]), brow([(R_ - r * 0.13, bz + r * 0.06), (R_ + r * 0.14, bz - r * 0.05)])])
    put("Brows", "smug", [brow([(L - r * 0.13, bz), (L + r * 0.13, bz)]), brow([(R_ - r * 0.13, bz + r * 0.03), (R_ + r * 0.05, bz + r * 0.1), (R_ + r * 0.15, bz + r * 0.07)])])

    mw = r * 0.27   # the reference's mouths are wide: a grin spans most of the face
    line = lambda pts: [("raw", *_stroke(pts, w))]
    put("Mouth", "line", line([(-mw, mz), (mw, mz)]))
    put("Mouth", "smile", line(_ellipse(0, mz + r * 0.1, mw * 1.1, r * 0.14, 12, math.pi + 0.35, 2 * math.pi - 0.35)))
    put("Mouth", "smirk", line([(-mw * 0.8, mz - r * 0.01), (mw * 0.4, mz - r * 0.02), (mw * 0.95, mz + r * 0.06)]))
    put("Mouth", "frown", line(_ellipse(0, mz - r * 0.1, mw, r * 0.12, 12, 0.35, math.pi - 0.35)))
    put("Mouth", "wavy", line([(-mw + mw * k / 3, mz + (r * 0.03 if k % 2 else -r * 0.03)) for k in range(7)]))
    put("Mouth", "o", [("poly", _ellipse(0, mz, r * 0.09, r * 0.12, 24)), ("ring", 0, mz, r * 0.11, r * 0.08)], mats=[dark, ink])
    put("Mouth", "shout", [("poly", _ellipse(0, mz - r * 0.03, mw * 1.0, r * 0.2, 32, math.pi, 2 * math.pi) + [(mw, mz - r * 0.03)]),
                           ("raw", *_stroke(_ellipse(0, mz - r * 0.03, mw * 1.0, r * 0.2, 16, math.pi, 2 * math.pi) + [(-mw, mz - r * 0.03)], w))], mats=[dark, ink])
    teeth = [("poly", [(-mw * 1.2, mz + r * 0.07), (mw * 1.2, mz + r * 0.07), (mw * 1.0, mz - r * 0.09), (-mw * 1.0, mz - r * 0.09)])]
    grid = [("raw", *_stroke([(-mw * 1.2, mz + r * 0.07), (mw * 1.2, mz + r * 0.07), (mw * 1.0, mz - r * 0.09), (-mw * 1.0, mz - r * 0.09), (-mw * 1.2, mz + r * 0.07)], w * 0.8)),
            ("raw", *_stroke([(-mw * 1.1, mz - r * 0.01), (mw * 1.1, mz - r * 0.01)], w * 0.6))]
    grid += [("raw", *_stroke([(x, mz + r * 0.06), (x, mz - r * 0.08)], w * 0.6)) for x in (-mw * 0.5, 0, mw * 0.5)]
    put("Mouth", "grin", teeth + grid, mats=[white] + [ink] * len(grid))

    # the bigger acting range: winks, giggles, laughs, side-eyes, worry
    put("Eyes", "wink", [arc(-ex, math.pi + 0.2, 2 * math.pi - 0.2, r * 0.08), dot(ex)])
    chevron = lambda x, sgn: ("raw", *_stroke([(x - sgn * r * 0.12, ez + r * 0.09), (x + sgn * r * 0.1, ez), (x - sgn * r * 0.12, ez - r * 0.09)], w))
    put("Eyes", "squint", [chevron(-ex, 1), chevron(ex, -1)])
    side = lambda x: [("raw", *_stroke([(x - r * 0.15, ez + r * 0.04), (x + r * 0.15, ez + r * 0.04)], w)),
                      ("poly", _ellipse(x + r * 0.08, ez - r * 0.01, r * 0.06, r * 0.06, 16, math.pi, 2 * math.pi) + [(x + r * 0.14, ez + r * 0.03), (x + r * 0.02, ez + r * 0.03)])]
    put("Eyes", "sideeye", side(-ex) + side(ex))
    put("Brows", "worried", [brow([(L - r * 0.14, bz + r * 0.02), (L + r * 0.12, bz + r * 0.13)]), brow([(R_ - r * 0.12, bz + r * 0.13), (R_ + r * 0.14, bz + r * 0.02)])])
    put("Brows", "raised", [brow([(L - r * 0.13, bz - r * 0.02), (L + r * 0.13, bz - r * 0.02)]), brow(_ellipse(R_, bz + r * 0.1, r * 0.15, r * 0.09, 8, 0.2, math.pi - 0.2))])
    # an open laugh: a big D with a tongue
    D = _ellipse(0, mz + r * 0.06, mw * 1.35, r * 0.3, 32, math.pi, 2 * math.pi)
    tongue = _ellipse(0, mz - r * 0.2, mw * 0.6, r * 0.09, 20, 0, math.pi)
    put("Mouth", "laugh", [("poly", D), ("poly", tongue), ("raw", *_stroke(D + [D[0]], w))], mats=[dark, _M["blush"], ink])
    # a wide toothy smile: an open smile with a row of top teeth (the reference's giggle and cheesy grin)
    W, top = mw * 1.4, mz + r * 0.1
    S = _ellipse(0, top, W, r * 0.26, 32, math.pi, 2 * math.pi)
    tz = top - r * 0.09
    tx = W * math.sqrt(max(0.0, 1 - ((top - tz) / (r * 0.26)) ** 2))
    teeth_row = [(-W * 0.97, top), (W * 0.97, top), (tx * 0.97, tz), (-tx * 0.97, tz)]
    inside = [(-tx, tz)] + [q for q in S if q[1] < tz] + [(tx, tz)]   # the dark below the teeth (they don't overlap)
    put("Mouth", "teeth", [("poly", inside), ("poly", teeth_row), ("raw", *_stroke([(-tx, tz), (tx, tz)], w * 0.6)), ("raw", *_stroke(S + [S[0]], w))] +
        [("raw", *_stroke([(x, top), (x, tz)], w * 0.5)) for x in (-W * 0.45, 0, W * 0.45)], mats=[dark, white, ink, ink, ink, ink, ink])
    O = _ellipse(0, mz + r * 0.05, mw * 1.05, r * 0.2, 24, math.pi, 2 * math.pi)
    put("Mouth", "open", [("poly", O), ("raw", *_stroke(O + [O[0]], w))], mats=[dark, ink])

    # the reference's cackle: a wide flat grimace, a dark mouth with a jagged grid of top and bottom teeth
    GW, gt, gb = mw * 1.25, mz + r * 0.07, mz - r * 0.15
    lens = [(-GW + GW * 2 * i / 16, gt + r * 0.03 * math.sin(math.pi * i / 16)) for i in range(17)] + \
        [(GW - GW * 2 * i / 16, gb + (gt - gb) * 0.25 - r * 0.07 * math.sin(math.pi * i / 16)) for i in range(17)]
    mid = (gt + gb) / 2
    top_row = [(-GW * 0.86, gt - r * 0.005), (GW * 0.86, gt - r * 0.005), (GW * 0.8, mid + r * 0.005), (-GW * 0.8, mid + r * 0.005)]
    bot_row = [(-GW * 0.74, mid - r * 0.005), (GW * 0.74, mid - r * 0.005), (GW * 0.6, gb + r * 0.03), (-GW * 0.6, gb + r * 0.03)]
    teeth_lines = [("raw", *_stroke([(x, gt), (x * 0.95, gb + r * 0.03)], w * 0.45)) for x in [GW * (k / 4.5) for k in range(-3, 4)]]
    put("Mouth", "grimace", [("poly", lens), ("poly", top_row), ("poly", bot_row), ("raw", *_stroke([(-GW * 0.8, mid), (GW * 0.8, mid)], w * 0.5))] + teeth_lines +
        [("raw", *_stroke(lens + [lens[0]], w * 1.1))], mats=[dark, white, white, ink] + [ink] * len(teeth_lines) + [ink])
    # eyes squeezed shut, heavy: thick chevrons pointing in (> <)
    squeeze = lambda x, sgn: ("raw", *_stroke([(x - sgn * r * 0.13, ez + r * 0.1), (x + sgn * r * 0.09, ez + r * 0.01), (x - sgn * r * 0.13, ez - r * 0.08)], w * 1.5))
    put("Eyes", "squeeze", [squeeze(-ex, 1), squeeze(ex, -1)])

    # pop-on extras (hidden; the kit's `emote` shows them for a moment): a sweat drop, blushing cheeks, an anger mark
    drop = _ellipse(r * 0.72, r * 0.42, r * 0.08, r * 0.1, 20, math.pi, 2 * math.pi) + [(r * 0.8, r * 0.42), (r * 0.72, r * 0.62), (r * 0.64, r * 0.42)]
    _mesh("Fx_sweat", [("poly", drop), ("raw", *_stroke(drop + [drop[0]], w * 0.6))], y - STEP / 2, _M["sweat"], head, hide=True, mats=[_M["sweat"], ink])
    _mesh("Fx_blush", [("poly", _ellipse(-ex - r * 0.05, ez - r * 0.24, r * 0.13, r * 0.06, 20)), ("poly", _ellipse(ex + r * 0.05, ez - r * 0.24, r * 0.13, r * 0.06, 20))], y + STEP / 2, _M["blush"], head, hide=True)
    vein = lambda a: ("raw", *_stroke([(-r * 0.55 + r * 0.09 * math.cos(a), r * 0.55 + r * 0.09 * math.sin(a)), (-r * 0.55 + r * 0.03 * math.cos(a + 0.8), r * 0.55 + r * 0.03 * math.sin(a + 0.8))], w * 0.9))
    _mesh("Fx_anger", [vein(a) for a in (0.4, 2.0, 3.6, 5.2)], y - STEP / 2, _M["anger"], head, hide=True)


def _quad(p0, c, p1, n=10):
    """A quadratic curve's points (without its first)."""
    return [((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p1[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p1[1])
            for t in (i / n for i in range(1, n + 1))]


def _dashes(pts, dash, gap, w, closed=True):
    """A dashed line along a path (closed: the stitching round a piece of clothing): stroke parts."""
    out, run, on, cur = [], 0.0, True, [pts[0]]
    for i in range(len(pts) if closed else len(pts) - 1):
        p, q = Vector(pts[i]), Vector(pts[(i + 1) % len(pts)])
        seg = (q - p).length
        t = 0.0
        while seg - t > 1e-9:
            step = min(seg - t, (dash if on else gap) - run)
            t += step
            run += step
            x = p + (q - p) * (t / seg)
            if on:
                cur.append((x.x, x.y))
            if run >= (dash if on else gap) - 1e-9:
                if on and len(cur) > 1:
                    out.append(("raw", *_stroke(cur, w)))
                on, run, cur = not on, 0.0, [(x.x, x.y)]
    return out


_HOSES = []


def _hose(name, parent, joints, w, mat, y):
    """A rubber-hose limb: a smooth ink line from the first joint to the last, bowing towards the middle ones, so an
    arm or a leg bends in a curve when its joints turn (the reference's limbs never bend as two sticks). Made at the
    end of the build (`_make_hoses`), when every joint is in place: a flattened NURBS tube whose points are hooked to
    the joint empties."""
    _HOSES.append((name, parent, joints, w, mat, y))


def _make_hoses():
    bpy.context.view_layer.update()
    for name, parent, joints, w, mat, y in _HOSES:
        cu = bpy.data.curves.new(name, "CURVE")
        cu.dimensions = "3D"
        cu.bevel_depth, cu.bevel_resolution, cu.resolution_u = w / 2, 3, 14
        cu.use_fill_caps = True
        sp = cu.splines.new("NURBS")
        sp.points.add(len(joints) - 1)
        inv = parent.matrix_world.inverted()
        for i, (pt, j) in enumerate(zip(sp.points, joints)):
            q = inv @ j.matrix_world.translation
            weight = 4.0 if 0 < i < len(joints) - 1 else 1.0   # pull the line close to the knee or the elbow
            pt.co = (q.x, 0.0, q.z, weight)
        sp.order_u, sp.use_endpoint_u = 3, True
        cu.materials.append(mat)
        ob = bpy.data.objects.new(name, cu)
        _COL[0].objects.link(ob)
        ob.parent = parent
        ob.location = (0, y, 0)
        ob.scale = (1, 0.04, 1)   # a flat stroke, not a tube: it layers like every other shape
        for k, v in ROLE_PART.items():
            ob[k] = v
        bpy.context.view_layer.update()
        for i, j in enumerate(joints):
            h = ob.modifiers.new(f"Hook.{i}", "HOOK")
            h.object = j
            h.vertex_indices_set([i])
            h.matrix_inverse = j.matrix_world.inverted() @ ob.matrix_world
    _HOSES.clear()


def _arm(side, body, spec, sx, sz, seg, y, shirt, u):
    """An arm: a shoulder joint (rotate it to swing), an elbow joint (rotate it to bend), a rubber-hose line through
    them and a ball hand (long sleeves: a thicker line in the shirt's colour, inked)."""
    ink = _M["ink"]
    name = spec["_name"]
    shoulder = _empty(f"{name}.Arm.{side}", (sx, 0, sz), body)
    long_ = (spec.get("shirt") or {}).get("sleeves") == "long"
    w = (30 if long_ else 17) * u
    elbow = _empty(f"{name}.Fore.{side}", (0, 0, -seg), shoulder)
    hand = _empty(f"{name}.Hand.{side}", (0, 0, -seg), elbow)   # the hand and its prop socket (the kit's `hold`)
    joints = [shoulder, elbow, hand]
    if long_:
        _hose("Arm." + side, body, joints, w, shirt, y)
        _hose("Arm." + side + "_ink", body, joints, w + 2 * INK, ink, y + STEP / 3)
    else:
        _hose("Arm." + side, body, joints, w, ink, y)
    _mesh("Hand." + side, [("poly", _ellipse(0, 0, 21 * u, 21 * u, 24))], y - STEP * 1.2, ink, hand)
    return shoulder, elbow


def _pattern(spec, pre, path, edge, B, TT, TB, y0, body, u):
    """The cloth's woven pattern, drawn on the bean and following its round sides: pinstripes (lines that curve with
    the body, like meridians: the bean reads round), lacing (the reference's armour: rows of coloured bands studded
    with light knots) or checks."""
    pattern = (spec.get("shirt") or {}).get("pattern", "plain")
    sc_ = _M["shirt"].diffuse_color
    hs = lambda n, a=TB + 10, b=TT - 10: [a + (b - a) * j / n for j in range(n + 1)]
    if pattern == "pinstripe":
        pin = _mat(pre + "Pin", tuple(c * 0.6 for c in sc_[:3]) + (1,), shade="cloth")
        lines = [("raw", *_stroke([B(i / 6.6 * edge(h) * 0.97, h) for h in hs(30)], 4.2 * u)) for i in range(-6, 7)]
        _mesh("Shirt.Pattern", lines, y0 + STEP * 0.7, pin, body)
    elif pattern == "lacing":
        lace = _mat(pre + "Lace", tuple(_M["extra"].diffuse_color), shade="cloth")
        knot = _mat(pre + "LaceKnot", tuple(min(1, c * 0.35 + 0.65) for c in _M["extra"].diffuse_color[:3]) + (1,))
        bands, dots = [], []
        for h0 in range(int(TB) + 30, int(TT) - 150, 48):
            band = [B(-edge(h) * 0.98, h) for h in hs(4, h0, h0 + 22)] + [B(edge(h) * 0.98, h) for h in reversed(hs(4, h0, h0 + 22))]
            bands.append(("poly", band))
            w = edge(h0 + 11) * 0.9
            n = max(2, int(2 * w / 17))
            dots += [("poly", _ellipse(*B(-w + 2 * w * k / n, h0 + 11), 3.6 * u, 3.6 * u, 10)) for k in range(n + 1)]
        _mesh("Shirt.Pattern", bands, y0 + STEP * 0.7, lace, body)
        _mesh("Shirt.Pattern.Knots", dots, y0 + STEP * 0.6, knot, body)
    elif pattern == "checks":
        chk = _mat(pre + "Check", tuple(c * 0.7 for c in sc_[:3]) + (1,), shade="cloth")
        lines = [("raw", *_stroke([B(i / 5.5 * edge(h) * 0.97, h) for h in hs(30)], 9 * u)) for i in range(-5, 6)]
        lines += [("raw", *_stroke([B(-edge(h) * 0.97, h), B(edge(h) * 0.97, h)], 9 * u)) for h in hs(7, TB + 30, TT - 30)]
        _mesh("Shirt.Pattern", lines, y0 + STEP * 0.7, chk, body)


def _strap_and_sash(spec, pre, details, edge, B, TT, TB, y0, body, u):
    """A cross-strap (a leather band from one shoulder to the other hip, tied with a little white knot) and a sash
    (a cloth belt with a bow): the reference's period costume is held together this way."""
    if "strap" in details:
        leather = _mat(pre + "Strap", _hex("#6b4526", "#6b4526"), shade="cloth")
        a, b = (edge(TT - 40) * 0.78, TT - 26), (-edge(TB + 140) * 0.96, TB + 120)
        d = Vector((b[0] - a[0], b[1] - a[1])).normalized()
        n = Vector((-d.y, d.x)) * 10
        band = [B(a[0] + n.x, a[1] + n.y), B(b[0] + n.x, b[1] + n.y), B(b[0] - n.x, b[1] - n.y), B(a[0] - n.x, a[1] - n.y)]
        _shape("Strap", band, y0 - STEP * 1.3, leather, body, w=5 * u)
        stitch = _mat(pre + "StrapStitch", _hex("#b08a5a", "#b08a5a"))
        _mesh("Strap.Stitch", _dashes([B(a[0] + d.x * 8, a[1] + d.y * 8), B(b[0] - d.x * 8, b[1] - d.y * 8)], 7 * u, 6 * u, 2.4 * u, closed=False), y0 - STEP * 1.4, stitch, body)
        kx, kz = a[0] + (b[0] - a[0]) * 0.3, a[1] + (b[1] - a[1]) * 0.3
        _shape("Strap.Knot", _ellipse(*B(kx, kz), 9 * u, 8 * u, 16), y0 - STEP * 1.8, _M["tag"], body, w=4 * u)
        for sx in (-1, 1):
            _shape(f"Strap.Loop{'L' if sx < 0 else 'R'}", _ellipse(*B(kx + sx * 15, kz + 3), 11 * u, 7 * u, 16), y0 - STEP * 1.6, _M["tag"], body, w=4 * u)
        _shape("Strap.Tail", [B(kx - 3, kz - 4), B(kx + 3, kz - 4), B(kx + 10, kz - 34), B(kx + 2, kz - 36)], y0 - STEP * 1.7, _M["tag"], body, w=4 * u)
    if "sash" in details:
        cloth = _mat(pre + "Sash", tuple(_M["extra"].diffuse_color), shade="cloth")
        h0 = TB + 150
        hs = [h0 + 6 * j for j in range(5)]
        band = [B(-edge(h) * 0.99, h) for h in hs] + [B(edge(h) * 0.99, h) for h in reversed(hs)]
        _shape("Sash", band, y0 - STEP * 1.2, cloth, body, w=5 * u)
        bz = h0 + 12
        for sx in (-1, 1):
            _shape(f"Sash.Bow{'L' if sx < 0 else 'R'}", [B(0, bz), B(sx * 40, bz + 22), B(sx * 44, bz - 18)], y0 - STEP * 1.6, cloth, body, w=5 * u)
            _shape(f"Sash.Tail{'L' if sx < 0 else 'R'}", [B(sx * 4, bz - 4), B(sx * 16, bz - 8), B(sx * 30, bz - 70), B(sx * 16, bz - 66)], y0 - STEP * 1.5, cloth, body, w=5 * u)
        _shape("Sash.Knot", _ellipse(*B(0, bz), 11 * u, 12 * u, 16), y0 - STEP * 1.8, cloth, body, w=5 * u)


def _ornaments(spec, pre, lower_kind, edge, B, TT, TB, bw, y0, body, front, u):
    """The look's ornaments: each item one mark (a stamp, or a stroke for line/wave/zigzag/scallop/band) set in a row
    along a place, scattered over it, or once, in its own colour and material. Places are the clothes' own lines and
    areas, so marks follow the body whatever it wears."""
    items = spec.get("ornaments") or []
    if not items:
        return
    skirt = lower_kind == "dress"
    low = TB - 120 if skirt else TB + 10
    # the places: lines (lists of points, du) and areas (a test on a point and a box to sample)
    neck = [(58 * math.cos(a), TT + 2 + 54 * math.sin(a)) for a in [math.pi + math.pi * (i + 0.5) / 24 for i in range(24)]]
    if skirt:
        hem = _quad((bw + 34, TB - 104), (0, TB - 122), (-bw - 34, TB - 104), 24)
        waist_h = TB + 92
    else:
        hem = [(-edge(TB + 34) * 0.9 + 2 * edge(TB + 34) * 0.9 * i / 24, TB + 34) for i in range(25)]
        waist_h = TB + 150
    lines = {
        "hem": hem, "neckline": neck,
        "waist": [(-edge(waist_h) * 0.95 + 2 * edge(waist_h) * 0.95 * i / 24, waist_h) for i in range(25)],
        "centre": [(0, TT - 60 - (TT - 60 - low - 20) * i / 24) for i in range(25)],
        "border": [(x * 0.86, (TT + TB) / 2 + (h - (TT + TB) / 2) * 0.9) for x, h in [(edge(TB + (TT - TB) * (0.5 + 0.48 * math.sin(a))) * math.cos(a), TB + (TT - TB) * (0.5 + 0.48 * math.sin(a))) for a in [2 * math.pi * i / 48 for i in range(49)]]],
    }
    width = lambda h: edge(min(TT - 10, max(TB + 10, h))) * (1 + (0.25 * (TB + 40 - h) / 160 if skirt and h < TB + 40 else 0))
    areas = {"chest": (TT - 230, TT - 60), "skirt": (low + 20, TB + 120 if skirt else (TT + TB) / 2), "all": (low + 20, TT - 60)}
    def length(pts):
        return sum(math.dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1))
    def along(pts, t):   # the point and the direction at a fraction t of a line
        total, run = length(pts), 0.0
        for i in range(len(pts) - 1):
            d = math.dist(pts[i], pts[i + 1])
            if run + d >= t * total or i == len(pts) - 2:
                f = (t * total - run) / max(d, 1e-6)
                (ax, az), (bx, bz) = pts[i], pts[i + 1]
                return (ax + (bx - ax) * f, az + (bz - az) * f), ((bx - ax) / max(d, 1e-6), (bz - az) / max(d, 1e-6))
            run += d
        return pts[-1], (1.0, 0.0)
    def stamp(kind, cx, cz, s, ang=0.0):
        """One mark at (cx, cz) du, `s` its size (du), turned by `ang`: polygons in du."""
        rot = lambda pts: [(cx + x * math.cos(ang) - z * math.sin(ang), cz + x * math.sin(ang) + z * math.cos(ang)) for x, z in pts]
        if kind == "dot":
            return [rot(_ellipse(0, 0, s * 0.5, s * 0.5, 14))]
        if kind == "ring":
            return [("ring", cx, cz, s * 0.55, s * 0.32)]
        if kind == "flower":
            return [rot(_ellipse(s * 0.45 * math.cos(t), s * 0.45 * math.sin(t), s * 0.32, s * 0.32, 12)) for t in [2 * math.pi * k / 5 + 0.3 for k in range(5)]]
        if kind == "leaf":
            return [rot([(s * 0.6 * math.cos(t), s * 0.22 * math.sin(t) * (1 - 0.6 * math.cos(t) ** 8)) for t in [2 * math.pi * k / 16 for k in range(16)]])]
        if kind == "star":
            return [rot([((s * 0.6 if k % 2 == 0 else s * 0.25) * math.sin(math.pi * k / 5), (s * 0.6 if k % 2 == 0 else s * 0.25) * math.cos(math.pi * k / 5)) for k in range(10)])]
        if kind == "diamond":
            return [rot([(0, s * 0.6), (s * 0.38, 0), (0, -s * 0.6), (-s * 0.38, 0)])]
        if kind == "heart":
            return [rot([(s * 0.5 * (16 * math.sin(t) ** 3) / 16, s * 0.5 * (13 * math.cos(t) - 5 * math.cos(2 * t) - 2 * math.cos(3 * t) - math.cos(4 * t)) / 16) for t in [2 * math.pi * k / 28 for k in range(28)]])]
        if kind == "cross":
            a, b = s * 0.55, s * 0.16
            return [rot([(-a, -b), (a, -b), (a, b), (-a, b)]), rot([(-b, -a), (b, -a), (b, a), (-b, a)])]
        return [rot(_ellipse(0, 0, s * 0.5, s * 0.5, 14))]
    for i, it in enumerate(items[:12]):
        kind, place, layout = it.get("shape", "dot"), it.get("place", "hem"), it.get("layout", "row")
        n = max(1, int(round(float(it.get("count", 8)))))
        sz = 12.0 * float(it.get("size", 1.0))
        mat = _ornament_mat(f"{pre}Ornament{i}", _hex(it.get("colour"), "#ffffff"), float(it.get("metal", 0)),
                            float(it.get("roughness", 0.5)), it.get("stitched", "yes") != "no")
        parts = []
        if place in lines:
            pts = lines[place]
            if kind in ("line", "wave", "zigzag", "scallop", "band"):   # one stroke along the line
                path, m = [], max(8, n * 12)
                for j in range(m + 1):
                    (x, z), (dx, dz) = along(pts, j / m)
                    ph = j / m * n
                    off = {"wave": 0.5 * math.sin(ph * 2 * math.pi), "zigzag": 0.5 - abs((ph % 1) * 2 - 1),
                           "scallop": abs(math.sin(ph * math.pi)) - 0.5}.get(kind, 0.0) * sz
                    path.append((x - dz * off, z + dx * off))
                parts.append(("raw", *_stroke([B(-x, z) for x, z in path], (sz if kind == "band" else 0.32 * sz) * u)))
            else:
                spots = [along(pts, (j + 0.5) / n) for j in range(n)] if layout != "single" else [along(pts, float(it.get("h", 0.5)))]
                if layout == "scatter":
                    spots = [along(pts, (hash((i, j)) % 997) / 997) for j in range(n)]
                for j, ((x, z), (dx, dz)) in enumerate(spots):
                    ang = math.atan2(dz, dx) + (math.pi / 2 if kind == "leaf" and j % 2 else 0)
                    for poly in stamp(kind, x, z, sz, ang if kind == "leaf" else 0.0):
                        parts.append(poly if poly[0] == "ring" else ("poly", [B(-px, pz) for px, pz in poly]))
        else:
            lo, hi = areas.get(place, areas["all"])
            if layout == "single":
                hh = lo + (hi - lo) * float(it.get("h", 0.5))
                spots = [(float(it.get("x", 0)) * width(hh) * 0.85, hh)]
            elif layout == "row":   # a band across the middle of the area
                hh = (lo + hi) / 2
                spots = [(-width(hh) * 0.85 + 2 * width(hh) * 0.85 * (j + 0.5) / n, hh) for j in range(n)]
            else:   # scatter: spread evenly (a jittered grid), the same every build
                spots = []
                cols = max(1, round(math.sqrt(n * 0.8)))
                rows = max(1, math.ceil(n / cols))
                for j in range(n):
                    r_, c_ = divmod(j, cols)
                    jx, jz = ((hash((i, j, 1)) % 100) / 100 - 0.5) * 0.6, ((hash((i, j, 2)) % 100) / 100 - 0.5) * 0.6
                    hh = lo + (hi - lo) * (r_ + 0.5 + jz) / rows
                    spots.append(((-1 + 2 * (c_ + 0.5 + jx) / cols) * width(hh) * 0.82, hh))
            if kind in ("line", "wave", "zigzag", "scallop", "band"):   # strokes across the area, one per spot's height
                for x, hh in spots[: max(1, min(n, 6))]:
                    w = width(hh) * 0.95
                    parts.append(("raw", *_stroke([B(-(-w + 2 * w * j / 24), hh + (0.4 * sz * math.sin(j / 24 * 6 * math.pi) if kind == "wave" else 0)) for j in range(25)], (sz if kind == "band" else 0.32 * sz) * u)))
            else:
                for x, hh in spots:
                    for poly in stamp(kind, x, hh, sz):
                        parts.append(poly if poly[0] == "ring" else ("poly", [B(-px, pz) for px, pz in poly]))
        # rings are drawn in du: convert to the body's coordinates
        parts = [("ring", *B(-p[1], p[2]), p[3] * u, p[4] * u) if p[0] == "ring" else p for p in parts]
        on = front if place in ("neckline", "chest", "centre") else body
        _mesh(f"Ornament{i}", parts, y0 - STEP * (0.12 + 0.03 * i), mat, on)


def _record_forms(root, body, head, r, zc, hw, hh):
    """Every part records the round form it belongs to (its centre and half-size in its own coordinates), for the
    light-catching normal (_rounded_normal): parts of the head the head, parts of the body the body, anything else
    (a sleeve, a foot) its own outline."""
    for o in root.children_recursive:
        if o.type != "MESH":
            continue
        chain, p = set(), o.parent
        while p is not None:
            chain.add(p); p = p.parent
        if head in chain:
            c, s = (0.0, 0.0, 0.0), (r * 1.04, r, 0.0)
        elif o.parent is body or (o.parent and o.parent.parent is body and o.parent.type == "EMPTY" and o.parent.name.endswith(".Front")):
            c, s = (0.0, zc, 0.0), (hw, hh, 0.0)
        else:
            xs = [v.co.x for v in o.data.vertices] or [0.0]
            zs = [v.co.z for v in o.data.vertices] or [0.0]
            c = ((min(xs) + max(xs)) / 2, (min(zs) + max(zs)) / 2, 0.0)
            s = ((max(xs) - min(xs)) / 2, (max(zs) - min(zs)) / 2, 0.0)
        o["toon_round_c"], o["toon_round_s"] = c, s


def build(spec):
    """Build a character from its look; returns its top object. Replaces a character with the same name."""
    _HOSES.clear()
    name = spec.get("name") or spec.get("id") or "Character"
    spec = dict(spec, _name=name)
    remove(name)
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    _COL[0] = col
    k = max(0.8, min(1.2, float(spec.get("height", 1.0))))
    wide = {"slim": 0.85, "regular": 1.0, "round": 1.2}.get(spec.get("build"), 1.0)
    pre = f"Toon.{spec.get('id', name)}."
    _M.update(
        ink=_mat("Toon.Ink", _hex("#33221c", "#33221c")),   # a warm dark brown, never pure black
        white=_mat("Toon.White", (1.0, 1.0, 1.0, 1)),
        blush=_mat("Toon.Blush", _hex("#ff7a8a", "#ff7a8a")),
        sweat=_mat("Toon.Sweat", _hex("#6cc4ff", "#6cc4ff")),
        anger=_mat("Toon.Anger", _hex("#e2261c", "#e2261c")),
        mouth=_mat("Toon.MouthDark", _hex("#3a0d12", "#3a0d12")),
        hair=_mat(pre + "Hair", _hex((spec.get("hair") or {}).get("colour"), "#3b2416"), rough=0.3, spec=0.5),
        shirt=_mat(pre + "Shirt", _hex((spec.get("shirt") or {}).get("colour"), "#f2551e")),
        collar=_mat(pre + "Collar", _hex((spec.get("shirt") or {}).get("collar") or (spec.get("shirt") or {}).get("colour"), "#f2551e")),
        lower=_mat(pre + "Lower", _hex((spec.get("lower") or {}).get("colour"), "#2b3a55")),
        extra=_mat(pre + "Extra", _hex(spec.get("extra_colour"), "#c0392b")),
        tag=_mat("Toon.Paper", _hex("#f4f1e8", "#f4f1e8")),
        gold=_mat("Toon.Gold", _hex("#e8c35a", "#e8c35a")),
        button=_mat("Toon.Button", _hex("#2a2026", "#2a2026")),
        shoe_hi=_mat("Toon.ShoeShine", _hex("#3d3742", "#3d3742")),
    )
    # 2.5D: the head, the clothes and the hat carry painted shading (cloth weave on the clothes); stitching is the
    # cloth's colour lifted towards cream
    _M["white"] = _mat("Toon.Skin", _hex("#fdfdfb", "#fdfdfb"), fixed=True)   # faces: plain white, readable in any light
    fab = lambda part, d: (spec.get(part) or {}).get("fabric") if (spec.get(part) or {}).get("fabric") in VOCAB.get("fabrics", []) else d
    surf = lambda part: {k: (spec.get(part) or {}).get(k) for k in ("gloss", "sheen")}
    _M["shirt"] = _mat(pre + "Shirt", tuple(_M["shirt"].diffuse_color), shade="cloth", fabric=fab("shirt", "cotton"), surface=surf("shirt"))
    _M["lower"] = _mat(pre + "Lower", tuple(_M["lower"].diffuse_color), shade="denim", fabric=fab("lower", "denim"), surface=surf("lower"))
    _M["extra_shade"] = _mat(pre + "ExtraShaded", tuple(_M["extra"].diffuse_color), shade="felt",
                             fabric=VOCAB.get("cap_fabric"))
    _M["hair"] = _mat(pre + "Hair", tuple(_M["hair"].diffuse_color), shade="hair")
    _M["extra_hi"] = _mat(pre + "ExtraShine", tuple(min(1, c * 1.9 + 0.12) for c in _M["extra"].diffuse_color[:3]) + (1,))
    lc_ = _M["lower"].diffuse_color
    _M["lower_stitch"] = _mat(pre + "LowerStitch", tuple(c * 0.45 + 0.85 * 0.55 for c in lc_[:3]) + (1,))
    _M["lower_crease"] = _mat(pre + "LowerCrease", tuple(c * 0.5 for c in lc_[:3]) + (1,))
    sc_ = _M["shirt"].diffuse_color
    _M["shirt_crease"] = _mat(pre + "ShirtCrease", tuple(c * 0.55 for c in sc_[:3]) + (1,))
    _M["stitch"] = _mat(pre + "Stitch", tuple(c * 0.45 + 0.85 * 0.55 for c in sc_[:3]) + (1,))
    hair_rgba = _M["hair"].diffuse_color
    _M["hair_hi"] = _mat(pre + "HairShine", tuple(min(1, c * 2.6 + 0.08) for c in hair_rgba[:3]) + (1,), rough=0.3, spec=0.5)

    root = bpy.data.objects.new(name, None)
    root.empty_display_type = "SINGLE_ARROW"
    col.objects.link(root)
    root["loranze_role"] = "character"
    root["loranze_role_source"] = "set"
    root["loranze_character"] = spec.get("id", name)
    root["loranze_template"] = f"toon-shorts/{TEMPLATE}"
    cam = bpy.context.scene.camera
    if cam:   # the standee faces the camera, turning only about the vertical
        c = root.constraints.new("LOCKED_TRACK")
        c.target, c.track_axis, c.lock_axis = cam, "TRACK_NEGATIVE_Y", "LOCK_Z"

    # The figure is laid out in design units (du), the reference's proportions measured off its frames: 832 du from
    # the feet to the crown, a head 36% of that (r 150), a short torso (310-548 du up), long thin legs. u = metres a du.
    # the reference's proportions (a 1024 du figure): long thin legs 39%, a tall bean body 35%, the head 29%
    TT, TB = 740, 386                           # the torso's top and bottom (du up from the feet)
    u = 2.4 * k / (TT + 134 + 150)
    P = lambda x, h: (x * u, h * u)
    hip = 400 * u
    r = 150 * u
    body = _empty(f"{name}.Body", (0, 0, hip), root)
    head = _empty(f"{name}.Head", (0, 0, (TT + 134) * u - hip), body)
    B = lambda x, h: (x * u, h * u - hip)          # body-relative
    y0 = 0.0
    belly = 0.6 if spec.get("build") == "round" else 0.0
    robe = spec.get("outfit") == "robe"   # one long tunic, no separate lower: the legs come straight out under it
    dress = spec.get("outfit") == "dress"   # one dress: the top and a flared skirt in the same cloth
    lower_kind = "robe" if robe else "dress" if dress else (spec.get("lower") or {}).get("kind", "shorts")
    details = (spec.get("shirt") or {}).get("details") or []

    # legs: thin ink sticks from the hips, black shoes with a shine (trousers: the leg in the trousers' colour)
    leg_x = (38 + belly * 8) * wide
    for side, sgn in (("L", 1), ("R", -1)):
        hipj = _empty(f"{name}.Leg.{side}", (sgn * leg_x * 0.8 * u, 0, hip), root)
        foot = (sgn * 40 * u, -hip + 16 * u)   # a wide, sturdy stance
        knee = _empty(f"{name}.Shin.{side}", (foot[0] / 2, 0, foot[1] / 2), hipj)   # rotate it to bend the knee
        ankle = _empty(f"{name}.Foot.{side}", (foot[0] / 2, 0, foot[1] / 2), knee)
        joints = [hipj, knee, ankle]
        if lower_kind == "trousers":
            lw = 34 * u
            _hose("Leg." + side, root, joints, lw, _M["lower"], y0 + STEP * 3)
            _hose("Leg." + side + "_ink", root, joints, lw + 2 * INK, _M["ink"], y0 + STEP * 3.3)
        else:
            _hose("Leg." + side, root, joints, 18 * u, _M["ink"], y0 + STEP * 3)
        _mesh("Foot." + side, [("poly", _ellipse(sgn * 16 * u, -4 * u, 38 * u, 17 * u, 24))], y0 + STEP * 2.6, _M["ink"], ankle)
        _mesh("Foot." + side + ".Shine", [("poly", _ellipse(sgn * 14 * u, 3 * u, 18 * u, 5 * u, 16))], y0 + STEP * 2.4, _M["shoe_hi"], ankle)

    # the torso: one rounded shape, wider at the bottom (a belly on a round build), shaded cloth, stitched round
    tw, bw = 112 * wide, (138 + belly * 40) * wide   # shoulders, and the widest point low down   # about as wide as the head, like the reference's
    TM = (TT + TB) / 2 - 28
    # a true bean, not a box: round shoulders, gently bulging sides, widest low down, a round bottom (the reference's
    # bodies are drawn as one soft egg). A superellipse a little fuller than an ellipse, swelling towards the bottom.
    H2, ZC = (TT - TB) / 2, (TT + TB) / 2
    path = []
    for i in range(72):
        t = math.pi / 2 - 2 * math.pi * i / 72          # clockwise from the top: right side, bottom, left side
        c, sn = math.cos(t), math.sin(t)
        w = tw + (bw - tw) * (1 - sn) / 2                  # narrower shoulders, a fuller bottom
        path.append((w * math.copysign(abs(c) ** (2 / 2.4), c), ZC + H2 * math.copysign(abs(sn) ** (2 / 2.2), sn)))
    edge = lambda h: max(abs(x) for x, z in path if abs(z - h) < H2 * 0.08)   # the body's half-width at a height
    torso = [B(x, h) for x, h in path]
    _shape("Shirt", torso, y0 + STEP, _M["shirt"], body, w=12 * u * 1.4)
    front = _empty(f"{name}.Front", (0, 0, 0), body)   # the clothes' front: slides with a turn (the kit's `turn`)
    _pattern(spec, pre, path, edge, B, TT, TB, y0, body, u)
    cx_, cz_ = 0.0, B(0, (TT + TB) / 2)[1]
    inset = [(cx_ + (x - cx_) * 0.86, cz_ + (z - cz_) * 0.9) for x, z in torso]
    _mesh("Shirt.Stitch", _dashes(inset, 13 * u, 11 * u, 4.5 * u), y0 + STEP * 0.4, _M["stitch"], body)
    # the front: a V of the collar colour (a shirt under a vest), three buttons; a robe crosses over instead
    if robe:
        _shape("Collar", [B(-34, TT + 2), B(34, TT + 2), B(4, TT - 96)], y0, _M["collar"], front, w=6 * u)
        _mesh("Robe.Lapel", [("raw", *_stroke([B(-40, TT + 4), B(-16, TT - 50), B(8, TT - 104), B(34, TT - 150)], 6 * u))], y0 - STEP * 0.2, _M["ink"], front)
        _mesh("Robe.Lapel.R", [("raw", *_stroke([B(38, TT + 4), B(14, TT - 60)], 6 * u))], y0 - STEP * 0.2, _M["ink"], front)
    elif dress:   # a round scooped neckline in the collar colour
        _shape("Collar", [B(x, TT + 2 + z) for x, z in _ellipse(0, 0, 50, 46, 24, math.pi, 2 * math.pi)], y0, _M["collar"], front, w=6 * u)
    else:
        _shape("Collar", [B(-30, TT + 2), B(30, TT + 2), B(12, TT - 120), B(-12, TT - 120)], y0, _M["collar"], front, w=6 * u)
    if lower_kind != "skirt" and "bib" in details:   # overalls: a bib and straps in the trousers' colour
        # the overalls cover the whole lower body (the torso's own curve) and rise to a bib on the chest
        cut = TT - 190
        low = [(x * 0.97, TB + (h - TB) * 0.98) for x, h in path if h <= cut]
        bib = low + [(-66, cut + 10), (-62, TT - 100), (62, TT - 100), (66, cut + 10)]
        _shape("Bib", [B(x, h) for x, h in bib], y0 - STEP / 2, _M["lower"], body, w=6 * u)
        if "patch" in details:   # a sewn-on patch, cross-stitched round its edge (the reference's overalls)
            px, pz, ps = 52, TT - 165, 26
            sq = [B(px - ps, pz - ps), B(px + ps, pz - ps), B(px + ps, pz + ps), B(px - ps, pz + ps)]
            _shape("Patch", sq, y0 - STEP, _M["extra_shade"], front, w=4 * u)
            xs = []
            for i in range(-2, 3):
                for (ax, az) in ((px + i * 10, pz + ps - 6), (px + i * 10, pz - ps + 6), (px + ps - 6, pz + i * 10), (px - ps + 6, pz + i * 10)):
                    xs += [("raw", *_stroke([B(ax - 4, az - 4), B(ax + 4, az + 4)], 2.6 * u)), ("raw", *_stroke([B(ax - 4, az + 4), B(ax + 4, az - 4)], 2.6 * u))]
            _mesh("Patch.Stitch", xs, y0 - STEP * 1.3, _M["tag"], front)
            pk = [B(-78, TT - 226), B(-22, TT - 226), B(-24, TT - 283), B(-76, TT - 283)]
            _shape("Bib.Pocket", pk, y0 - STEP, _M["lower"], front, w=4 * u)
            _mesh("Bib.Pocket.Stitch", _dashes([B(x * 0.9 + (-50) * 0.1, z * 0.9 + (TT - 254) * 0.1) for x, z in [(-78, TT - 226), (-22, TT - 226), (-24, TT - 283), (-76, TT - 283)]], 8 * u, 6 * u, 3 * u), y0 - STEP * 1.3, _M["lower_stitch"], front)
        # the waist seam right across the overalls (the reference's most visible clothing detail), stitched, with a
        # gold button at each side where the bib meets the waist
        ws = cut - 6
        _mesh("Waist.Seam", [("raw", *_stroke([B(-edge(ws) * 0.97, ws), B(0, ws - 4), B(edge(ws) * 0.97, ws)], 5 * u))], y0 - STEP * 1.2, _M["lower_crease"], body)
        _mesh("Waist.Stitch", _dashes([B(-edge(ws - 12) * 0.9, ws - 12), B(0, ws - 16), B(edge(ws - 12) * 0.9, ws - 12)], 9 * u, 7 * u, 3.5 * u, closed=False), y0 - STEP * 1.2, _M["lower_stitch"], body)
        for sgn in (1, -1):
            _mesh(f"Waist.Button.{'L' if sgn > 0 else 'R'}", [("poly", _ellipse(*B(sgn * edge(ws) * 0.82, ws + 12), 8 * u, 8 * u, 16))], y0 - STEP * 1.4, _M["gold"], body)
        _mesh("Bib.Stitch", _dashes([B(x * 0.86, TB + 18 + (h - TB) * 0.9) for x, h in bib], 11 * u, 9 * u, 4 * u), y0 - STEP * 0.7, _M["lower_stitch"], body)
        for sgn in (1, -1):
            _shape(f"Strap.{'L' if sgn > 0 else 'R'}", [B(sgn * 48, TT - 100), B(sgn * 70, TT - 100), B(sgn * 80, TT + 2), B(sgn * 58, TT + 2)], y0 - STEP / 2, _M["lower"], front, w=6 * u)
            _mesh(f"Bib.Button.{'L' if sgn > 0 else 'R'}", [("poly", _ellipse(*B(sgn * 52, TT - 108), 8 * u, 8 * u, 16))], y0 - STEP, _M["gold"], front)
    if not robe and not dress and ("buttons" in details or not details):
        _mesh("Buttons", [("poly", _ellipse(*B(0, TT - 140 - 36 * i), 8 * u, 8 * u, 16)) for i in range(3)], y0 - STEP, _M["button"], front)
    if "pocket" in details:
        _shape("Pocket", [B(-74, TT - 150), B(-30, TT - 150), B(-32, TT - 196), B(-72, TT - 196)], y0 - STEP / 2, _M["shirt"], front, w=5 * u)
    if "tie" in details:
        _shape("Tie", [B(-10, TT - 4), B(10, TT - 4), B(22, TT - 130), B(0, TT - 152), B(-22, TT - 130)], y0 - STEP, _M["extra"], front, w=6 * u)
    if "stripe" in details:
        # a band right across the chest that follows the bean's own sides (never sticks out past them)
        hs = [TT - 230 + i * 6 for i in range(11)]
        band = [B(-edge(h) * 0.99, h) for h in hs] + [B(edge(h) * 0.99, h) for h in reversed(hs)]
        _mesh("Stripe", [("poly", band)], y0 - STEP / 3, _M["collar"], body)
    if "nametag" in details:
        _shape("NameTag", [B(30, TT - 120), B(78, TT - 120), B(78, TT - 150), B(30, TT - 150)], y0 - STEP / 2, _M["tag"], front, w=5 * u)
    # the lower half: a waistband (trousers), shorts with stubby legs, or a skirt
    if lower_kind == "skirt":
        _shape("Lower", [B(-bw + 6, TB + 50), B(bw - 6, TB + 50), B(bw + 30, TB - 110), B(-bw - 30, TB - 110)], y0 + STEP * 0.2, _M["lower"], body, w=10 * u)
    elif dress:   # the skirt: flares out from the waist to a curved hem above the knees, a few soft pleats
        wz = TB + 96
        hem = _quad((bw + 46, TB - 120), (0, TB - 140), (-bw - 46, TB - 120), 14)
        skirt = [B(-edge(wz) * 0.98, wz), B(edge(wz) * 0.98, wz)] + [B(x, z) for x, z in hem]
        _shape("Lower", skirt, y0 + STEP * 0.2, _M["shirt"], body, w=10 * u)
        _mesh("Skirt.Pleats", [("raw", *_stroke(_quad(B(x * 0.5, wz - 20), B(x * 0.8, TB - 20), B(x, TB - 120 - 14 * (1 - abs(x) / (bw + 46))), 8), 4.5 * u)) for x in (-110, -45, 45, 110)],
              y0 - STEP * 0.1, _M["shirt_crease"], body)
        _mesh("Skirt.Seam", [("raw", *_stroke([B(-edge(wz) * 0.97, wz), B(edge(wz) * 0.97, wz)], 4 * u))], y0 - STEP * 0.15, _M["shirt_crease"], body)
    elif robe:   # a robe: a hem line and a slit at the bottom, no waist
        _mesh("Robe.Slit", [("raw", *_stroke([B(10, TB + 2), B(6, TB + 60)], 5 * u))], y0 - STEP * 0.3, _M["shirt_crease"], body)
    elif "bib" not in details:   # shorts or trousers: the bottom of the bean itself, cut straight at the waist
        waist = TB + (110 if lower_kind == "shorts" else 90)
        low = [(x * 0.985, TB + (h - TB) * 0.99) for x, h in path if h <= waist]
        _shape("Lower", [B(x, h) for x, h in low], y0 - STEP / 2, _M["lower"], body, w=8 * u)
        _mesh("Lower.Stitch", _dashes([B(x * 0.86, TB + 14 + (h - TB) * 0.88) for x, h in low], 11 * u, 9 * u, 4 * u), y0 - STEP * 0.7, _M["lower_stitch"], body)
        # a waistband: a darker band at the top with stitching, belt loops and a button (a belt on trousers)
        bh = [waist - 22 + i * 4 for i in range(6)]
        band = [B(-edge(h) * 0.985, h) for h in bh] + [B(edge(h) * 0.985, h) for h in reversed(bh)]
        _mesh("Waistband", [("poly", band)], y0 - STEP * 0.8, _M["lower_crease"] if lower_kind == "trousers" else _M["lower"], body)
        _mesh("Waistband.Seam", [("raw", *_stroke([B(-edge(waist - 22) * 0.98, waist - 22), B(edge(waist - 22) * 0.98, waist - 22)], 3.5 * u))], y0 - STEP * 0.9, _M["ink"], body)
        _mesh("Waistband.Stitch", _dashes([B(-edge(waist - 30) * 0.86, waist - 30), B(edge(waist - 30) * 0.86, waist - 30)], 9 * u, 7 * u, 3.2 * u, closed=False), y0 - STEP * 0.9, _M["lower_stitch"], body)
        loops = [("poly", [B(x - 4, waist + 1), B(x + 4, waist + 1), B(x + 4, waist - 24), B(x - 4, waist - 24)]) for x in (-62, -22, 22, 62)]
        _mesh("Waistband.Loops", loops, y0 - STEP * 1.0, _M["lower_crease"], body)
        if lower_kind == "trousers":
            _mesh("Belt.Buckle", [("ring", *B(0, waist - 11), 13 * u, 8 * u)], y0 - STEP * 1.1, _M["gold"], body)
        else:
            _mesh("Waist.Button", [("poly", _ellipse(*B(0, waist - 11), 7 * u, 7 * u, 16))], y0 - STEP * 1.1, _M["gold"], body)

    # drawn folds (the clothes' detail, as the reference draws it): short curved creases where cloth bunches
    crease = lambda pts, w=5.5: ("raw", *_stroke(_quad(*[B(x, h) for x, h in pts], 8), w * u))
    if lower_kind not in ("skirt", "robe", "dress"):
        lb = TB + 4
        top = (TT - 196) if "bib" in details else (TB + (110 if lower_kind == "shorts" else 90) - 34)   # under the waist
        f = min(1.0, (top - lb) / 104)   # folds fit the cloth below the waist (or the waistband)
        F = lambda pts, w=5.5: crease(tuple((x, lb + (h - lb) * f) for x, h in pts), w)
        folds = [F(((-4, lb + 78), (-1, lb + 44), (3, lb + 6)), 6),   # the seam between the legs
                 F(((-78, lb + 80), (-66, lb + 46), (-52, lb + 16))), F(((76, lb + 84), (64, lb + 50), (50, lb + 18))),
                 F(((-40, lb + 100), (-34, lb + 70), (-28, lb + 44)), 4.5), F(((40, lb + 104), (34, lb + 74), (28, lb + 48)), 4.5)]
        _mesh("Lower.Folds", folds, y0 - STEP * 1.1, _M["lower_crease"], front)
    sf = [crease(((-bw * 0.62, TT - 70), (-bw * 0.52, TT - 92), (-bw * 0.44, TT - 104)), 3.5),
          crease(((bw * 0.62, TT - 74), (bw * 0.52, TT - 96), (bw * 0.44, TT - 108)), 3.5)]
    if "bib" not in details and not robe and not dress:
        wz = TB + (110 if lower_kind == "shorts" else 90)
        sf += [crease(((-30, wz + 46), (-24, wz + 30), (-14, wz + 20)), 3.5), crease(((34, wz + 50), (28, wz + 34), (18, wz + 22)), 3.5)]
    _mesh("Shirt.Folds", sf, y0 + STEP * 0.3, _M["shirt_crease"], body)

    _strap_and_sash(spec, pre, details, edge, B, TT, TB, y0, body, u)
    _ornaments(spec, pre, lower_kind, edge, B, TT, TB, bw, y0, body, front, u)

    # arms: always from the shoulders, on the body's own outline a quarter of the way down the torso (never from
    # the neck: the bean's top is narrow and sits under the head, so a joint near the top reads as growing from the
    # chin); poses only turn this joint, so folded or joined hands still hang from the shoulders
    sh_h = TT - (TT - TB) * 0.27
    for side, sgn in (("L", 1), ("R", -1)):
        _arm(side, body, spec, sgn * edge(sh_h) * 0.97 * u, B(0, sh_h)[1], 165 * u * (1 + 0.1 * (k - 1)), y0 - STEP * 1.5, _M["shirt"], u)

    # the head: a white circle with a soft grey crescent away from the light, a heavy ink line, over the torso's top
    yh = y0 - STEP * 3
    # not a perfect circle: a touch wider than tall, the chin a little fuller; a brush line, heaviest on the shadow side
    # (bottom right, away from the light) and thinnest at the top left
    hp = [(x * 1.04, z * (0.97 if z > 0 else 0.93)) for x, z in _ellipse(0, 0, r, r, 72)]
    brush = lambda x, z: 8 * u * (0.95 + 1.25 * ((1 + (x - z) / (r * 1.42)) / 2) ** 2) * (1 + 0.4 * (_wobble(x * 0.5, z * 0.5) - 1))
    _mesh("Head", [("poly", hp)], yh, _M["white"], head)
    _mesh("Head_ink", [("poly", _offset(hp, brush))], yh + STEP / 3, _M["ink"], head).visible_shadow = False
    _hair(spec, head, 0, 0, r, yh - STEP)
    face_root = _empty(f"{name}.Face", (0, 0, 0), head)   # slide it on X to turn the head (the kit's `turn`)
    face = spec.get("face") or {}
    show = {"Eyes": face.get("eyes", "dots"), "Brows": face.get("brows", "flat"), "Mouth": face.get("mouth", "smirk")}
    _EVEN[0] = True
    try:
        _face_sets(face_root, 0, 0, r, yh - STEP * 2, show)
    finally:
        _EVEN[0] = False
    extras = spec.get("extras") or []
    if "blush" in extras:
        ex, ez = r * 0.27, -r * 0.04
        _mesh("Blush", [("poly", _ellipse(-ex - r * 0.2, ez - r * 0.2, r * 0.16, r * 0.09, 24)), ("poly", _ellipse(ex + r * 0.2, ez - r * 0.2, r * 0.16, r * 0.09, 24))], yh - STEP * 1.5, _M["blush"], face_root)
    if "lashes" in extras:   # three little flicks off the outer top of each eye
        ex, ez = r * 0.27, -r * 0.04
        flicks = []
        for sx in (-1, 1):
            for k, a in enumerate((20, 45, 70)):
                t = math.radians(a)
                x0, z0 = sx * (ex + r * 0.07 * math.cos(t)), ez + r * 0.07 * math.sin(t)
                flicks.append(("raw", *_stroke([(x0, z0), (x0 + sx * r * 0.08 * math.cos(t), z0 + r * 0.08 * math.sin(t))], r * 0.028)))
        _mesh("Lashes", flicks, yh - STEP * 2.6, _M["ink"], face_root)
    if "glasses" in extras:
        ex, ez = r * 0.27, -r * 0.04
        _mesh("Glasses", [("ring", -ex, ez, r * 0.19, r * 0.15), ("ring", ex, ez, r * 0.19, r * 0.15), ("raw", *_stroke([(-ex + r * 0.18, ez + r * 0.02), (ex - r * 0.18, ez + r * 0.02)], r * 0.04))], yh - STEP * 2.5, _M["ink"], face_root)
    if "moustache" in extras:
        _mesh("Moustache", [("poly", _ellipse(-r * 0.11, -r * 0.27, r * 0.14, r * 0.06, 20)), ("poly", _ellipse(r * 0.11, -r * 0.27, r * 0.14, r * 0.06, 20))], yh - STEP * 2.5, _M["ink"], face_root)
    if "cap" in extras:
        # a baseball cap: a shaded dome with seams and a button, the brim out to one side, hair showing under it
        z0 = r * 0.44   # above the brows: the brows act, the cap never covers them
        a0 = math.asin(z0 / (r * 1.07))
        dome = _ellipse(0, 0, r * 1.07, r * 1.07, 40, a0, math.pi - a0)
        _shape("Hat", dome, yh - STEP * 1.5, _M["extra_shade"], head, w=13 * u * 1.6)
        # hair peeking out under the cap, at the back (away from the brim)
        if (spec.get("hair") or {}).get("style", "bowl") != "bald":
            tuft = [(-r * 1.02, z0 + r * 0.02), (-r * 0.62, z0 + r * 0.02), (-r * 0.7, z0 - r * 0.16), (-r * 0.82, z0 - r * 0.08), (-r * 0.9, z0 - r * 0.3), (-r * 0.99, z0 - r * 0.14)]
            _mesh("Hair.Tuft", [("poly", tuft)], yh - STEP * 0.8, _M["hair"], head)
        hat_front = _empty(f"{name}.HatFront", (0, 0, 0), head)   # the seams and button turn with the head
        seam = lambda x0: ("raw", *_stroke(_quad((x0, z0 + r * 0.02), (x0 * 0.6, r * 0.8), (0, r * 1.06), 8), 5 * u))
        _mesh("Hat.Seams", [seam(-r * 0.5), seam(r * 0.5), seam(0.001)], yh - STEP * 1.7, _M["ink"], hat_front)
        _mesh("Hat.Button", [("poly", _ellipse(0, r * 1.07, r * 0.09, r * 0.06, 16))], yh - STEP * 1.8, _M["extra_shade"], hat_front)
        cap_stitch = _mat(pre + "CapStitch", tuple(min(1, c * 0.4 + 0.6) for c in _M["extra"].diffuse_color[:3]) + (1,))
        sts = []
        for x0 in (-r * 0.5, r * 0.5, 0.001):   # stitching beside each seam
            for d in (-1, 1):
                sts += _dashes(_quad((x0 + d * r * 0.05, z0 + r * 0.06), (x0 * 0.6 + d * r * 0.05, r * 0.8), (d * r * 0.04, r * 1.0), 10), 5 * u, 5 * u, 2.4 * u, closed=False)
        band = _ellipse(0, 0, r * 0.98, r * 0.98, 30, a0 + 0.06, math.pi - a0 - 0.06)
        sts += _dashes([(x, z0 + (z - z0) * 0.0 + r * 0.07) for x, z in band], 6 * u, 5 * u, 2.6 * u, closed=False)
        _mesh("Hat.Stitch", sts, yh - STEP * 1.72, cap_stitch, hat_front)
        _mesh("Hat.Shine", [("poly", _ellipse(-r * 0.4, r * 0.8, r * 0.2, r * 0.07, 20))], yh - STEP * 1.75, _M["extra_hi"], head)
        brim = [(r * 0.05, z0 + r * 0.06)] + _quad((r * 0.05, z0 + r * 0.06), (r * 0.9, z0 + r * 0.1), (r * 1.42, z0 - r * 0.02), 10) + _quad((r * 1.42, z0 - r * 0.02), (r * 1.4, z0 - r * 0.14), (r * 1.2, z0 - r * 0.12), 4) + _quad((r * 1.2, z0 - r * 0.12), (r * 0.7, z0 - r * 0.06), (r * 0.05, z0 - r * 0.04), 8)
        _shape("Hat.Brim", brim, yh - STEP * 1.6, _M["extra_shade"], head, w=10 * u * 1.6)
        bs = _quad((r * 0.2, z0 + r * 0.02), (r * 0.9, z0 + r * 0.04), (r * 1.34, z0 - r * 0.04), 12)
        _mesh("Hat.Brim.Stitch", _dashes(bs, 6 * u, 5 * u, 2.6 * u, closed=False), yh - STEP * 1.65, cap_stitch, head)

    if "helmet" in extras:
        # a knight's open helmet (a bascinet): a steel dome above the brows (the brows still act), a gold rim, a ridge
        # and rivets that turn with the head (HatFront), and a plume in the extra colour that always trails behind
        # (Helm.Plume, mirrored by the kit's view rig to the back of the head, whichever way the face looks)
        steel = _mat(pre + "Steel", _hex("#9aa4ae", "#9aa4ae"), shade="cloth", surface={"gloss": 0.7, "metal": 0.85, "roughness": 0.3})
        trim = _mat(pre + "HelmTrim", _hex("#d9a63a", "#d9a63a"), surface={"gloss": 0.6, "metal": 0.9, "roughness": 0.35})
        shine = _mat(pre + "SteelShine", _hex("#eef3f7", "#eef3f7"))
        z0 = r * 0.42
        a0 = math.asin(z0 / (r * 1.1))
        _shape("Helm", _ellipse(0, 0, r * 1.1, r * 1.12, 48, a0, math.pi - a0), yh - STEP * 1.5, steel, head, w=13 * u * 1.6)
        _mesh("Helm.Rim", [("raw", *_stroke([(-r * 1.1, z0 + r * 0.04), (0, z0 + r * 0.08), (r * 1.1, z0 + r * 0.04)], r * 0.12))], yh - STEP * 1.7, trim, head)
        hat_front = _empty(f"{name}.HatFront", (0, 0, 0), head)
        _mesh("Helm.Ridge", [("raw", *_stroke([(0, z0 + r * 0.1), (0, r * 1.1)], r * 0.07))], yh - STEP * 1.72, trim, hat_front)
        _mesh("Helm.Rivets", [("poly", _ellipse(x * r, z0 + r * 0.05, r * 0.035, r * 0.035, 10)) for x in (-0.75, -0.4, 0.4, 0.75)], yh - STEP * 1.8, steel, hat_front)
        _mesh("Helm.Shine", [("poly", _ellipse(-r * 0.45, r * 0.8, r * 0.22, r * 0.07, 20))], yh - STEP * 1.75, shine, head)
        plume_root = _empty(f"{name}.HelmPlume", (0, 0, 0), head)
        for i, (w, dz) in enumerate(((0.34, 0.0), (0.26, 0.1), (0.18, 0.18))):   # drawn trailing to -X (behind a face turned to +X)
            pts = _quad((0, r * 1.08), (-r * (0.7 + 0.1 * i), r * (1.75 - dz)), (-r * (1.55 - 0.15 * i), r * (0.9 - dz)), 14)
            _mesh(f"Helm.Plume{i}", [("raw", *_stroke(pts, r * w))], yh - STEP * (0.8 - i * 0.05), _M["extra_shade"], plume_root)
            _mesh(f"Helm.Plume{i}_ink", [("raw", *_stroke(pts, r * w + INK * 1.2))], yh - STEP * (0.8 - i * 0.05) + STEP / 3, _M["ink"], plume_root).visible_shadow = False

    _make_hoses()
    _record_forms(root, body, head, r, B(0, ZC)[1], bw * u, H2 * u)
    root["loranze_face"] = f"{show['Eyes']},{show['Brows']},{show['Mouth']}"
    set_pose(root, spec.get("pose", "hips"))
    if spec.get("form", "3d") != "card":   # the drawing becomes a real 3D body that still reads as the drawing
        _body3d().volumize(root)
    return root


def _body3d():
    import importlib.util, sys
    m = sys.modules.get("loranze_body3d")
    if m is None:
        s = importlib.util.spec_from_file_location("loranze_body3d", os.path.join(os.path.dirname(os.path.abspath(__file__)), "body3d.py"))
        m = importlib.util.module_from_spec(s)
        sys.modules["loranze_body3d"] = m
        s.loader.exec_module(m)
    return m


def _root(character):
    ob = bpy.data.objects.get(character) if isinstance(character, str) else character
    if ob is None or ob.get("loranze_role") != "character":
        raise ValueError(f"no character {character!r}")
    return ob


def remove(name):
    col = bpy.data.collections.get(name)
    if col:
        for ob in list(col.objects):
            bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.collections.remove(col)


def set_face(character, eyes=None, brows=None, mouth=None, expression=None):
    """Switch the face: one of each set shown (a pop, no in-betweens). `expression` names a preset."""
    root = _root(character)
    if expression:
        if expression not in EXPRESSIONS:
            raise ValueError(f"no expression {expression!r}: {', '.join(EXPRESSIONS)}")
        eyes, brows, mouth = EXPRESSIONS[expression]
    now = dict(zip(("Eyes", "Brows", "Mouth"), root.get("loranze_face", "dots,flat,smirk").split(",")))
    want = {"Eyes": eyes or now["Eyes"], "Brows": brows or now["Brows"], "Mouth": mouth or now["Mouth"]}
    for kind, allowed in (("Eyes", EYES), ("Brows", BROWS), ("Mouth", MOUTHS)):
        if want[kind] not in allowed:
            raise ValueError(f"no {kind.lower()} {want[kind]!r}: {', '.join(allowed)}")
    for ob in root.children_recursive:
        kind, _, which = ob.name.split(".")[0].partition("_")
        if kind in want and which:
            ob.hide_render = ob.hide_viewport = which != want[kind]
    root["loranze_face"] = f"{want['Eyes']},{want['Brows']},{want['Mouth']}"
    return want


# arm angles in degrees: (shoulder out from the side, elbow bend) for the left and right arm; out = away from the body
_POSES = {"hips": ((55, 100), (55, 100)), "relaxed": ((10, 8), (10, 8)), "point": ((85, -5), (12, 10)),
          "wave": ((150, -30), (15, 10)), "shrug": ((35, -110), (35, -110)), "up": ((160, -10), (160, -10)),
          "cheer": ((150, 25), (150, 25)), "fist": ((60, -120), (40, 115)), "think": ((12, 8), (20, 170)),
          "facepalm": ((12, 8), (-10, 185)), "present": ((70, 20), (40, 115)), "hold": ((20, 110), (20, 110)),
          "cross": ((10, 105), (10, 105)), "point_up": ((150, 5), (40, 115)), "reach": ((95, 0), (95, 0)),
          "pray": ((20, 160), (20, 160)), "scared": ((40, -110), (40, -110))}


def set_pose(character, pose):
    """An attitude pose for the arms (hands on hips, pointing, waving…)."""
    root = _root(character)
    if pose not in _POSES:
        raise ValueError(f"no pose {pose!r}: {', '.join(_POSES)}")
    name = root.name
    for side, (out, bend) in zip(("L", "R"), _POSES[pose]):
        sgn = 1 if side == "L" else -1   # L is at +X: swinging out is a negative turn about Y
        sh = bpy.data.objects.get(f"{name}.Arm.{side}")
        el = bpy.data.objects.get(f"{name}.Fore.{side}")
        if sh:
            sh.rotation_euler = (0, -sgn * math.radians(out), 0)
        if el:
            el.rotation_euler = (0, sgn * math.radians(bend), 0)
    root["loranze_pose"] = pose
    return pose


def stage(height=2.6):
    """A plain studio to look at a character in: a floor, a soft sun, a sky, and a 9:16 camera framing it."""
    sc = bpy.context.scene
    sc.render.resolution_x, sc.render.resolution_y = 1080, 1920
    sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items} else "BLENDER_EEVEE"
    sc.view_settings.view_transform, sc.view_settings.look = "Standard", "None"   # the paint's exact colours
    col = bpy.data.collections.get("Studio") or bpy.data.collections.new("Studio")
    if col.name not in sc.collection.children:
        sc.collection.children.link(col)
    def obj(name, data):
        ob = bpy.data.objects.get(name) or bpy.data.objects.new(name, data)
        if ob.name not in col.objects:
            col.objects.link(ob)
        return ob
    floor_me = bpy.data.meshes.get("Studio.Floor") or bpy.data.meshes.new("Studio.Floor")
    if not floor_me.vertices:
        s = 6
        floor_me.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
        fm = bpy.data.materials.new("Studio.Floor")   # a lit floor (not the flat paint): it shows the shadow
        fm.use_nodes = True
        fm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.55, 0.6, 0.68, 1)
        floor_me.materials.append(fm)
    floor = obj("Studio.Floor", floor_me)
    floor["loranze_role"] = "set"
    sun_data = bpy.data.lights.get("Studio.Sun") or bpy.data.lights.new("Studio.Sun", "SUN")
    sun_data.energy, sun_data.angle = 3.0, math.radians(6)
    sun = obj("Studio.Sun", sun_data)
    sun.rotation_euler = (math.radians(58), 0, math.radians(-35))
    sun["loranze_role"] = "light"
    cam_data = bpy.data.cameras.get("Studio.Camera") or bpy.data.cameras.new("Studio.Camera")
    cam_data.sensor_fit, cam_data.lens = "VERTICAL", 50
    cam = obj("Studio.Camera", cam_data)
    cam.location = (0, -7.2, height * 0.55)
    cam.rotation_euler = (math.radians(90), 0, 0)
    cam["loranze_role"] = "camera"
    sc.camera = cam
    world = sc.world or bpy.data.worlds.new("World")
    sc.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.35, 0.6, 1.0, 1)
        bg.inputs["Strength"].default_value = 1.0
    return cam
