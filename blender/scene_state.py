# SPDX-License-Identifier: GPL-3.0-or-later
"""What a scene's file shows at each frame, measured (bpy only: used by Loranze's core in Blender's window, by the
render Blender with no window, and by Loranze Agent itself through execute_blender_code: `import scene_state`).

- sample(frames): the evaluated world at those frames: every object's place, whether it renders, the camera's lens,
  lights, armature poses and shape keys. Two samples compare with diff().
- still(): what doesn't depend on the frame (materials, world, lights, modifiers, constraints, parents): per thing.
- pin(lo, hi) / hold(pinned, lo, hi): before an AI turn on frames lo..hi, every curve gets a key at each edge and
  its handles outside frozen (a key added inside would otherwise reshape the curve outside, through Blender's
  automatic handles); after it, a curve the turn added holds the old value outside.
- digest(frames): one short fingerprint of sample(frames) + still(): a shot's frames look the same iff it matches.
- summary(): what's been done in the scene, as text for the AI: the shots (from the timeline's markers), and per
  shot what's animated in it, the things made for it and when they show, and the camera's keys.
- check(a, b): plain-text measurements of one shot for the AI (camera turning, moving and lens, who is in frame, the
  join with the shot before): far cheaper for it than looking at pictures. Numbers only: no style's rules here.
"""
import hashlib
import json
import math

import bpy

TOL = 1e-3          # metres / radians / units below which two samples are the same


def _r(x, n=4):
    return round(float(x), n)


def _obj(o):
    m = o.matrix_world
    v = [_r(m[i][j]) for i in range(3) for j in range(3)] + [_r(m[0][3]), _r(m[1][3]), _r(m[2][3])]   # 12 numbers, then hide_render
    v.append(1 if o.hide_render else 0)
    if o.type == "CAMERA":
        v.append(_r(o.data.lens, 3))
    elif o.type == "LIGHT":
        v += [_r(o.data.energy, 3), *(_r(c, 3) for c in o.data.color)]
    if o.type == "ARMATURE" and o.pose:
        for pb in o.pose.bones:
            v += [_r(x) for row in pb.matrix_basis for x in row]
    keys = getattr(getattr(o.data, "shape_keys", None), "key_blocks", None)
    if keys:
        v += [_r(k.value, 3) for k in keys]
    return v


def sample(frames, scene=None):
    """{frame: {object name: [numbers]}} of the evaluated world. Puts the frame back where it was."""
    sc = scene or bpy.context.scene
    now = sc.frame_current
    out = {}
    try:
        for f in frames:
            sc.frame_set(int(f))
            out[int(f)] = {o.name: _obj(o) for o in sc.objects}
    finally:
        sc.frame_set(now)
    return out


def _unseen(v):
    """A sample of something that can't be seen: hidden from the render, or shrunk to nothing (scale ~0)."""
    return v is None or v[12] == 1 or max(abs(x) for x in v[:9]) < 0.01


def diff(before, after, tol=TOL):
    """What differs between two samples of the same frames: [{what, frame, how}] (first frame per object). Only what
    can be seen counts: something hidden or shrunk to nothing both times hasn't changed for the picture."""
    out, seen = [], set()
    for f in sorted(set(before) | set(after)):
        a, b = before.get(f) or {}, after.get(f) or {}
        for name in sorted(set(a) | set(b)):
            if name in seen:
                continue
            va, vb = a.get(name), b.get(name)
            if _unseen(va) and _unseen(vb):
                continue   # not seen then, not seen now (new and hidden there, or hidden both times)
            if va is None or vb is None:
                how = "is new" if va is None else "is gone"
            elif len(va) != len(vb) or any(abs(x - y) > tol for x, y in zip(va, vb)):
                how = "moved or changed"
            else:
                continue
            seen.add(name)
            out.append({"what": name, "frame": f, "how": how})
    return out


