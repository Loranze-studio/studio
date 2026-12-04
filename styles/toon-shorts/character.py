# SPDX-License-Identifier: GPL-3.0-or-later
"""The Toon Shorts character template: one recipe every character is built from.

A character is a flat cartoon standee (every part a flat shape in the XZ plane, facing -Y), turned to the camera,
lit by the world and casting a real shadow (styles/toon-shorts/director.md). Each shape has an ink twin: a slightly
larger black copy just behind it, which is the outline. The structure is always the same, so Loranze, the AI and
the animation all know where everything is:

    <Name>                 empty, role "character": move it to move the character (turned to the camera)
      <Name>.Body          empty: leans the upper body
        Shirt, Collar.L/R, details (Buttons, Pocket, Tie, Stripe, NameTag), Lower (shorts/trousers/skirt)
        <Name>.Head        empty: tilts the head
          Head, Hair…, Glasses, Moustache, Hat
          face sets: Eyes_<kind>, Brows_<kind>, Mouth_<kind>  (one of each shown; switch with set_face)
        <Name>.Arm.L/R     empty at the shoulder (rotate to swing the arm)
          UpperArm, Sleeve, <Name>.Fore.L/R (empty at the elbow) → Forearm, Hand
      Leg.L/R, Foot.L/R

`build(spec)` makes one from a look (below); `set_face` and `set_pose` change the expression and the pose.
Units are metres; a character is about door height (2.2-2.6 m), cartoon scale.

spec: { "id", "name", "height": 1.0 (0.8-1.2), "build": "slim"|"regular"|"round",
        "hair": {"style": "bowl"|"side"|"spiky"|"bun"|"curly"|"bald", "colour": "#3b2416"},
        "shirt": {"colour": "#f2551e", "collar": "#ffffff" (optional), "sleeves": "short"|"long",
                  "details": ["buttons", "pocket", "tie", "stripe", "nametag"]},
        "lower": {"kind": "shorts"|"trousers"|"skirt", "colour": "#2b3a55"},
        "extras": ["glasses", "moustache", "cap"], "extra_colour": "#c0392b" (the cap),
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
INK = 0.024          # outline width (m): about 0.7% of a 9:16 medium shot's height
STEP = 0.012         # how far apart the layers are, front to back
ROLE_PART = {"loranze_role": "part", "loranze_role_source": "set"}


# ---------- materials ----------

def _hex(c, default):
    c = (c or default).lstrip("#")
    if len(c) != 6:
        c = default.lstrip("#")
    srgb = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in srgb) + (1.0,)


def _mat(name, rgba, rough=1.0, spec=0.0, glow=0.0):
    """A flat cartoon paint: matte, no shine; `glow` keeps whites white in shade (faces read clean)."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes.get("Principled BSDF")
    p.inputs["Base Color"].default_value = rgba
    p.inputs["Roughness"].default_value = rough
    p.inputs["Specular IOR Level"].default_value = spec
    p.inputs["Emission Color"].default_value = rgba
    p.inputs["Emission Strength"].default_value = glow
    m.diffuse_color = rgba
    return m


# ---------- flat shapes (in the XZ plane, front = -Y) ----------

def _ellipse(cx, cz, rx, rz, n=64, a0=0.0, a1=2 * math.pi):
    full = abs(a1 - a0 - 2 * math.pi) < 1e-6
    k = n if full else n + 1
    return [(cx + rx * math.cos(a0 + (a1 - a0) * i / n), cz + rz * math.sin(a0 + (a1 - a0) * i / n)) for i in range(k)]


def _offset(pts, d):
    """The outline of a closed shape pushed out by d (its ink twin)."""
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
        q = p1 + m * d * k
        out.append((q.x, q.y))
    return out


