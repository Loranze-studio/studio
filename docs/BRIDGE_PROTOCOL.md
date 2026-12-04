# The bridge protocol (version 1)

How the Loranze app talks to Blender. The bridge is a small add-on (`blender/loranze_bridge/`). It runs inside
Blender. In the app, Blender's window is open and is Loranze's 3D view ("shown"). The CLI and the tests run it with
no window ("hidden"). The protocol is the same either way; the window methods do nothing, or only their data part,
when there is no window.

## Starting it
| Mode | Command | Who polls the server |
|---|---|---|
| hidden | `blender --background [shot.blend] --factory-startup --python blender/bridge_main.py -- --port 0 --token T` | a loop in `bridge_main.py` |
| shown | `blender [--window-geometry x y w h] [shot.blend] --python-expr "…import loranze_bridge; loranze_bridge.register()"` with `LORANZE_BRIDGE_PORT=0`, `LORANZE_BRIDGE_TOKEN=T` and `BLENDER_USER_CONFIG=~/Loranze/blender-config` in the environment | a Blender timer, every 50 ms |

Either way, Blender prints `LORANZE_BRIDGE_READY port=<n>` once it is listening. Port 0 means "any free port".
`packages/blender` (`launch()`) does all of this for you.

**Shown, in more detail.**
- `--window-geometry` is in screen points; x, y is the window's lower-left corner, and the height leaves out the
  title bar.
- Loranze's Blender has its own preferences (`~/Loranze/blender-config`, made once by `launch()`): no splash or
  first-run setup, and nothing changes in the user's own Blender.
- Once the window is up, it becomes **Loranze** (`window.py`, `theme.py`, `webpanel_mac.py`):
  - A workspace called "Loranze": Blender's 3D view in the middle, and areas kept free for the studio on the left,
    the right, and under the 3D view. `panels` puts a web view (macOS WebKit) inside Blender's window over each one,
    showing the studio (`?embed=left|right|bottom`). A timer keeps them exactly over their areas, and hides them in
    other workspaces.
  - The 3D view: Material preview, through the shot camera, without Blender's tool strip, side panel, corner text
    or the lines of lights, cameras and helpers.
  - Loranze's look: the studio's colours (day or night, following the Mac), the Mac's system font, rounder widgets.
    In the Loranze workspace, Loranze's top bar (with "Full Blender") and its tool bar over the 3D view (Select,
    Move, Rotate, Resize, Add, Camera / Front / Side / Top / Focus, Simple / Real look) replace Blender's; there is
    no status bar.
  - Full Blender is Blender's own workspaces, looking like Blender. The Loranze tab, or `ui {simple: true}`, comes
    back.
  - Files are opened with `load_ui=False`, so the layout stays.
- After every command, the window redraws, so the change shows at once.

## Talking to it
- **Transport:** TCP on `127.0.0.1` only. One JSON object per line (UTF-8, `\n`-terminated).
- **First line:** `{"id": 0, "method": "hello", "params": {"token": "<T>"}}`. A wrong token closes the connection.
- **Requests and replies:**
  - request: `{"id": <n>, "method": "<name>", "params": {...}}`
  - reply: `{"id": <n>, "result": ...}`, or `{"id": <n>, "error": {"message": "...", "trace": "..."}}`
- Commands run on Blender's main thread, one at a time, in the order they arrive.

## IDs
- Loranze names objects by **ID**, never by Blender name. Every object Loranze cares about carries two custom
  properties:
  - `loranze_id`: unique in the file. It's made from the name on first sight ("Clay Pot" → `clay-pot`) and **never
    changes**, even if the object is renamed.
  - `loranze_role`: what the object is in the shot, and `loranze_role_source`: `guess` (worked out by Loranze, and
    worked out again as the shot changes) or `set` (given on purpose, by `set {role}` or `tag {role}`: never guessed
    again).
- Objects get IDs automatically when a file is opened, and before `manifest` and `render_preview`. `tag` sets them
  explicitly.

**Roles, and how they are guessed** (`commands.py`, `classify`, parents before children):

| Role | What it is | Guessed when |
|---|---|---|
| `character` | a character's top object: move it to move the character | an armature, or the top object of a collection named like a character ("Character", "Cast", "Hero"…) that has children |
| `part` | a piece of a character (an arm, an eye, a shirt) | anything under a character |
| `set` | the place | a top-level, unanimated mesh with no children, named like architecture or ground (wall, door, floor, shelf…) or 3 m or bigger |
| `prop` | things in the place | the rest (children of a prop or set take its role) |
| `helper` | what a camera or rig aims at | an empty with nothing under it |
| `camera`, `light` | | by type |

