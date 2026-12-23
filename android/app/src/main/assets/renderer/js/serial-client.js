(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  class SerialClient {
    constructor() {
      this._dataCbs = new Set();
      this._closeCbs = new Set();
      this._unsubs = [];
      this._mock = null;
      this.connected = false;
      this.path = null;
      this.baudRate = 115200;
    }

    onData(cb) { this._dataCbs.add(cb); return () => this._dataCbs.delete(cb); }
    onClose(cb) { this._closeCbs.add(cb); return () => this._closeCbs.delete(cb); }
    _emitData(chunk) { for (const cb of this._dataCbs) { try { cb(chunk); } catch (e) { console.error(e); } } }
    _emitClose() { for (const cb of this._closeCbs) { try { cb(); } catch (e) { console.error(e); } } }

    async connect(path, baudRate) {
      await this.close();
      this.path = path; this.baudRate = baudRate || 115200;
      if (path === 'MOCK') {
        this._mock = new root.SL.MockGrblTransport();
        this._mock.onData((c) => this._emitData(c));
        this._mock.onClose(() => { this.connected = false; this._emitClose(); });
        await this._mock.connect();
        this.connected = true;
        return { ok: true };
      }
      const api = root.laserAPI;
      if (!api) return { ok: false, error: 'laserAPI 不可用' };
      this._unsubs.push(api.serial.onData((chunk) => this._emitData(chunk)));
      this._unsubs.push(api.serial.onClose(() => { this.connected = false; this._emitClose(); }));
      const res = await api.serial.open({ path, baudRate: this.baudRate });
      if (res && res.ok) this.connected = true;
      return res || { ok: false, error: 'unknown' };
    }

    async close() {
      for (const u of this._unsubs) { try { u(); } catch (e) {} }
      this._unsubs = [];
      if (this._mock) { try { await this._mock.close(); } catch (e) {} this._mock = null; }
      else if (root.laserAPI) { try { await root.laserAPI.serial.close(); } catch (e) {} }
      const was = this.connected;
      this.connected = false;
      if (was) this._emitClose();
      return { ok: true };
    }

    write(text) {
      if (this._mock) return this._mock.write(text);
      if (!root.laserAPI) return Promise.resolve({ ok: false, error: 'laserAPI 不可用' });
      return root.laserAPI.serial.write({ text: String(text) });
    }

    writeBytes(bytes) {
      const arr = Array.isArray(bytes) ? bytes : [bytes];
      if (this._mock) return this._mock.writeBytes(arr);
      if (!root.laserAPI) return Promise.resolve({ ok: false, error: 'laserAPI 不可用' });
      return root.laserAPI.serial.write({ bytes: arr });
    }
  }

  return { SerialClient, sleep: (ms) => new Promise(r => setTimeout(r, ms)) };
});