def _sock(s):
    v = getattr(s, "default_value", None)
    if v is None:
        return None
    try:
        return [_r(x, 3) for x in v]
    except TypeError:
        return _r(v, 3) if isinstance(v, (int, float)) else str(v)


def _tree(nt):
    if not nt:
        return None
    return [[n.name, n.bl_idname, [_sock(s) for s in n.inputs]] for n in nt.nodes]


def still():
    """{thing: fingerprint} of what doesn't change with the frame. Things linked from the library are left out
    (a turn can't change them)."""
    out = {}
    for m in bpy.data.materials:
        if not m.library:
            out[f"material {m.name}"] = _tree(m.node_tree) if m.use_nodes else [_r(c, 3) for c in m.diffuse_color]
    for w in bpy.data.worlds:
        if not w.library:
            out[f"world {w.name}"] = _tree(w.node_tree)
    for o in bpy.context.scene.objects:
        # (parents and constraints aren't here: what they do shows in sample(), frame by frame)
        out[f"object {o.name}"] = [
            o.data.name if o.data else None,
            [[md.type, md.name, md.show_render] for md in o.modifiers],
            [ms.material.name if ms.material else None for ms in o.material_slots],
            o.instance_collection.name if o.instance_type == "COLLECTION" and o.instance_collection else None,
        ]
    sc = bpy.context.scene
    out["scene"] = [sc.camera.name if sc.camera else None, sc.render.fps, sc.frame_start, sc.frame_end]
    return {k: hashlib.sha1(json.dumps(v, default=str).encode()).hexdigest()[:12] for k, v in out.items()}


def still_diff(before, after):
    return [k for k in sorted(set(before) | set(after)) if before.get(k) != after.get(k) and not (k not in before and k.startswith("object "))]


def digest(frames, scene=None, with_still=True):
    """A fingerprint of what those frames SHOW: objects hidden from the render there don't count, and an object's
    frame-independent fingerprint (modifiers, material slots) counts where it's seen. with_still adds what shows in
    every frame (materials, world, the scene's settings)."""
    s = sample(frames, scene)
    seen = set()
    for f in s:
        s[f] = {n: v for n, v in s[f].items() if v[12] == 0}
        seen |= set(s[f])
    st = still()
    h = hashlib.sha1(json.dumps(s, sort_keys=True).encode())
    h.update(json.dumps({k: v for k, v in st.items() if k.startswith("object ") and k[7:] in seen}, sort_keys=True).encode())
    if with_still:
        h.update(json.dumps({k: v for k, v in st.items() if not k.startswith("object ")}, sort_keys=True).encode())
    return h.hexdigest()[:16]


# ---------- holding the frames outside a turn ----------

def _owners(scene=None):
    """Every datablock in the scene that animation can live on: objects, their data (a camera's lens), shape keys."""
    sc = scene or bpy.context.scene
    out = []
    for o in sc.objects:
        out.append(("o", o))
        if o.data is not None and not getattr(o.data, "library", None):
            out.append(("d", o.data))
            sk = getattr(o.data, "shape_keys", None)
            if sk:
                out.append(("k", sk))
    return out


def _curves(scene=None):
    for kind, idb in _owners(scene):
        ad = getattr(idb, "animation_data", None)
        act = ad and ad.action
        if act and not act.library:
            for fc in getattr(act, "fcurves", []):
                yield (kind, idb.name, fc.data_path, fc.array_index), idb, fc


def _freeze(fc, lo, hi, before=True, after=True):
    fc.update()
    for k in fc.keyframe_points:
        if (before and k.co.x < lo) or (after and k.co.x > hi):
            k.handle_left_type = k.handle_right_type = "FREE"


def _rest_paths(o):
    paths = ["location", "rotation_euler", "rotation_quaternion", "scale", "hide_render", "hide_viewport"]
    if o.type == "ARMATURE" and o.pose:
        for pb in o.pose.bones:
            paths += [f'pose.bones["{pb.name}"].{p}' for p in ("location", "rotation_euler", "rotation_quaternion", "scale")]
    return paths


