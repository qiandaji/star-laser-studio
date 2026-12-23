'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const fontkit = require('fontkit');

const FONT_EXTS = /\.(ttf|otf|ttc|otc)$/i;
const CACHE_FILE = 'fonts-cache.json';
const MAX_FONT_CACHE = 16;
const MAX_SHAPE_CACHE = 32;

function defaultCacheDir() {
  if (process.env.STARLASER_USER_DATA) return path.resolve(process.env.STARLASER_USER_DATA);
  return path.join(os.homedir(), 'Library', 'Application Support', 'StarLaserStudio');
}

function readAppKitFamilies() {
  if (process.platform !== 'darwin') return [];
  const script = [
    "ObjC.import('AppKit');",
    'var list = ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies);',
    "list ? list.join('\\n') : ''"
  ].join(' ');
  try {
    const out = cp.execFileSync('osascript', ['-l', 'JavaScript', '-e', script], {
      timeout: 8000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore']
    });
    return String(out || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  } catch (e) {
    return [];
  }
}

function fontDirs() {
  const dirs = ['/System/Library/Fonts', '/Library/Fonts', path.join(os.homedir(), 'Library', 'Fonts')];
  try {
    const assets = '/System/Library/AssetsV2';
    for (const name of fs.readdirSync(assets)) {
      if (/font/i.test(name)) dirs.push(path.join(assets, name));
    }
  } catch (e) { /* AssetsV2 不可用时忽略 */ }
  return dirs;
}

function collectFontFiles(dirs) {
  const files = [];
  const seenFiles = new Set();
  const seenDirs = new Set();
  function walk(dir, depth) {
    if (depth > 8) return;
    let realDir;
    try { realDir = fs.realpathSync(dir); } catch (e) { return; }
    if (seenDirs.has(realDir)) return;
    seenDirs.add(realDir);
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      let isDir = ent.isDirectory();
      let isFile = ent.isFile();
      if (ent.isSymbolicLink()) {
        try { const st = fs.statSync(full); isDir = st.isDirectory(); isFile = st.isFile(); } catch (e) { continue; }
      }
      if (isDir) { walk(full, depth + 1); continue; }
      if (!isFile || !FONT_EXTS.test(ent.name)) continue;
      try {
        const realFile = fs.realpathSync(full);
        if (seenFiles.has(realFile)) continue;
        seenFiles.add(realFile);
        files.push(full);
      } catch (e) { /* 忽略无法解析路径的文件 */ }
    }
  }
  for (const dir of dirs) walk(dir, 0);
  return files;
}

function scanFontFiles() {
  try { fontkit.logErrors = false; } catch (e) { /* ignore */ }
  const found = new Map();
  for (const file of collectFontFiles(fontDirs())) {
    let opened;
    try { opened = fontkit.openSync(file); } catch (e) { continue; }
    let fonts = [opened];
    if (opened && Array.isArray(opened.fonts) && opened.fonts.length) fonts = opened.fonts;
    for (const font of fonts) {
      let family = '';
      try { family = font && typeof font.familyName === 'string' ? font.familyName.trim() : ''; } catch (e) { family = ''; }
      if (!family || family.startsWith('.')) continue;
      if (!found.has(family)) found.set(family, file);
    }
  }
  return found;
}

function readCache(cacheFile) {
  try {
    if (!cacheFile || !fs.existsSync(cacheFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (!parsed || !Array.isArray(parsed.families)) return null;
    const families = [];
    for (const item of parsed.families) {
      if (!item || typeof item.family !== 'string' || !item.family) return null;
      if (item.path !== null && item.path !== undefined && typeof item.path !== 'string') return null;
      families.push({ family: item.family, path: typeof item.path === 'string' && item.path ? item.path : null });
    }
    return families;
  } catch (e) {
    return null;
  }
}

function writeCache(cacheFile, families) {
  if (!cacheFile) return;
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmp = cacheFile + '.' + process.pid + '.' + Date.now() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify({ families }), 'utf8');
      fs.renameSync(tmp, cacheFile);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    }
  } catch (e) { /* 缓存写入失败不影响结果 */ }
}

function convertCommands(commands) {
  const out = [];
  if (!Array.isArray(commands)) return out;
  for (const cmd of commands) {
    if (!cmd) continue;
    const name = cmd.command;
    const args = cmd.args || [];
    if (name === 'moveTo') out.push(['M', args[0], args[1]]);
    else if (name === 'lineTo') out.push(['L', args[0], args[1]]);
    else if (name === 'quadraticCurveTo') out.push(['Q', args[0], args[1], args[2], args[3]]);
    else if (name === 'bezierCurveTo') out.push(['C', args[0], args[1], args[2], args[3], args[4], args[5]]);
    else if (name === 'closePath') out.push(['Z']);
  }
  return out;
}

