/*
 * StarLaser Studio — 模拟 GRBL 1.1f 设备 (SL.MockGrblTransport)
 * 实现串口传输接口：connect()/close()/write(text)/writeBytes(bytes)/onData(cb)/onClose(cb)。
 * 仅用于演示与测试（串口 path === 'MOCK'）。
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const DEFAULT_BANNER = "Grbl 1.1f ['$' for help]";

  const DEFAULT_SETTINGS = {
    0: '10', 1: '25', 2: '0', 3: '0', 4: '0', 5: '0', 6: '0', 7: '0', 8: '0', 9: '0',
    10: '1', 11: '0.010', 12: '0.002', 13: '0', 14: '0', 15: '0', 16: '0', 17: '0', 18: '0', 19: '0',
    20: '0', 21: '0', 22: '0', 23: '0', 24: '25.000', 25: '500.000', 26: '250', 27: '1.000', 28: '0', 29: '0',
    30: '1000', 31: '0', 32: '0', 33: '0', 34: '0', 35: '0', 36: '0', 37: '0', 38: '0', 39: '0', 40: '0',
    100: '80', 101: '80', 102: '80', 103: '80', 104: '80', 105: '80', 106: '80', 107: '80', 108: '80', 109: '80',
    110: '1000', 111: '1000', 112: '1000', 113: '1000', 114: '1000', 115: '1000', 116: '1000', 117: '1000', 118: '1000', 119: '1000',
    120: '500', 121: '500', 122: '500', 123: '500', 124: '500', 125: '500', 126: '500', 127: '500', 128: '500', 129: '500',
    130: '200', 131: '200', 132: '200'
  };

  const KNOWN_G = [0, 1, 2, 3, 4, 10, 17, 20, 21, 54, 55, 56, 57, 58, 59, 90, 91, 92, 94];

  function parseWords(text) {
    const clean = String(text).replace(/\([^)]*\)/g, '').replace(/;.*$/, '');
    const words = {};
    const gcodes = [];
    const mcodes = [];
    const re = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g;
    let m;
    while ((m = re.exec(clean))) {
      const letter = m[1].toUpperCase();
      const val = parseFloat(m[2]);
      if (letter === 'G') gcodes.push(Math.round(val));
      else if (letter === 'M') mcodes.push(Math.round(val));
      else if (letter === 'N') { /* 行号，忽略 */ }
      else words[letter] = val;
    }
    return { gcodes: gcodes, mcodes: mcodes, words: words };
  }

  class MockGrblTransport {
    constructor(opts) {
      opts = opts || {};
      this.latencyMs = opts.latencyMs !== undefined && opts.latencyMs !== null ? Number(opts.latencyMs) : 2;
      this.banner = opts.banner || DEFAULT_BANNER;
      this._dataCbs = new Set();
      this._closeCbs = new Set();
      this._timers = new Set();
      this._connected = false;
      this._lineBuf = '';
      this.settings = Object.assign({}, DEFAULT_SETTINGS);
      this._resetRuntime();
    }

    _resetRuntime() {
      this.position = { x: 0, y: 0, z: 0 };
      this.wcs = 1;                       // 当前工作坐标系 G54..G59 → 1..6
      this.wcsOffsets = { 1: [0, 0, 0], 2: [0, 0, 0], 3: [0, 0, 0], 4: [0, 0, 0], 5: [0, 0, 0], 6: [0, 0, 0] };
      this.g92 = [0, 0, 0];               // G92 临时偏移（复位清除）
      this.feed = 0;
      this.spindle = 0;
      this.feedOverride = 100;
      this.rapidOverride = 100;
      this.spindleOverride = 100;
      this.absolute = true;
      this.alarm = false;
      this.hold = false;
      this.state = 'Idle';
    }

    // ---- transport interface ----
    onData(cb) {
      this._dataCbs.add(cb);
      return () => this._dataCbs.delete(cb);
    }

    onClose(cb) {
      this._closeCbs.add(cb);
      return () => this._closeCbs.delete(cb);
    }

    connect() {
      this._clearTimers();
      this._lineBuf = '';
      this.settings = Object.assign({}, DEFAULT_SETTINGS);
      this._resetRuntime();
      this._connected = true;
      this._later(() => this._emit(this.banner + '\r\nok\r\n'));
      return Promise.resolve({ ok: true });
    }

    close() {
      this._clearTimers();
      this._lineBuf = '';
      const was = this._connected;
      this._connected = false;
      if (was) {
        for (const cb of Array.from(this._closeCbs)) {
          try { cb(); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
        }
      }
      return Promise.resolve({ ok: true });
    }

    write(text) {
      if (!this._connected) return Promise.resolve({ ok: false, error: '未连接' });
      this._ingest(String(text === undefined || text === null ? '' : text));
      return Promise.resolve({ ok: true });
    }

    writeBytes(bytes) {
      if (!this._connected) return Promise.resolve({ ok: false, error: '未连接' });
      const arr = Array.isArray(bytes) ? bytes : [bytes];
      for (const raw of arr) {
        const b = typeof raw === 'string' ? raw.charCodeAt(0) : (Number(raw) & 0xFF);
        this._ingestByte(b);
      }
      return Promise.resolve({ ok: true });
    }

    // ---- internals ----
    _emit(str) {
      for (const cb of Array.from(this._dataCbs)) {
        try { cb(str); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
      }
    }

    _later(fn, ms) {
      const delay = ms === undefined ? this.latencyMs : ms;
      const id = setTimeout(() => {
        this._timers.delete(id);
        if (!this._connected) return;
        try { fn(); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
      }, delay);
      this._timers.add(id);
    }

    _clearTimers() {
      for (const id of this._timers) clearTimeout(id);
      this._timers.clear();
    }

    _reply(text) {
      this._later(() => this._emit(text));
    }

    _ingest(str) {
      for (let i = 0; i < str.length; i++) this._ingestByte(str.charCodeAt(i));
    }

    _ingestByte(b) {
      if (b === 0x3F) { this._later(() => this._emit(this._statusLine() + '\r\n')); return; } // '?'
      if (b === 0x21) { this.hold = true; this.state = 'Hold'; this._later(() => this._emit(this._statusLine() + '\r\n')); return; } // '!'
      if (b === 0x7E) { this.hold = false; this.state = 'Run'; this._later(() => this._emit(this._statusLine() + '\r\n')); return; } // '~'
      if (b === 0x18) { this._softReset(); return; } // Ctrl-X
      if (b >= 0x90 && b <= 0x98) { this._applyOverride(b); return; }
      if (b === 0x0A || b === 0x0D) {
        const line = this._lineBuf;
        this._lineBuf = '';
        this._handleLine(line.trim());
        return;
      }
      if (b >= 0x20) this._lineBuf += String.fromCharCode(b);
    }

    _wco() {
      const w = this.wcsOffsets[this.wcs] || [0, 0, 0];
      return [w[0] + this.g92[0], w[1] + this.g92[1], w[2] + this.g92[2]];
    }

    _statusLine() {
      const stateStr = this.hold ? 'Hold:0' : (this.alarm ? 'Alarm' : this.state);
      const p = this.position;
      const w = this._wco();
      const f = (n) => Number(n || 0).toFixed(3);
      return '<' + stateStr + '|MPos:' + f(p.x) + ',' + f(p.y) + ',' + f(p.z) +
        '|FS:' + Math.round(this.feed) + ',' + Math.round(this.spindle) +
        '|WCO:' + f(w[0]) + ',' + f(w[1]) + ',' + f(w[2]) +
        '|Ov:' + this.feedOverride + ',' + this.rapidOverride + ',' + this.spindleOverride + '>';
    }

    _applyOverride(byte) {
      switch (byte) {
        case 0x90: this.feedOverride = 100; break;
        case 0x91: this.feedOverride = Math.max(10, this.feedOverride - 10); break;
        case 0x92: this.feedOverride = Math.min(200, this.feedOverride + 10); break;
        case 0x93: this.rapidOverride = 100; break;
        case 0x94: this.rapidOverride = Math.max(25, this.rapidOverride - 25); break;
        case 0x95: this.rapidOverride = Math.min(100, this.rapidOverride + 25); break;
        case 0x96: this.spindleOverride = 100; break;
        case 0x97: this.spindleOverride = Math.max(10, this.spindleOverride - 10); break;
        case 0x98: this.spindleOverride = Math.min(200, this.spindleOverride + 10); break;
        default: break;
      }
    }

    _softReset() {
      this._clearTimers();
      this._lineBuf = '';
      this.hold = false;
      this.alarm = false;
      this.state = 'Idle';
      this.feed = 0;
      this.spindle = 0;
      this.feedOverride = 100;
      this.rapidOverride = 100;
      this.spindleOverride = 100;
      this._later(() => this._emit(this.banner + '\r\nok\r\n'));
    }

    _handleLine(line) {
      if (line === '') { this._reply('ok\r\n'); return; }
      if (line.charAt(0) === '$') { this._handleDollar(line); return; }
      const code = line.replace(/\([^)]*\)/g, '').replace(/;.*$/, '').trim();
      if (code === '') { this._reply('ok\r\n'); return; }
      this._handleGcode(code);
    }

    _handleDollar(line) {
      const s = line.trim();
      if (s === '$$') {
        const keys = Object.keys(this.settings).map(Number).sort((a, b) => a - b);
        const body = keys.map((k) => '$' + k + '=' + this.settings[k]).join('\r\n') + '\r\nok\r\n';
        this._reply(body);
        return;
      }
      if (s === '$I') {
        this._reply('[VER:1.1f.20170801:]\r\n[OPT:V,15,128]\r\nok\r\n');
        return;
      }
      if (s === '$G') {
        this._reply('[GC:G0 G' + (53 + this.wcs) + ' G17 G21 G90 G94 M5 M9 T0 F0 S0]\r\nok\r\n');
        return;
      }
      if (s === '$X') {
        this.alarm = false;
        if (this.state === 'Alarm') this.state = 'Idle';
        this._reply('ok\r\n');
        return;
      }
      if (s === '$H') {
        this.alarm = false;
        this.hold = false;
        this.state = 'Idle';
        this.position = { x: 0, y: 0, z: 0 };
        this._reply('ok\r\n' + this._statusLine() + '\r\n');
        return;
      }
      if (s.indexOf('$J=') === 0) {
        this._applyJog(s.slice(3));
        this._reply('ok\r\n');
        return;
      }
      const sm = /^\$(\d+)\s*=\s*(.*)$/.exec(s);
      if (sm) {
        this.settings[Number(sm[1])] = sm[2];
        this._reply('ok\r\n');
        return;
      }
      if (/^\$N\d+=/.test(s)) { this._reply('ok\r\n'); return; }
      if (s === '$#') {
        const f = (n) => Number(n || 0).toFixed(3);
        const lines = [];
        for (let k = 1; k <= 6; k++) { const w = this.wcsOffsets[k]; lines.push('[G5' + (3 + k) + ':' + f(w[0]) + ',' + f(w[1]) + ',' + f(w[2]) + ']'); }
        lines.push('[G92:' + f(this.g92[0]) + ',' + f(this.g92[1]) + ',' + f(this.g92[2]) + ']');
        this._reply(lines.join('\r\n') + '\r\nok\r\n');
        return;
      }
      if (s === '$' || s === '$C') { this._reply('ok\r\n'); return; }
      this._reply('error:3\r\n');
    }

    _applyJog(text) {
      const prevAbsolute = this.absolute;
      const parsed = parseWords(text);
      if (parsed.gcodes.indexOf(90) >= 0) this.absolute = true;
      if (parsed.gcodes.indexOf(91) >= 0) this.absolute = false;
      for (const ax of ['X', 'Y', 'Z']) {
        if (parsed.words[ax] === undefined) continue;
        const k = ax.toLowerCase();
        this.position[k] = this.absolute ? parsed.words[ax] : this.position[k] + parsed.words[ax];
      }
      if (parsed.words.F !== undefined) this.feed = parsed.words.F;
      this.absolute = prevAbsolute;
    }

    _handleGcode(code) {
      // G92.1（清除 G92 偏移）会被 parseWords 取整成 G92，先单独识别
      if (/G\s*92\.1(?!\d)/i.test(code)) { this.g92 = [0, 0, 0]; this._reply('ok\r\n'); return; }
      const parsed = parseWords(code);
      const gcodes = parsed.gcodes;
      const mcodes = parsed.mcodes;
      const words = parsed.words;
      for (const g of gcodes) {
        if (KNOWN_G.indexOf(g) < 0) { this._reply('error:20\r\n'); return; }
      }
      // 工作坐标系选择 G54..G59
      for (const g of gcodes) { if (g >= 54 && g <= 59) this.wcs = g - 53; }
      // G10 L2/L20 P1..P6：设置工作坐标系偏移（L20 = 让当前位置等于给定坐标）
      if (gcodes.indexOf(10) >= 0) {
        const p = Math.min(6, Math.max(1, Math.round(words.P || 1)));
        const w = (this.wcsOffsets[p] || [0, 0, 0]).slice();
        const cur = [this.position.x, this.position.y, this.position.z];
        ['X', 'Y', 'Z'].forEach((ax, i) => {
          if (words[ax] === undefined) return;
          w[i] = Math.round(words.L) === 20 ? (cur[i] - words[ax]) : words[ax];
        });
        this.wcsOffsets[p] = w;
        this._reply('ok\r\n');
        return;
      }
      if (gcodes.length === 0 && mcodes.length === 0 && Object.keys(words).length === 0) {
        this._reply('error:20\r\n');
        return;
      }
      if (gcodes.indexOf(90) >= 0) this.absolute = true;
      if (gcodes.indexOf(91) >= 0) this.absolute = false;
      if (words.F !== undefined) this.feed = words.F;
      if (words.S !== undefined) this.spindle = words.S;
      if (mcodes.indexOf(5) >= 0) this.spindle = 0;
      const hasMotion = gcodes.some((g) => g === 0 || g === 1 || g === 2 || g === 3);
      if (gcodes.indexOf(92) >= 0) {
        // G92：把当前 MPos 设为给定坐标（等价于记录 g92 偏移，MPos 不变，与真实 GRBL 一致）
        const cur = [this.position.x, this.position.y, this.position.z];
        const w = this._wco();
        ['X', 'Y', 'Z'].forEach((ax, i) => {
          const t = words[ax] === undefined ? (cur[i] - w[i]) : words[ax];
          this.g92[i] = cur[i] - t - (this.wcsOffsets[this.wcs][i] || 0);
        });
      } else if (hasMotion) {
        for (const ax of ['X', 'Y', 'Z']) {
          if (words[ax] === undefined) continue;
          const k = ax.toLowerCase();
          this.position[k] = this.absolute ? words[ax] : this.position[k] + words[ax];
        }
      }
      if (!this.hold && this.state !== 'Alarm') this.state = 'Idle';
      this._reply('ok\r\n');
    }

    /** 等待所有已排队的模拟响应发送完毕（测试辅助）。 */
    whenIdle() {
      return new Promise((resolve) => {
        const check = () => {
          if (this._timers.size === 0) resolve();
          else setTimeout(check, 1);
        };
        check();
      });
    }
  }

  return { MockGrblTransport: MockGrblTransport };
});
