'use strict';
// Renders build/icon.svg to build/icon.png (1024x1024 RGBA) using Electron offscreen browser.
// Run: env -u ELECTRON_RUN_AS_NODE ./node_modules/.bin/electron scripts/render-icon.js --no-sandbox --disable-gpu
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SVG_PATH = path.join(ROOT, 'build', 'icon.svg');
const OUT_PATH = path.join(ROOT, 'build', 'icon.png');
const SIZE = 1024;

function fail(err) {
  console.error('render-icon failed:', (err && err.stack) || err);
  process.exit(1);
}

app.commandLine.appendSwitch('force-color-profile', 'srgb');

app.whenReady().then(async () => {
  try {
    const svg = fs.readFileSync(SVG_PATH, 'utf8');
    const html = [
      '<!doctype html><html><head><meta charset="utf-8">',
      '<style>',
      'html,body{margin:0;padding:0;width:1024px;height:1024px;background:transparent;overflow:hidden;}',
      'body>svg{display:block;width:1024px;height:1024px;}',
      '</style></head><body>',
      svg,
      '</body></html>'
    ].join('\n');
    const win = new BrowserWindow({
      width: SIZE,
      height: SIZE,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      webPreferences: {
        offscreen: true,
        backgroundThrottling: false,
        contextIsolation: true,
        sandbox: false,
      },
    });
    win.webContents.setFrameRate(30);
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    // Give the compositor a moment to rasterize the SVG and its filters.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const captured = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE });
    const size = captured.getSize();
    const png = (size.width === SIZE && size.height === SIZE)
      ? captured.toPNG()
      : captured.resize({ width: SIZE, height: SIZE, quality: 'best' }).toPNG();
    fs.writeFileSync(OUT_PATH, png);
    const width = png.readUInt32BE(16);
    const height = png.readUInt32BE(20);
    console.log('rendered ' + OUT_PATH + ' ' + width + 'x' + height + ' colorType=' + png[25] + ' bytes=' + png.length);
    win.destroy();
    app.quit();
    setTimeout(() => process.exit(0), 50);
  } catch (err) {
    fail(err);
  }
});
