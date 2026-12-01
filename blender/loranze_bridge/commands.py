# SPDX-License-Identifier: GPL-3.0-or-later
"""What Loranze can ask Blender to do (docs/BRIDGE_PROTOCOL.md). Every function takes keyword arguments and returns
something JSON can carry. Objects are addressed by their Loranze ID (the custom property `loranze_id`), never by
name: names change, IDs don't.
"""
import builtins
import json
import os
import re
import secrets

import bpy

VERSION = 1
ROLES = ("character", "part", "prop", "set", "camera", "light")


# ---------- ids ----------

def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return (s or "object")[:32]


def _guess_role(ob) -> str:
    if ob.type == "CAMERA":
        return "camera"
    if ob.type == "LIGHT":
        return "light"
    if ob.parent is not None and ob.parent.get("loranze_role") in ("character", "part"):
        return "part"
    return "prop"


def _by_id(oid: str):
    for attempt in (0, 1):
        for ob in bpy.data.objects:
            if ob.get("loranze_id") == oid:
                return ob
        if attempt == 0:
            tag()   # a shot opened without IDs yet: give them, then look again
    raise KeyError(f"no object with loranze_id {oid!r}")


def tag(objects=None, role=None, id=None):
    """Give objects a Loranze ID and role. No arguments: every object that has none yet (role guessed). With
    `objects` (names) and `role`/`id`: tag those (an `id` only when one object is named)."""
    taken = {ob.get("loranze_id") for ob in bpy.data.objects if ob.get("loranze_id")}
    targets = [bpy.data.objects[n] for n in objects] if objects else [ob for ob in bpy.data.objects if not ob.get("loranze_id")]
    if id and len(targets) != 1:
        raise ValueError("an id can only be given to one object")
    tagged = []
    for ob in targets:
        if ob.type in ("EMPTY",) and not ob.children and not objects:
            continue   # helper empties stay untagged unless asked
        if role:
            if role not in ROLES:
                raise ValueError(f"role must be one of {ROLES}")
            ob["loranze_role"] = role
        elif not ob.get("loranze_role"):
            ob["loranze_role"] = _guess_role(ob)
        if id:
            if id in taken and ob.get("loranze_id") != id:
                raise ValueError(f"id {id!r} is taken")
            ob["loranze_id"] = id
        elif not ob.get("loranze_id"):
            base = _slug(ob.name)
            oid = base
            while oid in taken:
                oid = f"{base}-{secrets.token_hex(2)}"
            ob["loranze_id"] = oid
            taken.add(oid)
        tagged.append(ob["loranze_id"])
    return tagged


# ---------- reading the scene ----------

def _base_color(mat):
    if not mat or not mat.use_nodes:
        return list(mat.diffuse_color) if mat else None
    for n in mat.node_tree.nodes:
        if n.type == "BSDF_PRINCIPLED":
            inp = n.inputs.get("Base Color")
            if inp is not None and not inp.is_linked:
                return [round(v, 4) for v in inp.default_value]
            tint = mat.node_tree.nodes.get("Loranze Tint")
            return [round(v, 4) for v in tint.inputs[7].default_value] if tint else None   # a texture (tinted or not)
    return None


GROUPS = {"location": "position", "rotation_euler": "rotation", "rotation_quaternion": "rotation", "scale": "size"}


def _fcurves(ob):
    ad = ob.animation_data
    if not ad or not ad.action:
        return []
    act = ad.action
    if hasattr(act, "fcurves") and len(act.fcurves):
        return list(act.fcurves)
    # Blender 4.4+ layered actions keep curves in channelbags
    out = []
    for layer in getattr(act, "layers", []):
        for strip in layer.strips:
            for bag in getattr(strip, "channelbags", []):
                out.extend(bag.fcurves)
    return out


def _keyframes(ob):
    """The object's keys: every frame with a key, and per property group (position, rotation, size, other)."""
    fcs = _fcurves(ob)
    if not fcs:
        return None
    groups = {}
    for fc in fcs:
        g = GROUPS.get(fc.data_path, "other")
        groups.setdefault(g, builtins.set()).update(round(k.co[0], 2) for k in fc.keyframe_points)   # `set` is a command here
    frames = sorted(builtins.set().union(*groups.values()))
    if not frames:
        return None
    return {"from": frames[0], "to": frames[-1], "count": len(frames), "frames": frames,
            "groups": {g: sorted(v) for g, v in groups.items()}, "paths": sorted({fc.data_path for fc in fcs})}


