"""Toon Shorts characters as real 3D bodies that read as the drawing.

character.build() draws the character as before (a disc head, a bean body, flat detail marks stacked in depth), then
volumize() turns that drawing into volumes, keeping every drawn detail:
  - the head becomes a white ball; the face marks are laid onto its front (they turn with it, really);
  - the bean becomes a body of revolution with exactly the drawing's silhouette from the front; every mark of the
    clothes (seams, stitching, bib, sash, ornaments, folds) is laid onto it in the drawing's stacking order;
  - hands become balls, feet rounded shoes pointing forwards, a helmet a steel dome with its plume trailing behind;
  - everything gets the style's ink shell (a line round the silhouette from any side).
The kit then turns the character for real (its heading turns the body), cheats the head towards the lens like an
animator (so a face never goes round the far side), reaches and walks in 3D. See characters.md."""
import bpy, bmesh, math, re
from mathutils import Vector, Matrix

INK = 0.012          # the ink shell round a body (metres)
MARK_EDGE = 0.015    # marks are cut finer than this before they're laid on a curved surface (no chords, no jaggies)


def _base(name):
    return re.sub(r"\.\d{3}$", "", name)


def part(c, joint):
    want = f"{_base(c.name)}.{joint}"
    return next((o for o in c.children_recursive if _base(o.name) == want), None)


def ink_material():
    """The ink shell's material: its faces that point away (its near side) are see-through, so only its far side
    shows, round the edges, as the line. The same material the kit's ink_outline() uses for props."""
    m = bpy.data.materials.get("Toon.InkHull")
    if m:
        return m
    m = bpy.data.materials.new("Toon.InkHull")
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (0.007, 0.005, 0.008, 1)
    geo, clear, mix = nt.nodes.new("ShaderNodeNewGeometry"), nt.nodes.new("ShaderNodeBsdfTransparent"), nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(geo.outputs["Backfacing"], mix.inputs[0])
    nt.links.new(em.outputs[0], mix.inputs[1])
    nt.links.new(clear.outputs[0], mix.inputs[2])
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(mix.outputs[0], out.inputs["Surface"])
    m.use_backface_culling = True
    return m


def shell(ob, width=INK):
    """The ink line round a volume: a shell just outside it, seen only at its edges."""
    m = ink_material()
    if ob.type == "MESH":
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.to_mesh(ob.data)
        bm.free()
    if m.name not in [s.name for s in ob.data.materials if s]:
        ob.data.materials.append(m)
    mod = ob.modifiers.get("Ink") or ob.modifiers.new("Ink", "SOLIDIFY")
    mod.thickness, mod.offset, mod.use_flip_normals, mod.use_rim = width, 1.0, True, False
    mod.material_offset = len(ob.data.materials) - 1


def _mesh_obj(name, bm, parent, mat, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth
    ob = bpy.data.objects.new(name, me)
    parent.users_collection[0].objects.link(ob)
    ob.parent = parent
    ob.matrix_parent_inverse = Matrix.Identity(4)
    if mat:
        me.materials.append(mat)
    return ob


def _ellipsoid(name, parent, centre, radii, mat, segs=48, rings=24):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * radii[0], v.co.y * radii[1], v.co.z * radii[2])) + Vector(centre)
    return _mesh_obj(name, bm, parent, mat)


def _tube(name, parent, pts, radius, mat, cyclic=False):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions, cu.bevel_depth, cu.bevel_resolution, cu.fill_mode = "3D", radius, 4, "FULL"
    sp = cu.splines.new("POLY")
    sp.points.add(len(pts) - 1)
    sp.use_cyclic_u = cyclic
    for p, q in zip(sp.points, pts):
        p.co = (q[0], q[1], q[2], 1)
    ob = bpy.data.objects.new(name, cu)
    parent.users_collection[0].objects.link(ob)
    ob.parent = parent
    cu.materials.append(mat)
    return ob