def pin(lo, hi, scene=None, before=True, after=True):
    """Before a turn on frames lo..hi (on Blender's main thread). Returns what hold() needs afterwards.
    before / after: whether the frames before lo / after hi are other shots' finished work, to protect. Frames of
    shots not acted yet aren't: what this turn ends with should carry on into them."""
    sc = scene or bpy.context.scene
    seen = set()
    for key, idb, fc in list(_curves(sc)):
        seen.add(key)
        if not len(fc.keyframe_points):
            continue
        xs = [k.co.x for k in fc.keyframe_points]
        for edge, needed in ((lo - 1, before and min(xs) < lo), (hi + 1, after and max(xs) > hi)):
            if needed and not any(abs(x - edge) < 0.01 for x in xs):
                fc.keyframe_points.insert(edge, fc.evaluate(edge), options={"FAST"})
        _freeze(fc, lo, hi, before, after)
    rest = {}
    for kind, idb in _owners(sc):
        paths = _rest_paths(idb) if kind == "o" else (["lens"] if getattr(idb, "lens", None) is not None else []) if kind == "d" else \
            [f'key_blocks["{kb.name}"].value' for kb in idb.key_blocks]
        for p in paths:
            try:
                v = idb.path_resolve(p)
            except ValueError:
                continue
            vals = list(v) if hasattr(v, "__len__") else [v]
            for i, x in enumerate(vals):
                rest[repr((kind, idb.name, p, i if hasattr(v, "__len__") else 0))] = float(x)
    return {"curves": [repr(k) for k in seen], "rest": rest, "before": before, "after": after}


def hold(pinned, lo, hi, scene=None):
    """After a turn on frames lo..hi: a curve the turn added (none was there) holds the value it had before outside
    lo..hi, so keying a still thing inside doesn't move it in other shots. Returns how many curves it held."""
    sc = scene or bpy.context.scene
    had, rest, n = set(pinned["curves"]), pinned["rest"], 0
    before, after = pinned.get("before", True), pinned.get("after", True)
    if not (before or after):
        return 0
    for key, idb, fc in list(_curves(sc)):
        if repr(key) in had or repr(key) not in rest or not len(fc.keyframe_points):
            continue
        v = rest[repr(key)]
        xs = [k.co.x for k in fc.keyframe_points]
        for edge, needed in ((lo - 1, before and (min(xs) < lo or min(xs) > lo - 1)), (hi + 1, after and max(xs) < hi + 1)):
            if needed and edge >= sc.frame_start - 1 and not any(abs(x - edge) < 0.01 for x in xs):
                k = fc.keyframe_points.insert(edge, v, options={"FAST"})
                if fc.data_path.startswith("hide_"):
                    k.interpolation = "CONSTANT"
        for k in fc.keyframe_points:   # keys left outside by the turn (it mustn't, but hold the world anyway)
            if (before and k.co.x < lo - 1) or (after and k.co.x > hi + 1):
                k.co.y = v
                k.handle_left.y = k.handle_right.y = v
        _freeze(fc, lo, hi, before, after)
        n += 1
    return n


# ---------- measurements for the AI's own checks (text, not pictures) ----------

def _angle(q1, q2):
    d = abs(q1.dot(q2))
    return math.degrees(2 * math.acos(min(1.0, d)))


def camera_track(a, b, scene=None):
    """[(frame, location, rotation quaternion, lens)] of the scene camera."""
    sc = scene or bpy.context.scene
    cam = sc.camera
    now = sc.frame_current
    out = []
    try:
        for f in range(a, b + 1):
            sc.frame_set(f)
            m = cam.matrix_world
            out.append((f, m.translation.copy(), m.to_quaternion(), cam.data.lens))
    finally:
        sc.frame_set(now)
    return out