def _stroke(pts, w):
    """A thick line through points, with round ends: (vertices, faces) in 2D."""
    verts, faces = [], []
    for i, p in enumerate(pts):
        a = Vector(pts[max(i - 1, 0)])
        b = Vector(pts[min(i + 1, len(pts) - 1)])
        t = (b - a).normalized()
        nrm = Vector((-t.y, t.x)) * (w / 2)
        q = Vector(p)
        verts += [tuple(q + nrm), tuple(q - nrm)]
        if i:
            j = 2 * i
            faces.append((j - 2, j - 1, j + 1, j))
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
    for k, part in enumerate(parts):
        m = (mats[k] if mats else mat)
        if m not in slots:
            slots.append(m)
        mi = slots.index(m)
        c = len(verts)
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


def _shape(name, pts, y, mat, parent, ink=True, hide=False):
    """A filled shape and, just behind it, its ink twin."""
    ob = _mesh(name, [("poly", pts)], y, mat, parent, hide)
    if ink:
        _mesh(f"{name}_ink", [("poly", _offset(pts, INK))], y + STEP / 3, _M["ink"], parent, hide)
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
    elif style == "curly":
        for k, a in enumerate((25, 55, 90, 125, 155)):
            t = math.radians(a)
            _shape(f"Hair.Curl{k}", _ellipse(cx + R * 0.9 * math.cos(t), cz + R * 0.9 * math.sin(t), r * 0.3, r * 0.3, 32), y - k * 0.001, hair, head)
    # the painted shine
    if style != "curly":
        _mesh("HairShine", [("poly", _ellipse(cx - r * 0.35, cz + r * 0.78, r * 0.18, r * 0.07, 24))], y - STEP / 2, hi, head)


def _face_sets(head, cx, cz, r, y, show):
    ink, white, dark = _M["ink"], _M["white"], _M["mouth"]
    ex, ez = r * 0.33, cz - r * 0.08   # eyes: in the lower-middle of the circle
    bz = ez + r * 0.27
    mz = cz - r * 0.52
    w = r * 0.07                        # line weight of the marks

    def put(kind, name, parts, mats=None):
        _mesh(f"{kind}_{name}", parts, y, ink, head, hide=(name != show[kind]), mats=mats)

    dot = lambda x: ("poly", _ellipse(x, ez, r * 0.075, r * 0.1, 24))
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

    mw = r * 0.2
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


def _arm(side, body, spec, sx, sz, length, y, shirt):
    """An arm: a shoulder joint (rotate it to swing), an elbow joint, stick limbs and a ball hand."""
    ink = _M["ink"]
    name = spec["_name"]
    shoulder = _empty(f"{name}.Arm.{side}", (sx, 0, sz), body)
    seg = length / 2
    long_ = (spec.get("shirt") or {}).get("sleeves") == "long"
    stick = lambda nm, parent, m, wid: _shape(nm, [(-wid / 2, 0), (wid / 2, 0), (wid / 2, -seg), (-wid / 2, -seg)], y, m, parent, ink=(m is not ink))
    stick("UpperArm." + side, shoulder, shirt if long_ else ink, 0.1 if long_ else 0.06)
    if not long_:   # a short sleeve over the shoulder
        _shape("Sleeve." + side, [(-0.085, 0.05), (0.085, 0.05), (0.075, -seg * 0.55), (-0.075, -seg * 0.55)], y - STEP / 2, shirt, shoulder)
    elbow = _empty(f"{name}.Fore.{side}", (0, 0, -seg), shoulder)
    stick("Forearm." + side, elbow, shirt if long_ else ink, 0.1 if long_ else 0.06)
    _shape("Hand." + side, _ellipse(0, -seg - 0.03, 0.07, 0.07, 24), y - STEP / 2, ink, elbow, ink=False)
    return shoulder, elbow