def _revolve(name, flat, parent, depth=0.72, rings=44, segs=48):
    """A body of revolution with exactly the flat shape's silhouette from the front: at every height the shape's left
    and right edges make an ellipse, `depth` of its width front to back."""
    me = flat.data
    pts = [(v.co.x, v.co.z) for v in me.vertices]
    y0 = me.vertices[0].co.y
    z0, z1 = min(p[1] for p in pts), max(p[1] for p in pts)
    poly = pts + [pts[0]]
    bm = bmesh.new()
    loops = []
    for i in range(1, rings):
        z = z0 + (z1 - z0) * (1 - math.cos(math.pi * i / rings)) / 2
        xs = [ax + (bx - ax) * (z - az) / (bz - az) for (ax, az), (bx, bz) in zip(poly, poly[1:])
              if (az - z) * (bz - z) <= 0 and az != bz]
        if len(xs) < 2:
            continue
        xl, xr = min(xs), max(xs)
        xc, w = (xl + xr) / 2, (xr - xl) / 2
        loops.append([bm.verts.new((xc + w * math.cos(2 * math.pi * k / segs), y0 + depth * w * math.sin(2 * math.pi * k / segs), z))
                      for k in range(segs)])
    for a, b in zip(loops, loops[1:]):
        for k in range(segs):
            bm.faces.new((a[k], a[(k + 1) % segs], b[(k + 1) % segs], b[k]))
    bot = bm.verts.new((sum(v.co.x for v in loops[0]) / segs, y0, z0))
    top = bm.verts.new((sum(v.co.x for v in loops[-1]) / segs, y0, z1))
    for k in range(segs):
        bm.faces.new((loops[0][(k + 1) % segs], loops[0][k], bot))
        bm.faces.new((loops[-1][k], loops[-1][(k + 1) % segs], top))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    ob = _mesh_obj(name, bm, parent, flat.active_material)
    ob.modifiers.new("Smooth", "SUBSURF").levels = 1
    return ob


def _densify(ob, edge=MARK_EDGE):
    """Cut a flat mark into small triangles, so laid onto a ball it bends with it instead of cutting chords under
    the surface (the jagged, half-buried lines a coarse mark gives)."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    for _ in range(8):
        long = [e for e in bm.edges if e.calc_length() > edge]
        if not long:
            break
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=1, use_grid_fill=True)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
    bm.to_mesh(ob.data)
    bm.free()


def _lay_on(ob, target, surface_y, scale=0.6, base=0.0025):
    """Lay a flat mark onto a volume's front: projected along the depth axis, kept just above the surface in the
    drawing's stacking order (a nearer layer stands further out, so the ink twins stay under their fills)."""
    if ob.type != "MESH" or not ob.data.vertices:
        return
    y = ob.data.vertices[0].co.y
    _densify(ob)
    m = ob.modifiers.new("LayOn", "SHRINKWRAP")
    m.target, m.wrap_method, m.wrap_mode = target, "PROJECT", "OUTSIDE_SURFACE"
    m.use_project_y, m.use_negative_direction, m.use_positive_direction = True, True, True
    m.offset = base + max(0.0, surface_y - y) * scale
    for p in ob.data.polygons:
        p.use_smooth = True
    ob.visible_shadow = False
    layer_mark(ob)


LAYER = 0.0012   # how far each colour of a mark stands in front of the one under it (no two at the same depth)


def layer_mark(ob):
    """A mark of several colours (an eye's white, ring and pupil; a mouth's dark, teeth and lines): the drawing put
    each colour a hair nearer the front, but laying it on a ball puts them all at one depth, and the renderer then
    shows a speckled mix of both. Stand each colour LAYER in front of the one before it (its material slot order:
    fills first, ink last). Safe to run again; marks laid on before this existed can be fixed with it too."""
    if ob.type != "MESH" or len(ob.data.materials) < 2 or "LayOn" not in ob.modifiers or "Layers" in ob.modifiers:
        return
    n = len(ob.data.materials)
    g = ob.vertex_groups.get("Layers") or ob.vertex_groups.new(name="Layers")
    for k in range(1, n):
        vs = sorted({v for p in ob.data.polygons if p.material_index == k for v in p.vertices})
        if vs:
            g.add(vs, k / (n - 1), "REPLACE")
    d = ob.modifiers.new("Layers", "DISPLACE")
    d.direction, d.space, d.mid_level = "Y", "LOCAL", 0.0
    d.strength = -LAYER * (n - 1)   # the drawing's front is -Y
    d.vertex_group = "Layers"


def _drop(ob):
    bpy.data.objects.remove(ob, do_unlink=True)


def _helmet(c, hd, kids, rx, y0):
    helm = kids["Helm"]
    zr = min(v.co.z for v in helm.data.vertices)
    R = rx * 1.1
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=R)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < zr - 0.01], context="VERTS")
    for v in bm.verts:
        v.co.y = v.co.y * 0.95 + y0
    dome = _mesh_obj("Helm.Dome", bm, hd, helm.active_material)
    dome.modifiers.new("Thick", "SOLIDIFY").thickness = 0.012
    shell(dome, 0.012)
    trim = kids["Helm.Rim"].active_material
    ring = [(R * 1.01 * math.cos(a), y0 + R * 0.96 * math.sin(a), zr + 0.012) for a in [2 * math.pi * k / 64 for k in range(64)]]
    _tube("Helm.Band", hd, ring, 0.016, trim, cyclic=True)
    a0 = math.asin(max(-1.0, min(1.0, zr / R)))
    arc = [(0, y0 + R * 1.005 * 0.95 * math.cos(a), R * 1.005 * math.sin(a)) for a in [a0 + (math.pi - 2 * a0) * k / 32 for k in range(33)]]
    _tube("Helm.Crest", hd, arc, 0.011, trim)
    for nm in ("Helm", "Helm_ink", "Helm.Rim", "Helm.Shine", "Helm.Ridge", "Helm.Rivets"):
        if nm in kids:
            _drop(kids[nm])
    pr = part(c, "HelmPlume")
    if pr:   # drawn trailing to -X: it now trails behind the head (+Y), stood up and a little bigger
        pr.rotation_euler = (0.0, math.radians(-28), math.radians(-90))
        pr.location.y = -y0
        pr.scale = (1.35, 1.35, 1.35)
        for o in list(pr.children):
            if _base(o.name).endswith("_ink"):
                _drop(o)
                continue
            s = o.modifiers.new("Thick", "SOLIDIFY")
            s.thickness, s.offset = 0.035, 0.0
            shell(o, 0.01)