def _entry(ob):
    r = lambda v: [round(x, 4) for x in v]
    e = {
        "id": ob["loranze_id"], "role": ob.get("loranze_role", "prop"), "name": ob.name, "type": ob.type,
        "parent": ob.parent.get("loranze_id") if ob.parent else None,
        "location": r(ob.location), "rotation": r(ob.rotation_euler), "scale": r(ob.scale),
        "hidden": ob.hide_render,
        "animation": _keyframes(ob),
    }
    if ob.type == "MESH":
        e["materials"] = [{"name": s.material.name, "color": _base_color(s.material)} for s in ob.material_slots if s.material]
    if ob.type == "CAMERA":
        e["camera"] = {"lens": round(ob.data.lens, 3), "active": bpy.context.scene.camera == ob}
    if ob.type == "LIGHT":
        e["light"] = {"kind": ob.data.type, "energy": round(ob.data.energy, 4), "color": r(ob.data.color)}
    return e


def manifest():
    """Everything Loranze needs to know about the open shot, without opening Blender's window."""
    tag()
    sc = bpy.context.scene
    return {
        "bridge": VERSION,
        "file": bpy.data.filepath,
        "scene": {"name": sc.name, "frame_start": sc.frame_start, "frame_end": sc.frame_end, "fps": sc.render.fps, "frame": sc.frame_current,
                  "resolution": [sc.render.resolution_x, sc.render.resolution_y], "engine": sc.render.engine,
                  "camera": sc.camera.get("loranze_id") if sc.camera else None},
        "objects": [_entry(ob) for ob in bpy.data.objects if ob.get("loranze_id")],
    }


# ---------- changing it ----------

def _set_base_color(ob, rgba):
    if not ob.material_slots or not ob.material_slots[0].material:
        mat = bpy.data.materials.new(f"{ob.name} colour")
        mat.use_nodes = True
        ob.data.materials.append(mat)
    slot = ob.material_slots[0]
    if slot.material.users > 1:
        slot.material = slot.material.copy()   # change this object only, not everything sharing the material
    mat = slot.material
    if not mat.use_nodes:
        mat.diffuse_color = rgba
        return
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    for n in nodes:
        if n.type == "BSDF_PRINCIPLED":
            inp = n.inputs["Base Color"]
            if not inp.is_linked:
                inp.default_value = rgba
                return
            # a texture drives the colour: tint it (multiply), so the grain or pattern stays and takes the new colour
            tint = nodes.get("Loranze Tint")
            if tint is None:
                src = inp.links[0].from_socket
                tint = nodes.new("ShaderNodeMix")
                tint.name = tint.label = "Loranze Tint"
                tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
                tint.inputs["Factor"].default_value = 1.0
                tint.location = (n.location.x - 220, n.location.y)
                links.new(src, tint.inputs[6])            # A: the texture
                links.new(tint.outputs[2], inp)           # Result → Base Color
            tint.inputs[7].default_value = rgba           # B: the colour asked for
            return
    raise ValueError("no Principled BSDF to colour")


def set(id, **props):
    """Change one object: location, rotation, scale ([x,y,z]); matrix_world (16 numbers, column-major); color
    ([r,g,b(,a)] 0-1); hidden; name; lens (camera);
    energy, light_color (light); active (camera: make it the scene's camera)."""
    ob = _by_id(id)
    for k, v in props.items():
        if k in ("location", "rotation", "scale"):
            setattr(ob, "rotation_euler" if k == "rotation" else k, v)
        elif k == "apply_world":    # 16 numbers, column-major: a move/turn/resize applied on top (the live view's handles)
            from mathutils import Matrix
            m = [float(x) for x in v]
            ob.matrix_world = Matrix([m[0:4], m[4:8], m[8:12], m[12:16]]).transposed() @ ob.matrix_world
        elif k == "matrix_world":   # 16 numbers, column-major; parents are respected
            from mathutils import Matrix
            m = [float(x) for x in v]
            ob.matrix_world = Matrix([m[0:4], m[4:8], m[8:12], m[12:16]]).transposed()
        elif k == "color":
            _set_base_color(ob, list(v) + [1.0] * (4 - len(v)))
        elif k == "hidden":
            ob.hide_render = bool(v)
            ob.hide_viewport = bool(v)
        elif k == "name":
            ob.name = str(v)
        elif k == "lens" and ob.type == "CAMERA":
            ob.data.lens = float(v)
        elif k == "active" and ob.type == "CAMERA" and v:
            bpy.context.scene.camera = ob
        elif k == "energy" and ob.type == "LIGHT":
            ob.data.energy = float(v)
        elif k == "light_color" and ob.type == "LIGHT":
            ob.data.color = v
        else:
            raise ValueError(f"can't set {k!r} on a {ob.type.lower()}")
    return _entry(ob)


