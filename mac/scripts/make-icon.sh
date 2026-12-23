#!/usr/bin/env bash
# Rebuilds build/icon.png (via Electron) and build/icon.icns (via sips + iconutil).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ ! -x ./node_modules/electron/dist/Electron.app/Contents/MacOS/Electron ]; then
  echo "error: Electron runtime not found under node_modules/electron" >&2
  exit 1
fi

# Render the SVG to a 1024x1024 RGBA PNG.
env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/render-icon.js --no-sandbox --disable-gpu

SRC="$ROOT/build/icon.png"
ICONSET="$ROOT/build/icon.iconset"
ICNS="$ROOT/build/icon.icns"

if [ ! -f "$SRC" ]; then
  echo "error: build/icon.png was not produced" >&2
  exit 1
fi

rm -rf "$ICONSET"
mkdir -p "$ICONSET"
while read -r name px; do
  sips -z "$px" "$px" "$SRC" --out "$ICONSET/$name" >/dev/null
done <<'SIZES'
icon_16x16.png 16
icon_16x16@2x.png 32
icon_32x32.png 32
icon_32x32@2x.png 64
icon_128x128.png 128
icon_128x128@2x.png 256
icon_256x256.png 256
icon_256x256@2x.png 512
icon_512x512.png 512
icon_512x512@2x.png 1024
SIZES

iconutil -c icns "$ICONSET" -o "$ICNS"

echo "icon png: $SRC"
echo "icon icns: $ICNS"
echo "iconset: $ICONSET"
ls -la "$ICONSET"
