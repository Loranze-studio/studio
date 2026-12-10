# SPDX-License-Identifier: GPL-3.0-or-later
"""The Toon Shorts kit: the style's acting, camera, light and life, as calls Loranze Agent makes in a shot.

Load it once in Blender (it stays loaded for the session), then call it in execute_blender_code:

    import importlib.util, sys
    if "toon" not in sys.modules:
        s = importlib.util.spec_from_file_location("toon", "<this file>")
        sys.modules["toon"] = m = importlib.util.module_from_spec(s); s.loader.exec_module(m)
    import toon
    toon.liven()                                   # the floor: everyone breathes and blinks, the camera floats
    pip = toon.character("Pip")
    toon.face(pip, toon.f(0.5), "smug")            # times: toon.f(seconds) is the frame at that second
    toon.talk(pip, toon.f(0.5), toon.f(2.6), "Watch this.")
    toon.gesture(pip, toon.f(1.2), "point")
    toon.giggle(pip, toon.f(2.8))
    toon.move(1, toon.f(3), "push", pip)           # the camera never holds still
    print(toon.report())                           # how alive the shot is: check before you finish

Everything keys the scene's animation, so it can be layered: later calls win at the frames they touch. Characters
are Toon Shorts standees (styles/toon-shorts/character.py): a top object (role "character") with .Body, .Head,
.Arm.L/R, .Fore.L/R, .Leg.L/R, .Hand.L/R joints and face sets Eyes_*/Brows_*/Mouth_*, Fx_*. Linked characters
(library overrides) work: only their joints and face sets are keyed, never their meshes or materials.
"""
import importlib.util
import json
import math
import os
import random
import re

import bpy
import bmesh
from mathutils import Euler, Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("toon_character", os.path.join(HERE, "character.py"))
template = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(template)
EXPRESSIONS, POSES = template.EXPRESSIONS, template._POSES
EYES, BROWS, MOUTHS = template.EYES, template.BROWS, template.MOUTHS


# ---------- time and things ----------

def scene():
    return bpy.context.scene


def fps():
    sc = scene()
    return sc.render.fps / sc.render.fps_base


def f(seconds):
    """The frame at `seconds` from the shot's start."""
    return int(round(scene().frame_start + seconds * fps()))


def _base(name):
    return re.sub(r"\.\d{3}$", "", name)


def characters():
    """Every character in the shot (their top objects)."""
    return [o for o in scene().objects if o.get("loranze_role") == "character"]


def character(name):
    """A character by its name or id ("Pip", "pip")."""
    want = name.lower()
    for o in characters():
        if _base(o.name).lower() == want or str(o.get("loranze_character", "")).lower() == want:
            return o
    raise ValueError(f"no character {name!r}: {', '.join(o.name for o in characters())}")


def _ch(c):
    return character(c) if isinstance(c, str) else c


def part(c, joint):
    """A character's joint: "Body", "Head", "Arm.L", "Fore.R", "Leg.L", "Hand.R"."""
    c = _ch(c)
    want = f"{_base(c.name)}.{joint}"
    for o in c.children_recursive:
        if _base(o.name) == want:
            return o
    return None


# ---------- keys ----------

def _fcurves(ob):
    ad = ob.animation_data
    if not ad or not ad.action:
        return []
    try:
        return list(ad.action.fcurves)
    except AttributeError:   # layered actions (Blender 5)
        from bpy_extras import anim_utils
        cb = anim_utils.action_get_channelbag_for_slot(ad.action, ad.action_slot)
        return list(cb.fcurves) if cb else []


def _remap(ob, path, index):
    """A 3D body (body3d.volumize) turns some joints about a different axis than the drawing did: the kit keys
    "rotation_euler[1]" (the turn in the drawing's plane) for a lean, a step, a knee; on a body those are forwards and
    back (about X). Returns (index, factor) for the real channel."""
    if path == "rotation_euler" and index == 1:
        f = ob.get("toon_xaxis") if hasattr(ob, "get") else None
        if f:
            return 0, float(f)
    return index, 1.0


def _fc(ob, path, index=0, remap=True):
    if remap:
        index, _ = _remap(ob, path, index)
    for fc in _fcurves(ob):
        if fc.data_path == path and fc.array_index == index:
            return fc
    return None


def value(ob, path, frame, index=None):
    """What a property is at a frame: from its keys when it has them, else as it is now."""
    cur = getattr(ob, path)
    if index is None and not hasattr(cur, "__len__"):
        fc = _fc(ob, path, 0)
        return fc.evaluate(frame) if fc else cur
    idx = range(len(cur)) if index is None else [index]
    out = []
    for i in idx:
        j, f = _remap(ob, path, i) if index is not None else (i, 1.0)
        fc = _fc(ob, path, j, remap=False)
        out.append((fc.evaluate(frame) if fc else cur[j]) / f)
    return out if index is None else out[0]


def _key(ob, path, frame, val, index=-1, interp="BEZIER", easing=None):
    """Set and key a property at a frame; `interp` sets that key's interpolation (to the next key). Always set:
    Blender gives a new key the previous key's interpolation, so a key after a cut would step too."""
    if index != -1:
        index, f = _remap(ob, path, index)
        if f != 1.0:
            val = val * f
    if path == "rotation_euler" and index == 1 and hasattr(ob, "get") and ob.get("toon_arm"):
        # a body's raised arm comes forwards, not out flat to the side: the higher it lifts, the more it swings round
        # in front (a wave, a point, a cheer read from the front and the side); reach() overrides it with its own solve
        sg = float(ob["toon_arm"])
        _key(ob, path, frame, -sg * max(0.0, min(0.95, (abs(val) - 0.35) * 0.75)), index=2, interp=interp, easing=easing)
    if index == -1:
        if hasattr(getattr(ob, path), "__len__"):
            setattr(ob, path, val)
        else:
            setattr(ob, path, val)
    else:
        getattr(ob, path)[index] = val
    ob.keyframe_insert(path, frame=frame, index=index)
    if interp or easing:
        n = len(getattr(ob, path)) if hasattr(getattr(ob, path), "__len__") else 1
        for i in (range(n) if index == -1 else [index]):
            fc = _fc(ob, path, i if n > 1 else 0)
            if fc:
                for kp in fc.keyframe_points:
                    if abs(kp.co.x - frame) < 0.01:
                        if interp:
                            kp.interpolation = interp
                        if easing:
                            kp.easing = easing


def _hold(ob, path, frame):
    """Key a property's current (evaluated) value at a frame, so a change after it starts from there."""
    v = value(ob, path, frame)
    _key(ob, path, frame, v)


# ---------- faces ----------

def _face_sets(c):
    sets = {"Eyes": {}, "Brows": {}, "Mouth": {}, "Fx": {}}
    for o in _ch(c).children_recursive:
        kind, _, which = _base(o.name).partition("_")
        if kind in sets and which:
            sets[kind][which] = o
    return sets


def face_at(c, frame):
    """The face shown at a frame: {"Eyes": …, "Brows": …, "Mouth": …}."""
    out = {}
    for kind, objs in _face_sets(c).items():
        if kind == "Fx":
            continue
        for which, o in objs.items():
            if not value(o, "hide_render", frame):
                out[kind] = which
    return out


def _show(objs, which, frame):
    start = scene().frame_start
    for name, o in objs.items():
        if not _fc(o, "hide_render") and frame > start:   # first change: the face before it stays as it was
            for p in ("hide_render", "hide_viewport"):
                _key(o, p, start, getattr(o, "hide_render"), interp="CONSTANT")
        for p in ("hide_render", "hide_viewport"):
            _key(o, p, frame, name != which, interp="CONSTANT")


def face(c, frame, expression=None, eyes=None, brows=None, mouth=None):
    """Pop the face at a frame (no in-betweens): an expression by name, or eyes / brows / mouth one by one."""
    c = _ch(c)
    if expression:
        if expression not in EXPRESSIONS:
            raise ValueError(f"no expression {expression!r}: {', '.join(EXPRESSIONS)}")
        eyes, brows, mouth = EXPRESSIONS[expression]
    sets = _face_sets(c)
    for kind, which, allowed in (("Eyes", eyes, EYES), ("Brows", brows, BROWS), ("Mouth", mouth, MOUTHS)):
        if which is None:
            continue
        if which not in sets[kind]:   # an older character without the newer marks: the nearest it has
            which = {"wink": "happy", "squint": "happy", "sideeye": "halflid", "worried": "sad", "raised": "up",
                     "laugh": "shout", "teeth": "grin", "open": "o"}.get(which, which)
        if which in sets[kind]:
            _show(sets[kind], which, frame)
    return face_at(c, frame)


def blink(c, frame):
    """A 2-frame blink (the eyes come back as they were)."""
    c = _ch(c)
    eyes = face_at(c, frame).get("Eyes", "dots")
    if eyes in ("closed", "happy", "squint", "wink"):
        return
    after = face_at(c, frame + 2).get("Eyes", eyes)
    _show(_face_sets(c)["Eyes"], "closed", frame)
    _show(_face_sets(c)["Eyes"], after, frame + 2)


def blinks(c, start=None, end=None, every=(1.8, 3.6), seed=0):
    sc = scene()
    start, end = start or sc.frame_start, end or sc.frame_end
    rnd = random.Random(hash(_ch(c).name) + seed)
    t = start + int(rnd.uniform(0.4, 1.2) * fps())
    while t < end - 3:
        blink(c, t)
        t += int(rnd.uniform(*every) * fps())


_OPEN = {"a": "open", "e": "teeth", "i": "teeth", "o": "o", "u": "o", "y": "teeth"}


def talk(c, start, end, text=None, rest=None):
    """The mouth flaps on the words between two frames, about 8 shapes a second, from the vowels when there's text;
    then the mouth comes back to `rest` (else what it was before)."""
    c = _ch(c)
    mouths = _face_sets(c)["Mouth"]
    rest = rest or face_at(c, max(scene().frame_start, start - 1)).get("Mouth", "line")
    vowels = [ch for ch in (text or "").lower() if ch in _OPEN] or list("aoeao")
    step = max(2, int(round(fps() / 8)))
    k, t = 0, start
    while t < end:
        shape = _OPEN[vowels[k % len(vowels)]] if k % 2 == 0 else ("line" if k % 4 == 1 else "smile")
        if shape not in mouths:
            shape = {"open": "o", "teeth": "grin"}.get(shape, "o")
        _show(mouths, shape, t)
        t += step + (1 if k % 3 == 2 else 0)
        k += 1
    _show(mouths, rest if rest in mouths else "line", end)


def emote(c, frame, kind="sweat", seconds=1.0):
    """Pop on a sweat drop, a blush or an anger mark for a while: sweat, blush, anger."""
    fx = _face_sets(c)["Fx"]
    o = fx.get(kind)
    if not o:
        return
    for p in ("hide_render", "hide_viewport"):
        if not _fc(o, p) and frame > scene().frame_start:
            _key(o, p, scene().frame_start, True, interp="CONSTANT")
        _key(o, p, frame, False, interp="CONSTANT")
        _key(o, p, frame + int(seconds * fps()), True, interp="CONSTANT")
    # the drop slides a little
    if kind == "sweat":
        z = o.location.z
        _key(o, "location", frame, z, index=2)
        _key(o, "location", frame + int(seconds * fps()), z - 0.08, index=2)


# ---------- the body ----------

def _arm_angles(name):
    if name not in POSES:
        raise ValueError(f"no pose {name!r}: {', '.join(POSES)}")
    out = {}
    for side, (o, b) in zip(("L", "R"), POSES[name]):
        sgn = 1 if side == "L" else -1
        out[f"Arm.{side}"] = -sgn * math.radians(o)
        out[f"Fore.{side}"] = sgn * math.radians(b)
    return out


def pose(c, frame, name, snap=3):
    """Strike an arm pose by `frame`, snapping in over `snap` frames with a little overshoot (POSES)."""
    c = _ch(c)
    for joint, ang in _arm_angles(name).items():
        j = part(c, joint)
        if not j:
            continue
        before = value(j, "rotation_euler", frame - snap, 1)
        _key(j, "rotation_euler", frame - snap, before, index=1, interp="BACK", easing="EASE_OUT")
        _key(j, "rotation_euler", frame, ang, index=1)


def gesture(c, frame, name, hold=0.8, back=None, snap=3):
    """A gesture on the stressed word: strike `name` at `frame`, hold, then go back to the pose before (or `back`)."""
    c = _ch(c)
    end = frame + int(hold * fps())
    was = {j: value(part(c, j), "rotation_euler", frame - snap, 1) for j in _arm_angles(name) if part(c, j)}
    pose(c, frame, name, snap)
    if back:
        pose(c, end + 4, back, 4)
    else:
        for j, a in was.items():
            o = part(c, j)
            _key(o, "rotation_euler", end, value(o, "rotation_euler", end, 1), index=1)
            _key(o, "rotation_euler", end + 5, a, index=1)


def _bump(ob, path, index, frames_values, interp="BEZIER"):
    for fr, v in frames_values:
        _key(ob, path, int(fr), v, index=index, interp=interp)


def _rest(ob, path, index, key):
    """A joint's rest value (its built height, a character's built scale): stored the first time it is asked for, from
    before any move, so a move never starts from another move's middle (a bob on a bob ratchets the body up)."""
    if key not in ob:
        fc = _fc(ob, path, index)
        ob[key] = fc.keyframe_points[0].co.y if fc and len(fc.keyframe_points) else getattr(ob, path)[index]
    return ob[key]


def _rest_pose(c, frame, joints):
    """Key the joints as they are at `frame` (only the ones a move will key and that have no keys yet: before their
    first key they'd take its value from the start of the shot)."""
    for j in joints:
        o = part(c, j)
        if o is not None and _fc(o, "rotation_euler", 1) is None:
            _key(o, "rotation_euler", frame, value(o, "rotation_euler", frame, 1), index=1)


def squash(c, frame, amount=0.12):
    """A squash-and-stretch pop on an accent (the whole character, 6 frames)."""
    c = _ch(c)
    sx0 = value(c, "scale", frame - 1, 0)
    sx, sy, sz = math.copysign(abs(_rest(c, "scale", 0, "loranze_rest_sx")), sx0), _rest(c, "scale", 1, "loranze_rest_sy"), _rest(c, "scale", 2, "loranze_rest_sz")
    for fr, kx, kz in ((frame - 1, 1, 1), (frame + 1, 1 + amount, 1 - amount), (frame + 3, 1 - amount / 2, 1 + amount / 2), (frame + 6, 1, 1)):
        _key(c, "scale", fr, (sx * kx, sy, sz * kz))