# ---------- files ----------

def open(path):
    bpy.ops.wm.open_mainfile(filepath=path)
    from . import sync
    sync.reset()   # a different file: the live view starts again from live_scene
    return {"file": bpy.data.filepath, "tagged": tag()}


def save(path=None):
    if path:
        bpy.ops.wm.save_as_mainfile(filepath=path)
    else:
        bpy.ops.wm.save_mainfile()
    return bpy.data.filepath


def _history_dir():
    if not bpy.data.filepath:
        raise ValueError("save the shot first")
    d = os.path.join(os.path.dirname(bpy.data.filepath), ".history")
    os.makedirs(d, exist_ok=True)
    return d


def snapshot():
    """Save a copy of the shot as it is now; returns its number (for restore)."""
    d = _history_dir()
    n = 1 + max([int(f[:-6]) for f in os.listdir(d) if f.endswith(".blend") and f[:-6].isdigit()] or [0])
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(d, f"{n}.blend"), copy=True)
    return n


def restore(n):
    """Put the shot back as it was at snapshot n (the shot's own file is overwritten)."""
    path = bpy.data.filepath
    src = os.path.join(_history_dir(), f"{int(n)}.blend")
    if not os.path.exists(src):
        raise ValueError(f"no snapshot {n}")
    bpy.ops.wm.open_mainfile(filepath=src)
    bpy.ops.wm.save_as_mainfile(filepath=path)
    return manifest()


# ---------- pictures ----------

def _render_to(path, frame, size, rgba=False):
    sc = bpy.context.scene
    r = sc.render
    keep = (r.filepath, r.resolution_percentage, r.image_settings.file_format, sc.frame_current, r.use_file_extension,
            r.image_settings.color_mode)
    try:
        sc.frame_set(int(frame) if frame is not None else sc.frame_current)
        if size:
            r.resolution_percentage = max(1, min(100, round(100 * size / max(r.resolution_x, r.resolution_y))))
        r.image_settings.file_format = "PNG"
        r.image_settings.color_mode = "RGBA" if rgba else "RGB"
        r.use_file_extension = False
        r.filepath = path
        bpy.ops.render.render(write_still=True)
    finally:
        r.filepath, r.resolution_percentage, r.image_settings.file_format, _, r.use_file_extension, r.image_settings.color_mode = keep
        sc.frame_set(keep[3])
    return path


def _pick_colors(obs):
    """A distinct, exactly reproducible colour per object (no anti-aliasing, no colour management)."""
    out = {}
    for i, ob in enumerate(obs, start=1):
        rr, gg, bb = (i * 47) % 251 + 2, (i * 89) % 241 + 7, (i * 131) % 239 + 11
        out[ob] = (rr, gg, bb)
    return out


