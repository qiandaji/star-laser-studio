'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { SerialPort } = require('serialport');
const { spawn } = require('child_process');
const FontService = require('./font-service');
const ProjectStore = require('./project-store');
const SettingsStore = require('./settings-store');

if (process.env.STARLASER_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.STARLASER_USER_DATA));
}
app.setName('StarLaserStudio');

let mainWindow = null;
const APP_ICON = path.join(__dirname, 'build', 'icon.png');
let port = null;
let fonts = null;
let projects = null;
let settings = null;

function send(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380, height: 880, minWidth: 1120, minHeight: 700,
    backgroundColor: '#1e2125',
    icon: fs.existsSync(APP_ICON) ? APP_ICON : undefined,
    title: '星光激光雕刻 Studio',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', () => { try { if (port && port.isOpen) port.write(Buffer.from('M5\n'), () => {}); } catch (e) { /* ignore */ } });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (process.env.STARLASER_E2E === '1' || process.env.STARLASER_E2E_BT === '1') {
    mainWindow.webContents.on('console-message', (...args) => {
      const ev = args[0];
      if (ev && ev.message) { console.log('[renderer-console:' + ev.level + ']', ev.message); return; }
      const [e, level, message, line, sourceId] = args;
      console.log('[renderer-console:' + level + ']', message, sourceId + ':' + line);
    });
    mainWindow.webContents.once('did-finish-load', async () => {
      try {
        const outDir = process.env.STARLASER_E2E_OUT || path.join(__dirname, process.env.STARLASER_E2E_BT === '1' ? 'e2e-out-bt' : 'e2e-out');
        if (process.env.STARLASER_E2E_BT === '1') {
          const bt = require('./e2e/e2e-bt-real');
          await bt.run(mainWindow, outDir);
        } else {
          const e2e = require('./e2e/e2e-main');
          await e2e.run(mainWindow, outDir);
        }
      } catch (err) { console.error('[e2e-fatal]', err); process.exitCode = 1; }
      finally { setTimeout(() => app.quit(), 200); }
    });
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ label: app.name, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
    { label: '窗口', submenu: [{ role: 'minimize', label: '最小化' }, { role: 'zoom', label: '缩放' }, { role: 'toggleDevTools', label: '开发者工具' }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function closePort() {
  if (!port) return;
  const p = port; port = null;
  if (p.isOpen) {
    // Best-effort laser-off before the link goes away (focus mode can leave M3 latched).
    const wrote = await new Promise((resolve) => { try { p.write(Buffer.from('M5\n'), () => resolve(true)); } catch (e) { resolve(false); } });
    if (wrote) await new Promise((r) => setTimeout(r, 120));
  }
  await new Promise((resolve) => { try { if (p.isOpen) p.close(() => resolve()); else resolve(); } catch (e) { resolve(); } });
}

// macOS exposes Bluetooth SPP devices as /dev/cu.* nodes, but those TTY-open
// paths do not carry data on this platform. For Bluetooth ports we talk to the
// paired device through a small IOBluetooth helper that owns an RFCOMM channel.
function isBluetoothPort(p) {
  const base = String(p || '').split('/').pop().replace(/^(cu|tty)\./, '');
  return /(doiot|spp|bluetooth|rfcomm)/i.test(base);
}

function btBridgePath() {
  const candidates = [
    path.join(__dirname, 'native', 'bt-spp-bridge'),
    path.join(process.resourcesPath || '', 'app', 'native', 'bt-spp-bridge')
  ];
  return candidates.find((c) => c && fs.existsSync(c)) || candidates[0];
}

function makeBtWrapper(child) {
  let closed = false;
  let closeCb = null;
  let closeTimer = null;
  const done = () => {
    if (closed) return;
    closed = true;
    if (closeTimer) clearTimeout(closeTimer);
    const cb = closeCb; closeCb = null;
    if (cb) cb();
  };
  child.once('exit', done);
  return {
    get isOpen() { return !closed; },
    write(buf, cb) {
      if (closed || !child.stdin.writable) { if (cb) cb(new Error('蓝牙连接已关闭')); return; }
      child.stdin.write(buf, (err) => { if (cb) cb(err || null); });
    },
    drain(cb) { if (cb) cb(); },
    close(cb) {
      if (closed) { if (cb) cb(); return; }
      closeCb = cb || null;
      try { child.stdin.end(); } catch (_) {}
      const t = setTimeout(() => { try { child.kill('SIGTERM'); } catch (_) {} }, 700);
      if (t.unref) t.unref();
      closeTimer = setTimeout(done, 1500);
      if (closeTimer.unref) closeTimer.unref();
    }
  };
}

function openBtBridge(p) {
  return new Promise((resolve) => {
    const bin = btBridgePath();
    if (!bin || !fs.existsSync(bin)) { resolve({ ok: false, error: '蓝牙桥接程序缺失（native/bt-spp-bridge），请重新构建应用' }); return; }
    const device = path.basename(String(p || '')).replace(/^(cu|tty)\./, '');
    let child;
    try { child = spawn(bin, [device, '1'], { stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (err) { resolve({ ok: false, error: err.message }); return; }

    let settled = false;
    let wrapper = null;
    let errBuf = '';
    let lastLine = '';
    const finish = (res) => { if (settled) return; settled = true; clearTimeout(timer); resolve(res); };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch (_) {}
      finish({ ok: false, error: '蓝牙连接超时：' + (lastLine || '未收到就绪信号') });
    }, 15000);

    child.stderr.on('data', (d) => {
      errBuf += d.toString();
      let idx;
      while ((idx = errBuf.indexOf('\n')) >= 0) {
        const line = errBuf.slice(0, idx).trim(); errBuf = errBuf.slice(idx + 1);
        if (!line) continue;
        lastLine = line.replace(/^\[bt-spp [0-9.]+\]\s*/, '');
        if (!settled && /\bREADY\b/.test(lastLine)) {
          wrapper = makeBtWrapper(child);
          port = wrapper;
          finish({ ok: true });
        }
      }
    });
    child.stdout.on('data', (buf) => send('serial:data', buf.toString('latin1')));
    child.on('error', (err) => { if (!settled) finish({ ok: false, error: '无法启动蓝牙桥接程序：' + err.message }); });
    child.on('exit', (code) => {
      if (!settled) { finish({ ok: false, error: '蓝牙连接失败：' + (lastLine || ('exit ' + code)) }); return; }
      if (port === wrapper) { port = null; send('serial:close'); }
    });
  });
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({ name: app.getName(), version: app.getVersion(), platform: process.platform, userData: app.getPath('userData'), electron: process.versions.electron }));

  ipcMain.handle('serial:list', async () => {
    const meta = new Map();
    try {
      for (const p of await SerialPort.list()) {
        const base = p.path.split('/').pop().replace(/^(cu|tty)\./, '');
        meta.set(base, { manufacturer: p.manufacturer || '', serialNumber: p.serialNumber || '', vendorId: p.vendorId || '', productId: p.productId || '' });
      }
    } catch (e) { /* ignore */ }
    const byBase = new Map();
    try {
      for (const f of fs.readdirSync('/dev')) {
        const m = /^(cu|tty)\.(.+)$/.exec(f);
        if (!m) continue;
        const prev = byBase.get(m[2]);
        if (!prev || (m[1] === 'cu' && prev.kind === 'tty')) byBase.set(m[2], { path: '/dev/' + f, kind: m[1] });
      }
    } catch (e) { /* ignore */ }
    const list = [...byBase.entries()].map(([base, v]) => Object.assign({ path: v.path, kind: v.kind }, meta.get(base) || {}));
    const score = (s) => (/cu\./.test(s) ? 0 : 1) + (/bluetooth|doiot|incoming|SPP/i.test(s) ? 4 : 0) + (/(debug-console|wlan-debug)/.test(s) ? 8 : 0);
    list.sort((a, b) => score(a.path) - score(b.path) || a.path.localeCompare(b.path));
    return list;
  });

  ipcMain.handle('serial:open', async (e, { path: p, baudRate } = {}) => {
    await closePort();
    if (isBluetoothPort(p)) return await openBtBridge(p);
    return await new Promise((resolve) => {
      let settled = false;
      let sp;
      try {
        sp = new SerialPort({ path: p, baudRate: Number(baudRate) || 115200, autoOpen: true });
      } catch (err) { resolve({ ok: false, error: err.message }); return; }
      const onOpen = () => { if (settled) return; settled = true; port = sp; attachPort(sp); resolve({ ok: true }); };
      sp.once('open', onOpen);
      sp.once('error', (err) => { if (!settled) { settled = true; resolve({ ok: false, error: err.message }); try { sp.close(); } catch (_) {} } else { send('serial:error', err.message); } });
    });
  });

  async function attachPort(sp) {
    sp.on('data', (buf) => send('serial:data', buf.toString('latin1')));
    sp.on('close', () => { if (port === sp) { port = null; send('serial:close'); } });
    sp.on('error', (err) => send('serial:error', err.message));
  }
  function attachPortSync(sp) { attachPort(sp); }

  ipcMain.handle('serial:close', async () => { await closePort(); return { ok: true }; });
  ipcMain.handle('serial:write', async (e, payload = {}) => {
    if (!port || !port.isOpen) return { ok: false, error: '串口未连接' };
    let buf;
    try { buf = payload.bytes ? Buffer.from(payload.bytes) : Buffer.from(String(payload.text || ''), 'latin1'); } catch (err) { return { ok: false, error: err.message }; }
    return await new Promise((resolve) => {
      port.write(buf, (err) => { if (err) { resolve({ ok: false, error: err.message }); return; } port.drain(() => resolve({ ok: true })); });
    });
  });

  ipcMain.handle('dialog:open-image', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp'] }] });
    if (r.canceled || !r.filePaths.length) return null;
    const p = r.filePaths[0];
    const ext = path.extname(p).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : ext === '.bmp' ? 'image/bmp' : ext === '.webp' ? 'image/webp' : 'image/png';
    const b = fs.readFileSync(p);
    return { name: path.basename(p), dataUrl: 'data:' + mime + ';base64,' + b.toString('base64') };
  });
  ipcMain.handle('dialog:open-gcode', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: 'G-code', extensions: ['gcode', 'nc', 'ngc', 'txt'] }] });
    if (r.canceled || !r.filePaths.length) return null;
    return { name: path.basename(r.filePaths[0]), text: fs.readFileSync(r.filePaths[0], 'utf8') };
  });
  ipcMain.handle('dialog:open-svg', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: 'SVG', extensions: ['svg'] }] });
    if (r.canceled || !r.filePaths.length) return null;
    return { name: path.basename(r.filePaths[0]), text: fs.readFileSync(r.filePaths[0], 'utf8') };
  });
  ipcMain.handle('dialog:save-gcode', async (e, { text, defaultName } = {}) => {
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: defaultName || 'engrave.gcode', filters: [{ name: 'G-code', extensions: ['gcode', 'nc'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.writeFileSync(r.filePath, String(text || ''), 'utf8');
    return { path: r.filePath };
  });

  // projects
  ipcMain.handle('projects:list', () => projects.list());
  ipcMain.handle('projects:get', (e, { id }) => projects.get(id));
  ipcMain.handle('projects:save', (e, { project }) => projects.save(project));
  ipcMain.handle('projects:delete', (e, { id }) => projects.delete(id));
  ipcMain.handle('projects:set-favorite', (e, { id, favorite }) => projects.setFavorite(id, favorite));
  ipcMain.handle('projects:export', async (e, { id }) => {
    const r = await dialog.showSaveDialog(mainWindow, { defaultPath: (id || 'project') + '.slaser', filters: [{ name: '星光雕刻项目', extensions: ['slaser'] }] });
    if (r.canceled || !r.filePath) return null;
    projects.export(id, r.filePath);
    return { path: r.filePath };
  });
  ipcMain.handle('projects:import', async () => {
    const r = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: '星光雕刻项目', extensions: ['slaser', 'json'] }] });
    if (r.canceled || !r.filePaths.length) return null;
    return projects.import(r.filePaths[0]);
  });

  // fonts
  ipcMain.handle('fonts:list', async () => { try { return await fonts.listFonts(); } catch (e) { return { ok: false, families: [], count: 0, error: e.message }; } });
  ipcMain.handle('fonts:shape', async (e, args) => {
    try { return fonts.shapeText(args); } catch (err) { return { ok: false, error: err.message }; }
  });

  // settings
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:save', (e, { settings: s } = {}) => { settings.save(s || {}); return { ok: true }; });
}

app.whenReady().then(() => {
  const ud = app.getPath('userData');
  fs.mkdirSync(ud, { recursive: true });
  fonts = FontService.create({ cacheDir: ud, appData: ud });
  projects = new ProjectStore(path.join(ud, 'projects'));
  settings = new SettingsStore(path.join(ud, 'settings.json'));
  registerIpc();
  buildAppMenu();
  if (process.platform === 'darwin' && app.dock && fs.existsSync(APP_ICON)) {
    try { app.dock.setIcon(APP_ICON); } catch (e) { /* icon is optional */ }
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

let quittingAfterClose = false;
app.on('before-quit', (e) => {
  if (quittingAfterClose || !port) return;
  e.preventDefault();
  quittingAfterClose = true;
  closePort().catch(() => {}).finally(() => app.quit());
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });