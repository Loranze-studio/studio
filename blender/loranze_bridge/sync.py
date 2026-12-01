# SPDX-License-Identifier: GPL-3.0-or-later
"""Live sync: the scene as data for Loranze's live 3D view, then only what changed.

`live_scene(out_dir)` sends everything once: objects (world matrix, shape, materials), materials, textures, the sky,
lights and the shot camera. It also remembers what it sent. `live_changes(out_dir)` then sends only the difference:
objects moved, shown or hidden, re-shaped, added or removed; materials changed; a new sky. Shapes and textures are
written as files under out_dir (shapes as raw little-endian float32 arrays, no format to convert) and named by
content, so the app loads each one once.

Coordinates stay Blender's (Z up, metres); the app turns the whole scene to Y up once.
"""
import hashlib
import json
import math
import os

import bpy

try:
    import numpy as np
except ImportError:   # Blender always ships numpy; this only guards odd builds
    np = None

_sent = {"objects": {}, "geometry": {}, "materials": {}, "world": None, "camera": None}
_dirty_geometry = set()   # object names whose shape changed since the last look (from Blender's change feed)


def _on_depsgraph(scene, depsgraph):
    for u in depsgraph.updates:
        if u.is_updated_geometry and isinstance(u.id, bpy.types.Object):
            _dirty_geometry.add(u.id.original.name)


def reset():
    """Forget what was sent (another file was opened)."""
    _sent.update({"objects": {}, "geometry": {}, "materials": {}, "world": None, "camera": None})
    _dirty_geometry.clear()


def register_feed():
    if _on_depsgraph not in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.append(_on_depsgraph)


# ---------- textures ----------

def _texture(img, out_dir, max_size=1024, hdr=False):
    """Write an image (scaled down) once, named by its content; returns its file name relative to out_dir.
    `hdr`: keep the full range (a sky), written as Radiance .hdr."""
    if img is None or not img.has_data and img.source not in ("FILE", "GENERATED"):
        return None
    try:
        w, h = img.size[:]
    except Exception:
        return None
    if not w or not h:
        return None
    alpha = not hdr and img.alpha_mode != "NONE" and img.depth in (32, 64, 128) and img.channels == 4 and not img.is_float
    ext = "hdr" if hdr else "png" if alpha else "jpg"
    key = hashlib.sha1(f"{img.name}|{img.filepath}|{w}x{h}|{max_size}".encode()).hexdigest()[:16]
    rel = f"tex/{key}.{ext}"
    path = os.path.join(out_dir, rel)
    if os.path.exists(path):
        return rel
    os.makedirs(os.path.dirname(path), exist_ok=True)
    copy = None
    try:
        copy = img.copy()
        k = min(1.0, max_size / max(w, h))
        if k < 1.0:
            copy.scale(max(1, int(w * k)), max(1, int(h * k)))
        copy.filepath_raw = path
        copy.file_format = "HDR" if hdr else "PNG" if alpha else "JPEG"
        copy.save()
    except Exception:
        return None   # an image that isn't loaded yet (or can't be read): skipped now, sent on a later update
    finally:
        if copy is not None:
            bpy.data.images.remove(copy)
    return rel


def _upstream_image(socket, depth=0):
    """The first image texture feeding a socket (through mixes, tints, colour ramps…)."""
    if not socket.is_linked or depth > 6:
        return None
    node = socket.links[0].from_node
    if node.type == "TEX_IMAGE":
        return node.image
    for inp in node.inputs:
        img = _upstream_image(inp, depth + 1)
        if img:
            return img
    return None


# ---------- materials ----------