def render_preview(out_dir, frame=None, size=640, samples=None):
    """frame.png (the real look) and ids.png + ids.json (a flat colour per Loranze object: what the user clicked).
    `samples`: fewer EEVEE samples for a quick, slightly noisy look (the full look uses the shot's own setting)."""
    os.makedirs(out_dir, exist_ok=True)
    tag()   # anything new since the last look gets an ID, so it can be clicked
    sc = bpy.context.scene
    eevee = getattr(sc, "eevee", None)
    keep_samples = eevee.taa_render_samples if eevee else None
    try:
        if samples and eevee:
            eevee.taa_render_samples = int(samples)
        frame_png = _render_to(os.path.join(out_dir, "frame.png"), frame, size)
    finally:
        if eevee and keep_samples is not None:
            eevee.taa_render_samples = keep_samples

    obs = [ob for ob in bpy.data.objects if ob.get("loranze_id") and ob.type in ("MESH", "CURVE", "SURFACE", "META", "FONT", "GPENCIL", "GREASEPENCIL")]
    colors = _pick_colors(obs)
    vs, disp, r = sc.view_settings, sc.display, sc.render
    shading = disp.shading
    keep = dict(engine=r.engine, view=vs.view_transform, look=vs.look, aa=disp.render_aa, light=shading.light,
                ctype=shading.color_type, film=r.film_transparent, cols={ob: tuple(ob.color) for ob in obs},
                hidden={ob: ob.hide_render for ob in bpy.data.objects if ob.type == "LIGHT"},
                cavity=shading.show_cavity, outline=shading.show_object_outline, shadows=shading.show_shadows,
                xray=shading.show_xray, dither=r.dither_intensity)
    try:
        r.engine = "BLENDER_WORKBENCH"
        vs.view_transform, vs.look = "Raw", "None"   # the 8-bit pixel = the colour we set, exactly
        r.dither_intensity = 0
        disp.render_aa = "OFF"
        shading.light, shading.color_type = "FLAT", "OBJECT"
        shading.show_cavity = shading.show_object_outline = shading.show_shadows = shading.show_xray = False
        r.film_transparent = True   # background = nothing picked
        for ob, (rr, gg, bb) in colors.items():
            ob.color = (rr / 255, gg / 255, bb / 255, 1.0)   # Raw output: written back as exactly these bytes
        ids_png = _render_to(os.path.join(out_dir, "ids.png"), frame, size, rgba=True)
    finally:
        r.engine = keep["engine"]
        vs.view_transform, vs.look = keep["view"], keep["look"]
        disp.render_aa, shading.light, shading.color_type = keep["aa"], keep["light"], keep["ctype"]
        shading.show_cavity, shading.show_object_outline = keep["cavity"], keep["outline"]
        shading.show_shadows, shading.show_xray = keep["shadows"], keep["xray"]
        r.film_transparent = keep["film"]
        r.dither_intensity = keep["dither"]
        for ob, c in keep["cols"].items():
            ob.color = c
    table = {"%02x%02x%02x" % c: ob["loranze_id"] for ob, c in colors.items()}
    with builtins.open(os.path.join(out_dir, "ids.json"), "w") as f:   # `open` here is the bridge command
        json.dump(table, f)
    return {"frame": frame_png, "ids": ids_png, "table": os.path.join(out_dir, "ids.json"), "objects": len(table)}


def render(out, frame_start=None, frame_end=None):
    """The shot as a video (the scene's own render settings; MP4 / H.264)."""
    sc = bpy.context.scene
    r = sc.render
    keep = (r.filepath, sc.frame_start, sc.frame_end, r.image_settings.file_format,
            r.resolution_x, r.resolution_y, r.resolution_percentage)
    try:
        # H.264 needs even sizes: render at the scaled size, rounded down to even numbers
        w = int(r.resolution_x * r.resolution_percentage / 100) // 2 * 2
        h = int(r.resolution_y * r.resolution_percentage / 100) // 2 * 2
        r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
        if frame_start is not None:
            sc.frame_start = int(frame_start)
        if frame_end is not None:
            sc.frame_end = int(frame_end)
        r.image_settings.file_format = "FFMPEG"
        r.ffmpeg.format, r.ffmpeg.codec = "MPEG4", "H264"
        r.filepath = out
        bpy.ops.render.render(animation=True)
    finally:
        r.filepath, sc.frame_start, sc.frame_end, r.image_settings.file_format = keep[:4]
        r.resolution_x, r.resolution_y, r.resolution_percentage = keep[4:]
    return out


# ---------- explore (a live 3D copy for the app) ----------

def export_gltf(out, frame=None, max_texture=1024):
    """The shot as one .glb for Loranze's live 3D view: meshes with modifiers applied, materials, cameras and lights,
    as they are at `frame`, every node carrying its loranze_id (glTF extras). Textures larger than `max_texture` are
    shrunk for the export only, then reloaded, so the shot itself never changes."""
    tag()
    sc = bpy.context.scene
    keep_frame = sc.frame_current
    shrunk = []
    try:
        if frame is not None:
            sc.frame_set(int(frame))
        for img in bpy.data.images:
            if img.source == "FILE" and img.has_data is not None and max(img.size[:]) > max_texture:
                w, h = img.size[:]
                k = max_texture / max(w, h)
                img.scale(max(1, int(w * k)), max(1, int(h * k)))
                shrunk.append(img)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=out, export_format="GLB", export_extras=True, export_apply=True, export_cameras=True,
            export_lights=True, export_animations=False, export_image_format="JPEG", export_jpeg_quality=80,
            use_visible=True, export_yup=True)
    finally:
        for img in shrunk:
            img.reload()   # back to the real texture: nothing in the shot changed
        sc.frame_set(keep_frame)
    return {"file": out, "bytes": os.path.getsize(out), "shrunk": len(shrunk)}


