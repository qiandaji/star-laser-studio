'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const FontService = require('../font-service');
const ProjectStore = require('../project-store');
const SettingsStore = require('../settings-store');

function makeTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'slaser-test-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ } });
  return dir;
}

function sampleProject(extra) {
  return {
    name: '测试项目',
    version: 1,
    thumbnail: 'data:image/png;base64,AAAA',
    elements: [
      { id: 'el-1', type: 'text', name: '文字', text: '星光', fontFamily: 'Heiti SC', fontPath: '/tmp/f.ttc', sizeMm: 10, x: 0, y: 0 },
      { id: 'el-2', type: 'image', name: '图片', dataUrl: 'data:image/png;base64,BBBB', widthPx: 10, heightPx: 10, x: 0, y: 0 }
    ],
    settings: { powerPct: 80, sMin: 0, sMax: 1000, feed: 1000, travelFeed: 3000, laserOn: 'M4', laserOff: 'M5' },
    ...(extra || {})
  };
}

const CMD_ARITY = { M: 3, L: 3, Q: 5, C: 7, Z: 1 };

function verifyCommands(glyph) {
  assert.ok(Array.isArray(glyph.commands), 'commands 应为数组');
  assert.equal(typeof glyph.advance, 'number');
  for (const cmd of glyph.commands) {
    assert.ok(Array.isArray(cmd), 'command 应为数组: ' + JSON.stringify(cmd));
    const op = cmd[0];
    assert.ok(Object.prototype.hasOwnProperty.call(CMD_ARITY, op), '未知命令: ' + op);
    assert.equal(cmd.length, CMD_ARITY[op], '命令参数个数错误: ' + JSON.stringify(cmd));
    for (let i = 1; i < cmd.length; i++) assert.equal(typeof cmd[i], 'number');
  }
}