def _material(mat, out_dir):
    """A material as simple PBR values the live view understands."""
    r = lambda v: [round(x, 4) for x in v]
    m = {"name": mat.name, "kind": "standard", "color": r(mat.diffuse_color), "roughness": round(mat.roughness, 3),
         "metalness": round(mat.metallic, 3), "map": None, "opacity": 1.0, "emissive": None, "doubleSided": not mat.use_backface_culling}
    if not mat.use_nodes:
        return m
    nodes = mat.node_tree.nodes
    out = next((n for n in nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None)
    shader = out.inputs["Surface"].links[0].from_node if out and out.inputs["Surface"].is_linked else None
    # look through a Mix Shader for the main shader
    if shader is not None and shader.type == "MIX_SHADER":
        shader = next((l.from_node for s in shader.inputs[1:] for l in s.links if l.from_node.type in ("BSDF_PRINCIPLED", "EMISSION")), shader)
    if shader is not None and shader.type == "BSDF_PRINCIPLED":
        base = shader.inputs["Base Color"]
        tint = nodes.get("Loranze Tint")
        if base.is_linked:
            m["map"] = _texture(_upstream_image(base), out_dir)
            m["color"] = r(tint.inputs[7].default_value) if tint else [1, 1, 1, 1]
        else:
            m["color"] = r(base.default_value)
        rough, metal = shader.inputs["Roughness"], shader.inputs["Metallic"]
        m["roughness"] = round(rough.default_value, 3) if not rough.is_linked else 0.7
        m["metalness"] = round(metal.default_value, 3) if not metal.is_linked else 0.0
        a = shader.inputs["Alpha"]
        m["opacity"] = round(a.default_value, 3) if not a.is_linked else 1.0
        if a.is_linked:
            m["alphaMap"] = True   # alpha from the texture (leaves, cut-outs)
        em = shader.inputs.get("Emission Color") or shader.inputs.get("Emission")
        es = shader.inputs.get("Emission Strength")
        if em is not None and es is not None and es.default_value > 0 and not em.is_linked and any(em.default_value[:3]):
            m["emissive"] = r(em.default_value)[:3] + [round(es.default_value, 3)]
    elif shader is not None and shader.type in ("EMISSION", "BSDF_DIFFUSE"):
        col = shader.inputs["Color"]
        m["kind"] = "unlit" if shader.type == "EMISSION" else "standard"
        if col.is_linked:
            m["map"] = _texture(_upstream_image(col), out_dir)
            m["color"] = [1, 1, 1, 1]
        else:
            m["color"] = r(col.default_value)
    return m


# ---------- shapes ----------

def _geometry(ob, depsgraph, out_dir):
    """The object's evaluated shape (modifiers applied) as triangle corners: positions, normals, uvs, grouped by
    material slot. Written to geo/<hash>.bin; returns its description."""
    ev = ob.evaluated_get(depsgraph)
    try:
        me = ev.to_mesh()
    except RuntimeError:
        return None
    if me is None:
        return None
    try:
        me.calc_loop_triangles()
        nt = len(me.loop_triangles)
        if nt == 0 or np is None:
            return None
        tri_loops = np.empty(nt * 3, dtype=np.int32)
        me.loop_triangles.foreach_get("loops", tri_loops)
        tri_mat = np.empty(nt, dtype=np.int32)
        me.loop_triangles.foreach_get("material_index", tri_mat)
        loop_vert = np.empty(len(me.loops), dtype=np.int32)
        me.loops.foreach_get("vertex_index", loop_vert)
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get("co", co)
        co = co.reshape(-1, 3)
        if hasattr(me, "corner_normals"):
            ln = np.empty(len(me.loops) * 3, dtype=np.float32)
            me.corner_normals.foreach_get("vector", ln)
        else:
            me.calc_normals_split()
            ln = np.empty(len(me.loops) * 3, dtype=np.float32)
            me.loops.foreach_get("normal", ln)
        ln = ln.reshape(-1, 3)
        uv = None
        if me.uv_layers.active is not None:
            uv = np.empty(len(me.loops) * 2, dtype=np.float32)
            me.uv_layers.active.data.foreach_get("uv", uv)
            uv = uv.reshape(-1, 2)
        order = np.argsort(tri_mat, kind="stable")              # triangles grouped by material slot
        corners = tri_loops.reshape(-1, 3)[order].reshape(-1)
        pos = co[loop_vert[corners]].astype(np.float32)
        nor = ln[corners].astype(np.float32)
        parts = [pos.tobytes(), nor.tobytes()]
        if uv is not None:
            parts.append(uv[corners].astype(np.float32).tobytes())
        groups, mats = [], tri_mat[order]
        start = 0
        for slot in np.unique(mats):
            count = int((mats == slot).sum())
            groups.append({"start": start * 3, "count": count * 3, "slot": int(slot)})
            start += count
        blob = b"".join(parts)
        key = hashlib.sha1(blob).hexdigest()[:20]
        rel = f"geo/{key}.bin"
        path = os.path.join(out_dir, rel)
        if not os.path.exists(path):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as f:
                f.write(blob)
        return {"file": rel, "corners": int(nt * 3), "uv": uv is not None, "groups": groups}
    finally:
        ev.to_mesh_clear()


# ---------- 2D drawings (Grease Pencil) ----------

GP_TYPES = ("GREASEPENCIL", "GPENCIL")


def _gp_drawing(layer, frame):
    """The drawing a layer shows at `frame`: the last key at or before it (drawings hold until the next one)."""
    best = None
    for fr in layer.frames:
        if fr.frame_number <= frame and (best is None or fr.frame_number > best.frame_number):
            best = fr
    return best


def _gp_geometry(ob, out_dir):
    """A Grease Pencil object's drawings at the current frame, as triangles the live view can draw: each fill as a
    flat shape (tessellated), each stroke as an ink ribbon with round joints. Material slots: 2i = stroke of
    material i, 2i+1 = its fill."""
    from mathutils import Vector
    from mathutils.geometry import tessellate_polygon
    data = ob.data
    if not hasattr(data, "layers") or not hasattr(data, "materials"):
        return None
    frame = bpy.context.scene.frame_current
    tris = {}   # slot -> list of (x, y, z) corners
    depth = Vector((0, 1, 0))   # drawings face the front (-Y); fills sit a hair behind their lines
    order = 0
    for layer in data.layers:
        if layer.hide:
            continue
        fr = _gp_drawing(layer, frame)
        if fr is None or getattr(fr, "drawing", None) is None:
            continue
        lm = layer.matrix_local if hasattr(layer, "matrix_local") else None
        for s in fr.drawing.strokes:
            pts = [Vector(p.position) for p in s.points]
            if lm is not None:
                pts = [lm @ p for p in pts]
            if not pts:
                continue
            order += 1
            lift = depth * (-0.0015 * order)   # later strokes sit in front (towards the camera, -Y)
            pts = [p + lift for p in pts]
            mi = s.material_index
            mat = data.materials[mi] if mi < len(data.materials) else None
            g = mat.grease_pencil if mat is not None and mat.grease_pencil else None
            show_fill = g is not None and g.show_fill
            show_stroke = g is None or g.show_stroke
            if show_fill and len(pts) >= 3:
                for a, b, c in tessellate_polygon([pts]):
                    tris.setdefault(2 * mi + 1, []).extend([pts[a] + depth * 0.0007, pts[b] + depth * 0.0007, pts[c] + depth * 0.0007])
            if show_stroke:
                radii = [max(0.002, p.radius) for p in s.points]
                ring = pts + ([pts[0]] if s.cyclic and len(pts) > 2 else [])
                rr = radii + ([radii[0]] if s.cyclic and len(pts) > 2 else [])
                out = tris.setdefault(2 * mi, [])
                for i in range(len(ring) - 1):
                    a, b = ring[i], ring[i + 1]
                    d = (b - a)
                    if d.length < 1e-6:
                        continue
                    n = d.cross(depth).normalized()
                    a1, a2, b1, b2 = a + n * rr[i], a - n * rr[i], b + n * rr[i + 1], b - n * rr[i + 1]
                    out.extend([a1, a2, b1, b1, a2, b2])
                for p, r in zip(pts, radii):   # round joints and ends
                    k = 8
                    for j in range(k):
                        t0, t1 = 2 * math.pi * j / k, 2 * math.pi * (j + 1) / k
                        out.extend([p, p + Vector((math.cos(t0) * r, 0, math.sin(t0) * r)), p + Vector((math.cos(t1) * r, 0, math.sin(t1) * r))])
    if not tris or np is None:
        return None
    pos, groups, start = [], [], 0
    for slot in sorted(tris):
        corners = tris[slot]
        pos.extend(corners)
        groups.append({"start": start, "count": len(corners), "slot": slot})
        start += len(corners)
    arr = np.array([[v.x, v.y, v.z] for v in pos], dtype=np.float32)
    nor = np.tile(np.array([[0, -1, 0]], dtype=np.float32), (len(arr), 1))   # facing the front
    blob = arr.tobytes() + nor.tobytes()
    key = hashlib.sha1(blob).hexdigest()[:20]
    rel = f"geo/{key}.bin"
    path = os.path.join(out_dir, rel)
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(blob)
    return {"file": rel, "corners": len(arr), "uv": False, "groups": groups}


def _gp_materials(ob):
    """The live view's material names for a drawing: a stroke and a fill per Grease Pencil material."""
    names = []
    for m in ob.data.materials:
        names += [f"{m.name}::stroke", f"{m.name}::fill"] if m else [None, None]
    return names


def _gp_material_table():
    out = {}
    for m in bpy.data.materials:
        g = m.grease_pencil if m.users else None
        if not g:
            continue
        for part, col in (("stroke", g.color), ("fill", g.fill_color)):
            out[f"{m.name}::{part}"] = {"name": f"{m.name}::{part}", "kind": "unlit", "color": [round(c, 4) for c in col],
                                       "roughness": 1, "metalness": 0, "map": None, "opacity": round(col[3], 3),
                                       "emissive": None, "doubleSided": True}
    return out


# ---------- the scene ----------

SHAPED = ("MESH", "CURVE", "SURFACE", "META", "FONT") + GP_TYPES


def _matrix(ob):
    return [round(v, 5) for row in ob.matrix_world.transposed() for v in row]   # column-major, as three.js wants


def _object(ob, depsgraph, out_dir, with_geometry):
    o = {"id": ob["loranze_id"], "name": ob.name, "type": ob.type, "matrix": _matrix(ob),
         "visible": not ob.hide_render and not ob.hide_viewport,
         "materials": [s.material.name if s.material else None for s in ob.material_slots]}
    if ob.type == "LIGHT":
        d = ob.data
        o["light"] = {"kind": d.type, "color": [round(c, 4) for c in d.color], "energy": round(d.energy, 4),
                      "angle": round(getattr(d, "spot_size", 0), 4)}
    if ob.type in GP_TYPES:
        o["materials"] = _gp_materials(ob)
        o["drawing"] = [(_gp_drawing(l, bpy.context.scene.frame_current) or type("F", (), {"frame_number": None})).frame_number for l in ob.data.layers]
        if with_geometry:
            o["geometry"] = _gp_geometry(ob, out_dir)
    elif ob.type in SHAPED and with_geometry:
        o["geometry"] = _geometry(ob, depsgraph, out_dir)
    return o


def _world(out_dir):
    w = bpy.context.scene.world
    if w is None:
        return None
    if w.use_nodes:
        for n in w.node_tree.nodes:
            if n.type == "TEX_ENVIRONMENT" and n.image is not None:
                bg = next((x for x in w.node_tree.nodes if x.type == "BACKGROUND"), None)
                strength = bg.inputs["Strength"].default_value if bg else 1.0
                return {"sky": _texture(n.image, out_dir, max_size=2048, hdr=n.image.is_float), "strength": round(strength, 3),
                        "rotation": round(n.texture_mapping.rotation[2], 4)}
        bg = next((x for x in w.node_tree.nodes if x.type == "BACKGROUND"), None)
        if bg is not None and not bg.inputs["Color"].is_linked:
            return {"color": [round(c, 4) for c in bg.inputs["Color"].default_value[:3]], "strength": round(bg.inputs["Strength"].default_value, 3)}
    return {"color": [round(c, 4) for c in w.color], "strength": 1.0}


def _camera():
    """The shot camera: its world matrix and vertical field of view (as Blender frames it for this resolution)."""
    import math
    sc = bpy.context.scene
    cam = sc.camera
    if cam is None or cam.type != "CAMERA":
        return None
    d = cam.data
    rx, ry = sc.render.resolution_x * sc.render.pixel_aspect_x, sc.render.resolution_y * sc.render.pixel_aspect_y
    fit = d.sensor_fit
    if fit == "AUTO":
        fit, sensor = ("HORIZONTAL" if rx >= ry else "VERTICAL"), d.sensor_width
    else:
        sensor = d.sensor_width if fit == "HORIZONTAL" else d.sensor_height
    if d.type == "ORTHO":
        # a flat (2D) camera: the live view uses a perspective one, aimed the same way, with the same visible height
        # at the distance of what it looks at
        from mathutils import Vector
        fwd = cam.matrix_world.to_3x3() @ Vector((0, 0, -1))
        dist = max(1.0, (Vector((0, 0, 0)) - cam.location).dot(fwd))
        height = d.ortho_scale * (ry / rx if fit == "HORIZONTAL" else 1.0)
        vfov = 2 * math.atan((height / 2) / dist)
    else:
        full = 2 * math.atan(sensor / (2 * d.lens))
        vfov = full if fit == "VERTICAL" else 2 * math.atan(math.tan(full / 2) * ry / rx)
    return {"id": cam.get("loranze_id"), "matrix": _matrix(cam), "fov": round(math.degrees(vfov), 4), "aspect": round(rx / ry, 5),
            "ortho": d.type == "ORTHO"}


def _material_table(out_dir):
    out = {m.name: _material(m, out_dir) for m in bpy.data.materials if m.users and not m.grease_pencil}
    out.update(_gp_material_table())
    return out


def live_scene(out_dir):
    """Everything, once. Resets what was sent."""
    from .commands import tag
    tag()
    register_feed()
    os.makedirs(out_dir, exist_ok=True)
    dg = bpy.context.evaluated_depsgraph_get()
    objects = [_object(ob, dg, out_dir, True) for ob in bpy.context.scene.objects if ob.get("loranze_id") and ob.type in SHAPED + ("LIGHT",)]
    materials = _material_table(out_dir)
    world, camera = _world(out_dir), _camera()
    _sent["objects"] = {o["id"]: json.dumps({k: v for k, v in o.items() if k != "geometry"}, sort_keys=True) for o in objects}
    _sent["geometry"] = {o["id"]: (o.get("geometry") or {}).get("file") for o in objects}
    _sent["materials"] = {k: json.dumps(v, sort_keys=True) for k, v in materials.items()}
    _sent["world"], _sent["camera"] = json.dumps(world, sort_keys=True), json.dumps(camera, sort_keys=True)
    _dirty_geometry.clear()
    return {"objects": objects, "materials": materials, "world": world, "camera": camera,
            "frame": bpy.context.scene.frame_current}


def live_changes(out_dir):
    """Only what changed since the last live_scene / live_changes."""
    from .commands import tag
    tag()
    register_feed()
    bpy.context.view_layer.update()   # let Blender evaluate, so its change feed reports reshaped objects
    dg = bpy.context.evaluated_depsgraph_get()
    seen, changed = set(), []
    dirty = set(_dirty_geometry)
    _dirty_geometry.clear()
    for ob in bpy.context.scene.objects:
        if not ob.get("loranze_id") or ob.type not in SHAPED + ("LIGHT",):
            continue
        oid = ob["loranze_id"]
        seen.add(oid)
        new = oid not in _sent["objects"]
        o = _object(ob, dg, out_dir, new or ob.name in dirty or ob.type in GP_TYPES)
        sig = json.dumps({k: v for k, v in o.items() if k != "geometry"}, sort_keys=True)
        geo = (o.get("geometry") or {}).get("file") if "geometry" in o else _sent["geometry"].get(oid)
        if new or sig != _sent["objects"].get(oid) or geo != _sent["geometry"].get(oid):
            if "geometry" in o and geo == _sent["geometry"].get(oid) and not new:
                o.pop("geometry")   # same shape as before: don't make the app reload it
            changed.append(o)
            _sent["objects"][oid], _sent["geometry"][oid] = sig, geo
    removed = [oid for oid in list(_sent["objects"]) if oid not in seen]
    for oid in removed:
        _sent["objects"].pop(oid, None)
        _sent["geometry"].pop(oid, None)
    materials = {}
    for name, m in _material_table(out_dir).items():
        s = json.dumps(m, sort_keys=True)
        if _sent["materials"].get(name) != s:
            materials[name] = m
            _sent["materials"][name] = s
    out = {"changed": changed, "removed": removed, "materials": materials, "frame": bpy.context.scene.frame_current}
    world, camera = _world(out_dir), _camera()
    if json.dumps(world, sort_keys=True) != _sent["world"]:
        out["world"] = world
        _sent["world"] = json.dumps(world, sort_keys=True)
    if json.dumps(camera, sort_keys=True) != _sent["camera"]:
        out["camera"] = camera
        _sent["camera"] = json.dumps(camera, sort_keys=True)
    return out
