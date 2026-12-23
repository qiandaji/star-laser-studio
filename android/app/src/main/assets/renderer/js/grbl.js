/*
 * StarLaser Studio — GRBL 1.1 协议层 (SL.Grbl)
 *
 * StreamSender 订阅机制：GrblClient#on(event, cb)（返回取消订阅函数）。
 *   - event === 'line'：每解析出一个完整行回调 (rawLine, parsed)，parsed 为 Grbl.parseLine 的结果；
 *   - 其余 event 为 parseLine 的 type（'ok'/'error'/'alarm'/'status'/'banner'/'config'/'message'/'help'）
 *     或 subtype（'gc'/'ver' 等）。
 *   StreamSender 通过 client.on('line', ...) 监听 'ok'/'error'/'alarm' 做字符计数流控，
 *   不修改 GrblClient 的 handlers，也不影响外部传入的 handlers。
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const OVERRIDES = {
    feedReset: 0x90, feedMinus: 0x91, feedPlus: 0x92,
    rapidReset: 0x93, rapidMinus: 0x94, rapidPlus: 0x95,
    spindleReset: 0x96, spindleMinus: 0x97, spindlePlus: 0x98
  };

  const REALTIME_NAMES = {
    '?': 0x3F, status: 0x3F, statusreport: 0x3F,
    '!': 0x21, feedhold: 0x21, hold: 0x21,
    '~': 0x7E, resume: 0x7E, cyclestart: 0x7E,
    reset: 0x18, softreset: 0x18, ctrlx: 0x18
  };

  const ERROR_TEXT = {
    1: '期望命令字母',
    2: '数字格式错误',
    3: '语句无效',
    4: '数值为负（设置值不能小于 0）',
    5: '该设置已禁用',
    6: '步进脉冲时间过短',
    7: '步进空闲延迟过低',
    8: '步进端口反转值无效',
    9: '步进反转值无效',
    10: '通用轴值无效',
    11: '最大步进速率超限',
    12: '步进速率低于 1 步/秒',
    13: '安全门已打开',
    14: '限位开关触发',
    15: '超出软限位行程',
    16: '无效的点动指令',
    17: '激光模式设置已禁用',
    18: '步进/方向配置无效',
    19: '轴配置冲突',
    20: '不支持或无效的 G 代码命令',
    21: '同一模态组中出现多个 G 代码命令',
    22: '尚未设置进给速率 F',
    23: 'G 代码在报警或点动状态下被锁定',
    24: '未启用回零时不能启用软限位',
    25: '单词重复',
    26: '缺少轴单词',
    27: '行号无效',
    28: '缺少值单词',
    29: '不支持的坐标系统',
    30: 'G53 仅支持 G0/G1 运动模式',
    31: '轴单词冲突',
    32: '所选平面内没有轴单词',
    33: '目标位置无效',
    34: 'G2/G3 圆弧半径错误',
    35: '平面内缺少偏移量',
    36: '存在未使用的单词',
    37: 'G43 动态刀具长度轴错误',
    38: '数值超出范围',
    // GRBL 1.1 常见扩展（内核/旧版补充）
    39: '不支持的命令',
    40: '设置值超出允许范围'
  };

  const ALARM_TEXT = {
    1: '硬限位触发，机器位置可能丢失',
    2: 'G 代码运动目标超出软限位行程',
    3: '运动中复位，无法完成运动，位置可能丢失',
    4: '探针失败：探针初始状态不正确',
    5: '探针失败：未接触到工件表面',
    6: '回零失败：回零过程中复位',
    7: '回零失败：回零过程中安全门打开',
    8: '回零失败：无法清除限位开关',
    9: '回零失败：在搜索距离内找不到限位开关',
    10: '回零失败：回零未配置或轴行程无效'
  };

  function errorText(code) {
    const n = Number(code);
    if (ERROR_TEXT[n]) return ERROR_TEXT[n];
    return '未知错误（错误码 ' + (code === undefined || code === null ? '?' : code) + '）';
  }

  function alarmText(code) {
    const n = Number(code);
    if (ALARM_TEXT[n]) return ALARM_TEXT[n];
    return '未知报警（报警码 ' + (code === undefined || code === null ? '?' : code) + '）';
  }

  function num(v, dflt) {
    const n = parseFloat(v);
    if (Number.isFinite(n)) return n;
    return dflt === undefined ? 0 : dflt;
  }

  function parseVec(v) {
    if (v === undefined || v === null) return null;
    const arr = String(v).split(',').map(function (x) { return num(x, 0); });
    while (arr.length < 3) arr.push(0);
    return arr.slice(0, 3);
  }

  function isBannerLine(line) {
    return typeof line === 'string' && /^\s*Grbl\b/i.test(line);
  }

  /** 解析 GRBL 1.1 状态行 <State|MPos:x,y,z|FS:f,s|Ov:f,r,s|...>；非状态行返回 null。 */
  function parseStatus(line) {
    if (typeof line !== 'string') return null;
    const s = line.trim();
    if (!s || s.charAt(0) !== '<' || s.charAt(s.length - 1) !== '>') return null;
    const parts = s.slice(1, -1).split('|');
    const head = (parts.shift() || '').trim();
    const hm = /^([A-Za-z]+)(?::(-?\d+))?$/.exec(head);
    if (!hm) return null;
    const out = {
      state: hm[1],
      substate: hm[2] !== undefined ? Number(hm[2]) : null,
      mpos: null,
      wpos: null,
      fs: { feed: 0, spindle: 0 },
      ov: { feed: 100, rapid: 100, spindle: 100 },
      pins: null,
      wco: null,
      raw: s
    };
    for (const part of parts) {
      const idx = part.indexOf(':');
      if (idx < 0) continue;
      const key = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      switch (key) {
        case 'MPos': out.mpos = parseVec(val); break;
        case 'WPos': out.wpos = parseVec(val); break;
        case 'FS': {
          const a = val.split(',');
          out.fs.feed = num(a[0], 0);
          if (a.length > 1) out.fs.spindle = num(a[1], 0);
          break;
        }
        case 'F': out.fs.feed = num(val, 0); break;
        case 'S': out.fs.spindle = num(val, 0); break;
        case 'Ov': {
          const a = val.split(',');
          if (a.length > 0) out.ov.feed = num(a[0], 100);
          if (a.length > 1) out.ov.rapid = num(a[1], 100);
          if (a.length > 2) out.ov.spindle = num(a[2], 100);
          break;
        }
        case 'WCO': out.wco = parseVec(val); break;
        case 'Pn': out.pins = val; break;
        case 'Pin': out.pins = val; break;
        default: break;
      }
    }
    return out;
  }

  /** 解析 '$30=1000' 形式的配置行；不是配置行返回 null。 */
  function parseConfigLine(line) {
    if (typeof line !== 'string') return null;
    const s = line.trim();
    const m = /^\$(\d+)\s*=\s*(.*)$/.exec(s);
    if (!m) return null;
    return { key: Number(m[1]), value: m[2], raw: s };
  }

  /** 解析 GRBL 输出流中的一行，返回 {type, raw, ...}。 */
  function parseLine(line) {
    const raw = line === undefined || line === null ? '' : String(line).replace(/[\r\n]+$/g, '').replace(/^[\r\n]+/g, '');
    const s = raw.trim();
    if (!s) return { type: 'other', subtype: 'empty', text: '', raw: raw };
    if (s === 'ok') return { type: 'ok', raw: raw };

    let m = /^error\s*:\s*(-?\d+)/i.exec(s);
    if (m) {
      const code = Number(m[1]);
      return { type: 'error', code: code, text: errorText(code), raw: raw };
    }
    m = /^alarm\s*:\s*(-?\d+)/i.exec(s);
    if (m) {
      const code = Number(m[1]);
      return { type: 'alarm', code: code, text: alarmText(code), raw: raw };
    }

    if (isBannerLine(s)) {
      const mv = /^Grbl\s+([^\s\[]+)/i.exec(s);
      return { type: 'banner', version: mv ? mv[1] : null, text: s, raw: raw };
    }

    if (s.charAt(0) === '<') {
      const st = parseStatus(s);
      if (st) { st.type = 'status'; st.raw = raw; return st; }
    }

    if (s.charAt(0) === '[') {
      if (/^\[MSG:/.test(s)) {
        return { type: 'message', text: s.slice(5, s.charAt(s.length - 1) === ']' ? -1 : undefined), raw: raw };
      }
      if (/^\[HLP:/.test(s)) {
        return { type: 'help', text: s.slice(5, s.charAt(s.length - 1) === ']' ? -1 : undefined), raw: raw };
      }
      if (/^\[GC:/.test(s)) {
        const text = s.slice(4, s.charAt(s.length - 1) === ']' ? -1 : undefined);
        return { type: 'other', subtype: 'gc', gcode: text, text: text, raw: raw };
      }
      if (/^\[VER:/.test(s)) {
        const text = s.slice(5, s.charAt(s.length - 1) === ']' ? -1 : undefined);
        return { type: 'other', subtype: 'ver', version: text.replace(/:+$/, ''), text: text, raw: raw };
      }
      const bm = /^\[([A-Za-z]+):?(.*)\]$/.exec(s);
      if (bm) {
        return { type: 'other', subtype: bm[1].toLowerCase(), text: bm[2], raw: raw };
      }
    }

    const cfg = parseConfigLine(s);
    if (cfg) return { type: 'config', key: cfg.key, value: cfg.value, raw: raw };

    return { type: 'other', text: s, raw: raw };
  }

  class GrblClient {
    constructor(transport, handlers) {
      this.transport = transport || null;
      this.handlers = handlers || {};
      this.settings = {};
      this.state = { status: null, version: null, connected: false };
      this._buf = '';
      this._listeners = Object.create(null);
      this._unsubs = [];
      if (this.transport) {
        if (typeof this.transport.onData === 'function') {
          const u = this.transport.onData((chunk) => this.feed(chunk));
          if (typeof u === 'function') this._unsubs.push(u);
        }
        if (typeof this.transport.onClose === 'function') {
          const u = this.transport.onClose(() => {
            this.state.connected = false;
            this._callHandler('onClose');
            this._emitListeners('close', []);
          });
          if (typeof u === 'function') this._unsubs.push(u);
        }
      }
    }

    /** 订阅解析事件，返回取消订阅函数。'line' 回调 (rawLine, parsed)，其余为 (parsed)。 */
    on(event, cb) {
      if (typeof cb !== 'function') return function () {};
      const set = this._listeners[event] || (this._listeners[event] = new Set());
      set.add(cb);
      return () => { set.delete(cb); };
    }

    off(event, cb) {
      const set = this._listeners[event];
      if (set) set.delete(cb);
    }

    detach() {
      for (const u of this._unsubs) { try { u(); } catch (e) {} }
      this._unsubs = [];
    }

    _callHandler(name) {
      const fn = this.handlers && this.handlers[name];
      if (typeof fn !== 'function') return;
      const args = Array.prototype.slice.call(arguments, 1);
      try { fn.apply(this.handlers, args); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
    }

    _emitListeners(event, args) {
      const set = this._listeners[event];
      if (!set) return;
      for (const cb of Array.from(set)) {
        try { cb.apply(null, args); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
      }
    }

    /** 输入串口分片，按 \r/\n 分帧并解析完整行；容忍任意分片。 */
    feed(chunk) {
      if (chunk === undefined || chunk === null) return;
      this.state.connected = true;
      const text = this._buf + String(chunk);
      const parts = text.split(/\r\n|\r|\n/);
      this._buf = parts.pop();
      for (const rawLine of parts) {
        if (rawLine === '') continue;
        this._handleLine(rawLine);
      }
    }

    _handleLine(rawLine) {
      const parsed = parseLine(rawLine);
      this._apply(parsed);
      this._callHandler('onLine', rawLine, parsed);
      const TYPED = {
        ok: 'onOk', error: 'onError', alarm: 'onAlarm', status: 'onStatus',
        message: 'onMessage', help: 'onHelp', banner: 'onBanner', config: 'onConfig'
      };
      if (TYPED[parsed.type]) this._callHandler(TYPED[parsed.type], parsed);
      if (parsed.subtype === 'gc') this._callHandler('onGcode', parsed);
      this._emitListeners('line', [rawLine, parsed]);
      if (parsed.type !== 'other') this._emitListeners(parsed.type, [parsed]);
      else if (parsed.subtype) this._emitListeners(parsed.subtype, [parsed]);
    }

    _apply(parsed) {
      if (parsed.type === 'status') {
        this.state.status = parsed;
      } else if (parsed.type === 'banner') {
        if (parsed.version) this.state.version = parsed.version;
        this.state.connected = true;
      } else if (parsed.type === 'config') {
        this.settings[parsed.key] = parsed.value;
      }
    }

    /** 发送一行命令（缺 \n 时自动补上）。 */
    send(text) {
      if (!this.transport) return Promise.resolve({ ok: false, error: '未连接传输' });
      let s = String(text);
      if (!/\n$/.test(s)) s += '\n';
      return this.transport.write(s);
    }

    /** 发送实时字节：可传数值（如 0x3F）或名称 status/feedHold/resume/reset。 */
    sendRealtime(byteOrName) {
      if (!this.transport) return Promise.resolve({ ok: false, error: '未连接传输' });
      let b = byteOrName;
      if (typeof b === 'string') {
        const key = b.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(REALTIME_NAMES, key)) b = REALTIME_NAMES[key];
        else if (/^\d+$/.test(b)) b = Number(b);
        else return Promise.resolve({ ok: false, error: '未知实时命令: ' + byteOrName });
      }
      if (typeof b !== 'number' || !Number.isFinite(b)) return Promise.resolve({ ok: false, error: '未知实时命令' });
      return this.transport.writeBytes([b & 0xFF]);
    }

    requestStatus() { return this.sendRealtime(0x3F); }
    requestConfig() { return this.send('$$'); }
    unlock() { return this.send('$X'); }
    home() { return this.send('$H'); }
    softReset() { return this.sendRealtime(0x18); }
    feedHold() { return this.sendRealtime(0x21); }
    resume() { return this.sendRealtime(0x7E); }
    override(name) {
      if (typeof name === 'number') return this.sendRealtime(name);
      if (!Object.prototype.hasOwnProperty.call(OVERRIDES, name)) {
        return Promise.resolve({ ok: false, error: '未知覆盖指令: ' + name });
      }
      return this.sendRealtime(OVERRIDES[name]);
    }

    isBannerLine(line) { return isBannerLine(line); }
    parseStatus(line) { return parseStatus(line); }
    parseLine(line) { return parseLine(line); }
    parseConfigLine(line) { return parseConfigLine(line); }
  }

  class StreamSender {
    constructor(client, opts) {
      opts = opts || {};
      this.client = client;
      this.window = opts.window !== undefined && opts.window !== null ? Number(opts.window) : 120;
      this.onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
      this.onFinish = typeof opts.onFinish === 'function' ? opts.onFinish : null;
      this.sent = 0;
      this.total = 0;
      this.written = 0;
      this._queue = [];
      this._inflight = [];
      this._inflightBytes = 0;
      this._running = false;
      this._paused = false;
      this._finished = false;
      this._pumping = false;
      this._unsubs = [];
      this._resolve = null;
      this._ackTimer = null;
      this._awaitingStatus = false;
      this.ackTimeoutMs = opts.ackTimeoutMs === undefined ? 1200 : Math.max(50, Number(opts.ackTimeoutMs) || 1200);
    }

    get running() { return this._running; }
    get inFlight() { return this._inflightBytes; }

    /** 开始发送 lines（数组或字符串）。resolve {ok, sent, total, cancelled?, error?}。 */
    start(input) {
      if (this._running) return Promise.resolve({ ok: false, error: '正在发送中', sent: this.sent, total: this.total });
      let arr;
      if (Array.isArray(input)) {
        arr = input.map((l) => String(l).replace(/[\r\n]/g, ''));
      } else {
        arr = String(input === undefined || input === null ? '' : input).split(/\r\n|\r|\n/);
        arr = arr.map((l) => l.replace(/[\r\n]/g, ''));
        while (arr.length && arr[arr.length - 1] === '') arr.pop();
      }
      this.total = arr.length;
      this.sent = 0;
      this.written = 0;
      this._queue = arr.map((line, index) => ({ line: line, index: index, bytes: line.length + 1 }));
      this._inflight = [];
      this._inflightBytes = 0;
      this._paused = false;
      this._finished = false;
      this._running = true;
      this._unsubs = [];
      this._clearAckTimer();
      this._awaitingStatus = false;
      if (this.client && typeof this.client.on === 'function') {
        this._unsubs.push(this.client.on('line', (raw, parsed) => this._onLine(raw, parsed)));
        this._unsubs.push(this.client.on('status', (st) => this._onStatus(st)));
      }
      return new Promise((resolve) => {
        this._resolve = resolve;
        if (this.total === 0) { this._finish({ ok: true }); return; }
        this._pump();
      });
    }

    pause() {
      if (!this._running || this._finished || this._paused) return;
      this._paused = true;
      this._clearAckTimer();
      this._awaitingStatus = false;
      if (this.client && typeof this.client.feedHold === 'function') this.client.feedHold();
      this._progress(null, 'paused');
    }

    resume() {
      if (!this._running || this._finished || !this._paused) return;
      this._paused = false;
      if (this.client && typeof this.client.resume === 'function') this.client.resume();
      this._progress(null, 'running');
      this._pump();
    }

    cancel() {
      if (!this._running || this._finished) return;
      this._queue = [];
      this._inflight = [];
      this._inflightBytes = 0;
      if (this.client && typeof this.client.softReset === 'function') this.client.softReset();
      this._finish({ ok: false, cancelled: true });
    }

    _onLine(raw, parsed) {
      if (!this._running || this._finished || !parsed) return;
      if (parsed.type === 'ok') {
        this._clearAckTimer();
        this._awaitingStatus = false;
        const entry = this._inflight.shift();
        if (!entry) return;
        this._inflightBytes -= entry.bytes;
        if (this._inflightBytes < 0) this._inflightBytes = 0;
        this.sent += 1;
        this._progress(entry, this._paused ? 'paused' : 'running');
        if (this._queue.length === 0 && this._inflight.length === 0 && this.sent >= this.total) {
          this._finish({ ok: true });
          return;
        }
        this._pump();
        this._armAckWatch();
      } else if (parsed.type === 'error' || parsed.type === 'alarm') {
        this._queue = [];
        this._inflight = [];
        this._inflightBytes = 0;
        this._finish({ ok: false, error: parsed });
      }
    }

    _pump() {
      if (this._pumping) return;
      if (!this._running || this._finished || this._paused) return;
      this._pumping = true;
      try {
        while (this._running && !this._finished && !this._paused && this._queue.length > 0) {
          const next = this._queue[0];
          // GRBL 1.1 字符计数：inFlight + lineBytes + 1("\n") <= window 才发送；
          // 当前无 in-flight 的单条超长行必须放行，否则永远无法发送。
          if (this._inflightBytes > 0 && this._inflightBytes + next.bytes > this.window) break;
          this._queue.shift();
          this._inflight.push(next);
          this._inflightBytes += next.bytes;
          this.written += 1;
          this._progress(next, 'running');
          this.client.send(next.line);
        }
      } finally {
        this._pumping = false;
      }
      this._checkDone();
      this._armAckWatch();
    }

    // 某些固件（本机实测 Grbl 1.1h 克隆）在长运动后会丢掉最后一条 ok：
    // 所有行已写完、只剩未确认行时，超时主动查询状态；机器报告 Idle 即视为完成，
    // 并补发一次 M5 确保激光关闭。正常收到 ok 的路径不会触发。
    _armAckWatch() {
      this._clearAckTimer();
      if (!this._running || this._finished || this._paused) return;
      if (this._queue.length !== 0 || this._inflight.length === 0) return;
      this._ackTimer = setTimeout(() => this._watchAck(), this.ackTimeoutMs);
    }

    _clearAckTimer() {
      if (this._ackTimer) { clearTimeout(this._ackTimer); this._ackTimer = null; }
    }

    _watchAck() {
      this._ackTimer = null;
      if (!this._running || this._finished || this._paused) return;
      if (this._queue.length !== 0 || this._inflight.length === 0) return;
      this._awaitingStatus = true;
      try { if (this.client && typeof this.client.requestStatus === 'function') this.client.requestStatus(); } catch (e) { /* ignore */ }
      this._ackTimer = setTimeout(() => this._watchAck(), 500);
    }

    _onStatus(st) {
      if (!this._running || this._finished || this._paused) return;
      if (!this._awaitingStatus) return;
      if (this._queue.length !== 0 || this._inflight.length === 0) return;
      const name = st && st.state ? String(st.state).split(':')[0] : '';
      if (name !== 'Idle') return;
      this._awaitingStatus = false;
      try { if (this.client && typeof this.client.send === 'function') this.client.send('M5'); } catch (e) { /* ignore */ }
      this._finish({ ok: true, inferred: true });
    }

    _checkDone() {
      if (!this._running || this._finished) return;
      if (this._queue.length === 0 && this._inflight.length === 0 && this.sent >= this.total) {
        this._finish({ ok: true });
      }
    }

    _progress(entry, state) {
      if (!this.onProgress) return;
      const ev = {
        sent: this.sent,
        total: this.total,
        line: entry ? entry.line : '',
        index: entry ? entry.index + 1 : 0,
        written: this.written,
        state: this._finished ? 'done' : (state || (this._paused ? 'paused' : 'running'))
      };
      try { this.onProgress(ev); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
    }

    _finish(result) {
      if (this._finished) return;
      this._finished = true;
      this._running = false;
      this._clearAckTimer();
      this._awaitingStatus = false;
      for (const u of this._unsubs) { try { u(); } catch (e) {} }
      this._unsubs = [];
      if (result.ok && this.sent < this.total) this.sent = this.total;
      if (result.inferred) this._progress(null, 'done');
      const out = { ok: !!result.ok, sent: this.sent, total: this.total };
      if (result.inferred) out.inferred = true;
      if (result.cancelled) out.cancelled = true;
      if (result.error !== undefined) out.error = result.error;
      if (this.onFinish) {
        try { this.onFinish(out); } catch (e) { if (typeof console !== 'undefined') console.error(e); }
      }
      const resolve = this._resolve;
      this._resolve = null;
      if (resolve) resolve(out);
    }
  }

  /** 工作坐标：优先 WPos；没有时按 MPos - WCO 换算（GRBL 在 $10=1 时只报 MPos + WCO）。 */
  function workPosition(status, fallbackWco) {
    if (!status) return null;
    if (Array.isArray(status.wpos) && status.wpos.length >= 2) return status.wpos.slice(0, 3);
    if (Array.isArray(status.mpos) && status.mpos.length >= 2) {
      const w = Array.isArray(status.wco) && status.wco.length >= 2 ? status.wco : (Array.isArray(fallbackWco) ? fallbackWco : null);
      const wx = w ? (Number(w[0]) || 0) : 0, wy = w ? (Number(w[1]) || 0) : 0, wz = w ? (Number(w[2]) || 0) : 0;
      return [status.mpos[0] - wx, status.mpos[1] - wy, (Number(status.mpos[2]) || 0) - wz];
    }
    return null;
  }

  const Grbl = {
    parseStatus: parseStatus,
    workPosition: workPosition,
    parseLine: parseLine,
    parseConfigLine: parseConfigLine,
    errorText: errorText,
    alarmText: alarmText,
    OVERRIDES: OVERRIDES,
    GrblClient: GrblClient,
    StreamSender: StreamSender,
    isBannerLine: isBannerLine
  };

  return { Grbl: Grbl };
});