def lens_flips(a, b, scene=None):
    """How many times the lens changes direction inside frames a..b (a jitter, if it's many)."""
    lens = [x[3] for x in camera_track(a, b, scene)]
    return sum(1 for i in range(1, len(lens) - 1) if (lens[i] - lens[i - 1]) * (lens[i + 1] - lens[i]) < -1e-6)


def camera_report(a, b, scene=None):
    """The camera in frames a..b, measured (no judgement: the style says what's right): how fast it turns (the
    fastest stretches and the usual speed), how fast it moves, and its lens."""
    sc = scene or bpy.context.scene
    if not sc.camera:
        return ["there is no scene camera"]
    fps = sc.render.fps / (sc.render.fps_base or 1)
    t = camera_track(a, b, sc)
    if len(t) < 2:
        return []
    turn = [(t[i + 1][0], _angle(t[i][2], t[i + 1][2]) * fps) for i in range(len(t) - 1)]
    move = sorted((t[i + 1][1] - t[i][1]).length * fps for i in range(len(t) - 1))
    usual = sorted(v for _, v in turn)[len(turn) // 2]
    out = [f"camera turning: usually {usual:.0f}°/s"]
    fast = [(f, v) for f, v in turn if v > max(3 * usual, 30.0)]
    runs = []
    for f, v in fast:
        if runs and f == runs[-1][1] + 1:
            runs[-1] = (runs[-1][0], f, max(runs[-1][2], v))
        else:
            runs.append((f, f, v))
    for s0, e, peak in runs[:6]:
        out.append(f"  fast turn at frames {s0}–{e} ({(e - s0 + 1) / fps:.2f} s, peak {peak:.0f}°/s)")
    out.append(f"camera moving: usually {move[len(move) // 2]:.2f} m/s, fastest {move[-1]:.2f} m/s")
    lens = [x[3] for x in t]
    flips = lens_flips(a, b, sc)
    out.append(f"lens: {lens[0]:.0f} mm at {a} → {lens[-1]:.0f} mm at {b}, {min(lens):.0f}–{max(lens):.0f} mm"
               + (f", changes direction {flips} times" if flips else ""))
    return out


def find(name, scene=None):
    """An object by its name, or a character linked in as "<name>.001" (its top object first)."""
    sc = scene or bpy.context.scene
    o = sc.objects.get(name)
    if o:
        return o
    hits = [x for x in sc.objects if x.name.startswith(name + ".")]
    return next((x for x in hits if x.get("loranze_role") == "character"), hits[0] if hits else None)


def in_frame(names, a, b, step=4, scene=None):
    """For each named object: the share of its sampled frames where its whole box is inside the camera's frame
    (and the frames where part of it is cut by the edge)."""
    from bpy_extras.object_utils import world_to_camera_view
    from mathutils import Vector
    sc = scene or bpy.context.scene
    cam = sc.camera
    now = sc.frame_current
    out = {}
    try:
        frames = list(range(a, b + 1, step))
        for n in names:
            o = find(n, sc)
            if not o:
                continue
            inside, cut = 0, []
            body = [x for x in [o, *o.children_recursive] if x.type == "MESH"] or [o]   # a character: its meshes, not its top empty
            for f in frames:
                sc.frame_set(f)
                shown = [x for x in body if not x.hide_render] or body
                pts = [world_to_camera_view(sc, cam, x.matrix_world @ Vector(c)) for x in shown for c in x.bound_box]
                ok = [0 <= p.x <= 1 and 0 <= p.y <= 1 and p.z > 0 for p in pts]
                if all(ok):
                    inside += 1
                elif any(ok):
                    cut.append(f)
            out[n] = {"whole": round(inside / max(1, len(frames)), 2), "cut": cut[:8]}
    finally:
        sc.frame_set(now)
    return out


def check(a, b, cast=(), before=None):
    """One shot's measurements as text: the camera's turning, moving and lens, who is in frame, and (before) the
    camera's speed either side of the join with the shot before. Numbers only: the style says what's right."""
    sc = bpy.context.scene
    lines = camera_report(a, b)
    for n, v in in_frame([n for n in cast if find(n)], a, b).items():
        lines.append(f"{n}: wholly in frame {int(v['whole'] * 100)}% of the time" + (f"; cut by the frame edge at {v['cut']}" if v["cut"] else ""))
    if before and a - 2 >= sc.frame_start:
        t = camera_track(a - 2, a + 2)
        fps = sc.render.fps / (sc.render.fps_base or 1)
        v_in = (t[2][1] - t[0][1]).length * fps / 2
        v_out = (t[4][1] - t[2][1]).length * fps / 2
        lines.append(f"the join at frame {a}: camera speed {v_in:.2f} m/s before, {v_out:.2f} m/s after")
    return "\n".join(lines)


# ---------- what's been done, for the AI ----------

def _shots(sc):
    """[(name, first, last)] from the timeline's markers (one at each shot's start)."""
    ms = sorted(sc.timeline_markers, key=lambda m: m.frame)
    return [(m.name, m.frame, (ms[i + 1].frame - 1) if i + 1 < len(ms) else sc.frame_end) for i, m in enumerate(ms)]


def _keyed(idb):
    """{what: [frames]} of an ID's own keys (bones grouped: "bones: 12")."""
    ad = getattr(idb, "animation_data", None)
    act = ad and ad.action
    out = {}
    if not act:
        return out
    for fc in getattr(act, "fcurves", []):
        p = fc.data_path
        what = "bones" if p.startswith("pose.bones") else "face/shape keys" if p.startswith("key_blocks") else p.split(".")[0].split("[")[0]
        out.setdefault(what, set()).update(round(k.co.x) for k in fc.keyframe_points)
    return out


def _span(frames):
    return f"{min(frames)}–{max(frames)}" if frames else "-"


def summary(scene=None):
    """What has been done so far in this scene, per shot, as text."""
    sc = scene or bpy.context.scene
    now = sc.frame_current
    shots = _shots(sc) or [("whole scene", sc.frame_start, sc.frame_end)]
    rows = []
    for o in sc.objects:
        keys = {}
        for idb in (o, o.data, getattr(o.data, "shape_keys", None)):
            if idb is not None:
                for k, v in _keyed(idb).items():
                    keys.setdefault(k, set()).update(v)
        if keys:
            rows.append((o, keys))
    lines = [f"Scene \"{sc.name}\": frames {sc.frame_start}–{sc.frame_end} at {sc.render.fps} fps; camera \"{sc.camera.name if sc.camera else '-'}\"."]
    for name, a, b in shots:
        lines.append(f"\n{name} (frames {a}–{b}):")
        moving = []
        for o, keys in rows:
            here = {k: sorted(f for f in v if a <= f <= b) for k, v in keys.items()}
            here = {k: v for k, v in here.items() if v}
            if here:
                moving.append(f"  - \"{o.name}\": " + "; ".join(f"{k} {len(v)} keys {_span(v)}" for k, v in sorted(here.items())))
        lines += moving or ["  - nothing animated yet"]
        coll = bpy.data.collections.get(f"{name} things")
        if coll:
            for o in coll.all_objects:
                shown = [f for f in range(a, b + 1) if (sc.frame_set(f) or True) and not o.hide_render] if o.animation_data else []
                lines.append(f"  - made for it: \"{o.name}\"" + (f", shows {_span(shown)}" if shown else ""))
    others = [c.name for c in bpy.data.collections if c.name.endswith(" things") and not any(c.name == f"{n} things" for n, _, _ in shots)]
    if others:
        lines.append("\nOther made things: " + ", ".join(f"\"{c}\"" for c in others))
    still = [o.name for o in sc.objects if o.get("loranze_role") == "character" and not any(o is r[0] for r in rows)]
    if still:
        lines.append("\nCharacters with no animation at all: " + ", ".join(still))
    sc.frame_set(now)
    return "\n".join(lines)