def _cap(c, hd, kids, rx, y0):
    """A cap: a dome over the crown, the brim a flat peak out at the front."""
    crown = kids.get("Hat") or kids.get("Hat.Crown")
    if crown is None:
        return
    zr = min(v.co.z for v in crown.data.vertices)
    R = rx * 1.04
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=R)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < zr], context="VERTS")
    for v in bm.verts:
        v.co.y = v.co.y * 0.96 + y0
    dome = _mesh_obj("Hat.Dome", bm, hd, crown.active_material)
    shell(dome, 0.011)
    brim = kids.get("Hat.Brim")
    if brim:
        bm = bmesh.new()
        n = 24
        outer = [bm.verts.new((R * 1.05 * math.cos(math.pi + math.pi * k / n), y0 - R * 0.96 * 0.0 + R * 0.96 * math.sin(math.pi + math.pi * k / n) * 1.55, zr + 0.01)) for k in range(n + 1)]
        inner = [bm.verts.new((R * 0.98 * math.cos(math.pi + math.pi * k / n), y0 + R * 0.92 * math.sin(math.pi + math.pi * k / n), zr + 0.01)) for k in range(n + 1)]
        for k in range(n):
            bm.faces.new((outer[k], outer[k + 1], inner[k + 1], inner[k]))
        b3 = _mesh_obj("Hat.Peak", bm, hd, brim.active_material)
        b3.modifiers.new("Thick", "SOLIDIFY").thickness = 0.014
        shell(b3, 0.008)
    hf = part(c, "HatFront")
    if hf:
        for o in hf.children:
            _lay_on(o, dome, crown.data.vertices[0].co.y, base=0.002)
    for o in [o for o in hd.children if _base(o.name).split("_")[0] in ("Hat", "Hat.Crown", "Hat.Brim", "Hat.Brim.Stitch", "Hat.Shine", "Hair.Tuft")]:
        _drop(o)


def _hair(c, hd, kids, rx, rz, y0):
    """Hair: the drawn shape becomes a cap of hair over the crown and down the back (from behind you see hair, not a
    white ball); its strands and shine are laid on; a long fall stays drawn down the back."""
    hair = kids.get("Hair")
    if hair is None or hair.type != "MESH":
        return None
    zs = [v.co.z for v in hair.data.vertices]
    side = [v.co.z for v in hair.data.vertices if abs(v.co.x) > rx * 0.75] or zs
    zr = max(min(side), -rz * 0.25)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=1.0)
    # over the crown everywhere; at the front only above the drawn hairline, at the back down to the nape
    front_line = max(min(zs), zr)
    kill = [v for v in bm.verts if (v.co.z * rz < zr and v.co.y > -0.2) or (v.co.z * rz < front_line and v.co.y <= -0.2)]
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    for v in bm.verts:
        v.co = Vector((v.co.x * rx * 1.035, y0 + rx * 0.05 + v.co.y * rx * 0.96, v.co.z * rz * 1.035))
    dome = _mesh_obj("Hair.Dome", bm, hd, hair.active_material)
    dome.modifiers.new("Thick", "SOLIDIFY").thickness = 0.01
    shell(dome, 0.011)
    for o in [o for o in hd.children if _base(o.name) in ("Hair", "Hair_ink", "Hair.LongBack", "Hair.LongBack_ink")]:
        _drop(o)
    return dome


