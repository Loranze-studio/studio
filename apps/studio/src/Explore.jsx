// Explore: the shot as live 3D, kept in step with Blender. Loranze asks Blender for the whole scene once (shapes as
// raw arrays, materials, the real sky, the sun, the shot camera), then patches it as changes stream in: you, the AI,
// or someone working in Blender's own window. Drag to orbit, right-drag/shift-drag to pan, scroll to zoom, click to
// select. Blender is Z-up: the whole scene sits under one group turned to three.js's Y-up.
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { api } from "./api.js";

const Z_UP = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
const toBlender = (v) => [v.x, -v.z, v.y];
const liveUrl = (p, s, rel) => `/files/${p}/${s}/live/${rel}`;

function idOf(o) {
  for (let n = o; n; n = n.parent) if (n.userData?.loranze_id) return n.userData.loranze_id;
  return null;
}

/** Everything that turns Blender's data into three.js objects, and keeps them up to date. */
function makeWorld(project, shot, scene, renderer) {
  const root = new THREE.Group();
  root.rotation.x = -Math.PI / 2;
  scene.add(root);
  scene.add(new THREE.HemisphereLight("#dce9ff", "#8a7a66", 0.35));   // a little bounce, so shade is never black
  const texLoader = new THREE.TextureLoader();
  const textures = new Map(), materials = new Map(), objects = new Map(), geometries = new Map();
  const fallback = new THREE.MeshStandardMaterial({ color: 0xb8b8b8, roughness: 0.8 });
  let sun = null;

  const texture = (rel, srgb = true) => {
    if (!rel) return null;
    if (!textures.has(rel)) {
      const t = texLoader.load(liveUrl(project, shot, rel));
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 8;
      textures.set(rel, t);
    }
    return textures.get(rel);
  };

  const setMaterial = (name, d) => {
    let m = materials.get(name);
    const kind = d.kind === "unlit" ? "MeshBasicMaterial" : "MeshStandardMaterial";
    if (!m || m.type !== kind) { m?.dispose(); m = new THREE[kind](); materials.set(name, m); }
    m.color.setRGB(d.color[0], d.color[1], d.color[2]);
    m.map = texture(d.map);
    if (m.isMeshStandardMaterial) {
      m.roughness = d.roughness; m.metalness = d.metalness;
      if (d.emissive) { m.emissive.setRGB(d.emissive[0], d.emissive[1], d.emissive[2]); m.emissiveIntensity = d.emissive[3]; }
      else m.emissive.setRGB(0, 0, 0);
    }
    m.transparent = d.opacity < 1;
    m.opacity = d.opacity;
    m.alphaTest = d.alphaMap ? 0.5 : 0;
    m.side = d.doubleSided ? THREE.DoubleSide : THREE.FrontSide;
    m.toneMapped = d.kind !== "unlit";   // flat 2D colours show as picked, not through the 3D film look
    m.needsUpdate = true;
  };

  const geometry = async (g) => {
    if (!g) return null;
    if (!geometries.has(g.file)) {
      geometries.set(g.file, (async () => {
        const buf = await (await fetch(liveUrl(project, shot, g.file))).arrayBuffer();
        const n = g.corners * 3, geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(buf, 0, n), 3));
        geo.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(buf, n * 4, n), 3));
        if (g.uv) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(buf, n * 8, g.corners * 2), 2));
        for (const gr of g.groups) geo.addGroup(gr.start, gr.count, gr.slot);
        geo.computeBoundingSphere();
        return geo;
      })());
    }
    return geometries.get(g.file);
  };

  const place = (obj, o) => {
    obj.matrixAutoUpdate = false;
    obj.matrix.fromArray(o.matrix);
    obj.matrixWorldNeedsUpdate = true;
    obj.visible = o.visible;
  };

  const setObject = async (o) => {
    if (o.type === "LIGHT") {
      let l = objects.get(o.id);
      const want = o.light.kind === "SUN" ? "DirectionalLight" : o.light.kind === "SPOT" ? "SpotLight" : "PointLight";
      if (!l || l.type !== want) {
        if (l) root.remove(l);
        l = new THREE[want]();
        l.userData.loranze_id = o.id;
        if (l.target) { l.target.position.set(0, 0, -1); l.add(l.target); }   // shines down its own -Z, as in Blender
        if (want === "DirectionalLight") {
          sun = l;
          l.castShadow = true;
          l.shadow.mapSize.set(2048, 2048);
          const c = l.shadow.camera; c.left = c.bottom = -15; c.right = c.top = 15; c.near = -50; c.far = 50;
          l.shadow.bias = -0.0004; l.shadow.normalBias = 0.02;
        }
        objects.set(o.id, l);
        root.add(l);
      }
      place(l, o);
      l.color.setRGB(...o.light.color);
      l.intensity = want === "DirectionalLight" ? Math.min(8, o.light.energy * 0.9) : Math.min(60, o.light.energy * 0.08);
      return;
    }
    let mesh = objects.get(o.id);
    if (!mesh) {
      mesh = new THREE.Mesh(new THREE.BufferGeometry(), fallback);
      mesh.userData.loranze_id = o.id;
      mesh.castShadow = mesh.receiveShadow = true;
      objects.set(o.id, mesh);
      root.add(mesh);
    }
    place(mesh, o);
    if (o.geometry) mesh.geometry = (await geometry(o.geometry)) ?? mesh.geometry;
    const mats = o.materials.map((n) => (n && materials.get(n)) || fallback);
    mesh.material = mats.length > 1 ? mats : mats[0] ?? fallback;
    mesh.userData.slots = o.materials;
  };

  const setWorld = (w) => {
    if (!w) return;
    if (w.sky) {
      const isHdr = w.sky.endsWith(".hdr");
      const done = (t) => {
        t.mapping = THREE.EquirectangularReflectionMapping;
        if (!isHdr) t.colorSpace = THREE.SRGBColorSpace;
        scene.background = t;
        scene.environment = t;
        // Blender's sky strength drives both what you see and the light it gives (the sun is separate)
        scene.backgroundIntensity = Math.max(0.6, Math.min(2, w.strength * 3));
        scene.environmentIntensity = Math.max(0.5, Math.min(2.5, w.strength * 3));
        scene.backgroundRotation.y = scene.environmentRotation.y = -(w.rotation || 0);
      };
      (isHdr ? new HDRLoader() : texLoader).load(liveUrl(project, shot, w.sky), done);
    } else {
      scene.background = new THREE.Color().setRGB(...w.color);
      const pm = new THREE.PMREMGenerator(renderer);
      scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environmentIntensity = 0.5;
    }
  };

  /** The shot camera in three.js terms (position, rotation, fov). */
  const cameraPose = (c) => {
    if (!c) return null;
    const m = Z_UP.clone().multiply(new THREE.Matrix4().fromArray(c.matrix));
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
    m.decompose(pos, quat, new THREE.Vector3());
    return { pos, quat, fov: c.fov, aspect: c.aspect, id: c.id, ortho: c.ortho };
  };

  return {
    root, objects, sunBox: (size) => { if (sun) { const c = sun.shadow.camera; c.left = c.bottom = -size; c.right = c.top = size; c.updateProjectionMatrix(); } },
    async load(full) {
      for (const [name, d] of Object.entries(full.materials)) setMaterial(name, d);
      setWorld(full.world);
      await Promise.all(full.objects.map(setObject));
      return cameraPose(full.camera);
    },
    async apply(c) {
      for (const [name, d] of Object.entries(c.materials ?? {})) setMaterial(name, d);
      for (const id of c.removed ?? []) { const o = objects.get(id); if (o) { root.remove(o); objects.delete(id); } }
      await Promise.all((c.changed ?? []).map(setObject));
      if (c.world) setWorld(c.world);
      return c.camera ? cameraPose(c.camera) : null;
    },
    dispose() {
      for (const t of textures.values()) t.dispose();
      for (const m of materials.values()) m.dispose();
      Promise.all(geometries.values()).then((gs) => gs.forEach((g) => g?.dispose()));
    },
  };
}