## Methods
| Method | Params | Result |
|---|---|---|
| `ping` | | `{bridge, blender, background}` |
| `open` | `path` | `{file, tagged: [ids]}` |
| `save` | `path?` | the file path |
| `tag` | `objects?` (names), `role?`, `id?` | the IDs tagged (a role given here is `set`) |
| `manifest` | | `{bridge, file, scene: {frame_start, frame_end, fps, resolution, engine, camera}, objects: [entry]}` |
| `set` | `id`, plus any of: `location`, `rotation`, `scale` ([x,y,z]), `matrix_world` (16 numbers, column-major, world space), `color` ([r,g,b(,a)] 0–1), `hidden`, `name`, `lens` (camera), `active` (camera), `energy`, `light_color` (light) | the object's new entry |
| `snapshot` | | `n`: a copy saved in `<shot folder>/.history/n.blend` |
| `restore` | `n` | the manifest after going back |
| `render_preview` | `out_dir`, `frame?`, `size?` (longest side, px) | `{frame, ids, table, objects}` (see below) |
| `render` | `out`, `frame_start?`, `frame_end?` | the MP4 path (H.264) |
| `run_python` | `code` | `{result}` (the value of a variable named `result`, if set) |
| `shutdown` | | `true`, then the bridge stops |

**Blender's window** (`window.py`):

| Method | Params | Result |
|---|---|---|
| `state` | | `{rev, frame, playing, mode, simple, selected: [ids], active}`. Cheap; Loranze asks several times a second. `rev` goes up on every change to the scene (by hand in the window, or by Loranze), but not during playback. Objects made by hand get IDs here. |
| `select` | `ids`, `active?`, `focus?` | `{selected, active}`. Selects exactly these in Blender. `focus`: the 3D view zooms to them. |
| `selection` | | `{selected, active}` |
| `play` | `on?` (none: toggle) | whether it is playing now. Blender's own playback, at the shot's speed. |
| `ui` | `simple` | `{simple}`. Simple: the Loranze workspace. Full: Blender's own (Layout). |
| `panels` | `panels: {left?, right?, bottom?: {url, size}, center?: {url, show}, frame?: {url, size, show, full}}` | The studio inside Blender's window (size in points: width, or the bottom's height). `frame` is Loranze's app page: with `full` it covers the whole window (and the other panels are hidden); without, it is the strip over Blender's top bar (`size`: its height if Blender's can't be measured). `center` is a page laid over the whole 3D view, shown only while `show` is true (no longer used by the core). Mac only for now. |
| `theme` | `mode?` (`light`, `dark`; none: follow the Mac) | Loranze's colours for Blender. |
| `view_camera` | | Look through the shot camera (Numpad 0). |
| `camera_to_view` | | `{camera, note}`. Moves the shot camera to where the user is looking (Ctrl+Alt+Numpad 0). |
| `undo_push` | `message` | Makes Loranze's last change one step in Blender's own undo, so Ctrl+Z in the window never skips over it. |
| `context` | | The manifest, plus `user` (the `state`, and `view`: where the 3D view looks), `collections` (the tree), `world` (its node kinds), `markers`, and per object `modifiers`, `constraints`, `collections`, `vertices`, `linked_from`, `not_in_view`, and per material its node kinds and image names. What the AI reads. |

`snapshot` also leaves Edit mode first, so a change never meets a half-edited mesh. `restore` keeps the frame and
the selection.

**A manifest entry:**
```json
{"id": "clay-pot", "role": "prop", "role_source": "guess", "name": "Clay Pot", "type": "MESH", "parent": null,
 "collections": ["Scene Collection"],
 "location": [x,y,z], "rotation": [x,y,z], "scale": [x,y,z], "hidden": false,
 "animation": {"from": 1, "to": 120, "count": 3, "frames": [1, 60, 120],
               "groups": {"position": [1, 120], "visibility": [60]}, "bones": {"arm.L": [1, 60]}, "paths": ["location"]} | null,
 "materials": [{"name": "Terracotta", "color": [r,g,b,a] | null}]}
```
- The manifest also has `collections`: Blender's layers as its outliner shows them, `{name, objects: [ids],
  hidden?, children: [...]}`, from the scene's own collection down.
- **Kinds of key** (`animation.groups`): `position`, `rotation`, `size`, `pose` (a rig's bones; per bone in
  `bones`), `shape` (shape keys: face shapes), `visibility` (shown / hidden), `colour` (the object's colour),
  `settings` (a light's or camera's own values), `material`, `other`. `key_delete` and `key_move` take `what`
  (kinds) and `bone` to change only those.
- `set` also takes `role` (then the object's parts follow: a new character's children become parts).
- Cameras add `camera: {lens, active}`.
- Lights add `light: {kind, energy, color}`.
- A material whose colour comes from a texture reports `null`, or the tint colour once one is set.

**Colour on textured materials.** `set color` on a material driven by a texture adds one node called `Loranze Tint`
(multiply). The pattern stays and takes the new colour. Later colour changes reuse that node.

**Shared materials.** `set color` first gives the object its own copy of a shared material, so only that object
changes.

## Previews and picking
`render_preview` writes three files to `out_dir`:
- **`frame.png`:** the shot as it really looks: the scene's renderer and settings, at `size`.
- **`ids.png`:** the same view at the same size, drawn flat. Every pickable object is one exact colour (Workbench,
  Raw colour, no anti-aliasing, no dithering), and empty space is transparent.
- **`ids.json`:** a map from each colour (`"rrggbb"`) to the object's ID.

To find what the user clicked, read the `ids.png` pixel under the pointer and look up its hex in `ids.json`. A
transparent pixel means nothing was clicked.

## Versioning
`ping` and `manifest` report `bridge`, the protocol version. Adding a method or a field is not a version change;
renaming or removing one is.
