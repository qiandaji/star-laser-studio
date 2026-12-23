'use strict';
const fs = require('fs');
const path = require('path');

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

class SettingsStore {
  constructor(filePath) {
    if (typeof filePath !== 'string' || !filePath) throw new Error('设置文件路径无效');
    this.filePath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
  }

  get() {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return isPlainObject(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  save(obj) {
    const data = isPlainObject(obj) ? obj : {};
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.' + process.pid + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8) + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
      throw err;
    }
    return { ok: true };
  }

  patch(partial) {
    const merged = { ...this.get(), ...(isPlainObject(partial) ? partial : {}) };
    this.save(merged);
    return merged;
  }
}

SettingsStore.SettingsStore = SettingsStore;

module.exports = SettingsStore;
