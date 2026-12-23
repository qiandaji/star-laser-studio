'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const FILES = {
  library: 'renderer/js/ui/library.js',
  grblConfig: 'renderer/js/ui/grbl-config.js',
  customButtons: 'renderer/js/ui/custom-buttons.js',
  css: 'renderer/css/dialogs.css'
};

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }

function loadInSandbox(rel, sandbox) {
  const src = read(rel);
  const context = vm.createContext(sandbox || {});
  new vm.Script(src, { filename: rel }).runInContext(context);
  return context;
}

test('all four UI files exist and are non-empty', () => {
  for (const rel of Object.values(FILES)) {
    const full = path.join(ROOT, rel);
    assert.ok(fs.existsSync(full), 'missing ' + rel);
    const lines = read(rel).split('\n').length;
    assert.ok(lines > 5, rel + ' should have content');
  }
});

test('scripts compile as classic scripts (no syntax errors)', () => {
  for (const key of ['library', 'grblConfig', 'customButtons']) {
    const rel = FILES[key];
    assert.doesNotThrow(() => new vm.Script(read(rel), { filename: rel }), rel + ' syntax');
  }
});

test('renderer UI scripts use no Node APIs and no innerHTML', () => {
  for (const key of ['library', 'grblConfig', 'customButtons']) {
    const src = read(FILES[key]);
    assert.doesNotMatch(src, /\brequire\s*\(/, FILES[key] + ' must not call require()');
    assert.doesNotMatch(src, /\bprocess\./, FILES[key] + ' must not use process');
    assert.doesNotMatch(src, /\.innerHTML\b/, FILES[key] + ' must not use innerHTML');
  }
});

test('each module exposes the frozen SL global through the UMD wrapper', () => {
  const libCtx = loadInSandbox(FILES.library, { SL: {}, laserAPI: {} });
  assert.equal(typeof libCtx.SL.ProjectLibrary.open, 'function');

  const cfgCtx = loadInSandbox(FILES.grblConfig, { SL: {} });
  assert.equal(typeof cfgCtx.SL.GrblConfigDialog.open, 'function');

  const btnCtx = loadInSandbox(FILES.customButtons, { SL: {} });
  assert.equal(typeof btnCtx.SL.CustomButtonsPanel.render, 'function');
});

test('CommonJS require returns the same module shape', () => {
  const lib = require(path.join(ROOT, FILES.library));
  const cfg = require(path.join(ROOT, FILES.grblConfig));
  const btn = require(path.join(ROOT, FILES.customButtons));
  assert.equal(typeof lib.ProjectLibrary.open, 'function');
  assert.equal(typeof cfg.GrblConfigDialog.open, 'function');
  assert.equal(typeof btn.CustomButtonsPanel.render, 'function');
});

test('ProjectLibrary source covers required texts and projects API', () => {
  const src = read(FILES.library);
  for (const needle of ['项目库', '还没有保存的项目', '仅收藏', '导入', '刷新', '打开', '导出', '删除',
    'laserAPI', 'projects', 'setFavorite', 'formatDate', 'onLoad', 'confirm']) {
    assert.ok(src.includes(needle), 'library.js missing ' + needle);
  }
});

test('GrblConfigDialog describes all common GRBL settings', () => {
  const src = read(FILES.grblConfig);
  const described = new Map();
  for (const m of src.matchAll(/^\s{4}(\d+):\s*'([^']*)'/gm)) described.set(Number(m[1]), m[2]);
  const expected = [0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 20, 21, 22, 23, 24, 25, 26, 27, 30, 31, 32,
    100, 101, 102, 110, 111, 112, 120, 121, 122, 130, 131, 132];
  for (const n of expected) {
    assert.ok(described.has(n) && described.get(n).length > 0, 'missing description for $' + n);
  }
  assert.match(described.get(30), /激光功率/);
  assert.match(described.get(30), /S 上限/);
  for (const needle of ['读取', '写入修改', '导出', '导入', '关闭', 'onWrite', 'onReadAll', 'onImport', 'onExport', 'setRows']) {
    assert.ok(src.includes(needle), 'grbl-config.js missing ' + needle);
  }
});

test('GrblConfigDialog.open returns {close, setRows} handle', () => {
  const src = read(FILES.grblConfig);
  assert.match(src, /return\s*\{\s*close\s*:\s*close\s*,\s*setRows\s*:\s*setRows\s*\}\s*;/);
});

test('CustomButtonsPanel source covers required texts and callbacks', () => {
  const src = read(FILES.customButtons);
  for (const needle of ['还没有自定义按钮', 'getButtons', 'setButtons', 'send', '删除', '添加', 'G-code', 'sl-cbtn']) {
    assert.ok(src.includes(needle), 'custom-buttons.js missing ' + needle);
  }
});

test('dialogs.css rules are scoped under sl-lib / sl-cfg / sl-cbtn', () => {
  const css = read(FILES.css).replace(/\/\*[\s\S]*?\*\//g, '');
  const selectors = [...css.matchAll(/([^{}]+)\{/g)].map(m => m[1].trim());
  assert.ok(selectors.length >= 20, 'expected a full stylesheet, got ' + selectors.length + ' rules');
  for (const group of selectors) {
    for (const part of group.split(',')) {
      const sel = part.trim();
      assert.ok(/^\.sl-(lib|cfg|cbtn)[\w-]*/.test(sel), 'unscoped selector: ' + sel);
    }
  }
  for (const prefix of ['.sl-lib-card', '.sl-cfg-table', '.sl-cbtn-row']) {
    assert.ok(css.includes(prefix), 'missing ' + prefix);
  }
  for (const v of ['--bg', '--panel', '--panel-2', '--border', '--border-soft', '--text', '--muted',
    '--accent', '--accent-2', '--danger', '--ok', '--input-bg']) {
    assert.ok(css.includes('var(' + v + ')'), 'dialogs.css should use var(' + v + ')');
  }
});

test('index.html wires dialogs.css and the three UI scripts', () => {
  const html = read('renderer/index.html');
  for (const needle of ['css/dialogs.css', 'js/ui/library.js', 'js/ui/grbl-config.js', 'js/ui/custom-buttons.js']) {
    assert.ok(html.includes(needle), 'index.html missing ' + needle);
  }
});