def _aim(ob, position, target):
    """Place an object (a camera) at `position` looking at `target` (Blender coordinates, Z up)."""
    from mathutils import Vector
    ob.location = Vector(position)
    ob.rotation_mode = "XYZ"
    ob.rotation_euler = (Vector(target) - Vector(position)).to_track_quat("-Z", "Y").to_euler()


def render_view(out_dir, position, target, fov, frame=None, size=960):
    """A real render (and its pick map) from any viewpoint, through a temporary camera. `fov` is the vertical field of
    view in degrees. Nothing is saved: the shot's own camera is untouched."""
    import math
    sc = bpy.context.scene
    cam_data = bpy.data.cameras.new("Loranze view")
    cam = bpy.data.objects.new("Loranze view", cam_data)
    sc.collection.objects.link(cam)
    keep = sc.camera
    try:
        cam_data.sensor_fit = "VERTICAL"
        cam_data.angle = math.radians(float(fov))
        cam_data.clip_end = 10000
        _aim(cam, position, target)
        sc.camera = cam
        return render_preview(out_dir, frame=frame, size=size)
    finally:
        sc.camera = keep
        bpy.data.objects.remove(cam, do_unlink=True)
        bpy.data.cameras.remove(cam_data)


def camera_here(id, position, target, fov):
    """Move a camera (by Loranze ID) to this viewpoint. A camera animated by keyframes keeps its keyframes: the note
    says so, since they would win at render time."""
    import math
    ob = _by_id(id)
    if ob.type != "CAMERA":
        raise ValueError(f"{id!r} is not a camera")
    ob.data.sensor_fit = "VERTICAL"
    ob.data.angle = math.radians(float(fov))
    _aim(ob, position, target)
    note = "This camera is animated: its keyframes still move it during the shot." if _keyframes(ob) else None
    return {"entry": _entry(ob), "note": note}


# ---------- the basic Blender edits (duplicate, delete, add, show all, frame) ----------

def _family(ob):
    out, todo = [], [ob]
    while todo:
        o = todo.pop()
        out.append(o)
        todo.extend(o.children)
    return out


def duplicate(id, offset=(0.3, 0.0, 0.0)):
    """Copy an object and everything under it (Blender: Shift+D). The copies get new IDs. Returns the new top ID."""
    from mathutils import Vector
    src = _by_id(id)
    copies = {}
    for o in _family(src):
        c = o.copy()
        if o.data is not None and o.type in ("MESH", "CURVE", "FONT", "SURFACE", "META", "GPENCIL", "GREASEPENCIL"):
            c.data = o.data.copy()   # its own shape, so editing the copy leaves the original alone
        for k in ("loranze_id",):
            if k in c:
                del c[k]
        for col in o.users_collection:
            col.objects.link(c)
        copies[o] = c
    for o, c in copies.items():
        if o.parent in copies:
            c.parent = copies[o.parent]
            c.matrix_parent_inverse = o.matrix_parent_inverse.copy()
    top = copies[src]
    top.matrix_world.translation += Vector(offset)
    tag([c.name for c in copies.values()])
    return top["loranze_id"]


def delete(id):
    """Delete an object and everything under it (Blender: X / Delete)."""
    ob = _by_id(id)
    fam = _family(ob)
    for o in fam:
        bpy.data.objects.remove(o, do_unlink=True)
    return len(fam)


SHAPES = {"cube": "primitive_cube_add", "sphere": "primitive_uv_sphere_add", "plane": "primitive_plane_add",
          "cylinder": "primitive_cylinder_add", "cone": "primitive_cone_add", "monkey": "primitive_monkey_add",
          "torus": "primitive_torus_add"}