/**
 * `locked`: the Shot tab, the live view through the shot's own camera, framed to the shot's shape (it follows the
 * camera's animation). Otherwise Explore, a free camera. Nothing is rendered by Blender until Render is clicked.
 */
export function Explore({ project, shot, selected, onPick, names, onRenderView, onRenderShot, onCameraHere, busy, onLive, onTransform, onEdit, onHide, onUndo, onFrame, frames, onPlay, locked, onExplore }) {
  const box = useRef(null);
  const st = useRef({});
  const [hover, setHover] = useState(null);
  const [rendered, setRendered] = useState(null);     // the URL of Blender's render shown over the view, or null
  const setShowRender = (v) => { if (!v) setRendered(null); };
  const [shotAspect, setShotAspect] = useState(null);
  const area = useRef(null);
  const [fitBox, setFitBox] = useState(null);         // the shot-shaped box (locked) in px
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [pulse, setPulse] = useState(0);              // bumps when a live change arrives
  const [tool, setTool] = useState("translate");      // the handles: translate | rotate | scale

  useEffect(() => {
    const el = box.current;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.AgXToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 5000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.screenSpacePanning = true;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 0.2;
    const world = makeWorld(project, shot, scene, renderer);
    // the handles: they hold an invisible "proxy" at the selection's centre; what it does is applied to every part
    const gizmo = new TransformControls(camera, renderer.domElement);
    gizmo.setSpace("world");
    gizmo.setSize(0.9);
    const proxy = new THREE.Object3D();
    world.root.add(proxy);
    scene.add(gizmo.getHelper());
    gizmo.addEventListener("dragging-changed", (ev) => {
      controls.enabled = !ev.value && !st.current.locked;
      const g = st.current.grab;
      if (ev.value && g) { g.start = proxy.matrix.clone(); g.parts = g.meshes.map((m) => [m, m.matrix.clone()]); }
      if (!ev.value && g?.start) {
        const delta = proxy.matrix.clone().multiply(g.start.clone().invert());
        g.start = null;
        if (!delta.equals(new THREE.Matrix4())) st.current.onTransform?.(delta.toArray());
      }
    });
    gizmo.addEventListener("objectChange", () => {
      const g = st.current.grab;
      if (!g?.start) return;
      proxy.updateMatrix();
      const delta = proxy.matrix.clone().multiply(g.start.clone().invert());
      for (const [m, m0] of g.parts) { m.matrix.copy(delta.clone().multiply(m0)); m.matrixWorldNeedsUpdate = true; }
    });
    st.current = { ...st.current, renderer, scene, camera, controls, world, gizmo, proxy, originals: new Map(), raycaster: new THREE.Raycaster() };
    let alive = true, frame = 0;

    const fit = () => { const w = el.clientWidth, h = el.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();

    const goTo = (pose, recentre) => {
      if (!pose) return;
      camera.position.copy(pose.pos);
      camera.quaternion.copy(pose.quat);
      // the whole frame fits, whatever the window's shape (widen the view if the window is narrower than the shot)
      const tan = Math.tan(THREE.MathUtils.degToRad(pose.fov) / 2);
      camera.fov = pose.aspect > camera.aspect ? THREE.MathUtils.radToDeg(2 * Math.atan(tan * pose.aspect / camera.aspect)) : pose.fov;
      camera.updateProjectionMatrix();
      if (recentre) {
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(pose.quat);
        st.current.raycaster.set(pose.pos, fwd);
        const hit = st.current.raycaster.intersectObject(world.root, true).find((h) => h.object.isMesh);
        controls.target.copy(hit ? hit.point : pose.pos.clone().add(fwd.multiplyScalar(5)));
      }
      controls.update();
    };

    setLoading(true);
    api.live(project, shot).then(async (full) => {
      if (!alive) return;
      const pose = await world.load(full);
      world.root.updateMatrixWorld(true);
      const size = new THREE.Box3().setFromObject(world.root).getSize(new THREE.Vector3()).length();
      world.sunBox(Math.max(5, size / 2));
      st.current.home = pose;
      if (pose) setShotAspect(pose.aspect);
      // a 2D shot (flat camera) moves like a 2D app: drag pans, scroll zooms, no orbiting
      if (pose?.ortho) {
        controls.enableRotate = false;
        controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
        controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
        st.current.flat = true;
      }
      if (pose) goTo(pose, true);
      onLive?.({ camera: pose && { id: pose.id, aspect: pose.aspect } });
      setLoading(false);
      // show the frame the timeline is on (Blender opened the file on its own saved frame)
      if (frames?.current && full.frame !== frames.current) onFrame?.(frames.current);
    }).catch(() => setLoading(false));

    // the live stream
    const es = new EventSource(`/api/projects/${project}/shots/${shot}/live/events`);
    es.onmessage = async (m) => {
      const ev = JSON.parse(m.data);
      if (ev.type === "reset") { setReload((n) => n + 1); return; }
      if (ev.type !== "changes") return;
      const pose = await world.apply(ev);
      if (pose) { st.current.home = pose; if (st.current.locked) goTo(pose, false); }   // the shot camera moves: follow it
      setPulse((n) => n + 1);
    };

    const tick = () => { if (!alive) return; controls.update(); renderer.render(scene, camera); frame = requestAnimationFrame(tick); };
    tick();
    controls.addEventListener("start", () => setShowRender(false));
    st.current.goTo = goTo;
    return () => { alive = false; es.close(); cancelAnimationFrame(frame); ro.disconnect(); controls.dispose(); world.dispose(); renderer.dispose(); el.removeChild(renderer.domElement); };
  }, [project, shot, reload]);

  // locked (Shot tab): the camera is the shot's, the box has the shot's shape; free (Explore): orbit as you like
  useEffect(() => {
    st.current.locked = locked;
    const { controls, home } = st.current;
    if (controls) controls.enabled = !locked;
    if (locked && home) st.current.goTo?.(home, true);
    setRendered(null);
  }, [locked, loading]);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const size = () => {
      if (!locked || !shotAspect) return setFitBox(null);
      const W = el.clientWidth, H = el.clientHeight;
      setFitBox(W / H > shotAspect ? { w: Math.round(H * shotAspect), h: H } : { w: W, h: Math.round(W / shotAspect) });
    };
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();
    return () => ro.disconnect();
  }, [locked, shotAspect]);
  useEffect(() => { setRendered(null); }, [pulse, frames?.current]);   // anything changed: the render is out of date

  const pick = (e) => {
    const { renderer, camera, world, raycaster } = st.current;
    if (!renderer) return null;
    const r = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    for (const hit of raycaster.intersectObject(world.root, true)) if (hit.object.isMesh && hit.object.visible) return idOf(hit.object);
    return null;
  };

  // the selection glows in the accent colour (its materials are swapped for tinted copies, then put back)
  useEffect(() => {
    const { world, originals } = st.current;
    if (!world) return;
    for (const [mesh, mat] of originals) mesh.material = mat;
    originals.clear();
    const want = new Set(selected ?? []);
    if (!want.size) return;
    const accent = new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#1f74c7");
    world.root.traverse((o) => {
      if (!o.isMesh || !want.has(idOf(o))) return;
      originals.set(o, o.material);
      const tint = (m) => { const c = m.clone(); if ("emissive" in c) { c.emissive = accent; c.emissiveIntensity = 0.5; } else c.color.lerp(accent, 0.35); return c; };
      o.material = Array.isArray(o.material) ? o.material.map(tint) : tint(o.material);
    });
  }, [selected?.join(","), loading, pulse]);

  st.current.onTransform = onTransform;
  useEffect(() => {
    const { world, gizmo, proxy } = st.current;
    if (!gizmo) return;
    const want = new Set(selected ?? []);
    const meshes = [...world.objects.values()].filter((o) => o.isMesh && want.has(o.userData.loranze_id));
    if (!meshes.length || busy) { gizmo.detach(); st.current.grab = null; return; }
    // the proxy sits at the centre of the selection, in Blender's space (the root's own space)
    const box = new THREE.Box3();
    for (const m of meshes) { m.updateMatrixWorld(true); box.expandByObject(m); }
    const centre = world.root.worldToLocal(box.getCenter(new THREE.Vector3()));
    proxy.position.copy(centre); proxy.quaternion.identity(); proxy.scale.set(1, 1, 1); proxy.updateMatrix();
    gizmo.attach(proxy);
    gizmo.setMode(tool);
    st.current.grab = { meshes };
  }, [selected?.join(","), loading, pulse, tool, busy]);

  // ---------- Blender's basic controls ----------
  const [axis, setAxis] = useState(null);          // lock the handles to one Blender axis: "x" | "y" | "z"
  const [snap, setSnap] = useState(false);
  const [ctrl, setCtrl] = useState(false);         // holding Ctrl snaps, as in Blender
  const [menu, setMenu] = useState(null);          // "add" | null
  const [help, setHelp] = useState(false);
  const sel = selected?.[0] ?? null;

  // handles: which axes, snapping (Blender's Z up is three.js's Y)
  useEffect(() => {
    const { gizmo } = st.current;
    if (!gizmo) return;
    gizmo.showX = !axis || axis === "x";
    gizmo.showY = !axis || axis === "z";
    gizmo.showZ = !axis || axis === "y";
    const on = snap || ctrl;
    gizmo.setTranslationSnap(on ? 0.1 : null);
    gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(15) : null);
    gizmo.setScaleSnap(on ? 0.1 : null);
  }, [axis, snap, ctrl, loading]);

  /** Move the view: to the selection (F), or to a side (front 1, right 3, top 7), keeping what it looks at. */
  const focus = () => {
    const { world, camera, controls } = st.current;
    const want = new Set(selected ?? []);
    const box = new THREE.Box3();
    world.root.traverse((o) => { if (o.isMesh && want.has(idOf(o))) box.expandByObject(o); });
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(0.3, box.getSize(new THREE.Vector3()).length());
    const dir = camera.position.clone().sub(controls.target).normalize();
    controls.target.copy(c);
    camera.position.copy(c).add(dir.multiplyScalar(r * 1.4));
    setShowRender(false);
  };
  const look = (side) => {
    const { camera, controls } = st.current;
    const d = camera.position.distanceTo(controls.target);
    const off = { front: [0, 0, d], right: [d, 0, 0], top: [0, d, 0.001] }[side];
    camera.position.copy(controls.target).add(new THREE.Vector3(...off));
    setShowRender(false);
  };
  /** Where new things go: what the view is looking at, in Blender's coordinates. */
  const aimPoint = () => toBlender(st.current.controls.target);

  const run = async (op, params) => {
    const r = await onEdit(op, params);
    if ((op === "duplicate" || op === "add") && r?.result) onPick(r.result);
    if (op === "delete") onPick(null);
  };
  const addThing = (kind) => { setMenu(null); const [x, y, z] = aimPoint(); run("add", { kind, location: [x, y, Math.max(z, 0.5)] }); };

  // keyboard: Blender's keys
  useEffect(() => {
    const down = (e) => {
      if (e.target.closest?.("input, textarea, select")) return;
      const k = e.key.toLowerCase();
      if (e.key === "Control") setCtrl(true);
      if (e.key === "?" || (e.shiftKey && k === "/")) { setHelp((h) => !h); return; }
      if (e.key === "Escape") { if (help || menu) { setHelp(false); setMenu(null); } else if (axis) setAxis(null); else onPick(null); return; }
      if (e.key === " ") { e.preventDefault(); onPlay?.(); return; }
      if (e.shiftKey && k === "a") { e.preventDefault(); setMenu((m) => (m === "add" ? null : "add")); return; }
      if ((e.metaKey || e.ctrlKey) && k === "z") { e.preventDefault(); onUndo?.(); return; }
      if (e.altKey && k === "h") { e.preventDefault(); run("show_all", {}); return; }
      if (["1", "3", "7"].includes(e.key) || ((k === "f" || e.key === ".") && sel)) {
        if (locked) onExplore?.();   // moving the view means leaving the shot camera
        if (["1", "3", "7"].includes(e.key)) look({ 1: "front", 3: "right", 7: "top" }[e.key]); else focus();
        return;
      }
      if (e.key === "0") { st.current.goTo?.(st.current.home, true); setShowRender(false); return; }
      if (!sel || busy) return;
      if (e.shiftKey && k === "d") { e.preventDefault(); run("duplicate", { id: sel }); return; }
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); run("delete", { id: sel }); return; }
      if (k === "h") { onHide?.(); return; }
      const t = { g: "translate", r: "rotate", s: "scale" }[k];
      if (t) { setTool(t); setAxis(null); return; }
      if (["x", "y", "z"].includes(k)) setAxis((a) => (a === k ? null : k));
    };
    const up = (e) => { if (e.key === "Control") setCtrl(false); };
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    return () => { removeEventListener("keydown", down); removeEventListener("keyup", up); };
  }, [onPick, sel, busy, help, menu, axis, selected?.join(","), locked]);

  const view = () => {
    const { camera, controls } = st.current;
    return { position: toBlender(camera.position), target: toBlender(controls.target), fov: camera.fov };
  };

  const Tool = ({ t, label, k }) => (
    <button className={tool === t ? "on" : ""} onClick={() => { setTool(t); setAxis(null); }} title={`${label} (${k})`}>{label} <kbd>{k}</kbd></button>
  );

  return (
    <div className="explore">
      <div className="explore-bar">
        <div className="tools" role="group" aria-label="Handles">
          <Tool t="translate" label="Move" k="G" />
          <Tool t="rotate" label="Rotate" k="R" />
          <Tool t="scale" label="Resize" k="S" />
        </div>
        <div className="tools" role="group" aria-label="Lock to one axis">
          {["x", "y", "z"].map((a) => (
            <button key={a} className={`axis axis-${a} ${axis === a ? "on" : ""}`} onClick={() => setAxis(axis === a ? null : a)} title={`Only along ${a.toUpperCase()} (${a.toUpperCase()})`}>{a.toUpperCase()}</button>
          ))}
          <button className={snap || ctrl ? "on" : ""} onClick={() => setSnap(!snap)} title="Snap to steps: 10 cm, 15° (hold Ctrl)">Snap</button>
        </div>
        <span className="sep" />
        <div className="menu-wrap">
          <button className="btn ghost" onClick={() => setMenu(menu === "add" ? null : "add")} disabled={busy} title="Add (Shift+A)">+ Add</button>
          {menu === "add" && (
            <div className="menu" role="menu">
              <p className="menu-h">Shapes</p>
              {["cube", "sphere", "cylinder", "cone", "plane", "torus", "monkey"].map((k) => <button key={k} role="menuitem" onClick={() => addThing(k)}>{k[0].toUpperCase() + k.slice(1)}</button>)}
              <p className="menu-h">Lights</p>
              {[["point", "Lamp (point)"], ["spot", "Spotlight"], ["sun", "Sun"]].map(([k, l]) => <button key={k} role="menuitem" onClick={() => addThing(k)}>{l}</button>)}
            </div>
          )}
        </div>
        <button className="btn ghost" disabled={!sel || busy} onClick={() => run("duplicate", { id: sel })} title="Duplicate (Shift+D)">Duplicate</button>
        <button className="btn ghost" disabled={!sel || busy} onClick={() => onHide?.()} title="Hide (H)">Hide</button>
        <button className="btn ghost" disabled={busy} onClick={() => run("show_all", {})} title="Show everything hidden (Alt+H)">Show all</button>
        <button className="btn ghost danger-btn" disabled={!sel || busy} onClick={() => run("delete", { id: sel })} title="Delete (Delete)">Delete</button>
        <span className="grow" />
        <div className="tools" role="group" aria-label="View">
          <button onClick={() => look("front")} title="Front (1)">Front</button>
          <button onClick={() => look("right")} title="Side (3)">Side</button>
          <button onClick={() => look("top")} title="Top (7)">Top</button>
          <button onClick={() => { st.current.goTo?.(st.current.home, true); setShowRender(false); }} title="The shot camera (0)">Camera</button>
          <button onClick={focus} disabled={!sel} title="Zoom to the selection (F)">Focus</button>
        </div>
        <button className="btn ghost" onClick={() => setHelp(!help)} title="Shortcuts (?)">?</button>
      </div>

      <div ref={area} className="gl-area">
      <div ref={box} className={`gl ${locked ? "locked" : ""}`} style={fitBox ? { width: fitBox.w, height: fitBox.h, flex: "none" } : undefined}
        onPointerDown={(e) => { st.current.down = [e.clientX, e.clientY]; setMenu(null); }}
        onPointerUp={(e) => { const d = st.current.down; if (d && Math.hypot(e.clientX - d[0], e.clientY - d[1]) < 5) onPick(pick(e)); }}
        onPointerMove={(e) => { if (e.buttons) return; const id = pick(e); setHover(id ? { id, x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY } : null); }}
        onPointerLeave={() => setHover(null)}>
        {hover && <span className="tip" style={{ left: hover.x + 14, top: hover.y + 10 }}>{names[hover.id] ?? hover.id}</span>}
        {rendered && (
          <>
            <img className="rendered" src={rendered} alt="Blender's render" />
            <span className="render-note">Blender's render · move or change anything to go back to live</span>
          </>
        )}
        {loading && <div className="gl-loading">Loading the scene from Blender…</div>}
        {!rendered && <span className="live-dot" title="Live: following Blender">● Live{locked ? " · shot camera" : st.current.flat ? " · 2D: drag to pan, scroll to zoom" : " · free camera"}</span>}
        {axis && <span className="axis-note">Only along {axis.toUpperCase()} · press {axis.toUpperCase()} or Esc to free it</span>}
        {help && (
          <div className="help" onPointerDown={(e) => e.stopPropagation()}>
            <h3>Blender's keys, in Loranze</h3>
            <dl>
              {[["G / R / S", "Move (Blender: Grab) · Rotate · Resize (Blender: Scale)"], ["X / Y / Z", "Only along that axis (press again to free)"],
                ["Ctrl (hold)", "Snap: 10 cm, 15° steps"], ["Shift+A", "Add a shape or a light"], ["Shift+D", "Duplicate"], ["Delete", "Delete (Blender: X)"],
                ["H / Alt+H", "Hide · show everything again"], ["F", "Zoom to the selection (Blender: numpad .)"], ["1 / 3 / 7 / 0", "Front · side · top · shot camera (Blender: numpad)"],
                ["Space", "Play / pause"], ["Ctrl+Z", "Undo"], ["Drag · right-drag · scroll", "Orbit · pan · zoom (Blender: middle mouse)"], ["Esc", "Close · free the axis · deselect"]]
                .map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}
            </dl>
          </div>
        )}
      </div>

      </div>
      <div className="explore-bar">
        <span className="grow" />
        {locked ? (
          <button className="btn" disabled={loading || busy} onClick={async () => setRendered(await onRenderShot())} title="Blender renders this frame through the shot camera">Render</button>
        ) : (
          <>
            <button className="btn ghost" disabled={loading || busy || !st.current.home?.id} onClick={() => onCameraHere(view())}>Set shot camera here</button>
            <button className="btn" disabled={loading || busy} onClick={async () => setRendered(await onRenderView(view()))}>Render this view</button>
          </>
        )}
      </div>
    </div>
  );
}
