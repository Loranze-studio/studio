#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Build Loranze.app (unsigned, this Mac's architecture): Blender 4.5 LTS, unmodified, is the app's engine; our
# launcher opens it with Loranze's bridge, whose core (Python, in Blender) puts the studio in its window. Node is
# only a build tool here (the studio's build): the app doesn't contain it.
#   scripts/build-mac-app.sh [out-dir]          (default: dist/)
# Blender: LORANZE_BLENDER_APP, else the pinned Blender 4.5 LTS from download.blender.org (checked against its
# official SHA-256), downloaded once into dist/.blender/.
set -e
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${1:-$ROOT/dist}
APP="$OUT/Loranze.app"
NODE_BIN=${LORANZE_NODE:-$(command -v node)}
[ -x "$NODE_BIN" ] || { echo "No node found to build the studio with (set LORANZE_NODE)" >&2; exit 1; }
command -v rsvg-convert >/dev/null || { echo "rsvg-convert is needed for the icon (brew install librsvg)" >&2; exit 1; }
SRC_BLENDER=$LORANZE_BLENDER_APP
if [ -z "$SRC_BLENDER" ]; then
  CACHE="$ROOT/dist/.blender"
  SRC_BLENDER="$CACHE/Blender.app"
  if [ ! -x "$SRC_BLENDER/Contents/MacOS/Blender" ]; then
    echo "· downloading Blender 4.5 LTS (about 400 MB, once)"
    python3 -I "$ROOT/scripts/get_blender.py" "$CACHE" >/dev/null
  fi
fi
[ -x "$SRC_BLENDER/Contents/MacOS/Blender" ] || { echo "No Blender at $SRC_BLENDER" >&2; exit 1; }

echo "· studio"
(cd "$ROOT/apps/studio" && ./node_modules/.bin/vite build >/dev/null)

echo "· Blender (engine)"
rm -rf "$APP"
mkdir -p "$OUT"
ditto "$SRC_BLENDER" "$APP"
rm -rf "$APP/Contents/_CodeSignature" "$APP/Contents/PlugIns"   # Blender's .blend Quick Look previewer stays Blender's

echo "· Loranze"
L="$APP/Contents/Resources/loranze"
mkdir -p "$L/apps/studio"
rsync -a "$ROOT/apps/studio/dist" "$L/apps/studio/"
rsync -a --exclude __pycache__ --exclude tests "$ROOT/blender" "$L/"
rsync -a "$ROOT/styles" "$ROOT/formats" "$L/"
rsync -a --exclude build --exclude '*.egg-info' --exclude .venv "$ROOT/vendor" "$L/"
cp "$ROOT/LICENSE" "$ROOT/NOTICE.md" "$ROOT/package.json" "$L/"

echo "· launcher"
mv "$APP/Contents/MacOS/Blender" "$APP/Contents/MacOS/engine"
cat > "$APP/Contents/MacOS/Loranze" <<'EOF'
#!/bin/sh
# Loranze's launcher: Loranze's own folder and Blender preferences, then the engine with the bridge.
C=$(cd "$(dirname "$0")/.." && pwd)
R="$C/Resources"
H=${LORANZE_HOME:-$HOME/Loranze}
mkdir -p "$H/logs" "$H/blender-config"
export LORANZE_APP=1 LORANZE_ROOT="$R/loranze"
export BLENDER_USER_CONFIG="$H/blender-config"
if [ ! -f "$H/blender-config/userpref.blend" ]; then   # first run: no splash, nothing kept from a session's toggles
  "$C/MacOS/engine" --background --factory-startup --python-expr "import bpy
p = bpy.context.preferences
p.view.show_splash = False
p.view.show_developer_ui = False
p.use_preferences_save = False
bpy.ops.wm.save_userpref()" >> "$H/logs/blender.log" 2>&1
fi
exec "$C/MacOS/engine" --window-maximized --python-expr \
  "import sys; sys.path.insert(0, '$R/loranze/blender'); import loranze_bridge; loranze_bridge.register()" \
  >> "$H/logs/blender.log" 2>&1
EOF
chmod +x "$APP/Contents/MacOS/Loranze"

echo "· icon"
T=$(mktemp -d)
mkdir "$T/Loranze.iconset"
for s in 16 32 128 256 512; do
  rsvg-convert -w $s -h $s "$ROOT/scripts/mac-icon.svg" -o "$T/Loranze.iconset/icon_${s}x${s}.png"
  rsvg-convert -w $((s*2)) -h $((s*2)) "$ROOT/scripts/mac-icon.svg" -o "$T/Loranze.iconset/icon_${s}x${s}@2x.png"
done
iconutil -c icns "$T/Loranze.iconset" -o "$APP/Contents/Resources/Loranze.icns"
rm -f "$APP/Contents/Resources/blender_icon.icns" "$APP/Contents/Resources/Blender_Legacy_Document_Icon.icns"
rm -r "$T"

echo "· Info.plist"
P="$APP/Contents/Info.plist"
plutil -replace CFBundleIconFile -string Loranze "$P"
plutil -remove CFBundleIconName "$P" 2>/dev/null || true
VER=$(python3 -c "import json; print(json.load(open('$ROOT/package.json')).get('version') or '0.1.0')")
plutil -replace CFBundleExecutable -string Loranze "$P"
plutil -replace CFBundleName -string Loranze "$P"
plutil -replace CFBundleDisplayName -string Loranze "$P"
plutil -replace CFBundleIdentifier -string studio.loranze.app "$P"
plutil -replace CFBundleShortVersionString -string "$VER" "$P"
plutil -replace CFBundleVersion -string "$VER" "$P"
plutil -replace CFBundleGetInfoString -string "Loranze $VER (built on Blender 4.5 LTS, GPL-3.0-or-later)" "$P"
plutil -remove CFBundleDocumentTypes "$P" 2>/dev/null || true   # .blend files stay Blender's
plutil -remove UTExportedTypeDeclarations "$P" 2>/dev/null || true

echo "· signing (ad hoc)"
codesign --force --sign - "$APP/Contents/MacOS/engine"
codesign --force --sign - "$APP"
du -sh "$APP" | sed 's/^/· done: /'