function pickFont(candidates, text) {
  if (candidates.length === 1) return candidates[0];
  const cps = [];
  const seen = new Set();
  for (const ch of String(text || '')) {
    const cp = ch.codePointAt(0);
    if (cp <= 32 || seen.has(cp)) continue;
    seen.add(cp);
    cps.push(cp);
  }
  if (!cps.length) return candidates[0];
  let best = candidates[0];
  let bestScore = -1;
  for (const font of candidates) {
    let score = 0;
    for (const cp of cps) {
      try {
        const g = font.glyphForCodePoint(cp);
        if (g && g.id !== 0) score++;
      } catch (e) { /* ignore */ }
    }
    if (score > bestScore) { bestScore = score; best = font; }
  }
  return best;
}

function create(opts = {}) {
  const cacheDir = opts.cacheDir || opts.appData || defaultCacheDir();
  const cacheFile = cacheDir ? path.join(cacheDir, CACHE_FILE) : null;
  const service = {
    cacheDir,
    cacheFile,
    _families: null,
    _fonts: new Map(),
    _shapeCache: new Map(),

    _loadCandidates(fontPath) {
      if (this._fonts.has(fontPath)) {
        const list = this._fonts.get(fontPath);
        this._fonts.delete(fontPath);
        this._fonts.set(fontPath, list);
        return list;
      }
      const opened = fontkit.openSync(fontPath);
      const list = opened && Array.isArray(opened.fonts) && opened.fonts.length ? opened.fonts.slice() : [opened];
      if (!list.length || typeof list[0].layout !== 'function') throw new Error('无法解析字体文件: ' + fontPath);
      this._fonts.set(fontPath, list);
      if (this._fonts.size > MAX_FONT_CACHE) this._fonts.delete(this._fonts.keys().next().value);
      return list;
    },

    listFonts({ force = false } = {}) {
      try {
        if (!force) {
          if (this._families) return this._snapshot(this._families);
          const cached = readCache(this.cacheFile);
          if (cached) { this._families = cached; return this._snapshot(cached); }
        }
        const found = scanFontFiles();
        for (const raw of readAppKitFamilies()) {
          const family = raw.trim();
          if (!family || family.startsWith('.')) continue;
          if (!found.has(family)) found.set(family, null);
        }
        const families = [...found.entries()]
          .map(([family, p]) => ({ family, path: p || null }))
          .sort((a, b) => a.family.localeCompare(b.family));
        this._families = families;
        writeCache(this.cacheFile, families);
        return this._snapshot(families);
      } catch (err) {
        return { ok: false, families: [], count: 0, error: err && err.message ? err.message : String(err) };
      }
    },

    _snapshot(families) {
      return {
        ok: true,
        families: families.map((f) => ({ family: f.family, path: f.path })),
        count: families.length
      };
    },

    shapeText({ text, fontPath } = {}) {
      try {
        if (typeof text !== 'string') return { ok: false, error: 'text 必须为字符串' };
        if (typeof fontPath !== 'string' || !fontPath.trim()) return { ok: false, error: 'fontPath 不能为空' };
        const key = fontPath + '\u0000' + text;
        const cached = this._shapeCache.get(key);
        if (cached) {
          this._shapeCache.delete(key);
          this._shapeCache.set(key, cached);
          return cached;
        }
        const candidates = this._loadCandidates(fontPath);
        const font = pickFont(candidates, text);
        const lines = text.split(/\r\n|\r|\n/).map((line) => {
          const run = font.layout(line);
          const glyphs = (run.glyphs || []).map((g) => {
            let commands = [];
            try { commands = convertCommands(g.path ? g.path.commands : []); } catch (e) { commands = []; }
            return { commands, advance: Number(g.advanceWidth) || 0 };
          });
          return { glyphs };
        });
        const shaped = {
          ok: true,
          unitsPerEm: font.unitsPerEm,
          ascent: font.ascent,
          descent: font.descent,
          lineGap: font.lineGap,
          lines
        };
        this._shapeCache.set(key, shaped);
        if (this._shapeCache.size > MAX_SHAPE_CACHE) this._shapeCache.delete(this._shapeCache.keys().next().value);
        return shaped;
      } catch (err) {
        return { ok: false, error: err && err.message ? err.message : String(err) };
      }
    },

    invalidate() {
      this._families = null;
      this._fonts.clear();
      this._shapeCache.clear();
      try { if (this.cacheFile && fs.existsSync(this.cacheFile)) fs.unlinkSync(this.cacheFile); } catch (e) { /* ignore */ }
    }
  };
  return service;
}

const defaultService = create();

module.exports = {
  create,
  listFonts: (opts) => defaultService.listFonts(opts),
  shapeText: (args) => defaultService.shapeText(args),
  invalidate: () => defaultService.invalidate()
};