def add(kind, location=(0, 0, 0.5), size=0.25):
    """Add a shape (cube, sphere, plane, cylinder, cone, monkey, torus) or a light (point, sun, spot)
    (Blender: Shift+A). Shapes come in at a hand-prop size (`size` scales Blender's 2 m default: 0.25 = 50 cm).
    Returns the new object's ID."""
    if kind in SHAPES:
        getattr(bpy.ops.mesh, SHAPES[kind])(location=tuple(location))
        ob = bpy.context.object
        if size:
            ob.scale = (size, size, size)
        mat = bpy.data.materials.new(f"{kind.title()} colour")
        mat.use_nodes = True
        mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.8, 0.8, 0.8, 1)
        ob.data.materials.append(mat)
    elif kind in ("point", "sun", "spot"):
        bpy.ops.object.light_add(type=kind.upper(), location=tuple(location))
        ob = bpy.context.object
        ob.data.energy = 500 if kind != "sun" else 3
    else:
        raise ValueError(f"can't add {kind!r}: one of {sorted(SHAPES) + ['point', 'sun', 'spot']}")
    ob.name = kind.title()
    return tag([ob.name])[0]


def show_all():
    """Show every hidden object again (Blender: Alt+H)."""
    shown = []
    for ob in bpy.data.objects:
        if ob.get("loranze_id") and (ob.hide_render or ob.hide_viewport):
            ob.hide_render = ob.hide_viewport = False
            shown.append(ob["loranze_id"])
    return shown


# ---------- the timeline ----------

PROPS = {"position": ["location"], "rotation": ["rotation_euler"], "size": ["scale"]}


def key_insert(id, frame=None, what=("position", "rotation", "size")):
    """Add keys for an object at a frame (Blender: I): its position, rotation and size as they are now."""
    ob = _by_id(id)
    f = int(frame) if frame is not None else bpy.context.scene.frame_current
    for w in what:
        for path in PROPS.get(w, []):
            if path == "rotation_euler" and ob.rotation_mode == "QUATERNION":
                path = "rotation_quaternion"
            ob.keyframe_insert(data_path=path, frame=f)
    return _entry(ob)


def key_delete(id, frame, what=None):
    """Remove an object's keys at a frame (all of them, or only position / rotation / size)."""
    ob = _by_id(id)
    removed = 0
    for fc in _fcurves(ob):
        if what and GROUPS.get(fc.data_path, "other") not in what:
            continue
        for k in [k for k in fc.keyframe_points if abs(k.co[0] - float(frame)) < 0.01]:
            fc.keyframe_points.remove(k)
            removed += 1
    return {"removed": removed, "entry": _entry(ob)}


def key_move(id, frame, to, what=None):
    """Retime an object's keys from one frame to another (dragging a diamond)."""
    ob = _by_id(id)
    d = float(to) - float(frame)
    for fc in _fcurves(ob):
        if what and GROUPS.get(fc.data_path, "other") not in what:
            continue
        for k in fc.keyframe_points:
            if abs(k.co[0] - float(frame)) < 0.01:
                k.co[0] += d
                k.handle_left[0] += d
                k.handle_right[0] += d
        fc.update()
    return _entry(ob)


def set_range(start=None, end=None, fps=None):
    """The shot's length: its first and last frame (and frames per second)."""
    sc = bpy.context.scene
    if start is not None:
        sc.frame_start = int(start)
    if end is not None:
        sc.frame_end = max(sc.frame_start, int(end))
    if fps is not None:
        sc.render.fps = int(fps)
    return {"frame_start": sc.frame_start, "frame_end": sc.frame_end, "fps": sc.render.fps}


def frame(n):
    """Go to a frame (the animation's state at that moment)."""
    bpy.context.scene.frame_set(int(n))
    return bpy.context.scene.frame_current


def run_python(code):
    """Run Python inside Blender (the AI's whole-shot work). Loranze checks the manifest afterwards."""
    scope = {"bpy": bpy}
    exec(compile(code, "<loranze>", "exec"), scope)
    return {"result": repr(scope.get("result")) if "result" in scope else None}


def ping():
    return {"bridge": VERSION, "blender": bpy.app.version_string, "background": bpy.app.background}


METHODS = {
    "ping": ping, "open": open, "save": save, "tag": tag, "manifest": manifest, "set": set,
    "snapshot": snapshot, "restore": restore, "render_preview": render_preview, "render": render,
    "run_python": run_python, "export_gltf": export_gltf, "render_view": render_view, "camera_here": camera_here,
    "duplicate": duplicate, "delete": delete, "add": add, "show_all": show_all, "frame": frame,
    "key_insert": key_insert, "key_delete": key_delete, "key_move": key_move, "set_range": set_range,
}

from .sync import live_changes, live_scene  # noqa: E402  (sync imports tag from here)
METHODS.update({"live_scene": live_scene, "live_changes": live_changes})
