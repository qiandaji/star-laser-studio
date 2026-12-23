#!/usr/bin/env bash
# Build a double-clickable macOS .app for the current machine (ad-hoc signed).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/dist/StarLaser Studio.app"
mkdir -p "$ROOT/dist"
rm -rf "$APP"
cp -R "$ROOT/node_modules/electron/dist/Electron.app" "$APP"
rm -f "$APP/Contents/Resources/default_app.asar"
mv "$APP/Contents/MacOS/Electron" "$APP/Contents/MacOS/StarLaser Studio"
PLIST="$APP/Contents/Info.plist"
PB=/usr/libexec/PlistBuddy
$PB -c "Set :CFBundleExecutable StarLaser Studio" "$PLIST"
$PB -c "Set :CFBundleName StarLaser Studio" "$PLIST"
$PB -c "Set :CFBundleDisplayName StarLaser Studio" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleDisplayName string StarLaser Studio" "$PLIST"
$PB -c "Set :CFBundleIdentifier com.starlaser.studio" "$PLIST"
$PB -c "Set :CFBundleShortVersionString 1.0.0" "$PLIST" 2>/dev/null || true
APP_DIR="$APP/Contents/Resources/app"
mkdir -p "$APP_DIR"
cp "$ROOT/package.json" "$ROOT/main.js" "$ROOT/preload.js" "$ROOT/font-service.js" "$ROOT/project-store.js" "$ROOT/settings-store.js" "$APP_DIR/"
cp -R "$ROOT/renderer" "$APP_DIR/renderer"
cp -R "$ROOT/e2e" "$APP_DIR/e2e"
# native Bluetooth SPP bridge helper (compiled Swift binary)
if [ -f "$ROOT/native/bt-spp-bridge.swift" ] && command -v swiftc >/dev/null 2>&1; then
  if [ ! -x "$ROOT/native/bt-spp-bridge" ] || [ "$ROOT/native/bt-spp-bridge.swift" -nt "$ROOT/native/bt-spp-bridge" ]; then
    swiftc -O "$ROOT/native/bt-spp-bridge.swift" -o "$ROOT/native/bt-spp-bridge"
  fi
fi
if [ -f "$ROOT/native/bt-spp-bridge" ]; then
  mkdir -p "$APP_DIR/native"
  cp "$ROOT/native/bt-spp-bridge" "$APP_DIR/native/bt-spp-bridge"
  chmod +x "$APP_DIR/native/bt-spp-bridge"
fi
# app icon (bundled icns + runtime PNG used for the dock in dev/e2e)
mkdir -p "$APP_DIR/build"
cp "$ROOT/build/icon.png" "$APP_DIR/build/icon.png"
cp "$ROOT/build/icon.icns" "$APP/Contents/Resources/icon.icns"
$PB -c "Set :CFBundleIconFile icon.icns" "$PLIST" 2>/dev/null || $PB -c "Add :CFBundleIconFile string icon.icns" "$PLIST"
# production dependencies only (from the installed tree)
cd "$ROOT"
NODE_BIN="${NODE_BIN:-node}"
"$NODE_BIN" -e '
const { execFileSync } = require("child_process");
const fs = require("fs"); const path = require("path");
const root = process.cwd();
const dest = process.argv[1];
const out = execFileSync("npm", ["ls", "--omit=dev", "--parseable", "--all"], { cwd: root, encoding: "utf8", env: Object.assign({}, process.env, { PATH: path.dirname(process.execPath) + ":" + process.env.PATH }) });
let n = 0;
for (const line of out.split(/\r?\n/)) {
  const p = line.trim(); if (!p) continue;
  const rel = path.relative(root, p);
  if (!rel || rel.startsWith("..") || !rel.startsWith("node_modules")) continue;
  const src = path.join(root, rel); if (!fs.existsSync(src)) continue;
  const dst = path.join(dest, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, dereference: false }); n++;
}
console.log("copied production module dirs:", n);
' "$APP_DIR"
# ad-hoc sign so Apple Silicon will launch the modified bundle
codesign --force --deep --sign - "$APP" >/dev/null
echo "built: $APP"
du -sh "$APP"