def hop(c, frame, height=0.25, seconds=0.4):
    """A little jump (excited, celebrating): up and down with a squash on take-off and landing."""
    c = _ch(c)
    z = value(c, "location", frame, 2)
    n = int(seconds * fps())
    _bump(c, "location", 2, [(frame, z), (frame + n // 2, z + height), (frame + n, z)])
    squash(c, frame - 1, 0.1)
    squash(c, frame + n, 0.14)
    for side, a in (("L", -0.35), ("R", 0.35)):   # the legs tuck out, away from each other
        leg = part(c, f"Leg.{side}")
        if leg:
            _bump(leg, "rotation_euler", 1, [(frame, 0), (frame + n // 2, a), (frame + n, 0)])


def _screen_dir(c, frame, to):
    """+1 if going to `to` moves the character towards its own left on screen (the card's +X), else -1."""
    bpy.context.view_layer.update()
    p0 = Vector(value(c, "location", frame))
    x = c.matrix_world.col[0].xyz
    return 1 if (Vector((to[0], to[1], p0.z)) - p0).dot(x) >= 0 else -1


def run(c, start, end, to, step=0.17):
    """Run to `to` ((x, y) on the ground): quick strides, the knees lifting and bending, the arms pumping bent at the
    elbows, the body leaning into the run and bouncing hard on every stride; a lean back to stop."""
    c = _ch(c)
    here = value(c, "location", start)
    if (Vector((to[0], to[1])) - Vector(here[:2])).length > 0.05:
        face_to(c, start + 2, _cheat(start + 2, here, to), snap=4)   # turned to the camera
        _face_along(c, start + 2, end, here, to)
    sgn_dir = _screen_dir(c, start, to)
    p0 = Vector(value(c, "location", start))
    p1 = Vector((to[0], to[1], p0.z))
    _key(c, "location", start, p0)
    _key(c, "location", end, p1, easing="EASE_OUT")
    n = max(2, int(step * fps()))
    _rest_pose(c, start, ("Leg.L", "Leg.R", "Shin.L", "Shin.R", "Arm.L", "Arm.R", "Fore.L", "Fore.R"))
    arms0 = {j: value(part(c, j), "rotation_euler", start, 1) for j in ("Arm.L", "Arm.R") if part(c, j)}
    b = part(c, "Body")
    if b:
        r0 = value(b, "rotation_euler", start, 1)
        _key(b, "rotation_euler", start, r0, index=1)
        _key(b, "rotation_euler", start + n, r0 + sgn_dir * math.radians(14), index=1)
        _key(b, "rotation_euler", end - 2, r0 + sgn_dir * math.radians(14), index=1)
        _key(b, "rotation_euler", end + 4, r0 - sgn_dir * math.radians(6), index=1)   # the brake
        _key(b, "rotation_euler", end + 10, r0, index=1)
    for k, t in enumerate(range(start + max(2, n // 2), end, n)):
        s = 1 if k % 2 == 0 else -1
        for side, sg in (("L", 1), ("R", -1)):
            leg, shin = part(c, f"Leg.{side}"), part(c, f"Shin.{side}")
            arm, fore = part(c, f"Arm.{side}"), part(c, f"Fore.{side}")
            fwd = s * sg   # this leg forward (+) or back (-)
            if leg:
                _key(leg, "rotation_euler", t, sgn_dir * math.radians(34) * fwd, index=1)
            if shin:   # the back leg's knee folds up behind
                _key(shin, "rotation_euler", t, -sgn_dir * math.radians(70 if fwd < 0 else 15), index=1)
            if arm:   # elbows out, the fists pumping up and down, opposite to the legs
                _key(arm, "rotation_euler", t, -sg * math.radians(28 - 22 * fwd), index=1)
            if fore:
                _key(fore, "rotation_euler", t, sg * math.radians(-100 - 25 * fwd), index=1)
        if b:
            z = _rest(b, "location", 2, "loranze_rest_z")
            _key(b, "location", t, z - 0.04, index=2)
            _key(b, "location", t + n // 2, z + 0.09, index=2)
    for side, sg in (("L", 1), ("R", -1)):
        for joint, rest in ((f"Leg.{side}", 0.0), (f"Shin.{side}", 0.0), (f"Fore.{side}", sg * math.radians(8))):
            o = part(c, joint)
            if o:
                _key(o, "rotation_euler", end + 3, rest, index=1)
    for j, a in arms0.items():
        _key(part(c, j), "rotation_euler", end + 4, a, index=1)
    if b:
        _key(b, "location", end + 3, b["loranze_rest_z"], index=2)
    _mark(end, "arrive", _base(c.name))


def jump(c, frame, height=0.7, seconds=0.7):
    """A real jump: a crouch to load (knees bent, arms back), the take-off stretched with the arms flung up, a tuck
    at the top, and a landing that squashes and bends the knees before standing. `frame` is the take-off."""
    c = _ch(c)
    z = value(c, "location", frame, 2)
    n = int(seconds * fps())
    wind = max(4, int(0.25 * fps()))
    top, land = frame + n // 2, frame + n
    _bump(c, "location", 2, [(frame - wind, z), (frame, z), (top, z + height), (land, z)])
    fc = _fc(c, "location", 2)
    if fc:   # fast off the ground, hang at the top, fast down
        for kp in fc.keyframe_points:
            if abs(kp.co.x - frame) < 0.5:
                kp.interpolation, kp.easing = "SINE", "EASE_OUT"
            elif abs(kp.co.x - top) < 0.5:
                kp.interpolation, kp.easing = "SINE", "EASE_IN"
    knees(c, frame - 2, 60, wind - 2)            # load
    squash(c, frame - 4, 0.12)
    pose(c, frame - 2, "scared", wind - 2)       # arms back and low
    knees(c, frame + 2, 0, 3)                    # spring
    pose(c, frame + 3, "up", 4)                  # arms flung up
    squash(c, frame, -0.12)                      # stretched as it leaves
    knees(c, top, 45, n // 3)                    # tucked at the top
    knees(c, land - 1, 5, 3)
    knees(c, land + 3, 55, 4)                    # landing
    squash(c, land, 0.16)
    pose(c, land + 3, "relaxed", 4)
    knees(c, land + 12, 0, 8)
    _mark(frame, "jump", _base(c.name))
    _mark(land, "land", _base(c.name))


def away(c, frame, on=True):
    """Turn the back to the camera (a pop, like a card flipped round), or back to the front (on=False): from behind
    you see the back of the head (all hair; a bald head stays plain), no face and no front of the clothes."""
    c = _ch(c)
    if c.get("toon_3d"):   # a body really turns its back
        fc = next((f for f in _fcurves(c) if f.data_path == '["toon_heading"]'), None)
        h = fc.evaluate(frame) if fc else c.get("toon_heading", 0.0)
        face_to(c, frame, math.degrees(h + (math.pi if on else -math.pi)), snap=3)
        return
    backs = [o for o in c.children_recursive if _base(o.name).split(".")[0].startswith("Back_")]
    for o in backs:
        for p in ("hide_render", "hide_viewport"):
            _key(o, p, frame - 1, bool(value(o, p, frame - 1) > 0.5), interp="CONSTANT")
            _key(o, p, frame, not on, interp="CONSTANT")
    for joint in ("Face", "Front", "HatFront"):
        o = part(c, joint)
        if o is None:
            continue
        before = value(o, "scale", frame - 1)
        _key(o, "scale", frame - 1, before, interp="CONSTANT")
        _key(o, "scale", frame, (0.0, 0.0, 0.0) if on else (1.0, 1.0, 1.0), interp="CONSTANT")


def lean(c, frame, degrees=8, snap=4):
    """Lean the upper body (+ toward the character's left)."""
    b = part(c, "Body")
    if b:
        _hold(b, "rotation_euler", frame - snap)
        _key(b, "rotation_euler", frame, math.radians(degrees), index=1)


def tilt(c, frame, degrees=8, snap=4):
    """Tilt the head (curious, cheeky): + toward the character's left."""
    h = part(c, "Head")
    if h:
        _hold(h, "rotation_euler", frame - snap)
        _key(h, "rotation_euler", frame, math.radians(degrees), index=1)


def nod(c, frame, times=2, depth=0.05):
    h = part(c, "Head")
    if not h:
        return
    z = value(h, "location", frame, 2)
    keys = [(frame, z)]
    for k in range(times):
        keys += [(frame + 3 + 6 * k, z - depth), (frame + 6 + 6 * k, z)]
    _bump(h, "location", 2, keys)


def shake_head(c, frame, times=3, width=0.05):
    h = part(c, "Head")
    if not h:
        return
    x = value(h, "location", frame, 0)
    keys = [(frame, x)] + [(frame + 2 + 3 * k, x + (width if k % 2 == 0 else -width)) for k in range(times * 2)] + [(frame + 2 + 6 * times, x)]
    _bump(h, "location", 0, keys)


def giggle(c, frame, seconds=1.2, then=None):
    """A giggle: squinting eyes and a toothy grin, the head bobbing fast, the shoulders shaking; then the face before
    (or `then`, an expression)."""
    c = _ch(c)
    before = face_at(c, frame - 1)
    face(c, frame, "giggle")
    n = int(seconds * fps())
    h, b = part(c, "Head"), part(c, "Body")
    if h:
        z = value(h, "location", frame, 2)
        _bump(h, "location", 2, [(frame + k, z + (0.03 if (k // 3) % 2 else 0)) for k in range(0, n, 3)] + [(frame + n, z)])
    if b:
        r = value(b, "rotation_euler", frame, 1)
        _bump(b, "rotation_euler", 1, [(frame + k, r + math.radians(3 if (k // 3) % 2 else -3)) for k in range(0, n, 3)] + [(frame + n, r)])
    if then:
        face(c, frame + n, then)
    else:
        face(c, frame + n, eyes=before.get("Eyes"), brows=before.get("Brows"), mouth=before.get("Mouth"))


def laugh(c, frame, seconds=1.6, then=None):
    """A big laugh: eyes shut, mouth wide, head thrown back and bouncing, a hop of the shoulders."""
    c = _ch(c)
    before = face_at(c, frame - 1)
    face(c, frame, "laugh")
    n = int(seconds * fps())
    tilt(c, frame + 3, 10, 3)
    h = part(c, "Head")
    if h:
        z = value(h, "location", frame, 2)
        _bump(h, "location", 2, [(frame + k, z + (0.05 if (k // 4) % 2 else 0)) for k in range(0, n, 4)] + [(frame + n, z)])
    squash(c, frame, 0.08)
    tilt(c, frame + n, 0, 4)
    face(c, frame + n, then) if then else face(c, frame + n, eyes=before.get("Eyes"), brows=before.get("Brows"), mouth=before.get("Mouth"))


def flip(c, frame, facing="left"):
    """Turn the drawing to face screen-left or screen-right (a pop: cards flip)."""
    c = _ch(c)
    sx = abs(value(c, "scale", frame, 0)) * (1 if facing == "right" else -1)
    _key(c, "scale", frame, sx, index=0, interp="CONSTANT")


def walk(c, start, end, to, step=0.3):
    """Walk to `to` ((x, y) on the ground) between two frames: the bouncy cartoon walk (legs scissor, arms swing,
    the body bobs on every step). A 3D body walks where it goes, its legs stepping with the ground it covers, and only
    when its path is clear (see _walk3d): it returns the frame it really arrives."""
    c = _ch(c)
    if c.get("toon_3d"):
        return _walk3d(c, start, end, to)
    p0 = Vector(value(c, "location", start))
    p1 = Vector((to[0], to[1], p0.z))
    if (p1 - p0).length > 0.05:
        face_to(c, start + 3, _cheat(start + 3, p0, to), snap=6)   # the way it walks, turned to the camera
        _face_along(c, start + 3, end, p0, p1)   # ...of every moment: the camera moves too
    _key(c, "location", start, p0)
    _key(c, "location", end, p1)
    n = max(2, int(step * fps()))
    _rest_pose(c, start, ("Leg.L", "Leg.R", "Arm.L", "Arm.R"))
    arms0 = {sd: value(part(c, f"Arm.{sd}"), "rotation_euler", start, 1) for sd in ("L", "R") if part(c, f"Arm.{sd}")}
    for k, t in enumerate(range(start + n // 2, end, n)):
        s = 1 if k % 2 == 0 else -1
        for side, sg in (("L", 1), ("R", -1)):
            leg, arm = part(c, f"Leg.{side}"), part(c, f"Arm.{side}")
            if leg:
                _key(leg, "rotation_euler", t, math.radians(22) * s * sg, index=1)
            if arm:
                _key(arm, "rotation_euler", t, -sg * math.radians(15 + 12 * s * sg), index=1)
        b = part(c, "Body")
        if b:
            z = _rest(b, "location", 2, "loranze_rest_z")
            _key(b, "location", t, z, index=2)
            _key(b, "location", t + n // 2, z + 0.05, index=2)
    for side in ("L", "R"):
        leg = part(c, f"Leg.{side}")
        if leg:
            _key(leg, "rotation_euler", end, 0.0, index=1)
        if side in arms0:
            _key(part(c, f"Arm.{side}"), "rotation_euler", end + 2, arms0[side], index=1)
    b = part(c, "Body")
    if b:
        _key(b, "location", end, _rest(b, "location", 2, "loranze_rest_z"), index=2)


BODY_R = 0.34       # a character's footprint (metres, at scale 1): no one walks through it
CLEAR = 0.12        # the gap kept between bodies, and between a body and a mount or vehicle


def _footprints(frame, skip=None):
    """Who and what takes up ground at a frame: [(kind, name, centre or obb, radius)]. Characters are circles; a mount
    or vehicle (loranze_role "mount"/"vehicle", or an armature with meshes, like the horse) a box from its mesh."""
    sc = scene()
    if sc.frame_current != frame:
        sc.frame_set(frame)
    dg = bpy.context.evaluated_depsgraph_get()
    out = []
    for c in characters():
        if c is skip:
            continue
        p = c.matrix_world.translation
        out.append(("character", c.name, Vector((p.x, p.y)), BODY_R * c.matrix_world.to_scale().x))
    for o in scene().objects:
        if o.get("loranze_role") not in ("mount", "vehicle"):
            continue
        ms = [m for m in o.children_recursive if m.type == "MESH" and not m.hide_render] or ([o] if o.type == "MESH" else [])
        if not ms:
            continue
        big = max(ms, key=lambda m: len(m.data.vertices))
        e = big.evaluated_get(dg)
        bb = [Vector(v) for v in e.bound_box]
        out.append(("mount", o.name, (big.matrix_world.copy(), min(v.x for v in bb), max(v.x for v in bb), min(v.y for v in bb), max(v.y for v in bb)), 0.0))
    return out


def _gap(p, fp):
    """How far a point is from a footprint's edge (negative: inside)."""
    kind, _, shape, r = fp
    if kind == "character":
        return (p - shape).length - r
    mw, x0, x1, y0, y1 = shape
    q = mw.inverted() @ Vector((p.x, p.y, mw.translation.z))
    cl = Vector((min(max(q.x, x0), x1), min(max(q.y, y0), y1), q.z))
    w = mw @ cl
    inside = x0 <= q.x <= x1 and y0 <= q.y <= y1
    dd = (Vector((w.x, w.y)) - p).length
    return -dd if inside else dd


def _walk_path(p0, p1, n):
    """Where a walk is on each of its frames (eased in and out, as the keys are)."""
    out = []
    for i in range(n + 1):
        s = i / max(1, n)
        s = s * s * (3 - 2 * s)
        out.append(p0.lerp(p1, s))
    return out


def _walk3d(c, start, end, to, stride=0.62):
    """A 3D body's walk. The rule: nobody walks through anybody or anything that moves (another character, a horse, a
    cart): the walk is checked frame by frame against where they will be, and waits (up to 3 s) until the way is
    clear, keeping its pace. Returns the frame it arrives (scenes key what follows from it)."""
    sc = scene()
    p0 = Vector(value(c, "location", start))
    p1 = Vector((to[0], to[1], p0.z))
    n = max(2, end - start)
    path = _walk_path(Vector((p0.x, p0.y)), Vector((p1.x, p1.y)), n)
    r = BODY_R * c.matrix_world.to_scale().x
    keep = sc.frame_current
    wait = 0
    for wait in range(0, int(3 * fps()) + 1, 2):
        ok = True
        for i in range(2, n + 1, 2):   # (its first steps may start beside someone: a handover, a talk)
            for fp in _footprints(start + wait + i, skip=c):
                if _gap(path[i], fp) < r + CLEAR and _gap(path[i], fp) < _gap(path[0], fp) - 0.02:
                    ok = False
                    break
            if not ok:
                break
        if ok:
            break
    else:
        print(f"[toon] walk: {c.name}'s way to {tuple(round(v, 2) for v in to)} stays blocked: move it, or move them")
    sc.frame_set(keep)
    if wait:
        print(f"[toon] walk: {c.name} waits {wait / fps():.2f} s for the way to clear (arrives at frame {end + wait})")
    s, e = start + wait, end + wait
    if (p1 - p0).length > 0.05:
        face_to(c, s + 3, (p1.x, p1.y), snap=6)
    _key(c, "location", s, p0)
    _key(c, "location", e, p1)
    # the legs and arms from the ground covered: a step every `stride` metres, the knees bending through the swing,
    # the arms swinging against the legs; nothing moves when it stands
    legs = {sd: (part(c, f"Leg.{sd}"), part(c, f"Shin.{sd}"), part(c, f"Arm.{sd}")) for sd in ("L", "R")}
    dist, prev = 0.0, Vector(value(c, "location", s))
    b = part(c, "Body")
    z0 = _rest(b, "location", 2, "loranze_rest_z") if b else 0.0
    for f in range(s - 1, e + 2):
        p = Vector(value(c, "location", f))
        step = (p - prev).length
        dist += step
        prev = p
        amp = min(1.0, step * fps() / 1.1) if s <= f <= e else 0.0
        ph = dist / stride * math.pi
        for sd, sg in (("L", 1), ("R", -1)):
            leg, shin, arm = legs[sd]
            sw = sg * math.sin(ph)
            if leg:
                _key(leg, "rotation_euler", f, -0.45 * amp * sw, index=0, interp="LINEAR")
            if shin:
                _key(shin, "rotation_euler", f, 0.75 * amp * max(0.0, math.cos(ph) * sg), index=0, interp="LINEAR")
            if arm:
                _key(arm, "rotation_euler", f, 0.3 * amp * sw, index=0, interp="LINEAR")
        if b:
            _key(b, "location", f, z0 + 0.04 * amp * abs(math.sin(ph)), index=2, interp="LINEAR")
    return e


def overlaps(start=None, end=None, every=2):
    """The rule check: frames where a character goes into another character or a mount (gap under 0). Run it before
    rendering; fix any it finds (move someone, time the walk, path around). Returns [(frame, who, what, gap)]."""
    sc = scene()
    start, end = start or sc.frame_start, end or sc.frame_end
    keep, found = sc.frame_current, []
    for f in range(start, end + 1, every):
        fps_ = _footprints(f)
        for c in characters():
            if c.constraints.get("Toon.Ride") or c.get("toon_riding"):
                continue
            p = c.matrix_world.translation
            p = Vector((p.x, p.y))
            r = BODY_R * c.matrix_world.to_scale().x
            for fp in fps_:
                if fp[1] == c.name:
                    continue
                g = _gap(p, fp) - r
                if g < 0:
                    found.append((f, c.name, fp[1], round(g, 2)))
    sc.frame_set(keep)
    for f, a, b, g in found[:20]:
        print(f"[toon] overlap: frame {f}: {a} is {-g:.2f} m into {b}")
    return found


def hold(c, prop, hand="R", offset=(0, -0.02, 0), upright=False):
    """Put a prop in a hand: it follows every gesture. Scale the prop to cartoon size first. `upright`: it hangs
    (a lantern, a bucket, a bag by its handle): it goes where the hand goes but stays upright, swinging only round
    the vertical. Give an offset that puts its handle in the hand (a hanging thing: its top)."""
    c, sock = _ch(c), part(c, f"Hand.{hand}")
    if not sock:
        raise ValueError("this character has no hand sockets (rebuild it with the current template)")
    if upright:   # it follows the hand's position only; the offset is in the world (a hanging thing: down)
        prop.parent = None
        k = prop.constraints.get("Toon.Hang") or prop.constraints.new("COPY_LOCATION")
        k.name, k.target, k.use_offset = "Toon.Hang", sock, True
        prop.location = offset
        return
    prop.parent = sock
    prop.matrix_parent_inverse = Matrix.Identity(4)
    prop.location = offset


def _quiet(ob, path, index, a, b, pad=4):
    """Take the idle wobble (NOISE modifiers) off one channel between frames a and b (eased over `pad` frames each
    side), keeping it everywhere else: a hand that holds something stays on it."""
    fc = _fc(ob, path, index)
    if not fc:
        return
    for m in [m for m in fc.modifiers if m.type == "NOISE"]:
        s0, e0 = (m.frame_start, m.frame_end) if m.use_restricted_range else (-1e6, 1e6)
        if e0 <= a - pad or s0 >= b + pad:
            continue
        if e0 > b + pad:   # the wobble after the hold
            n = fc.modifiers.new("NOISE")
            n.strength, n.scale, n.phase, n.offset = m.strength, m.scale, m.phase, m.offset
            n.use_restricted_range, n.frame_start, n.frame_end = True, b, e0
            n.blend_in, n.blend_out = pad, m.blend_out
        if s0 < a - pad:   # the wobble before it
            m.use_restricted_range, m.frame_end, m.blend_out = True, a, pad
            m.frame_start = s0 if s0 > -1e6 else scene().frame_start - 100
        else:
            fc.modifiers.remove(m)


def reach(c, hand, frame, point, elbow="out", hold=0):
    """Put a hand exactly on a point in the world at a frame (two-joint inverse kinematics in the character's flat
    drawing: the shoulder and the elbow turn, the hand lands). The point is taken where the CAMERA sees it (along the
    line of sight onto the drawing), so the hand covers the thing on screen however far behind or in front of the
    card it is. Key the camera first. `elbow` "out" bends the elbow away from the body, "in" towards it. `hold`
    (seconds): the hand stays put that long (the idle wobble is taken off the arm). Returns how far the hand still is
    from the point (metres; 0 when it reaches)."""
    c = _ch(c)
    sh, el, hd = part(c, f"Arm.{hand}"), part(c, f"Fore.{hand}"), part(c, f"Hand.{hand}")
    if not (sh and el and hd):
        raise ValueError("this character has no arm joints (rebuild it with the current template)")
    if c.get("toon_3d"):
        return _reach3d(c, hand, frame, point, elbow, hold, sh, el, hd)
    sc = scene()
    keep = sc.frame_current
    if keep != frame:
        sc.frame_set(frame)   # the drawing faces the camera of THIS frame
    sgn = 1 if hand == "L" else -1
    P = Vector(point)
    pm = sh.parent.matrix_world
    cam = sc.camera
    if cam is not None:   # onto the drawing's plane along the line of sight
        from mathutils.geometry import intersect_line_plane
        eye = cam.matrix_world.translation
        hit = intersect_line_plane(eye, P, sh.matrix_world.translation, pm.col[1].xyz.normalized())
        if hit is not None and (hit - eye).dot(P - eye) > 0:
            P = hit
    t = pm.inverted() @ P
    d = Vector((t.x - sh.location.x, t.z - sh.location.z))
    a, b = el.location.length, hd.location.length
    dist = max(1e-4, min(d.length, a + b - 1e-4))
    phi_d = math.atan2(sgn * d.x, -d.y)          # the direction to the point, as an angle out from straight down
    alpha = math.acos(max(-1, min(1, (a * a + dist * dist - b * b) / (2 * a * dist))))
    beta = math.acos(max(-1, min(1, (b * b + dist * dist - a * a) / (2 * b * dist))))
    k = 1 if elbow == "out" else -1
    up, fore = phi_d + k * alpha, phi_d - k * beta
    _key(sh, "rotation_euler", frame, -sgn * up, index=1)
    _key(el, "rotation_euler", frame, sgn * (up - fore), index=1)
    if hold:
        end = frame + int(hold * fps())
        _key(sh, "rotation_euler", end, -sgn * up, index=1)
        _key(el, "rotation_euler", end, sgn * (up - fore), index=1)
        _quiet(sh, "rotation_euler", 1, frame, end)
    if keep != frame:
        sc.frame_set(keep)
    s_ = sh.parent.matrix_world.to_scale().x or 1.0
    return max(0.0, d.length - (a + b)) * s_


def _reach3d(c, hand, frame, point, elbow, hold, sh, el, hd):
    """reach() for a 3D body: the shoulder first swings the arm round the vertical so the point lies in the arm's
    plane, then the same two-joint solve lands the hand on it (no camera trick: the hand is really there)."""
    sc = scene()
    keep = sc.frame_current
    if keep != frame:
        sc.frame_set(frame)
    sgn = 1 if hand == "L" else -1
    t = sh.parent.matrix_world.inverted() @ Vector(point)
    v = t - sh.location
    hz = Vector((v.x, v.y))
    yaw = math.atan2(sgn * v.y, sgn * v.x) if hz.length > 1e-4 else 0.0
    yaw = max(-math.radians(130), min(math.radians(130), yaw))
    d = Vector((sgn * hz.length, v.z))
    a, b = el.location.length, hd.location.length
    dist = max(1e-4, min(d.length, a + b - 1e-4))
    phi_d = math.atan2(sgn * d.x, -d.y)
    alpha = math.acos(max(-1, min(1, (a * a + dist * dist - b * b) / (2 * a * dist))))
    beta = math.acos(max(-1, min(1, (b * b + dist * dist - a * a) / (2 * b * dist))))
    k = 1 if elbow == "out" else -1
    up, fore = phi_d + k * alpha, phi_d - k * beta
    for f_ in [frame] + ([frame + int(hold * fps())] if hold else []):
        _key(sh, "rotation_euler", f_, -sgn * up, index=1)
        _key(sh, "rotation_euler", f_, yaw, index=2)   # after the lift's own forward swing: the solve wins
        _key(el, "rotation_euler", f_, sgn * (up - fore), index=1)
    if hold:
        _quiet(sh, "rotation_euler", 1, frame, frame + int(hold * fps()))
    if keep != frame:
        sc.frame_set(keep)
    return max(0.0, d.length - (a + b)) * (sh.parent.matrix_world.to_scale().x or 1.0)


def grip(c, prop, start, end, hands=("R", "L"), at=(0.08, 0.3), step=1, elbow="out", lead=0.3, release=0.3):
    """Hold a 3D prop by its handle with one or two hands, from `start` to `end`: animate the PROP (where it is, how it
    turns: a hammer's swing, a broom's sweep, a steering wheel), and every `step` frames each hand is solved onto its
    spot on the handle (`at`: shares of the handle's length from its butt), so the fists ride on it through the whole
    move. The handle runs along the prop's local +Z from its origin; its length is the prop's "loranze_handle"
    property, else its height. The fists are drawn in front of the handle and the arms behind it: a real grip.
    The arms reach in over `lead` seconds before and go back to how they were over `release` seconds after. Key the
    camera first: the hands land where the camera sees the handle.
    Returns the worst miss (metres): above about 0.03 the prop moved out of reach; bring it closer to the body."""
    c = _ch(c)
    sc = scene()
    L = float(prop.get("loranze_handle", 0)) or prop.dimensions.z
    sc.frame_set(start)
    inv = c.matrix_world.inverted()
    front = (inv @ prop.matrix_world.translation).y - float(prop.get("loranze_radius", 0.03)) - 0.02
    for h in hands:   # the fist in front of the handle (a drawing only: a body's fist is really round it)
        fist = next((o for o in part(c, f"Hand.{h}").children if o.type == "MESH"), None)
        if fist and not c.get("toon_3d"):
            wy = (inv @ fist.matrix_world @ Vector(fist.data.vertices[0].co)).y
            fist.location.y += front - wy
    worst = 0.0
    keep = sc.frame_current
    n_in, n_out = int(lead * fps()), int(release * fps())
    before = {}
    for h in hands:   # where the arms were: they reach in from there and go back there
        for j in (part(c, f"Arm.{h}"), part(c, f"Fore.{h}")):
            before[j] = value(j, "rotation_euler", start - n_in, 1)
            for kf in [k for fc in _fcurves(j) if fc.data_path == "rotation_euler" and fc.array_index == 1
                       for k in fc.keyframe_points if start - n_in < k.co.x < end + n_out][::-1]:
                next(fc for fc in _fcurves(j) if fc.data_path == "rotation_euler" and fc.array_index == 1).keyframe_points.remove(kf)
    for h in hands:   # the hands hold still on the handle: no idle wobble while they grip
        _quiet(part(c, f"Arm.{h}"), "rotation_euler", 1, start, end)
    for f in range(start, end + 1, step):
        sc.frame_set(f)
        for h, share in zip(hands, at):
            pt = prop.matrix_world @ Vector((0, 0, share * L))
            worst = max(worst, reach(c, h, f, pt, elbow))
    sc.frame_set(keep)
    if n_in or n_out:
        for j, v in before.items():
            if n_in:
                _key(j, "rotation_euler", start - n_in, v, index=1)
            if n_out:
                _key(j, "rotation_euler", end + n_out, v, index=1)
    return round(worst, 3)


def ink_outline(ob, width=0.012):
    """Give a 3D prop or set piece the style's ink line: a black shell just outside it, seen only at its edges."""
    m = bpy.data.materials.get("Toon.InkHull")
    if not m:
        m = bpy.data.materials.new("Toon.InkHull")
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (0.007, 0.005, 0.008, 1)
        # the shell's faces that point away (its near side) are see-through, whatever the render settings: only its
        # far side shows, peeking out round the edges as the ink line
        geo, clear, mix = nt.nodes.new("ShaderNodeNewGeometry"), nt.nodes.new("ShaderNodeBsdfTransparent"), nt.nodes.new("ShaderNodeMixShader")
        nt.links.new(geo.outputs["Backfacing"], mix.inputs[0])
        nt.links.new(em.outputs[0], mix.inputs[1])
        nt.links.new(clear.outputs[0], mix.inputs[2])
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
        m.use_backface_culling = True
    import bmesh
    bm = bmesh.new()   # the shell only hides behind the shape when every face points outwards
    bm.from_mesh(ob.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()
    if m.name not in [s.name for s in ob.data.materials if s]:
        ob.data.materials.append(m)
    mod = ob.modifiers.get("Ink") or ob.modifiers.new("Ink", "SOLIDIFY")
    mod.thickness, mod.offset, mod.use_flip_normals, mod.use_rim = width, 1.0, True, False
    mod.material_offset = len(ob.data.materials) - 1


def pop_in(c, frame, seconds=0.3):
    """Appear with a pop (scale from nothing, overshoot, settle)."""
    c = _ch(c)
    s = Vector(value(c, "scale", frame + int(seconds * fps()) + 1))
    n = int(seconds * fps())
    _key(c, "scale", frame, s * 0.01)
    _key(c, "scale", frame + int(n * 0.7), s * 1.12)
    _key(c, "scale", frame + n, s)


# ---------- life: the floor every shot starts from ----------

def _noise(ob, path, index, strength, scale, start, end, seed):
    fc = _fc(ob, path, index)
    if not fc:
        _key(ob, path, start, value(ob, path, start, index), index=index)
        fc = _fc(ob, path, index)
    m = fc.modifiers.new("NOISE")
    m.strength, m.scale, m.phase = strength, scale, seed
    m.use_restricted_range, m.frame_start, m.frame_end = True, start, end
    m.blend_in = m.blend_out = min(6, (end - start) / 4)
    return m


def idle(c, start=None, end=None, energy=1.6):
    """Alive while standing: breathing, a weight shift and sway of the body, the head tilting and rolling, the arms
    drifting, blinks. Layers under everything else. The reference's bodies are never still: energy 1.6 is the
    floor (measured by eye: a visible sway every second); 2-2.5 for an excited or nervous character."""
    sc, c = scene(), _ch(c)
    start, end = start or sc.frame_start, end or sc.frame_end
    seed = (hash(c.name) % 97) * 1.0
    b, h = part(c, "Body"), part(c, "Head")
    if b:
        _noise(b, "rotation_euler", 1, 0.05 * energy, fps() * 1.4, start, end, seed)
        _noise(b, "location", 2, 0.012 * energy, fps() * 0.7, start, end, seed + 3)
        _noise(b, "location", 0, 0.02 * energy, fps() * 1.8, start, end, seed + 5)   # weight shifting side to side
    if h:
        _noise(h, "rotation_euler", 1, 0.09 * energy, fps() * 1.1, start, end, seed + 7)
        _noise(h, "rotation_euler", 0, 0.05 * energy, fps() * 1.5, start, end, seed + 9)   # a nod-ish drift
    for side in ("L", "R"):
        a = part(c, f"Arm.{side}")
        if a:
            _noise(a, "rotation_euler", 1, 0.06 * energy, fps() * 1.6, start, end, seed + (11 if side == "L" else 13))
    blinks(c, start, end)


def paper(cam=None):
    """Make every character a true 2D drawing from any camera angle, the reference's way: the card always lies in
    the camera's picture plane (it faces the LENS's direction, not just its position), keeps its up pointing up the
    picture, and pivots about its hips. From high above it tilts back and you look down on the whole drawing; from low it
    leans forward; at the edge of a wide lens it never skews. (The old card only turned about the vertical: seen from
    above or at a wide angle it squashed and swivelled.) liven() calls this; call it again after changing camera."""
    sc = scene()
    cam = cam or sc.camera
    if not cam:
        return
    far = bpy.data.objects.get("Toon.ViewFar")
    if far is None:
        far = bpy.data.objects.new("Toon.ViewFar", None)
        sc.collection.objects.link(far)
        far.hide_render = True
        far.empty_display_size = 0.1
    far.parent = cam
    far.matrix_parent_inverse.identity()
    far.location = (0.0, 0.0, 1.0e4)   # 10 km behind the lens: aiming at it = facing the picture plane
    for c in characters():
        for con in [k for k in c.constraints if k.type == "LOCKED_TRACK" or k.name.startswith("Toon.Face")]:
            c.constraints.remove(con)
        if c.get("toon_3d"):
            _body_rig(c, cam)
            continue
        _view_rig(c, cam)
        con = c.constraints.new("TRACK_TO")
        con.name = "Toon.Face"
        con.target = far
        con.track_axis, con.up_axis = "TRACK_NEGATIVE_Y", "UP_Z"
        # lean BACK only (a camera above: you look down on the drawing); a camera below doesn't tip it at the lens,
        # it stays upright, as the reference's low shots do
        for k in [k for k in c.constraints if k.name == "Toon.Face.Upright"]:
            c.constraints.remove(k)
        lim = c.constraints.new("LIMIT_ROTATION")
        lim.name = "Toon.Face.Upright"
        lim.use_limit_x = True
        lim.min_x, lim.max_x = math.radians(-90), 0.0
        # the lean turns about the hips, not the feet: leaning back from the feet would sink the head into a slope or
        # a wall behind (a ditch, a hill); about the hips the head stays clear and the feet only lift when seen from above
        for k in [k for k in c.constraints if k.name == "Toon.Face.Pivot"]:
            c.constraints.remove(k)
        pv = c.constraints.new("PIVOT")
        pv.name = "Toon.Face.Pivot"
        pv.use_relative_location = True
        pv.offset = (0.0, 0.0, 0.9 * c.scale.z)
        pv.rotation_range = "ALWAYS_ACTIVE"


def _drive(ob, path, index, expr, view):
    """Drive one channel from the character's view helper (its ["v"]: -1 seen from straight below, 0 at eye level,
    1 from straight above): `expr` uses up (0-1, how far above) and dn (0-1, how far below)."""
    try:
        ob.driver_remove(path, index)
    except TypeError:
        pass
    d = ob.driver_add(path, index).driver
    d.type = "SCRIPTED"
    for nm in ("v", "s", "c"):
        var = d.variables.new()
        var.name, var.type = nm, "SINGLE_PROP"
        var.targets[0].id_type, var.targets[0].id, var.targets[0].data_path = "OBJECT", view, f'["{nm}"]'
    # up/dn: how far above/below (0-1); side: how far round to a profile (0-1); fs: which way it faces on screen (±1);
    # front: 0-1 how much of the front shows (0 from behind)
    d.expression = (expr.replace("up", "max(v, 0)").replace("dn", "max(-v, 0)").replace("side", "abs(s)")
                    .replace("fs", "(s / max(abs(s), 0.001))").replace("front", "clamp((c + 0.6) * 2.5, 0, 1)"))   # a card keeps its profile until well round behind; a real back view is away()


def _cheat(frame, frm, to, limit=35, away=155):
    """Where a mover should face so the camera sees its front or side, not its back: the way it goes, turned towards
    the camera (at `frame`) until it is at most `limit` degrees off it. A cartoon card seen from behind reads as
    walking away; only a move truly away from the camera (more than `away` degrees off it) shows the back."""
    cam = scene().camera
    d = Vector((to[0] - frm[0], to[1] - frm[1]))
    if cam is None or d.length < 1e-4:
        return to
    cl = Vector(value(cam, "location", frame))
    v = Vector((cl.x - frm[0], cl.y - frm[1]))
    if v.length < 1e-4:
        return to
    off = math.degrees(d.angle(v))
    if off <= limit or off >= away:
        return to
    turn = math.radians(off - limit) * (1 if d.x * v.y - d.y * v.x > 0 else -1)   # towards the camera
    d.rotate(Matrix.Rotation(turn, 2))
    return (frm[0] + d.x, frm[1] + d.y)


def _face_along(c, start, end, p0, p1, every=4, limit=35, away=155):
    """Keep a mover facing the way it goes, turned to the camera of every moment (`every` frames): the camera moves
    while it walks, so one turn at the start isn't enough."""
    sc = scene()
    keep = sc.frame_current
    n = max(1, end - start)
    fc = next((f for f in _fcurves(c) if f.data_path == '["toon_heading"]'), None)
    prev = fc.evaluate(start) if fc else c.get("toon_heading", 0.0)
    for f in list(range(start + 3, end, every)) + [end]:
        u = min(1.0, max(0.0, (f - start) / n))
        here = (p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u)
        ahead = (here[0] + (p1[0] - p0[0]), here[1] + (p1[1] - p0[1]))
        tgt = _cheat(f, here, ahead, limit, away)
        h = math.atan2(tgt[0] - here[0], -(tgt[1] - here[1]))
        h = prev + ((h - prev + math.pi) % (2 * math.pi) - math.pi)
        c["toon_heading"] = h
        c.keyframe_insert('["toon_heading"]', frame=f)
        prev = h
    sc.frame_set(keep)


def _body_rig(c, cam):
    """A 3D body (body3d): its heading turns it for real, and like an animator it cheats towards the lens: the body
    turns a little and the head more towards the camera of every frame (at most 26 and 43 degrees), so a face never
    goes round the far side of the head and a profile still shows the eyes and mouth. Drivers: any camera move gets it."""
    if "toon_heading" not in c:
        c["toon_heading"] = 0.0
    try:
        c.driver_remove("rotation_euler", 2)
    except TypeError:
        pass
    d = c.driver_add("rotation_euler", 2).driver
    d.type = "SCRIPTED"
    v = d.variables.new()
    v.name, v.type = "h", "SINGLE_PROP"
    v.targets[0].id_type, v.targets[0].id, v.targets[0].data_path = "OBJECT", c, '["toon_heading"]'
    d.expression = "h"
    for j, share, most in ((part(c, "Body"), 0.25, 0.45), (part(c, "Head"), 0.45, 0.75)):
        if j is None:
            continue
        try:
            j.driver_remove("delta_rotation_euler", 2)
        except TypeError:
            pass
        d = j.driver_add("delta_rotation_euler", 2).driver
        d.type = "SCRIPTED"
        for vn, ob, ax in (("cx", cam, "LOC_X"), ("cy", cam, "LOC_Y"), ("rx", c, "LOC_X"), ("ry", c, "LOC_Y")):
            v = d.variables.new()
            v.name, v.type = vn, "TRANSFORMS"
            v.targets[0].id, v.targets[0].transform_type, v.targets[0].transform_space = ob, ax, "WORLD_SPACE"
        v = d.variables.new()
        v.name, v.type = "h", "SINGLE_PROP"
        v.targets[0].id_type, v.targets[0].id, v.targets[0].data_path = "OBJECT", c, '["toon_heading"]'
        d.expression = (f"clamp({share} * atan2(sin(atan2(cx - rx, ry - cy) - h), cos(atan2(cx - rx, ry - cy) - h)), "
                        f"-{most}, {most})")


def astride(c, frame=None, spread=62):
    """Sit a 3D body astride a mount (a horse, a donkey, a bike): the thighs open round the barrel and forwards, the
    knees bend so the feet hang by the stirrups. Seat its hips on the saddle yourself (a COPY_LOCATION to the seat)."""
    c = _ch(c)
    for sd, sg in (("L", -1), ("R", 1)):
        leg, shin = part(c, f"Leg.{sd}"), part(c, f"Shin.{sd}")
        if leg:
            leg.rotation_euler = (math.radians(-40), sg * math.radians(spread), 0.0)
        if shin:
            shin.rotation_euler = (math.radians(50), -sg * math.radians(spread * 0.75), 0.0)


def face_to(c, frame, target, snap=4, cheat=None):
    """Turn the character in the world to face `target`: an angle (degrees, 0 = facing -Y) or a point (x, y). The
    drawing then shows its front, three-quarter, profile or back from wherever the camera is (the full turnaround).
    `cheat` (degrees, or True for 35): turn towards the camera of that frame until at most that far off it, the film
    cheat: two characters talking face each other with `cheat=True`, so the camera sees both faces, not profiles."""
    c = _ch(c)
    if isinstance(target, (int, float)):
        h = math.radians(target)
    else:
        p = Vector(value(c, "location", frame))
        if cheat:
            target = _cheat(frame, p, target, 35 if cheat is True else cheat, away=181)
        h = math.atan2(target[0] - p.x, -(target[1] - p.y))   # forward is (sin h, -cos h)
    if "toon_heading" not in c:
        c["toon_heading"] = 0.0
    fc = next((f for f in _fcurves(c) if f.data_path == '["toon_heading"]'), None)
    prev = fc.evaluate(frame - snap) if fc else c["toon_heading"]
    h = prev + ((h - prev + math.pi) % (2 * math.pi) - math.pi)   # the short way round
    c["toon_heading"] = prev
    c.keyframe_insert('["toon_heading"]', frame=frame - snap)
    c["toon_heading"] = h
    c.keyframe_insert('["toon_heading"]', frame=frame)


def _shape_driver(key_block, expr, view):
    try:
        key_block.driver_remove("value")
    except TypeError:
        pass
    d = key_block.driver_add("value").driver
    d.type = "SCRIPTED"
    for nm in ("s", "c", "v"):
        var = d.variables.new()
        var.name, var.type = nm, "SINGLE_PROP"
        var.targets[0].id_type, var.targets[0].id, var.targets[0].data_path = "OBJECT", view, f'["{nm}"]'
    d.expression = expr


def _fold_far(o, view):
    """Two shape keys on a pair of face marks: FarL folds the marks at +X (the card's back when it faces screen right)
    into a point, FarR the ones at -X. Driven past three-quarter, so side-on one eye shows."""
    me = o.data
    if not me.shape_keys:
        o.shape_key_add(name="Basis")
    for nm, sg in (("FarL", 1), ("FarR", -1)):
        kb = me.shape_keys.key_blocks.get(nm) or o.shape_key_add(name=nm)
        pts = [v.co.copy() for v in me.vertices]
        side = [i for i, p in enumerate(pts) if p.x * sg > 0]
        if side:
            cx = sum(pts[i].x for i in side) / len(side)
            cz = sum(pts[i].z for i in side) / len(side)
            for i, p in enumerate(pts):
                kb.data[i].co = (cx, p.y, cz) if i in side else p
        _shape_driver(kb, f"clamp(({'' if sg > 0 else '-'}s - 0.5) * 4, 0, 1)", view)


def _bulge(c, body, view):
    """Side-on the body is not a symmetric egg: the belly and chest push out on the side it faces. Every flat piece
    of the body's clothes gets the same two shape keys (towards -X / +X), so seams, stripes and stitching follow."""
    shirt = next((o for o in body.children if _base(o.name) == "Shirt" and o.type == "MESH"), None)
    if shirt is None:
        return
    xs = [v.co.x for v in shirt.data.vertices]
    zs = [v.co.z for v in shirt.data.vertices]
    w, z0, z1 = max(abs(x) for x in xs), min(zs), max(zs)
    zc, hh = z0 + 0.45 * (z1 - z0), 0.55 * (z1 - z0)
    skip = {part(c, "Head"), part(c, "Arm.L"), part(c, "Arm.R")}
    def under_skip(o):
        p = o.parent
        while p is not None and p is not body:
            if p in skip:
                return True
            p = p.parent
        return False
    for o in body.children_recursive:
        if o.type != "MESH" or o in skip or under_skip(o):
            continue
        if not o.data.shape_keys:
            o.shape_key_add(name="Basis")
        for nm, dirn in (("BulgeNeg", -1), ("BulgePos", 1)):
            kb = o.data.shape_keys.key_blocks.get(nm) or o.shape_key_add(name=nm)
            for i, v in enumerate(o.data.vertices):
                x, z = v.co.x, v.co.z
                bump = max(0.0, 1 - ((z - zc) / hh) ** 2)
                push = 0.22 * w * bump * max(0.0, dirn * x) / w
                kb.data[i].co = (x + dirn * push, v.co.y, z)
            # facing screen right (s > 0) the front is the card's -X
            _shape_driver(kb, "clamp(s * 1.2, 0, 1)" if dirn < 0 else "clamp(-s * 1.2, 0, 1)", view)


def _view_rig(c, cam):
    """The vertical 2.5D turn (paper() turns the card to the lens; this redraws it for how high the lens is): from
    above, the hair spreads down over the crown, the face slides down the head and flattens, the body and legs
    foreshorten under a bigger head; from below, the face rides up, the head shrinks and the legs grow. All drivers,
    so any camera move (and every later shot) gets it with no keys."""
    name = _base(c.name)
    view = bpy.data.objects.get(f"Toon.View.{name}")
    if view is None:
        view = bpy.data.objects.new(f"Toon.View.{name}", None)
        scene().collection.objects.link(view)
        view.hide_render, view.empty_display_size = True, 0.05
    view["v"] = 0.0
    try:
        view.driver_remove('["v"]')
    except TypeError:
        pass
    d = view.driver_add('["v"]').driver
    d.type = "SCRIPTED"
    for vn, ob, ax in (("cx", cam, "LOC_X"), ("cy", cam, "LOC_Y"), ("cz", cam, "LOC_Z"), ("rx", c, "LOC_X"), ("ry", c, "LOC_Y"), ("rz", c, "LOC_Z")):
        var = d.variables.new()
        var.name, var.type = vn, "TRANSFORMS"
        var.targets[0].id, var.targets[0].transform_type, var.targets[0].transform_space = ob, ax, "WORLD_SPACE"
    if "toon_heading" not in c:
        c["toon_heading"] = 0.0
    for prop, ex in (("s", "(sin(h) * (cy - ry) + cos(h) * (cx - rx)) / sqrt((cx - rx) * (cx - rx) + (cy - ry) * (cy - ry) + 0.000001)"),
                     ("c", "(sin(h) * (cx - rx) - cos(h) * (cy - ry)) / sqrt((cx - rx) * (cx - rx) + (cy - ry) * (cy - ry) + 0.000001)")):
        view[prop] = 0.0 if prop == "s" else 1.0
        try:
            view.driver_remove(f'["{prop}"]')
        except TypeError:
            pass
        dd = view.driver_add(f'["{prop}"]').driver
        dd.type = "SCRIPTED"
        for vn, ob, ax in (("cx", cam, "LOC_X"), ("cy", cam, "LOC_Y"), ("rx", c, "LOC_X"), ("ry", c, "LOC_Y")):
            var = dd.variables.new()
            var.name, var.type = vn, "TRANSFORMS"
            var.targets[0].id, var.targets[0].transform_type, var.targets[0].transform_space = ob, ax, "WORLD_SPACE"
        var = dd.variables.new()
        var.name, var.type = "h", "SINGLE_PROP"
        var.targets[0].id_type, var.targets[0].id, var.targets[0].data_path = "OBJECT", c, '["toon_heading"]'
        dd.expression = ex
    d.expression = "clamp(atan2(cz - rz - 1.9, sqrt((cx - rx) * (cx - rx) + (cy - ry) * (cy - ry)) + 0.0001) / 1.5708, -1.0, 1.0)"
    body, head, face = part(c, "Body"), part(c, "Head"), part(c, "Face")
    head_mesh = next((o for o in c.children_recursive if _base(o.name) == "Head" and o.type == "MESH"), None)
    if not (body and head and face and head_mesh):
        return
    r = head_mesh.dimensions.x / 2 / 1.04
    hip = _rest(body, "location", 2, "loranze_rest_z")
    # the face: down and flatter from above, up a little from below
    # (from straight above: a disc of hair with the face squeezed into a sliver at its bottom edge)
    _drive(face, "delta_location", 2, f"-{0.64 * r:.4f} * up + {0.2 * r:.4f} * dn", view)
    _drive(face, "delta_scale", 2, "1 - 0.58 * up - 0.18 * dn", view)
    # the horizontal turn: round to a profile the face rides to the front edge and narrows; from behind it is gone
    _drive(face, "delta_location", 0, f"-{0.62 * r:.4f} * s", view)   # s > 0: facing screen-left (the card's -X)
    _drive(face, "delta_scale", 0, "(1 - 0.4 * side) * front + 0.0001", view)
    # side-on only the near eye, brow and cheek show: the far one folds away (a shape key per side, collapsing the
    # marks on the back half of the face into nothing)
    for o in face.children_recursive:
        kind = _base(o.name).split("_")[0]
        if o.type == "MESH" and kind in ("Eyes", "Brows", "Blush", "Glasses", "Lashes") or _base(o.name) == "Fx_blush":
            _fold_far(o, view)
    # a hat or helmet turns with the head: its front marks slide a little, and whatever sticks out to one side (a
    # cap's brim, a helmet's plume, the hair under the cap) is mirrored to the side it belongs on, whichever way the
    # face looks (drawn for a face turned to +X: the brim in front, the plume and tuft behind)
    hf = part(c, "HatFront")
    if hf:
        _drive(hf, "delta_location", 0, f"-{0.2 * r:.4f} * s", view)
    sides = [o for o in c.children_recursive if _base(o.name).split("_")[0] in ("Hat.Brim", "Hat.Brim.Stitch", "Hair.Tuft")]
    for o in sides + [o for o in (part(c, "HelmPlume"),) if o]:
        _drive(o, "delta_scale", 0, "-1 if s > 0 else 1", view)
    fr = part(c, "Front")
    if fr:
        _drive(fr, "delta_location", 0, f"-{0.32 * r:.4f} * s", view)
        _drive(fr, "delta_scale", 0, "(1 - 0.4 * side) * front + 0.0001", view)
    _drive(body, "delta_scale", 0, "1 - 0.4 * side", view)   # side-on, the bean is a narrow egg
    _bulge(c, body, view)
    # the arms side-on: both shoulders come in to the middle (they overlap, like a person seen from the side), and the
    # arm on the far side goes behind the body
    for sd, sg in (("L", 1), ("R", -1)):
        sh = part(c, f"Arm.{sd}")
        if sh is None:
            continue
        _drive(sh, "delta_location", 0, f"{-sh.location.x * 0.8:.4f} * side / (1 - 0.4 * side)", view)
        far = f"0.055 * clamp({'' if sg > 0 else '-'}s * 3, 0, 1)"   # the card's +X (L) is the back when it faces screen right
        _drive(sh, "delta_location", 1, far, view)   # the joints (the arm's line is hooked to them, the hand rides on them)
    for o in c.children_recursive:   # long hair: behind the body from the front, over the back from behind
        if _base(o.name).split("_")[0] == "Hair.LongBack":
            _drive(o, "delta_scale", 0, "clamp((-c - 0.6) * 8, 0, 1) + 0.0001", view)
            _drive(o, "delta_scale", 2, "clamp((-c - 0.6) * 8, 0, 1) + 0.0001", view)
    for o in c.children_recursive:   # bows and knots are tied at the front: not seen from behind
        if _base(o.name).split("_")[0] in ("Sash.BowL", "Sash.BowR", "Sash.TailL", "Sash.TailR", "Sash.Knot", "Strap.Knot", "Strap.LoopL", "Strap.LoopR", "Strap.Tail"):
            _drive(o, "delta_scale", 0, "front + 0.0001", view)
    u = r / 150
    for sd, sg in (("L", 1), ("R", -1)):
        leg = part(c, f"Leg.{sd}")
        if leg:   # the legs come together seen from the side
            _drive(leg, "delta_location", 0, f"{-leg.location.x * 0.85:.4f} * side", view)
        for o in c.children_recursive:   # the feet point the way it faces
            if _base(o.name) in (f"Foot.{sd}", f"Foot.{sd}.Shine"):
                _drive(o, "delta_location", 0, f"{16 * u:.4f} * side * (-fs - {sg})", view)
    # the body and legs foreshorten from above (stretch a little from below), and the body sits on the new hips
    # from below the card stays upright (it never tips at the lens), so it is seen squashed by the angle: everything
    # is stretched back by 1/cos of it, and the drawing keeps its true shape
    comp = "(1 / max(cos(dn * 1.5708), 0.55))"
    legs = f"((1 - 0.72 * up + 0.25 * dn) * {comp})"
    _drive(body, "delta_scale", 2, f"(1 - 0.6 * up) * {comp}", view)
    _drive(body, "delta_location", 2, f"{hip:.4f} * ({legs} - 1)", view)
    for sd in ("L", "R"):
        leg = part(c, f"Leg.{sd}")
        if leg:
            _drive(leg, "delta_scale", 2, legs, view)
            _drive(leg, "delta_location", 2, f"{hip:.4f} * ({legs} - 1)", view)
    # the head stays round (undo the body's squash), a little bigger from above, smaller from below
    _drive(head, "delta_scale", 2, "(1 + 0.2 * up - 0.15 * dn) / (1 - 0.6 * up)", view)
    _drive(head, "delta_scale", 0, "(1 + 0.2 * up - 0.15 * dn) / (1 - 0.4 * side)", view)
    # a knot or bun on the crown: seen from above it sits in the middle of the hair, in front of it
    for o in c.children_recursive:
        if _base(o.name).split("_")[0] in ("Hair.Knot", "Hair.Pin", "Hair.Pin.EndL", "Hair.Pin.EndR", "Hair.Bun"):
            _drive(o, "delta_location", 2, f"-{0.85 * r:.4f} * up", view)
            _drive(o, "delta_location", 0, f"{0.3 * r:.4f} * s", view)   # to the back of the head
            _drive(o, "delta_location", 1, "-0.045 * clamp(up * 10, 0, 1)", view)
    # the crown: the hair's own colour spreading down over the top of the head (a bald head shows its scalp)
    hair = next((o for o in c.children_recursive if _base(o.name) == "Hair" and o.type in ("MESH", "CURVE") and o.material_slots), None)
    if hair is None:
        return
    crown = next((o for o in c.children_recursive if _base(o.name) == "Crown"), None)
    if crown is None:
        R, y = r * 1.0, head_mesh.data.vertices[0].co.y - 0.012 * 2.3
        def shape(z, sag):
            a0 = math.asin(max(-0.99, min(0.99, z / R)))
            arc = [(R * math.cos(t), R * math.sin(t)) for t in [a0 + (math.pi - 2 * a0) * i / 40 for i in range(41)]]
            w = R * math.cos(a0)
            chord = [(-w + 2 * w * j / 12, z - sag * (1 - ((-w + 2 * w * j / 12) / max(w, 1e-6)) ** 2)) for j in range(1, 12)]
            return [(x * 1.04, y, zz) for x, zz in arc + chord]   # as wide as the head (it is 4% wider than tall)
        me = bpy.data.meshes.new(f"{name}.Crown")
        base = shape(R * 0.42, 0.0)
        me.from_pydata(base, [], [tuple(range(len(base)))])
        me.materials.append(hair.material_slots[0].material)
        crown = bpy.data.objects.new("Crown", me)
        for col in c.users_collection:
            col.objects.link(crown)
        crown.parent = head_mesh.parent
        crown.matrix_parent_inverse.identity()
        crown.location = head_mesh.location
        crown["loranze_role"], crown["loranze_role_source"] = "part", "set"
        crown.shape_key_add(name="Basis")
        top = crown.shape_key_add(name="Above")
        for pt, co in zip(top.data, shape(-R * 0.5, R * 0.14)):
            pt.co = co
    side_hair = next((o for o in c.children_recursive if _base(o.name) == "SideHair"), None)
    STEPS = 8   # the hairline sweeps in steps: one blend from edge to profile cuts inside the circle (a floating blob)
    if side_hair is not None and "P1" not in side_hair.data.shape_keys.key_blocks:   # an older single-step build
        bpy.data.objects.remove(side_hair, do_unlink=True)
        side_hair = None
    if side_hair is None:
        R, y = r * 1.0, head_mesh.data.vertices[0].co.y - 0.012 * 2.7
        def cover(xcut, bulge):
            """The part of the head behind a hairline at x = xcut: it runs from the crown down round where an ear
            would be (bulging toward the face by `bulge` a little below the middle) to the nape, always on the
            head's outline at both ends."""
            a = math.acos(max(-1.0, min(1.0, xcut / R)))
            arc = [(R * math.cos(t), R * math.sin(t)) for t in [a + (2 * math.pi - 2 * a) * i / 48 for i in range(49)]]
            zt = R * math.sin(a)
            line = []
            for j in range(1, 14):
                z = -zt + 2 * zt * j / 14
                u = (z / max(zt, 1e-6) + 0.2) / 1.2 if z > -0.2 * zt else (z / max(zt, 1e-6) + 0.2) / 0.8
                line.append((xcut + bulge * (1 - u * u), z))
            return [(x * 1.04, y, z) for x, z in arc + line]
        base = cover(-R * 0.999, 0.0)
        me = bpy.data.meshes.new(f"{name}.SideHair")
        me.from_pydata(base, [], [tuple(range(len(base)))])
        me.materials.append(hair.material_slots[0].material)
        side_hair = bpy.data.objects.new("SideHair", me)
        for col in c.users_collection:
            col.objects.link(side_hair)
        side_hair.parent = head_mesh.parent
        side_hair.matrix_parent_inverse.identity()
        side_hair.location = head_mesh.location
        side_hair["loranze_role"], side_hair["loranze_role_source"] = "part", "set"
        prev = side_hair.shape_key_add(name="Basis")
        for k in range(1, STEPS + 1):   # the hairline from the far edge to the profile's, on the circle all the way
            f = k / STEPS
            kb = side_hair.shape_key_add(name=f"P{k}")
            kb.relative_key = prev
            for pt, co in zip(kb.data, cover(R * (-0.999 + 1.049 * f), R * 0.18 * f)):
                pt.co = co
            prev = kb
        full = side_hair.shape_key_add(name="Back")
        full.relative_key = prev
        for pt, co in zip(full.data, cover(R * 0.999, 0.0)):
            pt.co = co
    turn = "(clamp(abs(s) * abs(s) * 1.15, 0, 1) if c >= 0 else 1)"
    keys = [(f"P{k}", f"clamp({turn} * {STEPS} - {k - 1}, 0, 1)") for k in range(1, STEPS + 1)]
    for kname, ex in keys + [("Back", "clamp(-c * 1.4, 0, 1)")]:
        kb = side_hair.data.shape_keys.key_blocks[kname]
        try:
            kb.driver_remove("value")
        except TypeError:
            pass
        dk = kb.driver_add("value").driver
        dk.type = "SCRIPTED"
        for nm in ("s", "c"):
            var = dk.variables.new()
            var.name, var.type = nm, "SINGLE_PROP"
            var.targets[0].id_type, var.targets[0].id, var.targets[0].data_path = "OBJECT", view, f'["{nm}"]'
        dk.expression = ex
    # mirrored to the back of the head: the hair is behind the face, whichever way it looks
    _drive(side_hair, "delta_scale", 0, "-1 if s > 0 else 1", view)
    key = crown.data.shape_keys.key_blocks["Above"]
    try:
        key.driver_remove("value")
    except TypeError:
        pass
    dk = key.driver_add("value").driver
    dk.type = "SCRIPTED"
    var = dk.variables.new()
    var.name, var.type = "v", "SINGLE_PROP"
    var.targets[0].id_type, var.targets[0].id, var.targets[0].data_path = "OBJECT", view, '["v"]'
    dk.expression = "clamp(v * 1.15, 0.0, 1.0)"


def liven(start=None, end=None):
    """The floor of every shot: every character idles and blinks, and the camera floats (and slowly creeps in if it
    has no move yet). Call it first, then act the shot on top."""
    sc = scene()
    start, end = start or sc.frame_start, end or sc.frame_end
    # fast actions smear, as the reference's (a hammer blow blurs across 2-3 frames)
    sc.render.use_motion_blur = True
    sc.render.motion_blur_shutter = 0.18   # a light smear on fast actions only; the reference's frames read sharp
    paper()
    for c in characters():
        idle(c, start, end)
    cam = sc.camera
    if cam:
        if not _fc(cam, "location", 0):
            target = _aim(characters()[0]) if characters() else None
            if target is not None:
                move(start, end, "creep", characters()[0])
        handheld(start, end)


# ---------- the camera ----------

# how much the frame shows, as its HEIGHT in metres at the subject (9:16: the width is 0.56 of it; a head is 0.8 m wide)
# (template 3: a 2.4 m character with a 0.7 m head; a close-up's face fills about half the frame's width, like the
# reference's)
SIZES = {"extreme": 1.5, "close": 2.2, "medium": 3.0, "full": 3.8, "wide": 8.0, "establishing": 16.0}
ANGLES = {"eye": 4, "low": -14, "worm": -32, "high": 28, "overhead": 72}


def _vfov(cam):
    """The camera's vertical field of view (radians), for the 9:16 frame."""
    d, sc = cam.data, scene()
    rx, ry = sc.render.resolution_x * sc.render.pixel_aspect_x, sc.render.resolution_y * sc.render.pixel_aspect_y
    if d.sensor_fit == "VERTICAL":
        return 2 * math.atan(d.sensor_height / 2 / d.lens)
    if d.sensor_fit == "AUTO" and ry > rx:   # AUTO: the sensor width spans the longer side
        return 2 * math.atan(d.sensor_width / 2 / d.lens)
    h = 2 * math.atan(d.sensor_width / 2 / d.lens)
    return 2 * math.atan(math.tan(h / 2) * ry / rx)


def _aim(target):
    """A point to frame: a character (its face), an object, or a point."""
    if target is None:
        return None
    if isinstance(target, (tuple, list, Vector)):
        return Vector(target)
    c = target if not isinstance(target, str) else character(target)
    if c.get("loranze_role") == "character":
        h = part(c, "Head")
        return (h.matrix_world.translation if h else c.matrix_world.translation + Vector((0, 0, 1.8))).copy()
    return c.matrix_world.translation.copy()


def _look(pos, at, prev=None):
    q = (at - pos).to_track_quat("-Z", "Y")
    return q.to_euler("XYZ", prev) if prev is not None else q.to_euler("XYZ")


def _cam_at(frame):
    cam = scene().camera
    return Vector(value(cam, "location", frame)), Euler(value(cam, "rotation_euler", frame))


def _key_cam(frame, pos, rot, interp="BEZIER"):
    cam = scene().camera
    _key(cam, "location", frame, pos, interp=interp)
    _key(cam, "rotation_euler", frame, rot, interp=interp)


def frame_on(target, size="medium", angle="eye", side=0.0, height=None):
    """Where the camera goes to frame a target at a shot size and angle: (position, rotation). `side` swings the view
    round the target (degrees, + to the right). Sizes and angles: SIZES, ANGLES."""
    sc = scene()
    cam = sc.camera
    aim = _aim(target)
    V = SIZES.get(size, SIZES["medium"])
    d = V / 2 / math.tan(_vfov(cam) / 2)
    # face in the upper third: aim a little below the face for the bigger sizes
    look_at = aim - Vector((0, 0, V * (0.14 if size in ("medium", "full", "wide") else 0.04)))
    flat = (look_at - cam.matrix_world.translation)
    flat.z = 0
    if flat.length < 1e-3:
        flat = Vector((0, 1, 0))
    flat.normalize()
    flat.rotate(Matrix.Rotation(math.radians(-side), 3, "Z"))
    el = math.radians(ANGLES.get(angle, 4) if height is None else 0)
    pos = look_at - flat * d * math.cos(el) + Vector((0, 0, d * math.sin(el)))
    if height is not None:
        pos.z = height
    return pos, _look(pos, look_at, cam.rotation_euler)


def place(frame, target, size="medium", angle="eye", side=0.0):
    """Put the camera on a framing at a frame (a key)."""
    pos, rot = frame_on(target, size, angle, side)
    _key_cam(frame, pos, rot)


def cut(frame, target, size="close", angle="eye", side=0.0):
    """A cut inside the shot: the camera jumps to a new framing at `frame` (holds the old one until then)."""
    cam = scene().camera
    p, r = _cam_at(frame - 1)
    _key_cam(frame - 1, p, r, interp="CONSTANT")
    place(frame, target, size, angle, side)


def fly(start, end, waypoints, hold=0.15):
    """One continuous camera flight through places, the style's main camera tool: `waypoints` is a list of
    (target, size, angle, side) (or just a target), visited in order from `start` to `end`. The camera eases
    into each framing, lingers there for `hold` of its share of the time (the picture reads), then flies on.
    A new picture every 1-2 s with no cut: push into a face, crane up to the landmark, swoop to the next character."""
    cam = scene().camera
    pts = [w if isinstance(w, (tuple, list)) and not isinstance(w, Vector) and len(w) and not isinstance(w[0], (int, float)) else (w,) for w in waypoints]
    n = len(pts)
    if n == 0:
        return
    span = (end - start) / n
    keep = cam.location.copy()
    prev = None
    for i, w in enumerate(pts):
        target, size, angle, side = (list(w) + [None, "medium", "eye", 0.0][len(w):])[:4]
        if prev is not None:
            cam.location = prev   # frame the next place as seen from where the camera is coming from
        pos, rot = frame_on(target, size or "medium", angle or "eye", side or 0.0)
        a = round(start + span * i + (span * (1 - hold) if i else 0))
        b = round(start + span * (i + 1)) if i < n - 1 else end
        if i == 0:
            _key_cam(start, pos, rot)
            a = start
        else:
            _key_cam(a, pos, rot)
        if b - a > 2:   # the linger is still a move (measured: 3-4 axes at once): drift in, orbit and rise a little
            aim = _aim(target) if target is not None else pos + Vector((0, 1, 0))
            secs = (b - a) / fps()
            off = pos - aim
            off.rotate(Matrix.Rotation(math.radians((7 if i % 2 == 0 else -7) * secs), 3, "Z"))   # back and forth
            p2 = aim + off * (1 - 0.06 * secs) + Vector((0, 0, 0.12 * secs))
            _key_cam(b, p2, _look(p2, aim, rot))
        prev = pos
    cam.location = keep
    for fc in _fcurves(cam):
        if fc.data_path in ("location", "rotation_euler"):
            for k in fc.keyframe_points:
                if start <= k.co.x <= end:
                    k.interpolation, k.easing = "BEZIER", "AUTO"
                    k.handle_left_type = k.handle_right_type = "AUTO_CLAMPED"
            fc.update()


def tour(beats, end=None, whip=0.3, drift=1.0, overshoot=3.5, blur=0.5):
    """ONE take through a world where everything happens at once: the camera holds on an event, then WHIP-PANS
    (a big, fast turn, `whip` seconds, smeared by motion blur) to the next event, and the next. The style's main
    camera: the story's 3-4 events all play at the same time in one set, and the camera swings between them.

    `beats`: a list of dicts in time order, each the framing the camera lands on at `frame`:
      {"frame": f, "target": a character, object or point (followed while held if it moves),
       "size": "close"…"establishing", "angle": "eye"/"low"/"high"…, "side": degrees round the target,
       "at": a camera position to pan from (optional: stand still and turn, the lens framing the size),
       "whip": seconds for this whip (optional), "lens": mm (optional, with "at"),
       "follow": 0-1, how closely the hold follows a moving target (1, default: keeps it framed; 0.5: a galloping
       horse rides across the frame and out, the camera turning after it, never a smeared chase)}
    The camera arrives at each beat's framing at its frame (whipping in over the seconds before it, overshooting a
    few degrees and settling), then holds, drifting and following the target, until the next whip begins. The first
    beat is where the take starts. Returns the frames the whips start on (keep a key action off them: act, then move)."""
    sc = scene()
    cam = sc.camera
    end = end or sc.frame_end
    for k in [k for k in cam.constraints if k.type in ("TRACK_TO", "DAMPED_TRACK", "LOCKED_TRACK")]:
        cam.constraints.remove(k)
    sc.render.use_motion_blur = True
    sc.render.motion_blur_shutter = blur   # holds are slow (sharp); a whip smears across the frame like a real one
    prev_rot = None
    whips = []

    def framing(b, fr, from_pos):
        sc.frame_set(fr)
        target = b["target"]
        aim = _aim(target)
        if b.get("at") is not None:
            pos = Vector(b["at"])
            V = SIZES.get(b.get("size", "medium"), SIZES["medium"])
            look_at = aim - Vector((0, 0, V * (0.14 if b.get("size", "medium") in ("medium", "full", "wide") else 0.04)))
            dist = (look_at - pos).length
            if b.get("lens"):
                lens = b["lens"]
            else:   # the lens that makes `size` fill the frame's height from here
                vf = 2 * math.atan(V / 2 / max(0.1, dist))
                d = cam.data
                rx, ry = sc.render.resolution_x, sc.render.resolution_y
                sensor = d.sensor_width * (ry / rx if (d.sensor_fit != "VERTICAL" and ry > rx) else 1.0) if d.sensor_fit != "VERTICAL" else d.sensor_height
                lens = sensor / 2 / math.tan(vf / 2)
            lens = max(14.0, min(120.0, lens))
            return pos, look_at, lens
        keep = cam.location.copy()
        cam.location = from_pos
        cam.data.lens = b.get("lens", 24.0 if b.get("size", "medium") in ("wide", "establishing") else 28.0)
        pos, rot = frame_on(target, b.get("size", "medium"), b.get("angle", "eye"), b.get("side", 0.0))
        cam.location = keep
        V = SIZES.get(b.get("size", "medium"), SIZES["medium"])
        look_at = aim - Vector((0, 0, V * (0.14 if b.get("size", "medium") in ("medium", "full", "wide") else 0.04)))
        return pos, look_at, cam.data.lens

    def key(fr, pos, look_at, lens):
        nonlocal prev_rot
        rot = _look(pos, look_at, prev_rot) if prev_rot is not None else _look(pos, look_at)
        if prev_rot is not None:
            rot.make_compatible(prev_rot)
        _key(cam, "location", fr, pos)
        _key(cam, "rotation_euler", fr, rot)
        _key(cam.data, "lens", fr, lens)
        prev_rot = rot.copy()
        return rot

    cur = cam.location.copy()
    for i, b in enumerate(beats):
        a = int(b["frame"])
        nxt = beats[i + 1] if i + 1 < len(beats) else None
        if nxt is not None:
            h = int(nxt["frame"]) - max(3, round(nxt.get("whip", whip) * fps()))
        else:
            h = end
        pos, look_at, lens = framing(b, a, cur)
        if i > 0:   # land a few degrees past the framing, in the whip's direction, then settle back
            came = (look_at - cur)
            came.z = 0
            side_dir = Vector((-(look_at - pos).y, (look_at - pos).x, 0)).normalized() if (look_at - pos).length > 1e-3 else Vector((1, 0, 0))
            prev_aim = (pos + (_cam_at(a - 1)[1].to_matrix() @ Vector((0, 0, -10))))
            turn_sign = 1.0 if side_dir.dot(prev_aim - look_at) < 0 else -1.0
            over = look_at + side_dir * turn_sign * math.tan(math.radians(overshoot)) * (look_at - pos).length
            key(a, pos, over, lens)
            settle = min(h, a + 4)
            pos2, look2, lens2 = framing(b, settle, pos)
            if b.get("at") is None:
                pos2 = pos
            key(settle, pos2, look2, lens2)
            start = settle
        else:
            key(a, pos, look_at, lens)
            start = a
        # the hold: a slow drift (orbit one way, push in a little, rise) that follows the target if it moves
        fr, p0 = start, pos
        follow = float(b.get("follow", 1.0))
        l_start = framing(b, start, p0)[1]
        step = 6
        n = 0
        while fr + step <= h:
            fr += step
            n += 1
            secs = (fr - start) / fps()
            p1, l1, ln1 = framing(b, fr, p0)
            l1 = l_start.lerp(l1, follow)
            if b.get("at") is None:
                off = p0 - l1
                off.rotate(Matrix.Rotation(math.radians((5 if i % 2 == 0 else -5) * drift * secs), 3, "Z"))
                p1 = l1 + off * (1 - 0.04 * drift * secs) + Vector((0, 0, 0.08 * drift * secs))
            else:
                ln1 *= 1 + 0.03 * drift * secs
            key(fr, p1, l1, ln1)
        if h - fr >= 2:
            p1, l1, ln1 = framing(b, h, p0)
            l1 = l_start.lerp(l1, follow)
            if b.get("at") is None:
                p1 = _cam_at(fr)[0] if fr > start else p0
            key(h, p1, l1, ln1)
        cur = _cam_at(h)[0]
        if nxt is not None:
            whips.append(h)
    for ob in (cam, cam.data):
        for fc in _fcurves(ob):
            if fc.data_path in ("location", "rotation_euler", "lens"):
                for k in fc.keyframe_points:
                    k.interpolation = "BEZIER"
                    k.handle_left_type = k.handle_right_type = "AUTO_CLAMPED"
                fc.update()
    sc["toon_whips"] = whips
    sc["toon_tour_beats"] = len(beats)
    return whips


def turn(c, frame, amount=0.6, snap=4):
    """The 2.5D head turn: slide the face across the head, -1 (fully to its left) to 1 (right), 0 = facing out.
    Turn a character towards whoever it talks to or looks at; small turns while listening keep it alive."""
    c = _ch(c)
    if c.get("toon_3d"):   # a body turns its head (to its own right for amount > 0), on top of the lens cheat
        h = part(c, "Head")
        if h is not None:
            a = max(-1.0, min(1.0, amount))
            _key(h, "rotation_euler", frame - snap, value(h, "rotation_euler", frame - snap, 2), index=2)
            _key(h, "rotation_euler", frame, -a * math.radians(60), index=2, interp="BACK", easing="EASE_OUT")
        return
    f_ = part(c, "Face") or part(c, "Head")
    head = next((o for o in c.children_recursive if o.name.split(".")[0] == "Head" and o.type == "MESH"), None)
    if f_ is None or head is None:
        return
    r = head.dimensions.x / 2
    a = max(-1.0, min(1.0, amount))
    # the face slides furthest, the clothes' front and the cap's seams less: the head and body read as round
    for joint, share in (("Face", 0.32), ("HatFront", 0.2), ("Front", 0.24)):
        ob = part(c, joint)
        if ob is None:
            continue
        _key(ob, "location", frame - snap, value(ob, "location", frame - snap, 0), index=0)
        _key(ob, "location", frame, a * r * share, index=0, interp="BACK", easing="EASE_OUT")
    body = part(c, "Body")
    if body is not None:   # seen more from the side, the body narrows
        _key(body, "scale", frame - snap, value(body, "scale", frame - snap, 0), index=0)
        _key(body, "scale", frame, 1 - 0.12 * abs(a), index=0, easing="EASE_OUT")


def hunch(c, frame, amount=1.0, snap=4):
    """Bend forward over something (a hammer blow, a laugh, peering down): the body shortens and the head drops
    forward and comes nearer the camera, the way a flat drawing bends towards you. 0 = upright."""
    c = _ch(c)
    body, head = part(c, "Body"), part(c, "Head")
    a = max(0.0, min(1.5, amount))
    for ob, path, idx, v in ((body, "scale", 2, 1 - 0.14 * a), (body, "scale", 0, 1 + 0.05 * a),
                             (head, "location", 2, None), (head, "scale", 0, 1 + 0.1 * a), (head, "scale", 2, 1 + 0.1 * a)):
        if ob is None:
            continue
        if v is None:   # the head drops by a share of its own height above the hips
            rest = ob.get("loranze_rest_z")
            if rest is None:
                rest = ob["loranze_rest_z"] = value(ob, path, frame, idx)
            v = rest * (1 - 0.1 * a)
        _key(ob, path, frame - snap, value(ob, path, frame - snap, idx), index=idx)
        _key(ob, path, frame, v, index=idx, easing="EASE_OUT")


def knees(c, frame, bend=30, snap=4, side=None):
    """Bend the knees (degrees; both, or side "L"/"R"): a crouch, a braced stance, a landing. The legs are rubber
    hoses, so they curve."""
    c = _ch(c)
    for sd in ((side,) if side else ("L", "R")):
        kn = part(c, f"Shin.{sd}")
        if kn is None:
            continue
        sgn = 1 if sd == "L" else -1
        _key(kn, "rotation_euler", frame - snap, value(kn, "rotation_euler", frame - snap, 1), index=1)
        _key(kn, "rotation_euler", frame, sgn * math.radians(bend), index=1, easing="EASE_OUT")



# ---------- acting the reference's way: wind-up, action, overshoot, settle; people travel ----------

def _mark(frame, kind, who=""):
    """Remember an action's frame, so report() can check the camera holds still-ish on it (act, then move)."""
    sc = scene()
    marks = list(sc.get("toon_actions", []))
    marks.append(f"{int(frame)}:{kind}:{who}")
    sc["toon_actions"] = marks


def act(c, frame, name, wind=0.3, settle=0.45, lean_deg=9, squash_amount=0.1, hold=None):
    """One action the reference's way, landing ON `frame` (put it on the word): a wind-up the other way first
    (`wind` s before: the arms pull back, the body leans away and squashes down), then a fast snap into the pose
    `name` (POSES) in 3 frames with the body thrown into it, an overshoot, and a settle over `settle` s. With `hold`
    (seconds) it then eases back to how it was. Marks the action for report()."""
    c = _ch(c)
    n = max(4, int(wind * fps()))
    st = max(4, int(settle * fps()))
    targets = _arm_angles(name)
    was = {}
    for joint, ang in targets.items():
        j = part(c, joint)
        if not j:
            continue
        before = value(j, "rotation_euler", frame - n, 1)
        was[joint] = before
        _key(j, "rotation_euler", frame - n, before, index=1)
        _key(j, "rotation_euler", frame - 3, before - (ang - before) * 0.3, index=1, interp="BEZIER")   # wind-up
        _key(j, "rotation_euler", frame, ang + (ang - before) * 0.12, index=1, interp="BEZIER")         # overshoot
        _key(j, "rotation_euler", frame + st, ang, index=1)                                              # settle
    b = part(c, "Body")
    if b:
        r0 = value(b, "rotation_euler", frame - n, 1)
        _key(b, "rotation_euler", frame - n, r0, index=1)
        _key(b, "rotation_euler", frame - 3, r0 - math.radians(lean_deg) * 0.6, index=1)
        _key(b, "rotation_euler", frame, r0 + math.radians(lean_deg), index=1)
        _key(b, "rotation_euler", frame + st, r0 + math.radians(lean_deg) * 0.3, index=1)
    if squash_amount:
        sx, sy, sz = value(c, "scale", frame - n)
        _key(c, "scale", frame - n, (sx, sy, sz))
        _key(c, "scale", frame - 3, (sx * (1 + squash_amount * 0.6), sy, sz * (1 - squash_amount * 0.6)))   # crouch into it
        _key(c, "scale", frame, (sx * (1 - squash_amount * 0.4), sy, sz * (1 + squash_amount * 0.4)))     # stretch through
        _key(c, "scale", frame + 3, (sx * (1 + squash_amount * 0.3), sy, sz * (1 - squash_amount * 0.3)))
        _key(c, "scale", frame + st, (sx, sy, sz))
    if hold:
        back = frame + st + int(hold * fps())
        for joint, a in was.items():
            j = part(c, joint)
            _key(j, "rotation_euler", back, value(j, "rotation_euler", back, 1), index=1)
            _key(j, "rotation_euler", back + 6, a, index=1)
    _mark(frame, f"act:{name}", c.name)


def strike(c, frame, prop=None, hand="R", wind=0.35):
    """A big hit (a hammer, a fist on a table, a lever yanked), landing on `frame`: the arm swings far back over the
    head, holds a beat at the top, then comes down in 2 frames; the body squashes hard on the impact; a shake and a
    puff are yours to add on the same frame. `prop` (held in that hand) rides along."""
    c = _ch(c)
    n = max(6, int(wind * fps()))
    sg = 1 if hand == "L" else -1
    a, f_ = part(c, f"Arm.{hand}"), part(c, f"Fore.{hand}")
    if a:
        r0 = value(a, "rotation_euler", frame - n, 1)
        _key(a, "rotation_euler", frame - n, r0, index=1)
        _key(a, "rotation_euler", frame - 4, -sg * math.radians(165), index=1)                       # up and back
        _key(a, "rotation_euler", frame - 2, -sg * math.radians(160), index=1)                       # the beat at the top
        _key(a, "rotation_euler", frame, -sg * math.radians(20), index=1, interp="BEZIER")           # down, fast
        _key(a, "rotation_euler", frame + 2, -sg * math.radians(12), index=1)                        # past it
        _key(a, "rotation_euler", frame + int(0.5 * fps()), -sg * math.radians(30), index=1)          # settle
    if f_:
        _key(f_, "rotation_euler", frame - 4, sg * math.radians(40), index=1)
        _key(f_, "rotation_euler", frame, 0.0, index=1)
    b = part(c, "Body")
    if b:
        r0 = value(b, "rotation_euler", frame - n, 1)
        _key(b, "rotation_euler", frame - 4, r0 + sg * math.radians(10), index=1)
        _key(b, "rotation_euler", frame, r0 - sg * math.radians(12), index=1)
        _key(b, "rotation_euler", frame + int(0.5 * fps()), r0, index=1)
    squash(c, frame, 0.16)
    _mark(frame, "strike", c.name)


def enter(c, start, end, frm, step=0.28):
    """Arrive: the character starts at `frm` ((x, y): off-frame, behind something, at the back of the set) and
    walks to where it stands now, arriving on `end` with a little settle. The reference's people are rarely waiting
    on their marks when the shot starts: they walk in, step up, come forward."""
    c = _ch(c)
    here = Vector(value(c, "location", end))
    p0 = Vector((frm[0], frm[1], here.z))
    _key(c, "location", start, p0)
    walk(c, start, end, (here.x, here.y), step)
    squash(c, end, 0.06)
    _mark(end, "arrive", c.name)


def approach(c, start, end, metres=1.2, step=0.3):
    """Come toward the camera by `metres` (a step or a few up to the lens: the reference's way to go from a full
    figure to a close-up without zooming)."""
    c = _ch(c)
    cam = scene().camera
    p = Vector(value(c, "location", start))
    toward = (cam.matrix_world.translation - p)
    toward.z = 0
    d = toward.normalized() * metres if toward.length > 1e-3 else Vector((0, -metres, 0))
    walk(c, start, end, (p.x + d.x, p.y + d.y), step)
    _mark(end, "approach", c.name)


def ride(c, vehicle, offset=None, tilt=0.35):
    """Put a character IN a moving thing (a cart, a car, a lift) without parenting: it follows the vehicle's
    location and a little of its tilt, but stays an upright card that faces the camera. (Parenting a card to
    something that rolls lays the card flat: its face becomes a plate.)"""
    c = _ch(c)
    vehicle = bpy.data.objects[vehicle] if isinstance(vehicle, str) else vehicle
    if c.parent == vehicle:
        mw = c.matrix_world.copy()
        c.parent = None
        c.matrix_world = mw
    off = Vector(offset) if offset is not None else (c.matrix_world.translation - vehicle.matrix_world.translation)
    for con in [k for k in c.constraints if k.name.startswith("Toon.Ride")]:
        c.constraints.remove(con)
    loc = c.constraints.new("CHILD_OF")
    loc.name = "Toon.Ride"
    loc.target = vehicle
    loc.use_rotation_x = loc.use_rotation_y = loc.use_rotation_z = False
    loc.use_scale_x = loc.use_scale_y = loc.use_scale_z = False
    loc.set_inverse_pending = True
    c.location = off + vehicle.matrix_world.translation
    if tilt:
        rot = c.constraints.new("COPY_ROTATION")
        rot.name = "Toon.Ride.Tilt"
        rot.target = vehicle
        rot.use_x, rot.use_y, rot.use_z = False, True, False   # a little of the roll only
        rot.mix_mode = "ADD"
        rot.influence = tilt
    # the camera-facing comes last, so the card stays an upright drawing facing the lens
    for k in list(c.constraints):
        if k.type == "LOCKED_TRACK" or k.name.startswith("Toon.Face"):
            idx = list(c.constraints).index(k)
            c.constraints.move(idx, len(c.constraints) - 1)


def move(start, end, kind="push", target=None, amount=None):
    """A camera move between two frames, eased, always looking at the target:
    push (in, `amount` = share of the distance, 0.25), pull (out), orbit (round the target, degrees, 25),
    crane (up, metres, 1.0; negative = down), truck (sideways, metres, 1.2), creep (a slow push, 0.08),
    rise_reveal (from low to eye level while pushing)."""
    cam = scene().camera
    aim = _aim(target)
    p0, r0 = _cam_at(start)
    if aim is None:
        fwd = r0.to_quaternion() @ Vector((0, 0, -1))
        aim = p0 + fwd * 4
    to = aim - p0
    keys = []
    if kind in ("push", "creep", "pull"):
        a = amount if amount is not None else {"push": 0.25, "creep": 0.08, "pull": 0.3}[kind]
        p1 = p0 + to * (a if kind != "pull" else -a)
        keys = [(start, p0), (end, p1)]
    elif kind == "orbit":
        deg = amount if amount is not None else 25
        n = max(2, (end - start) // 4)
        for k in range(n + 1):
            ang = math.radians(deg) * k / n
            off = Matrix.Rotation(ang, 4, "Z") @ (p0 - aim)
            keys.append((start + (end - start) * k // n, aim + off))
    elif kind == "crane":
        keys = [(start, p0), (end, p0 + Vector((0, 0, amount if amount is not None else 1.0)))]
    elif kind == "truck":
        side = to.cross(Vector((0, 0, 1))).normalized()
        keys = [(start, p0), (end, p0 + side * (amount if amount is not None else 1.2))]
    elif kind == "rise_reveal":
        low = p0 + Vector((0, 0, -min(1.2, p0.z - 0.3)))
        keys = [(start, low), (end, p0 + to * (amount if amount is not None else 0.15))]
    else:
        raise ValueError("moves: push, pull, orbit, crane, truck, creep, rise_reveal")
    prev = r0
    for fr, p in keys:
        prev = _look(p, aim, prev)
        _key_cam(fr, p, prev)


def handheld(start=None, end=None, strength=1.0):
    """A gentle float on the camera (never dead still), under any move."""
    sc = scene()
    cam = sc.camera
    start, end = start or sc.frame_start, end or sc.frame_end
    for i, s in ((0, 0.006), (2, 0.004)):
        _noise(cam, "rotation_euler", i, s * strength, fps() * 2.0, start, end, 3.0 + i)
    _noise(cam, "location", 2, 0.012 * strength, fps() * 1.6, start, end, 9.0)


def shake(frame, seconds=0.4, strength=1.0):
    """An impact shake (a crash, a slam, a shock)."""
    cam = scene().camera
    end = frame + int(seconds * fps())
    for i in (0, 2):
        m = _noise(cam, "rotation_euler", i, 0.03 * strength, 1.5, frame, end, 20.0 + i)
        m.blend_in, m.blend_out = 1, max(2, (end - frame) * 0.7)


def punch_in(frame, amount=0.15, snap=3):
    """A quick zoom punch on a key word (the lens), then it stays."""
    d = scene().camera.data
    lens = value(d, "lens", frame - snap)
    _key(d, "lens", frame - snap, lens)
    _key(d, "lens", frame, lens * (1 + amount))


# ---------- light and look (for building sets; a shot leaves the set's light alone) ----------

def _hex(c):
    c = c.lstrip("#")
    srgb = [int(c[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in srgb) + (1.0,)


def vivid():
    """The style's colour: the exact painted colours (Standard view), no washed-out film look."""
    vs = scene().view_settings
    vs.view_transform, vs.look, vs.exposure, vs.gamma = "Standard", "None", 0.0, 1.0


def _sun(name="Sun"):
    for o in scene().objects:
        if o.type == "LIGHT" and o.data.type == "SUN":
            return o
    d = bpy.data.lights.new(name, "SUN")
    o = bpy.data.objects.new(name, d)
    scene().collection.objects.link(o)
    o["loranze_role"], o["loranze_role_source"] = "light", "set"
    return o


def _sky(kind="day", rotate=0.0):
    """The sky: a real photographed sky texture (design.json look.skies[kind], a Poly Haven HDRI), lighting the world.
    The copy in the Loranze library (library/hdris), else downloaded once into it, else Blender's physical sky."""
    sc = scene()
    w = sc.world or bpy.data.worlds.new("World")
    sc.world = w
    w.use_nodes = True
    w.sun_threshold = 1e5   # one sun only: the kit's lamp casts the shadow; the photo's own sun is just sky light
    nt = w.node_tree
    nt.nodes.clear()
    spec = {}
    try:
        spec = (json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "design.json")))["look"].get("skies") or {}).get(kind) or {}
    except Exception:
        pass
    bg = nt.nodes.new("ShaderNodeBackground")
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg.inputs["Strength"].default_value = float(spec.get("strength", 1.0))
    path = _fetch_hdri(spec.get("polyhaven")) if spec.get("polyhaven") else None
    if path:
        coord = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Rotation"].default_value = (0, 0, math.radians(rotate))
        env = nt.nodes.new("ShaderNodeTexEnvironment")
        env.image = bpy.data.images.get(os.path.basename(path)) or bpy.data.images.load(path)
        hsv = nt.nodes.new("ShaderNodeHueSaturation")
        hsv.inputs["Saturation"].default_value = float(spec.get("saturation", 1.0))
        nt.links.new(coord.outputs["Generated"], mp.inputs["Vector"])
        nt.links.new(mp.outputs["Vector"], env.inputs["Vector"])
        nt.links.new(env.outputs["Color"], hsv.inputs["Color"])
        nt.links.new(hsv.outputs["Color"], bg.inputs["Color"])
    else:   # offline: Blender's physical sky, still a sky
        sky = nt.nodes.new("ShaderNodeTexSky")
        sky.sky_type = "NISHITA"
        sky.sun_elevation = math.radians(8 if kind == "night" else 20 if kind == "golden_hour" else 50)
        nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def _fetch_hdri(pid, res="2k"):
    home = os.environ.get("LORANZE_HOME") or os.path.join(os.path.expanduser("~"), "Loranze")
    folder = os.path.join(home, "library", "hdris")
    path = os.path.join(folder, f"{pid}_{res}.hdr")
    if os.path.exists(path):
        return path
    try:
        import urllib.request
        req = lambda u: urllib.request.Request(u, headers={"User-Agent": "Loranze"})
        files = json.load(urllib.request.urlopen(req(f"https://api.polyhaven.com/files/{pid}"), timeout=20))
        url = files["hdri"][res]["hdr"]["url"]
        os.makedirs(folder, exist_ok=True)
        data = urllib.request.urlopen(req(url), timeout=120).read()
        with open(path + ".part", "wb") as f:
            f.write(data)
        os.replace(path + ".part", path)
        return path
    except Exception as e:
        print(f"[toon] no sky {pid}: {e}; using Blender's physical sky")
        return None


def _fetch_tex(pid, res="1k"):
    """A Poly Haven texture set (colour, roughness, normal), from the Loranze library (library/textures), else
    downloaded once into it. {} if it can't be had."""
    home = os.environ.get("LORANZE_HOME") or os.path.join(os.path.expanduser("~"), "Loranze")
    folder = os.path.join(home, "library", "textures")
    want = {"diff": "Diffuse", "rough": "Rough", "nor_gl": "nor_gl"}
    paths = {k: os.path.join(folder, f"{pid}_{k}_{res}.jpg") for k in want}
    if all(os.path.exists(p) for p in paths.values()):
        return paths
    try:
        import urllib.request
        req = lambda u: urllib.request.Request(u, headers={"User-Agent": "Loranze"})
        files = json.load(urllib.request.urlopen(req(f"https://api.polyhaven.com/files/{pid}"), timeout=20))
        os.makedirs(folder, exist_ok=True)
        for k, key in want.items():
            if os.path.exists(paths[k]):
                continue
            node = files.get(key) or files.get(key.capitalize()) or files.get("Rough" if k == "rough" else key)
            if not node:
                paths.pop(k)
                continue
            data = urllib.request.urlopen(req(node[res]["jpg"]["url"]), timeout=60).read()
            with open(paths[k] + ".part", "wb") as f:
                f.write(data)
            os.replace(paths[k] + ".part", paths[k])
        return paths if "diff" in paths else {}
    except Exception as e:
        print(f"[toon] no texture {pid}: {e}")
        return {}


def _tex_grey(path):
    """A texture's mean grey in linear light (8-bit pixels are sRGB: convert before averaging)."""
    im = bpy.data.images.load(path, check_existing=True)
    import array
    a = array.array("f", [0.0]) * (len(im.pixels))
    im.pixels.foreach_get(a)
    lin = lambda x: x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    g = [0.2126 * lin(a[i]) + 0.7152 * lin(a[i + 1]) + 0.0722 * lin(a[i + 2]) for i in range(0, len(a), 4 * 29)]
    return max(0.02, sum(g) / len(g))


def surface(objects, kind, tint=None, scale=1.0, saturation=1.15, colour=None):
    """Give objects a REAL surface: textures first, colours last. `kind` is a surface from design.json
    world.surfaces (grass, wood_deck, painted_metal, asphalt…) or any Poly Haven texture id. `tint` (a hex colour)
    dyes the texture for painted things (a red cart, a striped awning); `scale` is metres per texture tile;
    `saturation` lifts it towards the style's strong colours. Only if no texture can be had does it fall back to a
    plain `colour` (or the tint). Box-projected in the object's space, so no UVs are needed. Returns the material."""
    objects = objects if isinstance(objects, (list, tuple)) else [objects]
    try:
        table = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "design.json")))["world"].get("surfaces", {})
    except Exception:
        table = {}
    entry = table.get(kind, kind) if kind != "about" else None
    if isinstance(entry, dict):   # a surface with its own default dye and tile size
        tint = tint or entry.get("tint")
        scale = scale if scale != 1.0 else float(entry.get("scale", 1.0))
        entry = entry.get("polyhaven")
    pid = entry
    name = f"Surface.{kind}" + (f".{tint}" if tint else "") + f".{scale:g}"
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
        paths = _fetch_tex(pid) if pid else {}
        if paths:
            tc = nt.nodes.new("ShaderNodeTexCoord")
            mp = nt.nodes.new("ShaderNodeMapping")
            mp.inputs["Scale"].default_value = (1 / scale,) * 3
            nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])

            def img(k, colourspace):
                n = nt.nodes.new("ShaderNodeTexImage")
                n.image = bpy.data.images.load(paths[k], check_existing=True)
                n.image.colorspace_settings.name = colourspace
                n.projection, n.projection_blend = "BOX", 0.25
                nt.links.new(mp.outputs["Vector"], n.inputs["Vector"])
                return n
            col = img("diff", "sRGB").outputs["Color"]
            hs = nt.nodes.new("ShaderNodeHueSaturation")
            hs.inputs["Saturation"].default_value = saturation
            nt.links.new(col, hs.inputs["Color"])
            col = hs.outputs["Color"]
            if tint:   # dye: the texture's light and dark in the tint's colour, lifted back to the tint's brightness
                bw = nt.nodes.new("ShaderNodeRGBToBW")
                nt.links.new(col, bw.inputs["Color"])
                avg = nt.nodes.new("ShaderNodeMath")
                avg.operation = "DIVIDE"
                nt.links.new(bw.outputs["Val"], avg.inputs[0])
                avg.inputs[1].default_value = _tex_grey(paths["diff"])
                mix = nt.nodes.new("ShaderNodeMix")
                mix.data_type, mix.blend_type, mix.clamp_result = "RGBA", "MULTIPLY", True
                mix.inputs["Factor"].default_value = 1.0
                nt.links.new(avg.outputs[0], mix.inputs["A"])
                mix.inputs["B"].default_value = _hex(tint)
                col = mix.outputs["Result"]
            nt.links.new(col, bsdf.inputs["Base Color"])
            if "rough" in paths:
                r = img("rough", "Non-Color")
                nt.links.new(r.outputs["Color"], bsdf.inputs["Roughness"])
            if "nor_gl" in paths:
                nm = nt.nodes.new("ShaderNodeNormalMap")
                nt.links.new(img("nor_gl", "Non-Color").outputs["Color"], nm.inputs["Color"])
                nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
        else:   # the last resort: a considered colour, never a random one
            bsdf.inputs["Base Color"].default_value = _hex(colour or tint or "#7a8a5a")
            m["loranze_untextured"] = True
    for o in objects:
        if o.type in ("MESH", "CURVE", "SURFACE", "META", "FONT"):
            o.data.materials.clear()
            o.data.materials.append(m)
    return m


# ---------- models: is it good enough, and making it so ----------

def _meshes(objects):
    out = []
    for o in objects:
        for x in [o] + list(o.children_recursive):
            if x.type == "MESH" and x not in out:
                out.append(x)
    return out


def _props():
    """The scene's props: top-level objects with loranze_role 'prop' (or under one)."""
    sc = scene()
    return [o for o in sc.objects if o.get("loranze_role") == "prop" and not (o.parent and o.parent.get("loranze_role") == "prop")]


def inspect(objects=None, quiet=False):
    """Is each model good enough for this style (design.json assets)? For each prop (or each object given): its faces
    for its size, its image textures (resolution, normal and roughness maps, missing files), UVs, and any flat colour.
    Returns one report per model, {"name", "faces", "size_m", "detail", "textures", "issues": [...]}, prints them, and
    tags each model with loranze_quality ("ok" or its issues). Run it after every import and fix what it finds:
    replace the model, `texture()` a bare one, `refine()` a blocky one."""
    rules = _style().get("assets", {})
    need = rules.get("detail_per_m2", {"without_normal_map": 800, "with_normal_map": 150})
    min_px = rules.get("min_texture_px", 1024)
    reports = []
    deps = bpy.context.evaluated_depsgraph_get()
    for top in (objects if objects is not None else _props()):
        ms = _meshes([top])
        if not ms:
            continue
        faces = sum(len(m.evaluated_get(deps).data.polygons) for m in ms)
        pts = [m.matrix_world @ Vector(c) for m in ms for c in m.bound_box]
        size = max(max(p[i] for p in pts) - min(p[i] for p in pts) for i in range(3))
        mats = {s.material for m in ms for s in m.material_slots if s.material}
        images, normal, rough, flat, missing, procedural = [], False, False, [], [], False
        for mat in mats:
            nodes = mat.node_tree.nodes if mat.use_nodes and mat.node_tree else []
            imgs = [n for n in nodes if n.type == "TEX_IMAGE" and n.image]
            procedural |= any(n.type in ("TEX_NOISE", "TEX_VORONOI", "TEX_WAVE", "TEX_BRICK", "TEX_MUSGRAVE", "TEX_GRADIENT", "TEX_CHECKER") for n in nodes)
            for n in imgs:
                im = n.image
                if not im.has_data:
                    try:
                        im.reload()
                    except Exception:
                        pass
                if im.size[0] == 0:
                    missing.append(im.name)
                    continue
                images.append((im.name, im.size[0], im.size[1]))
                users = {l.to_node.type for o_ in n.outputs for l in o_.links}
                if "NORMAL_MAP" in users or "BUMP" in users:
                    normal = True
                if any(l.to_socket.name == "Roughness" for o_ in n.outputs for l in o_.links):
                    rough = True
            if any(n.type == "BUMP" and any(l.to_socket.name == "Normal" for l in n.outputs[0].links) for n in nodes):
                normal = True   # a made material's bump is surface relief too
            if not imgs and not any(n.type.startswith("TEX_") for n in nodes):
                flat.append(mat.name)
        if not mats:
            flat.append("(no material)")
        detail = faces / max(size, 0.1) ** 2
        issues = []
        if not any(m.data.uv_layers for m in ms) and images:
            issues.append("no UV map: its image textures can't sit on it")
        if missing:
            issues.append(f"missing texture files: {', '.join(missing[:3])}")
        if flat:
            issues.append(f"flat colour, no texture: {', '.join(sorted(flat)[:4])}")
        if detail < need["with_normal_map" if normal else "without_normal_map"]:
            issues.append(f"low detail: {faces} faces for {size:.2f} m{'' if normal else ' and no normal map'}")
        small = [i for i in images if max(i[1], i[2]) < min_px]
        if small:
            issues.append(f"small textures ({max(max(i[1], i[2]) for i in small)} px)")
        r = {"name": top.name, "faces": faces, "size_m": round(size, 2), "detail": round(detail),
             "textures": {"images": len(images), "largest_px": max([max(i[1], i[2]) for i in images] or [0]),
                          "normal_map": normal, "roughness_map": rough, "procedural": procedural},
             "issues": issues}
        top["loranze_quality"] = "ok" if not issues else "; ".join(issues)
        reports.append(r)
        if not quiet:
            print(f"[inspect] {top.name}: {faces} faces, {size:.2f} m, {len(images)} images "
                  f"(largest {r['textures']['largest_px']} px{', normal' if normal else ''}{', roughness' if rough else ''})"
                  f"{', procedural' if procedural else ''} -> {'OK' if not issues else ' | '.join(issues)}")
    return reports


def refine(objects, bevel=None, smooth_angle=35):
    """A blocky model made to catch the light like a made thing: its sharp edges bevelled (a real chair's edges are
    rounded, so they catch a highlight), smooth shading over curves, crisp corners kept (weighted normals). It can't
    invent detail a model doesn't have: replace a model that is still too plain."""
    for m in _meshes(objects):
        size = max(m.dimensions) or 1.0
        if not any(md.type == "BEVEL" for md in m.modifiers):
            b = m.modifiers.new("Toon.Bevel", "BEVEL")
            b.width = bevel if bevel is not None else size * 0.012
            b.segments, b.limit_method, b.harden_normals = 2, "ANGLE", True
            b.angle_limit = math.radians(smooth_angle)
        for poly in m.data.polygons:
            poly.use_smooth = True
        if not any(md.type == "WEIGHTED_NORMAL" for md in m.modifiers):
            w = m.modifiers.new("Toon.Normals", "WEIGHTED_NORMAL")
            w.keep_sharp = True
    return objects


def texture(objects, kind, colour=None, scale=1.0, wear=0.35, seed=0):
    """A real material made in Blender's own nodes for a model that came without good textures (or a modelled
    thing): `kind` wood, metal, brass, stone, ceramic, fabric, leather, paper, plastic, rust, plaster or brick, in
    `colour` (give the colour the thing should be), `scale` the size of its grain or pattern in metres x1, `wear` 0-1
    (dirt in the crevices, rubbed bright edges, chips). Mapped in the object's own space, so it needs no UVs. A Poly
    Haven texture (`surface()`) is better when one fits: use this when none does."""
    rules = _style().get("assets", {})
    col = _hex(colour or rules.get("procedural_colours", {}).get(kind, "#888888"))
    name = f"Toon.Made.{kind}.{colour or 'base'}.{scale:g}.{wear:g}.{seed}"
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        nt = m.node_tree
        L = nt.links.new
        bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
        N = lambda t, **kw: _set(nt.nodes.new(t), **kw)
        tc = N("ShaderNodeTexCoord")
        mp = N("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (1 / max(scale, 1e-3),) * 3
        mp.inputs["Location"].default_value = (seed * 7.31, seed * 3.17, seed * 1.93)
        L(tc.outputs["Object"], mp.inputs["Vector"])
        v = mp.outputs["Vector"]
        def noise(sc_, detail=6.0, rough_=0.55, distort=0.0, vec=None):
            n = N("ShaderNodeTexNoise"); n.inputs["Scale"].default_value = sc_; n.inputs["Detail"].default_value = detail
            n.inputs["Roughness"].default_value = rough_; n.inputs["Distortion"].default_value = distort
            L(vec or v, n.inputs["Vector"]); return n
        def ramp(fac, a, b, lo=0.0, hi=1.0):
            r = N("ShaderNodeValToRGB"); L(fac, r.inputs["Fac"])
            r.color_ramp.elements[0].position, r.color_ramp.elements[1].position = lo, hi
            r.color_ramp.elements[0].color, r.color_ramp.elements[1].color = a, b; return r
        dark = tuple(c * 0.55 for c in col[:3]) + (1,)
        light = tuple(min(1, c * 1.25) for c in col[:3]) + (1,)
        height, rough_val, metal = None, 0.6, 0.0
        if kind == "wood":   # rings along the grain, stretched noise for the fibres
            st = N("ShaderNodeMapping"); st.inputs["Scale"].default_value = (1, 1, 0.08); L(v, st.inputs["Vector"])
            w = N("ShaderNodeTexWave", wave_type="RINGS", rings_direction="Z"); w.inputs["Scale"].default_value = 2.5
            w.inputs["Distortion"].default_value = 12; w.inputs["Detail"].default_value = 4
            w.inputs["Detail Scale"].default_value = 1.5; L(st.outputs["Vector"], w.inputs["Vector"])
            fib = noise(90, 10, 0.65, 0, st.outputs["Vector"])
            blot = noise(3, 4, 0.5)
            mx = N("ShaderNodeMix", data_type="FLOAT"); mx.inputs["Factor"].default_value = 0.6
            L(w.outputs["Fac"], mx.inputs["A"]); L(fib.outputs["Fac"], mx.inputs["B"])
            mx2 = N("ShaderNodeMix", data_type="FLOAT"); mx2.inputs["Factor"].default_value = 0.3
            L(mx.outputs["Result"], mx2.inputs["A"]); L(blot.outputs["Fac"], mx2.inputs["B"])
            base = ramp(mx2.outputs["Result"], tuple(c * 0.7 for c in col[:3]) + (1,), tuple(min(1, c * 1.15) for c in col[:3]) + (1,), 0.15, 0.9)
            height, rough_val = fib.outputs["Fac"], 0.55
        elif kind in ("metal", "brass", "rust"):   # brushed streaks and blotches
            st = N("ShaderNodeMapping"); st.inputs["Scale"].default_value = (40, 1, 1); L(v, st.inputs["Vector"])
            br = noise(30, 4, 0.5, 0, st.outputs["Vector"]); bl = noise(4, 6, 0.6)
            base = ramp(bl.outputs["Fac"], dark if kind == "rust" else tuple(c * 0.85 for c in col[:3]) + (1,), light if kind != "rust" else col, 0.35, 0.7)
            height = br.outputs["Fac"]
            metal, rough_val = (0.0, 0.85) if kind == "rust" else (1.0, 0.32)
        elif kind in ("stone", "plaster", "brick"):
            if kind == "brick":
                b = N("ShaderNodeTexBrick"); b.inputs["Scale"].default_value = 4; L(v, b.inputs["Vector"])
                b.inputs["Color1"].default_value = col; b.inputs["Color2"].default_value = dark
                b.inputs["Mortar"].default_value = (0.75, 0.72, 0.66, 1); b.inputs["Mortar Size"].default_value = 0.015
                base_out, height = b.outputs["Color"], b.outputs["Fac"]
                base = None
            else:
                vo = N("ShaderNodeTexVoronoi"); vo.inputs["Scale"].default_value = 5 if kind == "stone" else 2; L(v, vo.inputs["Vector"])
                fine = noise(25, 8, 0.65)
                mx = N("ShaderNodeMix", data_type="FLOAT"); mx.inputs["Factor"].default_value = 0.5
                L(vo.outputs["Distance"], mx.inputs["A"]); L(fine.outputs["Fac"], mx.inputs["B"])
                base, height = ramp(mx.outputs["Result"], dark, light, 0.2, 0.8), mx.outputs["Result"]
            rough_val = 0.85
        elif kind == "ceramic":   # a glaze: glossy, with soft pooling and fine crazing
            pool = noise(3, 4, 0.5); craze = N("ShaderNodeTexVoronoi", feature="DISTANCE_TO_EDGE"); craze.inputs["Scale"].default_value = 18; L(v, craze.inputs["Vector"])
            base = ramp(pool.outputs["Fac"], tuple(c * 0.85 for c in col[:3]) + (1,), light, 0.3, 0.7)
            cr = ramp(craze.outputs["Distance"], (0, 0, 0, 1), (1, 1, 1, 1), 0.0, 0.04)
            height, rough_val = cr.outputs["Color"], 0.12
            bsdf.inputs["Coat Weight"].default_value = 0.6
        elif kind in ("fabric", "leather", "paper", "plastic"):
            if kind == "fabric":
                w1 = N("ShaderNodeTexWave", bands_direction="X"); w1.inputs["Scale"].default_value = 120; L(v, w1.inputs["Vector"])
                w2 = N("ShaderNodeTexWave", bands_direction="Y"); w2.inputs["Scale"].default_value = 120; L(v, w2.inputs["Vector"])
                mx = N("ShaderNodeMath", operation="MULTIPLY"); L(w1.outputs["Fac"], mx.inputs[0]); L(w2.outputs["Fac"], mx.inputs[1])
                height, rough_val = mx.outputs[0], 0.9
                bsdf.inputs["Sheen Weight"].default_value = 0.5
            elif kind == "leather":
                vo = N("ShaderNodeTexVoronoi"); vo.inputs["Scale"].default_value = 60; L(v, vo.inputs["Vector"])
                height, rough_val = vo.outputs["Distance"], 0.55
            else:
                height, rough_val = noise(40, 4, 0.5).outputs["Fac"], (0.8 if kind == "paper" else 0.35)
            base = ramp(noise(5, 4, 0.5).outputs["Fac"], tuple(c * 0.85 for c in col[:3]) + (1,), light, 0.3, 0.75)
        else:
            base = ramp(noise(5).outputs["Fac"], dark, light, 0.3, 0.7)
        colour_out = base.outputs["Color"] if base is not None else base_out
        if wear > 0:   # dirt settles in the crevices (ambient occlusion), edges rub bright
            ao = N("ShaderNodeAmbientOcclusion", samples=8); ao.inputs["Distance"].default_value = max(scale, 0.05) * 0.3
            dirt = ramp(ao.outputs["AO"], (0, 0, 0, 1), (1, 1, 1, 1), 0.45, 0.95)
            grime = noise(8, 6, 0.6)
            mask = N("ShaderNodeMath", operation="MULTIPLY"); L(grime.outputs["Fac"], mask.inputs[0]); mask.inputs[1].default_value = 1.6 * wear
            inv = N("ShaderNodeMix", data_type="FLOAT"); L(mask.outputs[0], inv.inputs["Factor"])
            inv.inputs["A"].default_value = 1.0; L(dirt.outputs["Color"], inv.inputs["B"])
            mul = N("ShaderNodeMix", data_type="RGBA", blend_type="MULTIPLY"); mul.inputs["Factor"].default_value = 1.0
            L(colour_out, mul.inputs["A"]); L(inv.outputs["Result"], mul.inputs["B"])
            colour_out = mul.outputs["Result"]
        L(colour_out, bsdf.inputs["Base Color"])
        rn = noise(12, 3, 0.5)
        rr = N("ShaderNodeMapRange"); L(rn.outputs["Fac"], rr.inputs["Value"])
        rr.inputs["To Min"].default_value, rr.inputs["To Max"].default_value = max(0.02, rough_val - 0.15), min(1, rough_val + 0.15)
        L(rr.outputs["Result"], bsdf.inputs["Roughness"])
        bsdf.inputs["Metallic"].default_value = metal
        if height is not None:
            bump = N("ShaderNodeBump"); bump.inputs["Strength"].default_value = 0.35; bump.inputs["Distance"].default_value = 0.004 * max(scale, 0.2)
            L(height, bump.inputs["Height"]); L(bump.outputs["Normal"], bsdf.inputs["Normal"])
    for o in _meshes(objects):
        o.data.materials.clear()
        o.data.materials.append(m)
    return m


def _set(node, **props):
    for k, val in props.items():
        setattr(node, k, val)
    return node


def _grass_clump(name="Toon.GrassClump", blades=9, height=0.38):
    """One clump of real 3D grass blades (tapered, curved strips), textured with the grass surface."""
    ob = bpy.data.objects.get(name)
    if ob:
        return ob
    rnd = random.Random(7)
    verts, faces = [], []
    for b in range(blades):
        a = rnd.uniform(0, 2 * math.pi)
        r0 = rnd.uniform(0, 0.05)
        h = height * rnd.uniform(0.55, 1.15)
        lean = rnd.uniform(0.15, 0.45)
        w = rnd.uniform(0.012, 0.02)
        base = Vector((math.cos(a) * r0, math.sin(a) * r0, 0))
        out = Vector((math.cos(a), math.sin(a), 0))
        side = Vector((-out.y, out.x, 0))
        n = 4
        start = len(verts)
        for i in range(n + 1):
            t = i / n
            c = base + out * lean * h * t * t + Vector((0, 0, h * t))
            ww = w * (1 - t) + 0.0015
            verts += [tuple(c - side * ww), tuple(c + side * ww)]
            if i:
                k = start + 2 * i
                faces.append((k - 2, k - 1, k + 1, k))
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    ob = bpy.data.objects.new(name, me)
    ob.hide_render = ob.hide_viewport = True   # only its instances show
    scene().collection.objects.link(ob)
    surface(ob, "grass", scale=0.5)
    return ob


def grass(objects, density=7.0, height=0.38, seed=0, avoid=(), patchy=0.45):
    """Real 3D grass on the ground, the reference's way: clumps of blades scattered over a surface, thick round
    props, paths and the edges of dirt patches. `objects`: the ground (or a patch of it near where the camera
    goes: keep far ground to the texture alone); `density` clumps a square metre; `height` of a clump (cartoon
    scale: 0.3-0.45 m). `patchy` (0-1) leaves natural bare gaps (tufts, not a crop field); `avoid`: objects the
    grass keeps out of (decks, paths, props standing on the ground), with a 0.15 m margin. Each clump turns and
    scales at random; it is real geometry, lit and shadowed."""
    objects = objects if isinstance(objects, (list, tuple)) else [objects]
    clump = _grass_clump(height=height)
    for ob in objects:
        tree = bpy.data.node_groups.new(f"Toon.Grass.{ob.name}", "GeometryNodeTree")
        tree.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
        tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
        N, L = tree.nodes, tree.links.new
        gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
        dist = N.new("GeometryNodeDistributePointsOnFaces")
        dist.inputs["Density"].default_value = density
        dist.inputs["Seed"].default_value = seed
        info = N.new("GeometryNodeObjectInfo")
        info.inputs["Object"].default_value = clump
        inst = N.new("GeometryNodeInstanceOnPoints")
        rot = N.new("FunctionNodeRandomValue")
        rot.data_type = "FLOAT_VECTOR"
        rot.inputs["Min"].default_value = (0, 0, 0)
        rot.inputs["Max"].default_value = (0.15, 0.15, 6.283)
        scl = N.new("FunctionNodeRandomValue")
        scl.data_type = "FLOAT"
        scl.inputs[2].default_value, scl.inputs[3].default_value = 0.6, 1.4
        join = N.new("GeometryNodeJoinGeometry")
        L(gi.outputs[0], dist.inputs["Mesh"])
        pts = dist.outputs["Points"]
        # tufts, not a crop: drop points where a slow noise is low
        pos = N.new("GeometryNodeInputPosition")
        nz = N.new("ShaderNodeTexNoise")
        nz.inputs["Scale"].default_value = 0.35
        nz.inputs["Detail"].default_value = 3.0
        L(pos.outputs[0], nz.inputs["Vector"])
        cmp = N.new("FunctionNodeCompare")
        cmp.data_type, cmp.operation = "FLOAT", "LESS_THAN"
        L(nz.outputs["Fac"], cmp.inputs[0])
        cmp.inputs[1].default_value = 0.3 + 0.35 * patchy
        drop = cmp.outputs[0]
        for av in avoid:   # keep clear of decks, paths and props
            oi = N.new("GeometryNodeObjectInfo")
            oi.inputs["Object"].default_value = av
            oi.transform_space = "RELATIVE"
            prox = N.new("GeometryNodeProximity")
            L(oi.outputs["Geometry"], prox.inputs[0])
            near = N.new("FunctionNodeCompare")
            near.data_type, near.operation = "FLOAT", "LESS_THAN"
            L(prox.outputs["Distance"], near.inputs[0])
            near.inputs[1].default_value = 0.15
            both = N.new("FunctionNodeBooleanMath")
            both.operation = "OR"
            L(drop, both.inputs[0]); L(near.outputs[0], both.inputs[1])
            drop = both.outputs[0]
        dele = N.new("GeometryNodeDeleteGeometry")
        L(pts, dele.inputs["Geometry"])
        L(drop, dele.inputs["Selection"])
        L(dele.outputs[0], inst.inputs["Points"])
        L(info.outputs["Geometry"], inst.inputs["Instance"])
        L(rot.outputs[0], inst.inputs["Rotation"])
        L(scl.outputs[1], inst.inputs["Scale"])
        L(gi.outputs[0], join.inputs[0])
        L(inst.outputs["Instances"], join.inputs[0])
        L(join.outputs[0], go.inputs[0])
        mod = ob.modifiers.new("Toon.Grass", "NODES")
        mod.node_group = tree
    return clump


def _style():
    return json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "design.json")))


def _fetch_include(pid, rel):
    """One file of a Poly Haven model (a leaf atlas, say) without the whole model: library first, else downloaded."""
    home = os.environ.get("LORANZE_HOME") or os.path.join(os.path.expanduser("~"), "Loranze")
    path = os.path.join(home, "library", "textures", os.path.basename(rel))
    if os.path.exists(path):
        return path
    try:
        import urllib.request
        req = lambda u: urllib.request.Request(u, headers={"User-Agent": "Loranze"})
        files = json.load(urllib.request.urlopen(req(f"https://api.polyhaven.com/files/{pid}"), timeout=20))
        url = files["blend"]["1k"]["blend"]["include"][rel]["url"]
        os.makedirs(os.path.dirname(path), exist_ok=True)
        data = urllib.request.urlopen(req(url), timeout=60).read()
        with open(path + ".part", "wb") as f:
            f.write(data)
        os.replace(path + ".part", path)
        return path
    except Exception as e:
        print(f"[toon] no {rel}: {e}")
        return None


def _leaf_material(kind):
    name = f"Toon.Leaves.{kind}"
    m = bpy.data.materials.get(name)
    if m:
        return m
    T = _style()["world"]["trees"]
    A = T["leaf_atlas"]
    diff, alpha = _fetch_include(A["polyhaven"], A["diff"]), _fetch_include(A["polyhaven"], A["alpha"])
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = False
    if hasattr(m, "surface_render_method"):
        m.surface_render_method = "DITHERED"
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = 0.65
    attr = nt.nodes.new("ShaderNodeAttribute")
    attr.attribute_name = "inner"
    shade = nt.nodes.new("ShaderNodeMapRange")   # darker inside the crown
    shade.inputs["To Min"].default_value, shade.inputs["To Max"].default_value = 1.0, 0.28
    nt.links.new(attr.outputs["Fac"], shade.inputs["Value"])
    if diff and alpha:
        uv = nt.nodes.new("ShaderNodeUVMap")
        dt = nt.nodes.new("ShaderNodeTexImage"); dt.image = bpy.data.images.load(diff, check_existing=True)
        at = nt.nodes.new("ShaderNodeTexImage"); at.image = bpy.data.images.load(alpha, check_existing=True)
        at.image.colorspace_settings.name = "Non-Color"
        nt.links.new(uv.outputs[0], dt.inputs["Vector"]); nt.links.new(uv.outputs[0], at.inputs["Vector"])
        hs = nt.nodes.new("ShaderNodeHueSaturation")
        hs.inputs["Saturation"].default_value = T.get("leaf_saturation", 1.4)
        hs.inputs["Value"].default_value = T.get("leaf_brightness", 1.2)
        hs.inputs["Hue"].default_value = 0.56 if kind == "fir" else 0.535   # off olive, towards a fresh green
        nt.links.new(dt.outputs["Color"], hs.inputs["Color"])
        col = hs.outputs["Color"]
        dk = nt.nodes.new("ShaderNodeMix"); dk.data_type, dk.blend_type = "RGBA", "MULTIPLY"
        dk.inputs["Factor"].default_value = 1.0
        dk.inputs["B"].default_value = (0.5, 0.78, 0.55, 1) if kind == "fir" else (0.85, 1.0, 0.7, 1)
        nt.links.new(col, dk.inputs["A"]); col = dk.outputs["Result"]
        nt.links.new(at.outputs["Color"], bsdf.inputs["Alpha"])
    else:   # no atlas: plain leaf green cards (the last resort)
        rgb = nt.nodes.new("ShaderNodeRGB"); rgb.outputs[0].default_value = _hex("#4f9a2e")
        col = rgb.outputs[0]
    mix = nt.nodes.new("ShaderNodeMix"); mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    nt.links.new(col, mix.inputs["A"])
    comb = nt.nodes.new("ShaderNodeCombineColor")
    for i in range(3):
        nt.links.new(shade.outputs["Result"], comb.inputs[i])
    nt.links.new(comb.outputs[0], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
    bsdf.inputs["Subsurface Weight"].default_value = 0.15   # a little light through the leaves
    return m


def _tube(verts, faces, p0, p1, r0, r1, sides=8):
    p0, p1 = Vector(p0), Vector(p1)
    ax = (p1 - p0).normalized()
    u = ax.orthogonal().normalized(); v = ax.cross(u)
    base = len(verts)
    for p, r in ((p0, r0), (p1, r1)):
        for k in range(sides):
            a = 2 * math.pi * k / sides
            verts.append(tuple(p + (u * math.cos(a) + v * math.sin(a)) * r))
    for k in range(sides):
        j = (k + 1) % sides
        faces.append((base + k, base + j, base + sides + j, base + sides + k))


def tree(kind="acacia", height=7.0, seed=0, name=None):
    """One stylized tree (the reference's look): a branching trunk with a bark texture and clumps of crisp leaf
    cards, darker inside. kind: broadleaf, acacia or fir (design.json world.trees). Returns the object; copy it
    with linked duplicates (toon.trees) to fill a park cheaply."""
    rnd = random.Random(seed * 101 + len(kind))
    h = height
    T = _style()["world"]["trees"]
    rects = T["leaf_atlas"]["leaves"]
    tv, tf = [], []          # trunk and branches
    lv, lf, luv, linner = [], [], [], []
    clusters = []
    if kind == "fir":
        _tube(tv, tf, (0, 0, 0), (0, 0, h), h * 0.03, h * 0.005)
        tiers = 9
        for t in range(tiers):
            z = h * (0.22 + 0.76 * t / (tiers - 1))
            R = h * 0.3 * (1 - (z / h - 0.15) / 0.92) + h * 0.05
            clusters.append(("ring", Vector((0, 0, z)), R))
    else:
        top = h * (0.28 if kind == "acacia" else 0.45)
        lean = Vector((rnd.uniform(-0.1, 0.1), rnd.uniform(-0.1, 0.1), 1)).normalized()
        fork = lean * top
        _tube(tv, tf, (0, 0, 0), fork, h * 0.035, h * 0.026)
        nb = rnd.randint(3, 4) if kind == "acacia" else rnd.randint(3, 5)
        for b in range(nb):
            a = 2 * math.pi * b / nb + rnd.uniform(-0.4, 0.4)
            spread = h * (0.36 if kind == "acacia" else 0.22) * rnd.uniform(0.7, 1.1)
            zc = h * (0.72 if kind == "acacia" else 0.68) * rnd.uniform(0.9, 1.08)
            end = Vector((math.cos(a) * spread, math.sin(a) * spread, zc))
            mid = fork.lerp(end, 0.5) + Vector((0, 0, h * 0.04))
            _tube(tv, tf, fork, mid, h * 0.022, h * 0.016)
            _tube(tv, tf, mid, end, h * 0.016, h * 0.008)
            R = h * (0.2 if kind == "acacia" else 0.19) * rnd.uniform(0.85, 1.15)
            clusters.append(("ball", end + Vector((0, 0, R * 0.25)), R))
            for _ in range(2):   # sub-clumps round each branch end: a full, lumpy crown
                off = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-0.2, 0.5))).normalized() * R * 0.8
                if kind == "acacia":
                    off.z *= 0.4
                clusters.append(("ball", end + off, R * rnd.uniform(0.6, 0.85)))
        if kind == "broadleaf":
            clusters.append(("ball", Vector((0, 0, h * 0.82)), h * 0.22))
    for shape, c, R in clusters:
        n = int(170 * (R / (h * 0.19)) ** 2) if shape == "ball" else 130
        for i in range(n):
            if shape == "ball":
                d = Vector((rnd.gauss(0, 1), rnd.gauss(0, 1), abs(rnd.gauss(0, 1)) * 0.9 + 0.1)).normalized()
                if kind == "acacia":
                    d.z *= 0.55; d.normalize()
                rr = R * rnd.uniform(0.5, 1.0)
                p = c + Vector((d.x * rr, d.y * rr, d.z * rr * (0.6 if kind == "acacia" else 0.85)))
                inner = 1 - (rr - R * 0.5) / (R * 0.5)
                size = h * rnd.uniform(0.06, 0.09)
                normal = d
            else:   # a fir tier: cards round a ring, drooping outward
                a = 2 * math.pi * i / n + rnd.uniform(-0.1, 0.1)
                rr = R * rnd.uniform(0.35, 1.0)
                d = Vector((math.cos(a), math.sin(a), -0.35)).normalized()
                p = c + Vector((math.cos(a) * rr, math.sin(a) * rr, -rr * 0.3))
                inner = 1 - rr / R
                size = h * rnd.uniform(0.07, 0.1)
                normal = Vector((math.cos(a) * 0.4, math.sin(a) * 0.4, 1)).normalized()
            up = (d if shape == "ring" else Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(-0.2, 1)))).normalized()
            side = normal.cross(up)
            if side.length < 1e-3:
                side = normal.orthogonal()
            side.normalize(); up = side.cross(normal).normalized()
            r = rects[rnd.randrange(len(rects))]
            aspect = (r[2] - r[0]) / max(1e-3, (r[3] - r[1]))
            w2, h2 = size * aspect * 1.6, size     # leaves drawn big and chunky, as the reference's are
            base = p - up * h2 * 0.2
            k = len(lv)
            lv += [tuple(base - side * w2 / 2), tuple(base + side * w2 / 2), tuple(base + side * w2 / 2 + up * h2), tuple(base - side * w2 / 2 + up * h2)]
            lf.append((k, k + 1, k + 2, k + 3))
            luv += [(r[0], r[1]), (r[2], r[1]), (r[2], r[3]), (r[0], r[3])]
            linner.append(max(0.0, min(1.0, inner)))
    me = bpy.data.meshes.new(name or f"Toon.Tree.{kind}.{seed}")
    off = len(tv)
    me.from_pydata(tv + lv, [], tf + [tuple(i + off for i in f) for f in lf])
    uvl = me.uv_layers.new(name="UVMap")
    for poly in me.polygons:
        poly.material_index = 0 if poly.index < len(tf) else 1
        if poly.index >= len(tf):
            j = poly.index - len(tf)
            for li, loop in enumerate(poly.loop_indices):
                uvl.data[loop].uv = luv[j * 4 + li]
    at = me.attributes.new("inner", "FLOAT", "FACE")
    for poly in me.polygons:
        at.data[poly.index].value = linner[poly.index - len(tf)] if poly.index >= len(tf) else 0.0
    me.update()
    ob = bpy.data.objects.new(me.name, me)
    scene().collection.objects.link(ob)
    bark = surface([], T.get("bark", "bark_brown_02"), scale=0.8)
    me.materials.append(bark)
    me.materials.append(_leaf_material(kind))
    ob["loranze_role"], ob["loranze_role_source"] = "set", "set"
    return ob


def trees(points, kinds=("acacia", "broadleaf", "fir"), height=(5.5, 9.0), ground=None, seed=0):
    """Fill the world with stylized trees cheaply: a few masters (3 shapes per kind), then linked copies at
    `points` [(x, y), …], each turned, scaled and set down on `ground` (an object, raycast) if given."""
    rnd = random.Random(seed)
    masters = {k: [tree(k, 7.0, s) for s in range(3)] for k in kinds}
    for m in (o for ms in masters.values() for o in ms):
        m.hide_render = m.hide_viewport = True
    made = []
    for i, (x, y) in enumerate(points):
        k = kinds[rnd.randrange(len(kinds))]
        src = masters[k][rnd.randrange(3)]
        ob = bpy.data.objects.new(f"Tree.{k}.{i}", src.data)
        scene().collection.objects.link(ob)
        z = 0.0
        if ground is not None:
            inv = ground.matrix_world.inverted()
            hit, loc, *_ = ground.ray_cast(inv @ Vector((x, y, 500)), (inv.to_3x3() @ Vector((0, 0, -1))).normalized())
            if hit:
                z = (ground.matrix_world @ loc).z
        ob.location = (x, y, z - 0.1)
        ob.rotation_euler = (0, 0, rnd.uniform(0, 6.283))
        ob.scale = (rnd.uniform(height[0], height[1]) / 7.0,) * 3
        made.append(ob)
    return made


def post(haze=True, bloom=True, night=False):
    """The reference's finish (design.json post): contact shadows (AO), a soft glow on bright things (bloom), haze
    that lifts and pales the far hills (mist pass), and crisp contrast. Call once per shot or set, after the light.
    Depth of field is per shot: toon.focus()."""
    sc = scene()
    P = _style().get("post", {})
    ee = sc.eevee
    for k, v in (("use_gtao", True), ("gtao_distance", 0.6), ("use_fast_gi", True), ("use_raytracing", True)):
        if hasattr(ee, k):
            setattr(ee, k, v)
    vl = bpy.context.view_layer
    if sc.camera:   # see the far hills: a world runs to the horizon
        sc.camera.data.clip_end = max(sc.camera.data.clip_end, 2000.0)
    vl.use_pass_mist = True
    vl.use_pass_z = True
    hz = P.get("haze", {})
    w = sc.world
    if w:
        w.mist_settings.start = float(hz.get("start_m", 40))
        w.mist_settings.depth = float(hz.get("depth_m", 350))
        w.mist_settings.falloff = "QUADRATIC"
    sc.use_nodes = True
    nt = sc.node_tree
    for n in [n for n in nt.nodes if n.name.startswith("Toon.Post")]:
        nt.nodes.remove(n)
    rl = next((n for n in nt.nodes if n.type == "R_LAYERS"), None) or nt.nodes.new("CompositorNodeRLayers")
    comp = next((n for n in nt.nodes if n.type == "COMPOSITE"), None) or nt.nodes.new("CompositorNodeComposite")
    img = rl.outputs["Image"]
    if haze:
        mix = nt.nodes.new("CompositorNodeMixRGB"); mix.name = "Toon.Post.Haze"
        mix.blend_type = "MIX"
        amt = nt.nodes.new("CompositorNodeMath"); amt.name = "Toon.Post.HazeAmount"
        amt.operation = "MULTIPLY"; amt.inputs[1].default_value = 0.15 if night else 0.3
        nt.links.new(rl.outputs["Mist"], amt.inputs[0])
        # the sky stays deep blue: haze only on things (the sky's depth is endless)
        ground = nt.nodes.new("CompositorNodeMath"); ground.name = "Toon.Post.HazeOnThings"
        ground.operation = "LESS_THAN"; ground.inputs[1].default_value = sc.camera.data.clip_end * 0.98 if sc.camera else 1e4
        nt.links.new(rl.outputs["Depth"], ground.inputs[0])
        both = nt.nodes.new("CompositorNodeMath"); both.name = "Toon.Post.HazeMask"
        both.operation = "MULTIPLY"
        nt.links.new(amt.outputs[0], both.inputs[0]); nt.links.new(ground.outputs[0], both.inputs[1])
        nt.links.new(both.outputs[0], mix.inputs["Fac"])
        nt.links.new(img, mix.inputs[1])
        mix.inputs[2].default_value = _hex("#1b2a4a" if night else hz.get("colour", "#c9dff0"))
        img = mix.outputs[0]
    if bloom:
        gl = nt.nodes.new("CompositorNodeGlare"); gl.name = "Toon.Post.Bloom"
        gl.glare_type = "BLOOM" if "BLOOM" in [i.identifier for i in gl.bl_rna.properties["glare_type"].enum_items] else "FOG_GLOW"
        gl.threshold = 0.95 if not night else 0.6
        if hasattr(gl, "mix"):
            gl.mix = -0.75   # a soft glow, not a haze over everything
        if hasattr(gl, "size"):
            gl.size = 7
        nt.links.new(img, gl.inputs["Image"])
        img = gl.outputs["Image"]
    bc = nt.nodes.new("CompositorNodeBrightContrast"); bc.name = "Toon.Post.Contrast"
    bc.inputs["Contrast"].default_value = 6.0
    nt.links.new(img, bc.inputs["Image"])
    sh = nt.nodes.new("CompositorNodeFilter"); sh.name = "Toon.Post.Sharpen"
    sh.filter_type = "SHARPEN"; sh.inputs["Fac"].default_value = 0.12
    nt.links.new(bc.outputs[0], sh.inputs["Image"])
    nt.links.new(sh.outputs[0], comp.inputs["Image"])


def focus(target, start=None, end=None, fstop=None):
    """Depth of field the reference's way: on close-ups and mediums the background goes soft (measured: 2-20x
    softer than the subject); wides stay sharp. Keys the focus on `target` (a character or prop) from `start` to
    `end`; the f-stop follows the framing (wide open when close, stopped down when far) unless `fstop` is given."""
    sc = scene()
    cam = sc.camera
    start = sc.frame_start if start is None else start
    end = sc.frame_end if end is None else end
    cam.data.dof.use_dof = True
    for fr in range(start, end + 1, 3):
        sc.frame_set(fr)
        d = (_aim(target) - cam.matrix_world.translation).length
        cam.data.dof.focus_distance = d
        cam.data.dof.keyframe_insert("focus_distance", frame=fr)
        cam.data.dof.aperture_fstop = fstop or (1.4 if d < 4 else 2.8 if d < 9 else 8.0 if d < 20 else 22.0)
        cam.data.dof.keyframe_insert("aperture_fstop", frame=fr)


def bright_day(sun_elevation=50, sun_heading=-35, strength=4.0, sky=True):
    """The style's light: a bright clear day. A high warm sun with crisp soft-edged shadows, a saturated blue sky
    lighting the shade, the exact colours. The sky is a real sky texture (design.json look.skies). `sky=False` keeps
    the world as it is and only sets its strength to 1."""
    vivid()
    sun = _sun()
    sun.data.energy, sun.data.angle, sun.data.color = strength, math.radians(2.5), (1.0, 0.96, 0.9)
    sun.rotation_euler = (math.radians(90 - sun_elevation), 0, math.radians(sun_heading))
    if sky:
        _sky("day")
    elif scene().world and scene().world.node_tree:
        for n in scene().world.node_tree.nodes:
            if n.type == "BACKGROUND":
                n.inputs["Strength"].default_value = 1.0


def golden_hour(sun_heading=-60):
    vivid()
    sun = _sun()
    sun.data.energy, sun.data.angle, sun.data.color = 3.2, math.radians(3), (1.0, 0.78, 0.55)
    sun.rotation_euler = (math.radians(90 - 14), 0, math.radians(sun_heading))
    _sky("golden_hour")


def bright_night(moon_heading=30):
    """Night the style's way: deep blue but readable, a cool moon, warm practical lights (add them: fairy lights,
    lamps). The characters take it like everything else: cool in moonlight, dark in shadow, warm by a fire or lamp."""
    vivid()
    sun = _sun("Moon")
    sun.data.energy, sun.data.angle, sun.data.color = 4.0, math.radians(1.5), (0.7, 0.8, 1.0)   # the key: its shadows read on the characters too
    sun.rotation_euler = (math.radians(90 - 35), 0, math.radians(moon_heading))
    _sky("night")


def character_light(*_, **__):
    """Kept so older shot scripts still run: it does nothing. The characters are lit by the scene's real lights."""


# ---------- life in the world ----------

def sway(obj, strength=0.05, speed=1.0, start=None, end=None):
    """Plants, flags, signs, hanging things: a slow sway (rotation noise)."""
    sc = scene()
    start, end = start or sc.frame_start, end or sc.frame_end
    for i in (0, 1):
        _noise(obj, "rotation_euler", i, strength, fps() * 1.5 / speed, start, end, hash(obj.name) % 50 + i)


def bob(obj, height=0.12, seconds=2.0, start=None, end=None):
    """Floating things (balloons, bubbles, a boat): up and down."""
    sc = scene()
    start, end = start or sc.frame_start, end or sc.frame_end
    z = obj.location.z
    n = int(seconds * fps() / 2)
    t, up = start, False
    while t <= end + n:
        _key(obj, "location", t, z + (height if up else 0), index=2)
        t += n
        up = not up


def spin(obj, turns_per_second=0.1, axis=1, start=None, end=None):
    """Wheels, fans, Ferris wheels: a steady turn."""
    sc = scene()
    start, end = start or sc.frame_start, end or sc.frame_end
    a = obj.rotation_euler[axis]
    _key(obj, "rotation_euler", start, a, index=axis, interp="LINEAR")
    _key(obj, "rotation_euler", end, a + 2 * math.pi * turns_per_second * (end - start) / fps(), index=axis, interp="LINEAR")


def _flat(name, colour):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    em, out = nt.nodes.new("ShaderNodeEmission"), nt.nodes.new("ShaderNodeOutputMaterial")
    em.inputs["Color"].default_value = _hex(colour)
    nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
    return m


def confetti(frame, at, width=4.0, seconds=3.0, count=400, colours=("#ff4d4d", "#ffd93d", "#3dd6ff", "#7cff6b", "#ff7ad9")):
    """Confetti falling from above `at` (a point or a character) from a frame: a celebration, a reveal."""
    sc = scene()
    p = _aim(at) + Vector((0, 0, 2.2))
    col = bpy.data.collections.new("Confetti pieces")
    pieces = []
    for k, c in enumerate(colours):
        me = bpy.data.meshes.new(f"Confetti.{k}")
        me.from_pydata([(-0.04, 0, -0.025), (0.04, 0, -0.025), (0.04, 0, 0.025), (-0.04, 0, 0.025)], [], [(0, 1, 2, 3)])
        me.materials.append(_flat(f"Toon.Confetti.{k}", c))
        o = bpy.data.objects.new(f"Confetti.{k}", me)
        col.objects.link(o)
        pieces.append(o)
    me = bpy.data.meshes.new("Confetti emitter")
    me.from_pydata([(-width / 2, -width / 4, 0), (width / 2, -width / 4, 0), (width / 2, width / 4, 0), (-width / 2, width / 4, 0)], [], [(0, 1, 2, 3)])
    em = bpy.data.objects.new("Confetti emitter", me)
    sc.collection.objects.link(em)
    em.location = p
    em["loranze_role"], em["loranze_role_source"] = "prop", "set"
    ps = em.modifiers.new("Confetti", "PARTICLE_SYSTEM").particle_system.settings
    ps.count, ps.frame_start, ps.frame_end = count, frame, frame + int(seconds * fps() * 0.6)
    ps.lifetime = int(seconds * fps())
    ps.normal_factor, ps.factor_random = 0.0, 0.6
    ps.render_type, ps.instance_collection = "COLLECTION", col
    ps.use_collection_pick_random = True
    ps.particle_size, ps.size_random = 1.0, 0.4
    ps.use_rotations, ps.rotation_mode, ps.rotation_factor_random = True, "VEL", 1.0
    ps.angular_velocity_mode, ps.angular_velocity_factor = "RAND", 6.0
    ps.effector_weights.gravity = 0.12
    ps.use_dynamic_rotation = True
    em.show_instancer_for_render = False
    em.show_instancer_for_viewport = False
    return em


def _sparks_group():
    """Geometry Nodes that throw sparks from the object's origin: every spark's flight is worked out from the time
    since the blow (launch speed and direction, gravity, a skip off the floor, cooling from white-yellow to red),
    so any frame can be rendered on its own: no particle cache (particle instances don't reliably render in EEVEE
    and only simulate when every frame is played in order)."""
    ng = bpy.data.node_groups.get("Toon.Sparks")
    if ng:
        return ng
    ng = bpy.data.node_groups.new("Toon.Sparks", "GeometryNodeTree")
    io = ng.interface
    io.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    for nm, kind, dv in (("Start", "NodeSocketFloat", 0.0), ("Count", "NodeSocketInt", 260), ("Seed", "NodeSocketInt", 0),
                         ("Speed Min", "NodeSocketFloat", 2.5), ("Speed Max", "NodeSocketFloat", 6.5),
                         ("Life Min", "NodeSocketFloat", 0.35), ("Life Max", "NodeSocketFloat", 0.9),
                         ("Up", "NodeSocketFloat", 0.45), ("Floor", "NodeSocketFloat", -1.0), ("Length", "NodeSocketFloat", 0.11),
                         ("Thickness", "NodeSocketFloat", 0.012), ("Material", "NodeSocketMaterial", None)):
        s = io.new_socket(nm, in_out="INPUT", socket_type=kind)
        if dv is not None:
            s.default_value = dv
    N, L = ng.nodes, ng.links.new
    gi, go = N.new("NodeGroupInput"), N.new("NodeGroupOutput")
    def node(kind, **props):
        n = N.new(kind)
        for k, v in props.items():
            setattr(n, k, v)
        return n
    def sock(sockets, name, typ=None):
        return next(s for s in sockets if s.name == name and (typ is None or s.type == typ))
    def math(op, a, b=None, c=None):
        n = node("ShaderNodeMath", operation=op)
        for i, v in enumerate((a, b, c)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            else:
                L(v, n.inputs[i])
        return n.outputs[0]
    def vmath(op, a, b=None, scale=None):
        n = node("ShaderNodeVectorMath", operation=op)
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (tuple, list)):
                n.inputs[i].default_value = v
            else:
                L(v, n.inputs[i])
        if scale is not None:
            if isinstance(scale, (int, float)):
                n.inputs["Scale"].default_value = scale
            else:
                L(scale, n.inputs["Scale"])
        return n.outputs["Value"] if op in ("LENGTH", "DOT_PRODUCT", "DISTANCE") else n.outputs["Vector"]
    def rnd(kind, lo, hi, seed_add):
        n = node("FunctionNodeRandomValue", data_type=kind)
        typ = "VECTOR" if kind == "FLOAT_VECTOR" else "VALUE"
        for nm, v in (("Min", lo), ("Max", hi)):
            s = sock(n.inputs, nm, typ)
            if isinstance(v, (int, float, tuple)):
                s.default_value = v
            else:
                L(v, s)
        L(ident.outputs["ID"], n.inputs["ID"])
        L(math("ADD", gi.outputs["Seed"], seed_add), n.inputs["Seed"])
        return sock(n.outputs, "Value", typ)
    pts = node("GeometryNodePoints")
    L(gi.outputs["Count"], pts.inputs["Count"])
    ident = node("GeometryNodeInputID")
    t = node("GeometryNodeInputSceneTime")
    # launch: a random direction, biased upwards, at a random speed; each spark leaves up to 40 ms after the blow
    d = vmath("NORMALIZE", rnd("FLOAT_VECTOR", (-1.0, -1.0, -0.15), (1.0, 1.0, 1.0), 1))
    upv = node("ShaderNodeCombineXYZ"); L(gi.outputs["Up"], upv.inputs["Z"])
    d = vmath("NORMALIZE", vmath("ADD", d, upv.outputs[0]))
    v0 = vmath("SCALE", d, scale=rnd("FLOAT", gi.outputs["Speed Min"], gi.outputs["Speed Max"], 2))
    age = math("SUBTRACT", math("SUBTRACT", t.outputs["Seconds"], gi.outputs["Start"]), rnd("FLOAT", 0.0, 0.1, 3))
    life = rnd("FLOAT", gi.outputs["Life Min"], gi.outputs["Life Max"], 4)
    # where it is: v0 t + g t^2 / 2, and below the floor it skips back up, losing most of its speed
    p = vmath("SCALE", v0, scale=age)
    fall = node("ShaderNodeCombineXYZ"); L(math("MULTIPLY", math("MULTIPLY", age, age), -4.9), fall.inputs["Z"])
    p = vmath("ADD", p, fall.outputs[0])
    sx = node("ShaderNodeSeparateXYZ"); L(p, sx.inputs[0])
    below = math("LESS_THAN", sx.outputs["Z"], gi.outputs["Floor"])
    zb = math("ADD", gi.outputs["Floor"], math("MULTIPLY", math("SUBTRACT", gi.outputs["Floor"], sx.outputs["Z"]), 0.3))
    z = math("ADD", sx.outputs["Z"], math("MULTIPLY", below, math("SUBTRACT", zb, sx.outputs["Z"])))
    pc = node("ShaderNodeCombineXYZ"); L(sx.outputs["X"], pc.inputs["X"]); L(sx.outputs["Y"], pc.inputs["Y"]); L(z, pc.inputs["Z"])
    # its velocity now (the streak lies along it), flipped upwards after the skip
    gv = node("ShaderNodeCombineXYZ"); L(math("MULTIPLY", age, -9.8), gv.inputs["Z"])
    vel = vmath("ADD", v0, gv.outputs[0])
    vs = node("ShaderNodeSeparateXYZ"); L(vel, vs.inputs[0])
    vz = math("MULTIPLY", vs.outputs["Z"], math("SUBTRACT", 1.0, math("MULTIPLY", below, 1.7)))
    vc = node("ShaderNodeCombineXYZ"); L(vs.outputs["X"], vc.inputs["X"]); L(vs.outputs["Y"], vc.inputs["Y"]); L(vz, vc.inputs["Z"])
    # alive between the blow and its life's end; it cools as it goes (heat 1 -> 0)
    heat = math("SUBTRACT", 1.0, math("DIVIDE", age, life))
    alive = node("FunctionNodeBooleanMath", operation="AND")
    L(math("GREATER_THAN", age, 0.0), alive.inputs[0]); L(math("GREATER_THAN", heat, 0.0), alive.inputs[1])
    dead = node("FunctionNodeBooleanMath", operation="NOT"); L(alive.outputs[0], dead.inputs[0])
    sp = node("GeometryNodeSetPosition"); L(pts.outputs[0], sp.inputs["Geometry"]); L(pc.outputs[0], sp.inputs["Position"])
    st = node("GeometryNodeStoreNamedAttribute", data_type="FLOAT", domain="POINT")
    L(sp.outputs[0], st.inputs["Geometry"]); st.inputs["Name"].default_value = "heat"; L(heat, sock(st.inputs, "Value"))
    dl = node("GeometryNodeDeleteGeometry", domain="POINT"); L(st.outputs[0], dl.inputs["Geometry"]); L(dead.outputs[0], dl.inputs["Selection"])
    cube = node("GeometryNodeMeshCube")
    sz = node("ShaderNodeCombineXYZ"); L(gi.outputs["Length"], sz.inputs["X"]); L(gi.outputs["Thickness"], sz.inputs["Y"]); L(gi.outputs["Thickness"], sz.inputs["Z"])
    L(sz.outputs[0], cube.inputs["Size"])
    sm = node("GeometryNodeSetMaterial"); L(cube.outputs["Mesh"], sm.inputs["Geometry"]); L(gi.outputs["Material"], sm.inputs["Material"])
    al = node("FunctionNodeAlignRotationToVector", axis="X"); L(vc.outputs[0], al.inputs["Vector"])
    # the streak stretches with speed and shrinks as it cools
    spd = vmath("LENGTH", vc.outputs[0])
    scl = node("ShaderNodeCombineXYZ")
    L(math("MULTIPLY", math("MULTIPLY_ADD", spd, 0.18, 0.2), heat), scl.inputs["X"])
    L(math("ADD", math("MULTIPLY", heat, 0.7), 0.3), scl.inputs["Y"]); L(math("ADD", math("MULTIPLY", heat, 0.7), 0.3), scl.inputs["Z"])
    inst = node("GeometryNodeInstanceOnPoints")
    L(dl.outputs[0], inst.inputs["Points"]); L(sm.outputs[0], inst.inputs["Instance"])
    L(al.outputs[0], inst.inputs["Rotation"]); L(scl.outputs[0], inst.inputs["Scale"])
    L(inst.outputs[0], go.inputs["Geometry"])
    return ng


def sparks(frame, at, count=150, speed=(1.8, 4.8), life=(0.3, 0.8), up=0.25, floor=0.0, seed=None, length=0.11):
    """Sparks off a blow (a hammer on hot iron, a sword on a shield, a grinder): a burst from the point `at` at `frame`,
    streaks flying out and up, falling and skipping off the floor (world height `floor`), cooling from white-yellow to
    red as they die. Bloom (post) makes them glow. Put a flash of light on the same frame."""
    sc = scene()
    me = bpy.data.meshes.new("Sparks")
    ob = bpy.data.objects.new(f"Sparks.{frame}", me)
    sc.collection.objects.link(ob)
    ob.location = Vector(at)
    ob["loranze_role"], ob["loranze_role_source"] = "prop", "set"
    ob.visible_shadow = False
    m = bpy.data.materials.get("Toon.Spark")
    if m is None:
        m = bpy.data.materials.new("Toon.Spark")
        m.use_nodes = True
        nt = m.node_tree
        nt.nodes.clear()
        at_ = nt.nodes.new("ShaderNodeAttribute"); at_.attribute_type = "INSTANCER"; at_.attribute_name = "heat"
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.color_ramp.elements[0].color = (0.9, 0.12, 0.02, 1)
        ramp.color_ramp.elements[1].color = (1.0, 0.62, 0.22, 1)
        ramp.color_ramp.elements.new(0.5).color = (1.0, 0.33, 0.04, 1)
        nt.links.new(at_.outputs["Fac"], ramp.inputs["Fac"])
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(ramp.outputs["Color"], em.inputs["Color"])
        k = nt.nodes.new("ShaderNodeMath"); k.operation = "MULTIPLY_ADD"; k.inputs[1].default_value = 14.0; k.inputs[2].default_value = 3.0
        nt.links.new(at_.outputs["Fac"], k.inputs[0]); nt.links.new(k.outputs[0], em.inputs["Strength"])
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        nt.links.new(em.outputs[0], out.inputs["Surface"])
    md = ob.modifiers.new("Sparks", "NODES")
    md.node_group = _sparks_group()
    vals = {"Start": frame / fps(), "Count": int(count), "Seed": int(seed if seed is not None else frame * 7),
            "Speed Min": speed[0], "Speed Max": speed[1], "Life Min": life[0], "Life Max": life[1], "Up": up,
            "Floor": floor - ob.location.z, "Length": length, "Material": m}
    for s in md.node_group.interface.items_tree:
        if s.item_type == "SOCKET" and s.in_out == "INPUT" and s.name in vals:
            md[s.identifier] = vals[s.name]
    _mark(frame, "sparks")
    return ob


def puff(frame, at, size=0.5, seconds=0.5, colour="#f2efe9"):
    """A cartoon dust puff (a landing, a skid, a crash, someone dashing off): a few round clouds pop and shrink. Dust
    only: anything hitting water is a `splash`."""
    p = _aim(at) if not isinstance(at, (tuple, list, Vector)) else Vector(at)
    if p is None:
        return
    base = Vector((p.x, p.y, 0.15)) if not isinstance(at, (tuple, list, Vector)) else p
    m = _flat("Toon.Puff", colour)
    n = int(seconds * fps())
    rnd = random.Random(frame)
    for k in range(6):
        me = bpy.data.meshes.new("Puff")
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1.0)
        bm.to_mesh(me)
        bm.free()
        me.materials.append(m)
        o = bpy.data.objects.new("Puff", me)
        scene().collection.objects.link(o)
        o.location = base + Vector((rnd.uniform(-1, 1) * size, rnd.uniform(-0.3, 0.3) * size, rnd.uniform(0, 0.5) * size))
        o["loranze_role"], o["loranze_role_source"] = "prop", "set"
        r = size * rnd.uniform(0.25, 0.45)
        for fr, s in ((frame - 1, 0.001), (frame, r * 0.6), (frame + n // 3, r), (frame + n, 0.001)):
            _key(o, "scale", fr, (s, s, s))
        _key(o, "location", frame + n, o.location + Vector((0, 0, size * 0.4)))



def _water_material(surface_z=None, size=1.0):
    """Clear moving water, glassy with a touch of sea green, white where it's thin and fast. With `surface_z`: the
    calm water at that level is see-through (the sea already draws it), so only what rises out of it shows."""
    name = "Toon.SplashWater" if surface_z is None else f"Toon.SplashWater {surface_z:.2f}"
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    if hasattr(m, "surface_render_method"):
        m.surface_render_method = "DITHERED"
    nt = m.node_tree
    nt.nodes.clear()
    out, bs = nt.nodes.new("ShaderNodeOutputMaterial"), nt.nodes.new("ShaderNodeBsdfPrincipled")
    bs.inputs["Base Color"].default_value = (0.62, 0.8, 0.82, 1)
    bs.inputs["Roughness"].default_value = 0.04
    bs.inputs["IOR"].default_value = 1.33
    bs.inputs["Transmission Weight"].default_value = 1.0
    fr, foam, mix = nt.nodes.new("ShaderNodeLayerWeight"), nt.nodes.new("ShaderNodeBsdfDiffuse"), nt.nodes.new("ShaderNodeMixShader")
    fr.inputs["Blend"].default_value = 0.12
    foam.inputs["Color"].default_value = (0.9, 0.94, 0.95, 1)
    nt.links.new(fr.outputs["Facing"], mix.inputs[0])   # edge-on (thin sheets, rims of drops): a little white water
    nt.links.new(bs.outputs[0], mix.inputs[1])
    nt.links.new(foam.outputs[0], mix.inputs[2])
    if surface_z is None:
        nt.links.new(mix.outputs[0], out.inputs["Surface"])
        return m
    # only moving water shows (the simulation's mesh carries each point's speed): the splash, while it flies and
    # falls back; the calm water in the tank stays see-through, and the sea draws it
    vel, ln, rng = nt.nodes.new("ShaderNodeAttribute"), nt.nodes.new("ShaderNodeVectorMath"), nt.nodes.new("ShaderNodeMapRange")
    vel.attribute_name = "velocity"
    ln.operation = "LENGTH"
    rng.interpolation_type = "SMOOTHSTEP"
    rng.inputs["From Min"].default_value = 0.35
    rng.inputs["From Max"].default_value = 1.2
    clear, keep = nt.nodes.new("ShaderNodeBsdfTransparent"), nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(vel.outputs["Vector"], ln.inputs[0])
    nt.links.new(ln.outputs["Value"], rng.inputs["Value"])
    nt.links.new(rng.outputs["Result"], keep.inputs[0])
    nt.links.new(clear.outputs[0], keep.inputs[1])
    nt.links.new(mix.outputs[0], keep.inputs[2])
    nt.links.new(keep.outputs[0], out.inputs["Surface"])
    return m


def _world_box(ob):
    """The world-space box around an object and everything under it that renders: (min, max)."""
    pts = [x.matrix_world @ Vector(c) for x in [ob, *ob.children_recursive] if x.type == "MESH" for c in x.bound_box]
    if not pts:
        return ob.matrix_world.translation - Vector((0.2, 0.2, 0.2)), ob.matrix_world.translation + Vector((0.2, 0.2, 0.2))
    return Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts))), \
        Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))


def splash(frame, at, size=1.0, falling=None, seconds=1.5, detail=1.0, bake=False):
    """Something hits water: a real liquid simulation (Blender's Mantaflow), not a drawn effect. A small tank of
    water is simulated at `at` (a point on the water's surface): what falls in (`falling`, an object or its name,
    moving as you keyed it; else an unseen ball dropped in on `frame`) throws up a crown, spray and foam, and the
    sea itself keeps drawing the calm water around it. `size`: about the width of what falls in, in metres.
    `detail` scales the simulation's resolution (0.5 for a quick look, 1 for the film, 2 for a hero close-up).
    The simulation is baked when the scene renders; `bake=True` bakes it now to look at (that takes a minute or
    two). Returns the simulation's domain object (its collection is "Splash <frame>")."""
    sc = scene()
    p = Vector(at)
    rate = fps()
    n = int(seconds * rate)
    tag = f"Splash {frame}"
    col = bpy.data.collections.new(tag)
    sc.collection.children.link(col)

    def obj(name, me):
        o = bpy.data.objects.new(name, me)
        col.objects.link(o)
        o["loranze_role"], o["loranze_role_source"] = "prop", "set"
        return o

    def box(name, lo, hi):
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        o = obj(name, me)
        o.location = (lo + hi) / 2
        o.scale = hi - lo
        return o

    half, below, above = size * 2.4, size * 1.0, size * 3.0
    dom = box(f"{tag} water", p - Vector((half, half, below)), p + Vector((half, half, above)))
    pool = box(f"{tag} pool", p - Vector((half, half, below)) * 0.999, Vector((p.x + half * 0.999, p.y + half * 0.999, p.z)))
    for o in (pool,):
        o.hide_render, o.display_type = True, "WIRE"

    if falling is not None:   # what falls in: a box the size of it, riding along with it
        top = bpy.data.objects[falling] if isinstance(falling, str) else falling
        sc.frame_set(frame)
        lo, hi = _world_box(top)
        hit = box(f"{tag} hits", lo, hi)
        hit.parent = top
        hit.matrix_parent_inverse = top.matrix_world.inverted()
    else:                     # an unseen ball dropped in at a good speed
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=size * 0.4)
        me = bpy.data.meshes.new(f"{tag} hits")
        bm.to_mesh(me)
        bm.free()
        hit = obj(f"{tag} hits", me)
        for fr, z in ((frame - 8, size * 1.6), (frame, 0.0), (frame + 8, -size * 0.9)):
            _key(hit, "location", fr, p + Vector((0, 0, z)), interp="LINEAR")
    hit.hide_render, hit.display_type = True, "WIRE"

    # how hard it hits: its speed into the water on the frame (what falls in drives how big the splash is)
    def at_frame(fr):
        sc.frame_set(fr)
        return hit.matrix_world.translation.copy()
    speed = max(2.0, min(14.0, (at_frame(frame - 1) - at_frame(frame + 1)).length * rate / 2))
    # the burst: Blender's liquid barely takes a moving object's push, so (as effects artists do) the impact also
    # throws a short ring of water up and out at the object's speed; the simulation does the rest (crown, spray, fall)
    ring_r, ring_t = size * 0.55, size * 0.035   # a thin tube round the hole, just above the water
    verts, faces, nu, nv = [], [], 32, 8
    for i in range(nu):
        a_ = 2 * math.pi * i / nu
        for j in range(nv):
            b_ = 2 * math.pi * j / nv
            rr = ring_r + ring_t * math.cos(b_)
            verts.append((rr * math.cos(a_), rr * math.sin(a_), ring_t * math.sin(b_)))
    for i in range(nu):
        for j in range(nv):
            faces.append((i * nv + j, ((i + 1) % nu) * nv + j, ((i + 1) % nu) * nv + (j + 1) % nv, i * nv + (j + 1) % nv))
    me = bpy.data.meshes.new(f"{tag} burst")
    me.from_pydata(verts, [], faces)
    burst = obj(f"{tag} burst", me)
    burst.location = p + Vector((0, 0, ring_t * 1.5))
    burst.hide_render, burst.display_type = True, "WIRE"
    m = burst.modifiers.new("Burst", "FLUID")
    m.fluid_type = "FLOW"
    bs = m.flow_settings
    for fr, on in ((frame - 1, False), (frame, True), (frame + 2, False)):   # pours for two frames only
        bs.use_inflow = on
        bs.keyframe_insert("use_inflow", frame=fr)
    bs.flow_type, bs.flow_behavior, bs.flow_source = "LIQUID", "INFLOW", "MESH"
    bs.use_initial_velocity = True
    bs.velocity_normal = speed * 0.16
    bs.velocity_coord = (0.0, 0.0, speed * 0.3)
    bs.velocity_random = 0.4
    bs.subframes = 2

    m = pool.modifiers.new("Water", "FLUID")
    m.fluid_type = "FLOW"
    fs = m.flow_settings
    fs.flow_type, fs.flow_behavior, fs.flow_source = "LIQUID", "GEOMETRY", "MESH"
    m = hit.modifiers.new("Hits", "FLUID")
    m.fluid_type = "EFFECTOR"
    m.effector_settings.effector_type = "COLLISION"
    m.effector_settings.subframes = 2

    m = dom.modifiers.new("Splash", "FLUID")
    m.fluid_type = "DOMAIN"
    d = m.domain_settings
    d.domain_type = "LIQUID"
    d.resolution_max = max(32, int(110 * detail))
    d.use_collision_border_top = False   # what's thrown high leaves the box (else it piles up under a lid)
    d.use_fractions = True   # a finer edge between the water and what falls in: it carves and pushes properly
    d.use_mesh = True
    d.use_speed_vectors = True   # each point's speed on the mesh: the material shows only moving water
    d.mesh_scale = 2
    d.use_spray_particles = True   # spray only where the water is thrown hard (not the whole calm tank)
    d.sndparticle_potential_min_energy, d.sndparticle_potential_max_energy = 2.0, 6.0
    d.sndparticle_potential_min_wavecrest, d.sndparticle_potential_max_wavecrest = 3.0, 8.0
    d.cache_type = "ALL"
    d.cache_directory = f"//cache/{bpy.path.clean_name(tag)}"
    d.cache_frame_start, d.cache_frame_end = frame - 10, frame + n
    dom.data.materials.append(_water_material(p.z, size))
    dom["loranze_bake"] = True
    _spray_look(dom)
    _key(dom, "hide_render", frame - 11, True, interp="CONSTANT")   # rendered only while it runs (the viewport
    _key(dom, "hide_render", frame - 10, False, interp="CONSTANT")  # keeps it: Blender won't bake a hidden one)
    _key(dom, "hide_render", frame + n + 1, True, interp="CONSTANT")
    if bake:
        bake_splashes(dom)
    return dom


def _spray_look(dom):
    """The spray and foam the simulation throws: tiny drops of the same water, white foam bits."""
    drop = bpy.data.objects.get("Toon.SprayDrop")
    if drop is None:
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=1, radius=1.0)
        me = bpy.data.meshes.new("Toon.SprayDrop")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(_water_material())
        drop = bpy.data.objects.new("Toon.SprayDrop", me)
        drop.hide_render = drop.hide_viewport = True
        drop["loranze_role"], drop["loranze_role_source"] = "helper", "set"
        dom.users_collection[0].objects.link(drop)
    for ps in dom.particle_systems:
        st = ps.settings
        if "spray" not in st.name.lower():   # the liquid's own simulation particles: the mesh shows the water
            st.render_type = "NONE"
            continue
        st.render_type, st.instance_object = "OBJECT", drop
        st.particle_size = 0.006
        st.size_random = 0.6


def bake_splashes(only=None):
    """Bake every splash that isn't baked yet (or `only` one domain). Rendering does this by itself."""
    sc = scene()
    doms = [only] if only is not None else [o for o in sc.objects if o.get("loranze_bake")]
    done = []
    for dom in doms:
        m = next((x for x in dom.modifiers if x.type == "FLUID" and x.fluid_type == "DOMAIN"), None)
        if m is None or m.domain_settings.has_cache_baked_any:
            continue
        now = sc.frame_current
        sc.frame_set(m.domain_settings.cache_frame_start)
        try:
            with bpy.context.temp_override(scene=sc, object=dom, active_object=dom, selected_objects=[dom]):
                bpy.ops.fluid.bake_all()
        finally:
            sc.frame_set(now)
        _spray_look(dom)
        done.append(dom.name)
    return done


# ---------- checking ----------

def report():
    """How alive the shot is, to check against the style's rules before finishing."""
    sc = scene()
    span = (sc.frame_end - sc.frame_start + 1) / fps()
    out = {"seconds": round(span, 2), "camera": {}, "characters": {}}
    cam = sc.camera
    if cam:
        keys = sorted({round(k.co.x) for fc in _fcurves(cam) if fc.data_path in ("location", "rotation_euler") for k in fc.keyframe_points})
        cuts = sum(1 for fc in _fcurves(cam) if fc.data_path == "location" and fc.array_index == 0 for k in list(fc.keyframe_points)[:-1] if k.interpolation == "CONSTANT")
        noise = any(m.type == "NOISE" for fc in _fcurves(cam) for m in fc.modifiers)
        p0, p1 = _cam_at(sc.frame_start)[0], _cam_at(sc.frame_end)[0]
        every = round(span / max(1, len(keys)), 2)   # the reference starts a new camera move about every 0.8 s
        # how fast the picture slides, in frame widths a second (the reference: median 0.02, p90 0.28): the turn of
        # the view plus the travel seen at a typical 6 m, against the lens's horizontal angle
        hfov = math.degrees(2 * math.atan(cam.data.sensor_width / 2 / max(1e-3, cam.data.lens))) * min(1.0, sc.render.resolution_x / max(1, sc.render.resolution_y))
        speeds, prev = [], None
        for fr in range(sc.frame_start, sc.frame_end + 1):
            pos, rot = _cam_at(fr)
            fwd = rot.to_matrix() @ Vector((0, 0, -1))
            if prev is not None:
                ang = math.degrees(prev[1].angle(fwd)) if (prev[1].length and fwd.length) else 0.0
                ang += math.degrees(math.atan((pos - prev[0]).length / 6.0))
                if cuts == 0 or ang < 30:   # a cut is a jump, not a speed
                    speeds.append(ang * fps() / max(1.0, hfov))
            prev = (pos, fwd)
        by_frame = list(speeds)
        whips = [int(w) for w in sc.get("toon_whips", [])]
        if whips:   # a tour: the whips are meant to be fast; the holds between them must read
            busy = {fr for w in whips for fr in range(w - sc.frame_start, w - sc.frame_start + 16)}
            speeds = [s for k, s in enumerate(by_frame) if k not in busy]
            every = round(span / max(1, int(sc.get("toon_tour_beats", len(whips) + 1))), 2)
        p90 = round(speeds[int(len(speeds) * 0.9)] if speeds else 0.0, 3)
        # act, then move: on an action's frame the camera is calmer than its usual pace (the reference holds almost
        # still on the hit, then moves to show what it caused)
        marks = [int(str(m).split(":")[0]) for m in sc.get("toon_actions", [])]
        med = speeds[len(speeds) // 2] if speeds else 0.0
        on = [by_frame[k] for m in marks for k in range(m - sc.frame_start - 3, m - sc.frame_start + 3) if 0 <= k < len(by_frame) and not (whips and k in busy)]
        calm = (sum(on) / len(on)) if on else None
        out["camera"] = {"moves_metres": round((p1 - p0).length, 2), "keys": len(keys), "cuts": cuts, "floats": noise,
                         "new_move_every_s": every, "speed_p90_frame_widths_s": p90,
                         "actions_marked": len(marks),
                         "speed_on_actions_vs_median": round(calm / med, 2) if (calm is not None and med > 1e-6) else None,
                         "whips": len(whips),
                         "ok": bool(noise and ((p1 - p0).length > 0.05 or cuts) and ((0.9 <= every <= 2.6) if whips else (0.6 <= every <= 1.2)) and p90 <= 0.45
                                    and (calm is None or med < 1e-6 or calm <= med * 1.0)),
                         "rule": "with tour(): a whip-pan to a new event every 0.9-2.6 s, the holds between whips sliding at most 0.45 frame widths a second (the whips themselves are fast); otherwise a new move every 0.6-1.2 s (never faster: a smeared picture reads as noise), the picture sliding at most 0.45 frame widths a second at its p90 (the reference: 0.28), and on every action (act/strike/enter/approach) the camera no faster than its median: act, then move"}
    for c in characters():
        changes = []
        prev = None
        for fr in range(sc.frame_start, sc.frame_end + 1):
            fa = face_at(c, fr)
            fa = (fa.get("Brows"), fa.get("Eyes") if fa.get("Eyes") != "closed" else None)
            if prev is not None and fa != prev and fa[1] is not None:
                changes.append(fr)
            if fa[1] is not None:
                prev = fa
        gaps = [b - a for a, b in zip([sc.frame_start] + changes, changes + [sc.frame_end])]
        arms = sum(len(fc.keyframe_points) for j in ("Arm.L", "Arm.R") if part(c, j) for fc in _fcurves(part(c, j)))
        idle_on = any(m.type == "NOISE" for j in ("Body", "Head") if part(c, j) for fc in _fcurves(part(c, j)) for m in fc.modifiers)
        longest = round(max(gaps) / fps(), 2) if gaps else round(span, 2)
        # how much of them moves ON SCREEN, apart from the camera: head, hands and body measured in the camera's
        # view, with the camera's own motion taken out (their motion relative to the frame centre's 3D point)
        still, run, travel = 0.0, 0, 0.0
        r0 = Vector(value(c, "location", sc.frame_start))
        walked = max((Vector(value(c, "location", fr)) - r0).length for fr in range(sc.frame_start, sc.frame_end + 1, 2))
        if cam:
            from bpy_extras.object_utils import world_to_camera_view
            pts = [j for j in (part(c, "Head"), part(c, "Hand.L"), part(c, "Hand.R"), part(c, "Body")) if j]
            prev = None
            dg = bpy.context.evaluated_depsgraph_get()
            for fr in range(sc.frame_start, sc.frame_end + 1):
                sc.frame_set(fr)
                root = c.evaluated_get(dg).matrix_world.translation
                cur = [(j.evaluated_get(dg).matrix_world.translation - root) for j in pts] + [root.copy()]
                if prev is not None:
                    d = sum((a - b).length for a, b in zip(cur, prev)) / max(1, len(cur))
                    travel += d
                    run = run + 1 if d < 0.008 else 0   # under 8 mm a frame (an idle sway alone): reads as planted
                    still = max(still, run / fps())
                prev = cur
        out["characters"][c.name] = {"expression_changes": len(changes), "longest_same_face_s": longest,
                                     "arm_keys": arms, "idle": idle_on, "longest_frozen_s": round(still, 2), "travels_m": round(walked, 2),
                                     "body_motion_m_per_s": round(travel / max(1e-3, span), 3),
                                     "ok": bool(idle_on and longest <= 2.5 and (arms > 2 or span < 2) and still <= 0.8),
                                     "rule": "never frozen for more than 0.6 s (head, hands and body together), a new face within 2.5 s, arms that act"}
    trav = [v["travels_m"] for v in out["characters"].values()]
    out["someone_travels"] = {"ok": bool(span < 1.5 or not trav or max(trav) >= 0.4 or any(m.split(":")[1] in ("arrive", "approach") for m in sc.get("toon_actions", []))),
                              "rule": "in every shot over 1.5 s someone moves through the set (enter, approach, walk, ride: at least 0.4 m); nobody just waits on a mark while the camera does all the moving"}
    return out
