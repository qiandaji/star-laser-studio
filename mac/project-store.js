'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const EXT = '.slaser.json';

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isValidId(id) {
  return typeof id === 'string' && ID_RE.test(id);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
  try {
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
    throw err;
  }
}

function newId() {
  return crypto.randomUUID();
}

class ProjectStore {
  constructor(dir) {
    if (typeof dir !== 'string' || !dir) throw makeError('项目目录无效', 'EINVAL');
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
  }

  _ensureId(id) {
    if (!isValidId(id)) throw makeError('无效的项目 ID', 'EINVALIDID');
    return id;
  }

  _file(id) {
    this._ensureId(id);
    return path.join(this.dir, id + EXT);
  }

  _readFile(file) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return null; }
    let data;
    try { data = JSON.parse(text); } catch (e) { throw makeError('项目文件已损坏: ' + path.basename(file), 'ECORRUPT'); }
    if (!isPlainObject(data)) throw makeError('项目文件格式无效: ' + path.basename(file), 'ECORRUPT');
    const id = path.basename(file, EXT);
    if (typeof data.id !== 'string' || !data.id) data.id = id;
    return data;
  }

  _write(id, data) {
    writeAtomic(this._file(id), JSON.stringify(data, null, 2));
  }

  list() {
    let entries;
    try { entries = fs.readdirSync(this.dir, { withFileTypes: true }); } catch (e) { return []; }
    const items = [];
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(EXT)) continue;
      const id = ent.name.slice(0, -EXT.length);
      if (!isValidId(id)) continue;
      const file = path.join(this.dir, ent.name);
      let project;
      try { project = this._readFile(file); } catch (e) { continue; }
      if (!project) continue;
      let size = 0;
      try { size = fs.statSync(file).size; } catch (e) { /* ignore */ }
      items.push({
        id,
        name: typeof project.name === 'string' && project.name ? project.name : '未命名项目',
        updatedAt: project.updatedAt || '',
        createdAt: project.createdAt || '',
        favorite: !!project.favorite,
        thumbnail: project.thumbnail || null,
        elementCount: Array.isArray(project.elements) ? project.elements.length : 0,
        size
      });
    }
    items.sort((a, b) => {
      const ta = a.updatedAt || '';
      const tb = b.updatedAt || '';
      if (ta !== tb) return ta < tb ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
    return items;
  }

  get(id) {
    this._ensureId(id);
    const file = this._file(id);
    if (!fs.existsSync(file)) return null;
    return this._readFile(file);
  }

  save(project) {
    if (!isPlainObject(project)) throw makeError('项目数据无效', 'EINVAL');
    let id;
    if (project.id === undefined || project.id === null || project.id === '') {
      id = newId();
    } else {
      id = this._ensureId(project.id);
    }
    const existing = this.get(id);
    const now = new Date().toISOString();
    const data = { ...project, id };
    data.createdAt = (existing && existing.createdAt) || project.createdAt || now;
    data.updatedAt = now;
    if (project.favorite === undefined && existing && existing.favorite !== undefined) data.favorite = existing.favorite;
    if (project.thumbnail === undefined && existing && existing.thumbnail !== undefined) data.thumbnail = existing.thumbnail;
    this._write(id, data);
    if (project.id !== id) project.id = id;
    project.createdAt = data.createdAt;
    project.updatedAt = now;
    return { id, updatedAt: now };
  }

  delete(id) {
    const file = this._file(id);
    try {
      fs.unlinkSync(file);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    return { ok: true };
  }

  setFavorite(id, favorite) {
    const file = this._file(id);
    if (!fs.existsSync(file)) return { ok: false, error: '项目不存在' };
    const data = this._readFile(file);
    data.favorite = !!favorite;
    this._write(id, data);
    return { ok: true };
  }

  export(id, destPath) {
    const file = this._file(id);
    if (!fs.existsSync(file)) throw makeError('项目不存在', 'ENOENT');
    let dest;
    if (destPath) {
      if (typeof destPath !== 'string') throw makeError('导出路径无效', 'EINVAL');
      dest = path.resolve(destPath);
    } else {
      dest = path.join(os.homedir(), id + '.slaser');
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
    return { ok: true, path: dest };
  }

  import(filePath) {
    if (typeof filePath !== 'string' || !filePath) throw makeError('导入路径无效', 'EINVAL');
    const raw = fs.readFileSync(filePath, 'utf8');
    let project;
    try { project = JSON.parse(raw); } catch (e) { throw makeError('导入文件不是有效的 JSON', 'EIMPORT'); }
    if (!isPlainObject(project)) throw makeError('导入文件不是项目文件', 'EIMPORT');
    if (!Array.isArray(project.elements)) throw makeError('导入文件缺少 elements 列表', 'EIMPORT');
    let id = isValidId(project.id) ? project.id : null;
    if (!id || fs.existsSync(this._file(id))) id = newId();
    const data = { ...project, id };
    if (typeof data.name !== 'string' || !data.name) data.name = '导入的项目';
    if (!data.createdAt) data.createdAt = new Date().toISOString();
    delete data.updatedAt;
    const saved = this.save(data);
    return this.get(saved.id);
  }
}

ProjectStore.ProjectStore = ProjectStore;
ProjectStore.isValidId = isValidId;

module.exports = ProjectStore;