def build(spec):
    """Build a character from its look; returns its top object. Replaces a character with the same name."""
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
        ink=_mat("Toon.Ink", _hex("#050506", "#050506")),
        white=_mat("Toon.White", (0.72, 0.72, 0.7, 1), glow=0.25),
        mouth=_mat("Toon.MouthDark", _hex("#3a0d12", "#3a0d12")),
        hair=_mat(pre + "Hair", _hex((spec.get("hair") or {}).get("colour"), "#3b2416"), rough=0.3, spec=0.5),
        shirt=_mat(pre + "Shirt", _hex((spec.get("shirt") or {}).get("colour"), "#f2551e")),
        collar=_mat(pre + "Collar", _hex((spec.get("shirt") or {}).get("collar") or (spec.get("shirt") or {}).get("colour"), "#f2551e")),
        lower=_mat(pre + "Lower", _hex((spec.get("lower") or {}).get("colour"), "#2b3a55")),
        extra=_mat(pre + "Extra", _hex(spec.get("extra_colour"), "#c0392b")),
        tag=_mat("Toon.Paper", (0.8, 0.8, 0.78, 1), glow=0.1),
    )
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

    # body proportions (head : torso : legs = 1 : 1 : 0.85, the head a huge circle)
    leg = 0.78 * k
    hip = leg + 0.02
    tw, th = 0.27 * wide * k, 0.33 * k
    tz = hip + th * 0.92
    r = 0.4 * k
    hz = tz + th + r * 0.9
    y0 = 0.0
    body = _empty(f"{name}.Body", (0, 0, hip), root)
    head = _empty(f"{name}.Head", (0, 0, hz - hip), body)

    # legs and feet (in front of nothing, behind the body)
    for side, x in (("L", 0.11 * wide), ("R", -0.11 * wide)):
        lower_kind = (spec.get("lower") or {}).get("kind", "shorts")
        if lower_kind == "trousers":
            _shape("Leg." + side, [(x - 0.07, 0.06), (x + 0.07, 0.06), (x + 0.075, hip + 0.05), (x - 0.075, hip + 0.05)], y0 + STEP * 3, _M["lower"], root)
        else:
            _mesh("Leg." + side, [("raw", *_stroke([(x, 0.06), (x, hip + 0.04)], 0.075))], y0 + STEP * 3, _M["ink"], root)
        toe = 1 if x > 0 else -1
        _mesh("Foot." + side, [("poly", _ellipse(x + toe * 0.04, 0.0, 0.11, 0.09, 24, 0, math.pi) + [(x - toe * 0.06, 0.0)])], y0 + STEP * 2.6, _M["ink"], root)

    # the lower body, then the shirt over it (body-relative: z from the hip)
    lk = (spec.get("lower") or {}).get("kind", "shorts")
    if lk == "skirt":
        _shape("Lower", [(-tw * 0.85, 0.12), (tw * 0.85, 0.12), (tw * 1.25, -0.28), (-tw * 1.25, -0.28)], y0 + STEP * 2, _M["lower"], body)
    else:
        _shape("Lower", [(-tw * 0.95, 0.15), (tw * 0.95, 0.15), (tw * 1.0, -0.17), (0.02, -0.17), (0, -0.09), (-0.02, -0.17), (-tw * 1.0, -0.17)], y0 + STEP * 2, _M["lower"], body)
    bean = []
    for i in range(48):
        a = 2 * math.pi * i / 48
        c, s = math.cos(a), math.sin(a)
        px = tw * math.copysign(abs(c) ** (2 / 2.6), c)
        pz = th * math.copysign(abs(s) ** (2 / 2.6), s)
        px *= 1 - 0.14 * max(0.0, pz / th)   # narrower at the shoulders
        bean.append((px, pz + th * 0.92))
    shirt = _shape("Shirt", bean, y0 + STEP, _M["shirt"], body)
    neck = th * 1.85
    for side, sgn in (("L", 1), ("R", -1)):
        _shape("Collar." + side, [(0, neck - 0.01), (sgn * 0.13, neck + 0.01), (sgn * 0.05, neck - 0.13)], y0, _M["collar"], body)
    details = (spec.get("shirt") or {}).get("details") or []
    if "buttons" in details:
        _mesh("Buttons", [("poly", _ellipse(0, neck - 0.18 - 0.12 * i, 0.022, 0.022, 16)) for i in range(3)], y0 - STEP / 2, _M["ink"], body)
    if "pocket" in details:
        _shape("Pocket", [(tw * 0.3, neck - 0.2), (tw * 0.68, neck - 0.2), (tw * 0.66, neck - 0.36), (tw * 0.32, neck - 0.36)], y0 - STEP / 2, _M["collar"], body)
    if "tie" in details:
        _shape("Tie", [(-0.03, neck - 0.05), (0.03, neck - 0.05), (0.06, neck - 0.42), (0, neck - 0.5), (-0.06, neck - 0.42)], y0 - STEP / 2, _M["extra"], body)
    if "stripe" in details:
        _mesh("Stripe", [("poly", [(-tw * 0.98, th * 0.75), (tw * 0.98, th * 0.75), (tw * 0.98, th * 0.6), (-tw * 0.98, th * 0.6)])], y0 - STEP / 3, _M["collar"], body)
    if "nametag" in details:
        _shape("NameTag", [(-tw * 0.62, neck - 0.2), (-tw * 0.18, neck - 0.2), (-tw * 0.18, neck - 0.31), (-tw * 0.62, neck - 0.31)], y0 - STEP / 2, _M["tag"], body)

    # arms: in front of the shirt
    sh_z = neck - 0.1
    for side, sgn in (("L", 1), ("R", -1)):
        _arm(side, body, spec, sgn * tw * 0.92, sh_z, 0.68 * k, y0 - STEP * 1.5, _M["shirt"])

    # the head: the white circle, hair over it, the face marks on top
    yh = y0 - STEP * 3
    _shape("Head", _ellipse(0, 0, r, r, 64), yh, _M["white"], head)
    _hair(spec, head, 0, 0, r, yh - STEP)
    face = spec.get("face") or {}
    show = {"Eyes": face.get("eyes", "dots"), "Brows": face.get("brows", "flat"), "Mouth": face.get("mouth", "smirk")}
    _face_sets(head, 0, 0, r, yh - STEP * 2, show)
    extras = spec.get("extras") or []
    if "glasses" in extras:
        ex, ez = r * 0.33, -r * 0.08
        _mesh("Glasses", [("ring", -ex, ez, r * 0.2, r * 0.16), ("ring", ex, ez, r * 0.2, r * 0.16), ("raw", *_stroke([(-ex + r * 0.19, ez + r * 0.02), (ex - r * 0.19, ez + r * 0.02)], r * 0.04))], yh - STEP * 2.5, _M["ink"], head)
    if "moustache" in extras:
        _mesh("Moustache", [("poly", _ellipse(-r * 0.12, -r * 0.36, r * 0.15, r * 0.06, 20)), ("poly", _ellipse(r * 0.12, -r * 0.36, r * 0.15, r * 0.06, 20))], yh - STEP * 2.5, _M["ink"], head)
    if "cap" in extras:
        a0 = math.asin(0.5)   # the cap sits above the brows
        _shape("Hat", _ellipse(0, 0, r * 1.08, r * 1.08, 32, a0, math.pi - a0), yh - STEP * 1.5, _M["extra"], head)
        _shape("Hat.Brim", [(-r * 0.25, r * 0.56), (r * 1.25, r * 0.5), (r * 1.2, r * 0.41), (-r * 0.25, r * 0.45)], yh - STEP * 1.6, _M["extra"], head)

    root["loranze_face"] = f"{show['Eyes']},{show['Brows']},{show['Mouth']}"
    set_pose(root, spec.get("pose", "hips"))
    return root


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
_POSES = {"hips": ((40, 115), (40, 115)), "relaxed": ((10, 8), (10, 8)), "point": ((85, -5), (12, 10)),
          "wave": ((150, -30), (15, 10)), "shrug": ((35, -110), (35, -110)), "up": ((160, -10), (160, -10))}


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
        floor_me.materials.append(_mat("Studio.Floor", (0.55, 0.6, 0.68, 1)))
    floor = obj("Studio.Floor", floor_me)
    floor["loranze_role"] = "set"
    sun_data = bpy.data.lights.get("Studio.Sun") or bpy.data.lights.new("Studio.Sun", "SUN")
    sun_data.energy, sun_data.angle = 3.2, math.radians(8)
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
        bg.inputs["Color"].default_value = (0.62, 0.78, 0.95, 1)
        bg.inputs["Strength"].default_value = 0.9
    return cam