test('settings-store: get/save/patch 与损坏文件回退', (t) => {
  const dir = makeTmp(t, 'slaser-settings-');
  const file = path.join(dir, 'settings.json');
  const store = new SettingsStore(file);

  assert.deepEqual(store.get(), {});
  assert.deepEqual(store.save({ powerPct: 80, feed: 1000 }), { ok: true });
  assert.deepEqual(store.get(), { powerPct: 80, feed: 1000 });

  const merged = store.patch({ powerPct: 60, laserOn: 'M3' });
  assert.deepEqual(merged, { powerPct: 60, feed: 1000, laserOn: 'M3' });
  assert.deepEqual(store.get(), merged);

  assert.deepEqual(new SettingsStore(path.join(dir, 'sub', 'deep.json')).get(), {});

  fs.writeFileSync(file, '{ not json', 'utf8');
  assert.deepEqual(store.get(), {});
  assert.deepEqual(store.save({ ok: 1 }), { ok: true });
  assert.deepEqual(store.get(), { ok: 1 });

  const leftovers = fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('project-store: save/get/list 摘要与字段保留', (t) => {
  const dir = makeTmp(t, 'slaser-projects-');
  const store = new ProjectStore(dir);
  assert.equal(store.get('missing-id'), null);

  const project = sampleProject();
  const saved = store.save(project);
  assert.equal(typeof saved.id, 'string');
  assert.match(saved.id, /^[A-Za-z0-9_-]+$/);
  assert.ok(!Number.isNaN(Date.parse(saved.updatedAt)));
  assert.ok(fs.existsSync(path.join(dir, saved.id + '.slaser.json')));

  const loaded = store.get(saved.id);
  assert.equal(loaded.id, saved.id);
  assert.equal(loaded.name, '测试项目');
  assert.equal(loaded.elements.length, 2);
  assert.ok(loaded.createdAt);

  const createdAt = loaded.createdAt;
  const second = store.save({ ...loaded, name: '改名项目' });
  assert.equal(second.id, saved.id);
  const reloaded = store.get(saved.id);
  assert.equal(reloaded.name, '改名项目');
  assert.equal(reloaded.createdAt, createdAt);

  store.setFavorite(saved.id, true);
  assert.deepEqual(store.setFavorite(saved.id, true), { ok: true });

  const list = store.list();
  assert.equal(list.length, 1);
  const summary = list[0];
  assert.deepEqual(Object.keys(summary).sort(), ['createdAt', 'elementCount', 'favorite', 'id', 'name', 'size', 'thumbnail', 'updatedAt']);
  assert.equal(summary.id, saved.id);
  assert.equal(summary.name, '改名项目');
  assert.equal(summary.favorite, true);
  assert.equal(summary.elementCount, 2);
  assert.equal(summary.thumbnail, 'data:image/png;base64,AAAA');
  assert.ok(summary.size > 0);
  assert.equal('elements' in summary, false);
  assert.equal('settings' in summary, false);
  assert.equal(JSON.stringify(summary).includes('dataUrl'), false);

  const file = path.join(dir, saved.id + '.slaser.json');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
  assert.ok(fs.statSync(file).size > 0);
});

test('project-store: setFavorite/delete/export/import', (t) => {
  const dir = makeTmp(t, 'slaser-projects-');
  const store = new ProjectStore(dir);
  const saved = store.save(sampleProject({ name: '导出项目' }));
  const loaded = store.get(saved.id);

  store.setFavorite(saved.id, false);
  assert.equal(store.get(saved.id).favorite, false);
  store.setFavorite(saved.id, true);
  assert.equal(store.get(saved.id).favorite, true);

  const dest = path.join(dir, 'exported', 'my.slaser');
  const exp = store.export(saved.id, dest);
  assert.deepEqual(exp, { ok: true, path: dest });
  assert.deepEqual(JSON.parse(fs.readFileSync(dest, 'utf8')), store.get(saved.id));

  const imported = store.import(dest);
  assert.notEqual(imported.id, saved.id, '冲突的 id 应被替换');
  assert.match(imported.id, /^[A-Za-z0-9_-]+$/);
  assert.equal(imported.name, '导出项目');
  assert.equal(imported.elements.length, 2);
  assert.ok(!Number.isNaN(Date.parse(imported.updatedAt)));
  assert.ok(store.get(imported.id));
  assert.equal(store.list().length, 2);

  const fresh = store.save(sampleProject({ name: '无冲突' }));
  const freshFile = path.join(dir, 'fresh-import.slaser');
  fs.writeFileSync(freshFile, JSON.stringify({ ...store.get(fresh.id), id: 'unique-import-id' }), 'utf8');
  const imported2 = store.import(freshFile);
  assert.equal(imported2.id, 'unique-import-id');
  assert.ok(store.get('unique-import-id'));

  assert.deepEqual(store.delete(saved.id), { ok: true });
  assert.equal(store.get(saved.id), null);
  assert.deepEqual(store.delete(saved.id), { ok: true });
  assert.equal(store.list().some((p) => p.id === saved.id), false);

  assert.throws(() => store.export('missing-id', path.join(dir, 'x.slaser')));
  assert.equal(fs.existsSync(path.join(dir, 'x.slaser')), false);
});

test('project-store: 拒绝路径穿越/非法 id 与非法导入文件', (t) => {
  const dir = makeTmp(t, 'slaser-projects-');
  const store = new ProjectStore(dir);
  const badIds = ['../evil', 'a/b', 'a\\b', '..', '.', '', 'a.b', 'a b', null, undefined, 123];
  for (const id of badIds) {
    assert.throws(() => store.get(id), undefined, 'get ' + String(id));
    assert.throws(() => store.delete(id), undefined, 'delete ' + String(id));
    assert.throws(() => store.setFavorite(id, true), undefined, 'setFavorite ' + String(id));
    assert.throws(() => store.export(id, path.join(dir, 'out.slaser')), undefined, 'export ' + String(id));
  }
  for (const id of badIds.filter((v) => v !== null && v !== undefined && v !== '')) {
    assert.throws(() => store.save({ id, name: 'x', elements: [] }), undefined, 'save ' + String(id));
  }
  assert.match(store.save({ name: '无 id', elements: [] }).id, /^[A-Za-z0-9_-]+$/);
  assert.match(store.save({ id: '', name: '空 id', elements: [] }).id, /^[A-Za-z0-9_-]+$/);
  store.delete(store.list()[0].id);
  store.delete(store.list()[0].id);
  const parent = path.dirname(dir);
  assert.equal(fs.existsSync(path.join(parent, 'evil.slaser.json')), false);
  assert.deepEqual(store.list(), []);

  const badFile = path.join(dir, 'bad.slaser');
  fs.writeFileSync(badFile, 'not json', 'utf8');
  assert.throws(() => store.import(badFile));
  fs.writeFileSync(badFile, JSON.stringify({ name: 'x' }), 'utf8');
  assert.throws(() => store.import(badFile));
  fs.writeFileSync(badFile, JSON.stringify([1, 2]), 'utf8');
  assert.throws(() => store.import(badFile));
});

test('font-service: 模块导出与 listFonts 磁盘扫描/缓存', { timeout: 180000 }, (t) => {
  for (const name of ['create', 'listFonts', 'shapeText', 'invalidate']) {
    assert.equal(typeof FontService[name], 'function', '缺少导出: ' + name);
  }
  const dir = makeTmp(t, 'slaser-fonts-');
  const svc = FontService.create({ cacheDir: dir, appData: dir });

  const t0 = Date.now();
  const res = svc.listFonts({ force: true });
  const scanMs = Date.now() - t0;
  assert.equal(res.ok, true);
  assert.ok(Array.isArray(res.families));
  assert.equal(res.count, res.families.length);
  assert.ok(res.count > 100, '字体家族应超过 100 个，实际 ' + res.count);
  assert.ok(scanMs < 60000, '首次扫描耗时过长: ' + scanMs + 'ms');

  const names = res.families.map((f) => f.family);
  assert.equal(new Set(names).size, names.length, '家族不应重复');
  assert.equal(names.some((n) => n.startsWith('.')), false, '不应包含 . 开头的内部家族');
  for (let i = 1; i < names.length; i++) {
    assert.ok(names[i - 1].localeCompare(names[i]) <= 0, '未按字母排序: ' + names[i - 1] + ' / ' + names[i]);
  }
  const withPath = res.families.filter((f) => typeof f.path === 'string' && f.path.length > 0);
  assert.ok(withPath.length > 100, '应有带路径的字体');
  for (const fam of res.families) {
    assert.ok(fam.path === null || typeof fam.path === 'string');
    if (fam.path) assert.ok(fs.existsSync(fam.path), '字体路径应存在: ' + fam.path);
  }

  const cacheFile = path.join(dir, 'fonts-cache.json');
  assert.ok(fs.existsSync(cacheFile), '应写入 fonts-cache.json');
  const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  assert.ok(Array.isArray(cache.families));
  assert.equal(cache.families.length, res.count);

  const t1 = Date.now();
  const again = svc.listFonts();
  assert.equal(again.ok, true);
  assert.equal(again.count, res.count);
  assert.ok(Date.now() - t1 < 2000, '缓存读取应很快');

  svc.invalidate();
  assert.equal(fs.existsSync(cacheFile), false);
  const fresh = svc.listFonts();
  assert.equal(fresh.ok, true);
  assert.equal(fresh.count, res.count);
  console.log('[font-service] listFonts force=' + scanMs + 'ms count=' + res.count);
});

test('font-service: shapeText 中文+英文、多行、空文本', { timeout: 120000 }, (t) => {
  const dir = makeTmp(t, 'slaser-fonts-');
  const svc = FontService.create({ cacheDir: dir, appData: dir });
  const listed = svc.listFonts();
  assert.equal(listed.ok, true);

  const preferred = /STHeiti|Heiti SC|PingFang|Hiragino Sans GB|Songti|STSong|Arial Unicode/i;
  const font = listed.families.find((f) => f.path && preferred.test(f.family))
    || listed.families.find((f) => f.path);
  assert.ok(font && font.path, '需要一个真实字体路径');

  const text = 'Hi 星光';
  const shaped = svc.shapeText({ text, fontPath: font.path });
  assert.equal(shaped.ok, true, JSON.stringify(shaped));
  assert.ok(shaped.unitsPerEm > 0);
  assert.equal(typeof shaped.ascent, 'number');
  assert.equal(typeof shaped.descent, 'number');
  assert.equal(typeof shaped.lineGap, 'number');
  assert.equal(shaped.lines.length, 1);
  assert.equal(shaped.lines[0].glyphs.length, 5, 'Hi + 空格 + 星光 = 5 个字形');
  for (const glyph of shaped.lines[0].glyphs) verifyCommands(glyph);
  assert.ok(shaped.lines[0].glyphs[0].commands.length > 0, '首字形应有轮廓');
  assert.ok(shaped.lines[0].glyphs.every((g) => g.advance > 0));
  assert.equal(shaped.lines[0].glyphs[2].commands.length, 0, '空格无轮廓');
  assert.ok(shaped.lines[0].glyphs[3].commands.length > 0, '中文字形 星 应有轮廓');
  assert.ok(shaped.lines[0].glyphs[4].commands.length > 0, '中文字形 光 应有轮廓');

  const ops = new Set();
  for (const g of shaped.lines[0].glyphs) for (const c of g.commands) ops.add(c[0]);
  assert.ok(ops.has('M'));
  console.log('[font-service] shapeText ' + font.family + ' (' + font.path + ') upm=' + shaped.unitsPerEm + ' glyphs=' + shaped.lines[0].glyphs.length + ' cmds[0]=' + JSON.stringify(shaped.lines[0].glyphs[0].commands.slice(0, 3)));

  const multi = svc.shapeText({ text: 'Hi\r\n星光\n', fontPath: font.path });
  assert.equal(multi.ok, true);
  assert.equal(multi.lines.length, 3);
  assert.equal(multi.lines[0].glyphs.length, 2);
  assert.equal(multi.lines[1].glyphs.length, 2);
  assert.equal(multi.lines[2].glyphs.length, 0);
  for (const line of multi.lines) for (const g of line.glyphs) verifyCommands(g);

  const empty = svc.shapeText({ text: '', fontPath: font.path });
  assert.equal(empty.ok, true);
  assert.equal(empty.lines.length, 1);
  assert.deepEqual(empty.lines[0].glyphs, []);

  const bad = svc.shapeText({ text: 'Hi', fontPath: '/no/such/font-file.ttf' });
  assert.equal(bad.ok, false);
  assert.equal(typeof bad.error, 'string');
  assert.ok(bad.error.length > 0);

  const bad2 = svc.shapeText({ text: 123, fontPath: font.path });
  assert.equal(bad2.ok, false);

  const moduleLevel = FontService.shapeText({ text: 'Hi', fontPath: font.path });
  assert.equal(moduleLevel.ok, true);
  assert.equal(moduleLevel.lines[0].glyphs.length, 2);
});
