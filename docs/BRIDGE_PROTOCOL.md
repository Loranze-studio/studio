# The bridge protocol (version 1)

How the Loranze app talks to Blender. The bridge is a small add-on (`blender/loranze_bridge/`). It runs inside
Blender, hidden (`--background`) or with Blender's window open; the protocol is the same either way.

## Starting it
| Mode | Command | Who polls the server |
|---|---|---|
| hidden | `blender --background [shot.blend] --factory-startup --python blender/bridge_main.py -- --port 0 --token T` | a loop in `bridge_main.py` |
| shown | `blender [shot.blend] --python-expr "…import loranze_bridge; loranze_bridge.register()"` with `LORANZE_BRIDGE_PORT=0` and `LORANZE_BRIDGE_TOKEN=T` in the environment | a Blender timer, every 50 ms |

Either way, Blender prints `LORANZE_BRIDGE_READY port=<n>` once it is listening. Port 0 means "any free port".
`packages/blender` (`launch()`) does all of this for you.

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
  - `loranze_role`: `character`, `part` (a piece of a character: hat, shirt), `prop`, `set`, `camera` or `light`.
- Objects get IDs automatically when a file is opened, and before `manifest` and `render_preview`. `tag` sets them
  explicitly.

## Methods
| Method | Params | Result |
|---|---|---|
| `ping` | | `{bridge, blender, background}` |
| `open` | `path` | `{file, tagged: [ids]}` |
| `save` | `path?` | the file path |
| `tag` | `objects?` (names), `role?`, `id?` | the IDs tagged |
| `manifest` | | `{bridge, file, scene: {frame_start, frame_end, fps, resolution, engine, camera}, objects: [entry]}` |
| `set` | `id`, plus any of: `location`, `rotation`, `scale` ([x,y,z]), `matrix_world` (16 numbers, column-major, world space), `color` ([r,g,b(,a)] 0–1), `hidden`, `name`, `lens` (camera), `active` (camera), `energy`, `light_color` (light) | the object's new entry |
| `snapshot` | | `n`: a copy saved in `<shot folder>/.history/n.blend` |
| `restore` | `n` | the manifest after going back |
| `render_preview` | `out_dir`, `frame?`, `size?` (longest side, px) | `{frame, ids, table, objects}` (see below) |
| `render` | `out`, `frame_start?`, `frame_end?` | the MP4 path (H.264) |
| `run_python` | `code` | `{result}` (the value of a variable named `result`, if set) |
| `shutdown` | | `true`, then the bridge stops |

**A manifest entry:**
```json
{"id": "clay-pot", "role": "prop", "name": "Clay Pot", "type": "MESH", "parent": null,
 "location": [x,y,z], "rotation": [x,y,z], "scale": [x,y,z], "hidden": false,
 "animation": {"from": 1, "to": 120, "count": 3, "paths": ["location"]} | null,
 "materials": [{"name": "Terracotta", "color": [r,g,b,a] | null}]}
```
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