def volumize(c):
    """Turn a built character (the drawing) into its 3D body. Marks it c["toon_3d"]; the kit does the rest."""
    kids = {_base(o.name): o for o in c.children_recursive}
    # ---- the head: a white ball, the face laid on ----
    hd = part(c, "Head")
    disc = next(o for o in hd.children if _base(o.name) == "Head" and o.type == "MESH")
    rx, rz = disc.dimensions.x / 2, disc.dimensions.z / 2
    y0 = disc.data.vertices[0].co.y
    ball = _ellipsoid("Head.Ball", hd, (0, y0 + rx * 0.05, 0), (rx, rx * 0.92, rz), disc.active_material)
    shell(ball, 0.014)
    for o in [o for o in hd.children if _base(o.name) in ("Head", "Head_ink")]:
        _drop(o)
    for o in part(c, "Face").children_recursive:
        _lay_on(o, ball, y0, base=0.0035)
    if "Helm" in kids:
        _helmet(c, hd, kids, rx, y0)
    elif "Hat" in kids or "Hat.Crown" in kids:
        _cap(c, hd, kids, rx, y0)
    else:
        _hair(c, hd, kids, rx, rz, y0)
    # hair and anything else drawn on the head: laid onto the ball
    for o in hd.children:
        if o.type == "MESH" and o is not ball and not _base(o.name).startswith(("Helm", "Hat")) and not o.modifiers:
            _lay_on(o, ball, y0, base=0.002)
    # ---- the body: the bean turned into a volume, the clothes' marks laid onto it ----
    body = part(c, "Body")
    outline = next(o for o in body.children if _base(o.name) in ("Shirt", "Dress", "Robe") and o.type == "MESH")
    sy = outline.data.vertices[0].co.y
    bean = _revolve("Body.Bean", outline, body)
    shell(bean, INK)
    for o in [o for o in body.children if _base(o.name) in (_base(outline.name), _base(outline.name) + "_ink")]:
        _drop(o)
    for o in body.children_recursive:   # the clothes' marks only: the head (a child of the body) is already laid on its ball
        if o.type == "MESH" and o is not bean and not o.modifiers and not _base(o.name).startswith(("Hand", "Fist")):
            _lay_on(o, bean, sy)
    # ---- the limbs: the tubes stay, centred in the body; their ink twins become shells ----
    hull = ink_material()
    for o in c.children_recursive:
        if o.type == "CURVE":
            o.location.y = 0.0
            if _base(o.name).endswith("_ink"):
                o.data.materials.clear()
                o.data.materials.append(hull)
    # ---- hands: balls; feet: rounded shoes pointing forwards ----
    for sd in ("L", "R"):
        h = part(c, f"Hand.{sd}")
        fist = next((o for o in h.children if o.type == "MESH"), None) if h else None
        if fist:
            r = fist.dimensions.x / 2 * 1.05
            _ellipsoid(f"Fist.{sd}", h, (0, 0, 0), (r, r, r), fist.active_material, 20, 10)
            _drop(fist)
        f = part(c, f"Foot.{sd}")
        shoe = next((o for o in f.children if o.type == "MESH" and not _base(o.name).endswith("Shine")), None) if f else None
        if shoe:
            ln, ht = shoe.dimensions.x, shoe.dimensions.z
            cz = sum(v.co.z for v in shoe.data.vertices) / len(shoe.data.vertices)
            s3 = _ellipsoid(f"Shoe.{sd}", f, (0, -ln * 0.22, cz), (ht * 0.62, ln / 2, ht / 2), shoe.active_material, 24, 12)
            for o in [o for o in f.children if o.type == "MESH" and o is not s3]:
                _drop(o)
    # ---- the joints that turn in the drawing's plane: which 3D axis they turn about now ----
    # (the kit keys "rotation_euler[1]" for leans, steps and knees; on a body those are forwards and back)
    name = _base(c.name)
    for joint, f in (("Body", 1.0), ("Leg.L", 1.0), ("Leg.R", 1.0), ("Shin.L", 1.0), ("Shin.R", -1.0)):
        j = part(c, joint)
        if j:
            j["toon_xaxis"] = f
    for sd, sg in (("L", 1.0), ("R", -1.0)):   # the arms: raised, they swing round to the front (kit._key)
        a = part(c, f"Arm.{sd}")
        if a:
            a["toon_arm"] = sg
    c["toon_3d"] = True
    return c


def mend(c):
    """Fix a 3D body built before two fixes, in place: (1) the head's ball, hair, hat and face were also laid onto the
    body's bean (black spikes where the head meets the body); (2) a mark's colours sat at one depth (speckled eyes and
    teeth). Returns what it changed. Safe to run again."""
    bean = next((o for o in c.children_recursive if _base(o.name) == "Body.Bean"), None)
    hd = part(c, "Head")
    unwrapped = layered = 0
    if bean and hd:
        for o in hd.children_recursive:
            for m in [m for m in o.modifiers if m.type == "SHRINKWRAP" and m.target == bean]:
                o.modifiers.remove(m)
                unwrapped += 1
    for o in c.children_recursive:
        if o.type == "MESH" and "LayOn" in o.modifiers and "Layers" not in o.modifiers and len(o.data.materials) > 1:
            layer_mark(o)
            layered += 1
    return {"unwrapped": unwrapped, "layered": layered}
