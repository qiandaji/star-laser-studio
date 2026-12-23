(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  const UI = root.SL.UIKit;
  const State = root.SL.State;
  const $ = (id) => document.getElementById(id);
  const IS_ANDROID = !!(root.laserAPI && root.laserAPI.android);

  function mobileShowProps() {
    if (root.SLAndroidUI && document.body && document.body.classList.contains('mobile')) root.SLAndroidUI.setTab('props');
  }

  const app = {
    serial: null, grbl: null, sender: null, connected: false, paused: false,
    fonts: [], fontListLoaded: false, grblSettings: {}, grblVersion: '', status: null,
    appSettings: {}, job: null, buildTimer: null, buildSeq: 0, saveTimer: null,
    localOpsCache: new Map(), imageDataCache: new Map(), pendingData: [], pendingAcks: [],
    propsKey: null, propsRefs: {}, lastSettingsSig: '', streaming: false,
    ports: [], handshaking: false, grblReady: false, handshakeTimer: null, handshakePoll: null, handshakeTimeout: null,
    wco: [0, 0, 0], coordOffsets: {}, activeWcs: 'G54', statusPoll: null,
    focusOn: false, focusTimer: null
  };

  /* ------------------------------------------------------------------ log */
  function addLog(kind, text) {
    const log = $('console-log'); if (!log) return;
    const line = UI.el('div', { class: kind, text: String(text == null ? '' : text) });
    log.appendChild(line);
    while (log.childNodes.length > 500) log.removeChild(log.firstChild);
    if ($('chk-autoscroll') && $('chk-autoscroll').checked) log.scrollTop = log.scrollHeight;
  }
  function setMsg(text) { const n = $('st-msg'); if (n) n.textContent = text || ''; }
  function round2(v) { return Math.round(v * 100) / 100; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  /* ------------------------------------------------------------- settings */
  function saveAppSettingsNow() {
    if (!root.laserAPI || !root.laserAPI.settings) return;
    try { root.laserAPI.settings.save({ settings: app.appSettings }); } catch (e) { /* ignore */ }
  }
  function saveAppSettingsDebounced() {
    clearTimeout(app.saveTimer);
    app.saveTimer = setTimeout(saveAppSettingsNow, 400);
  }
  function persistDocSettings() {
    const doc = State.getDoc();
    const sig = JSON.stringify(doc.settings);
    if (sig === app.lastSettingsSig) return;
    app.lastSettingsSig = sig;
    app.appSettings.docSettings = JSON.parse(sig);
    saveAppSettingsDebounced();
  }

  /* ---------------------------------------------------------------- ports */
  function portUtils() {
    return root.SL.PortUtils || {
      kindOf: () => 'serial', hasUsb: () => true, hintFor: () => '',
      labelOf: (p) => p.path || String(p), pickPort: (_, prev) => prev || 'MOCK', KIND_LABEL: {}
    };
  }
  async function loadPorts() {
    let ports = [];
    try { if (root.laserAPI) ports = await root.laserAPI.serial.list(); } catch (e) { ports = []; }
    app.ports = (ports || []).map(p => (typeof p === 'string' ? { path: p } : p)).filter(p => p && p.path);
    return app.ports;
  }
  function fillPortSelect(ports, prev) {
    const PU = portUtils();
    const sel = $('port-select');
    sel.innerHTML = '';
    for (const p of ports) sel.add(new Option(PU.labelOf(p), p.path));
    sel.add(new Option(PU.KIND_LABEL.mock || '模拟 GRBL（无需硬件）', 'MOCK'));
    const pick = PU.pickPort(ports, prev);
    sel.value = [...sel.options].some(o => o.value === pick) ? pick : 'MOCK';
    const mock = $('chk-mock'); if (mock) mock.checked = sel.value === 'MOCK';
    const hint = PU.hintFor(ports);
    sel.title = hint || '串口';
    const warn = $('btn-port-warn');
    if (warn) { warn.style.display = hint ? '' : 'none'; warn.title = hint || '端口诊断'; }
  }
  async function refreshPorts() {
    const ports = await loadPorts();
    const sel = $('port-select');
    fillPortSelect(ports, sel.value || app.appSettings.port || '');
    if ($('baud-select') && app.appSettings.baud) $('baud-select').value = String(app.appSettings.baud);
  }
  async function refreshPortsAndKeep() {
    const PU = portUtils();
    const cur = $('port-select').value;
    const hadUsb = PU.hasUsb(app.ports || []);
    const ports = await loadPorts();
    fillPortSelect(ports, cur);
    if (!hadUsb && PU.hasUsb(ports)) {
      const u = ports.find(p => PU.kindOf(p) === 'usb');
      if (u) UI.toast('发现 USB 串口：' + u.path);
    }
  }
  function openPortDiagnostics() {
    const PU = portUtils();
    const ports = app.ports || [];
    const lines = ['检测到的端口：'];
    for (const p of ports) lines.push('  • ' + PU.labelOf(p));
    lines.push('  • ' + (PU.KIND_LABEL.mock || '模拟 GRBL（无需硬件）'));
    lines.push('');
    if (app.handshaking) lines.push('连接状态：串口已打开，但尚未收到 GRBL 的回应（正在等待…）');
    else if (app.connected) lines.push('连接状态：已连接' + (app.grblVersion ? '（' + app.grblVersion + '）' : ''));
    else lines.push('连接状态：未连接');
    if (IS_ANDROID) {
      lines.push('');
      lines.push('未发现蓝牙 SPP 设备。Android 版仅支持蓝牙 SPP 串口，请依次检查：');
      lines.push('1. 在系统设置 → 蓝牙里开启蓝牙，并让雕刻机上电（只给蓝牙模块供电也能配对，但 GRBL 不会回应）。');
      lines.push('2. 在系统蓝牙列表中配对雕刻机（常见名称 doiot-SPP / HC-05 / HC-06 / 星光），PIN 常用 1234 或 0000。');
      lines.push('3. Android 12 及以上需要授予「附近设备」权限，旧版本需要「位置信息」权限，否则可能扫描不到设备。');
      lines.push('4. 配对完成后返回本软件，点「刷新串口列表」，在工具栏选择蓝牙 SPP 设备并点「连接」。');
      lines.push('5. 波特率通常为 115200；连接后软件会发送 $I / $$ / $G 握手，6 秒内没有回应会自动断开并给出排查步骤。');
      lines.push('6. 没有硬件时选择「模拟 GRBL（无需硬件）」可离线体验完整流程。');
      lines.push('');
      lines.push('提示：激光功率由 S 值控制（$30 最大/最小 S 值），调试请佩戴护目镜，低功率对焦/预览时不要直视激光。');
    } else if (!PU.hasUsb(ports)) {
      lines.push('');
      lines.push('未发现 USB 串口。若雕刻机已通过 USB 连接，请依次检查：');
      lines.push('1. USB 线必须支持数据传输（纯充电线不行），尽量直接插到 Mac，不经过拓展坞。');
      lines.push('2. 系统设置 → 通用 → 登录项与扩展 → 驱动程序扩展：确认 CH34x（沁恒）驱动已启用。');
      lines.push('3. 拔掉 USB 等几秒再插回，或重启 Mac，然后点「刷新串口列表」。');
      lines.push('4. 出现「USB 串口」后选中它，点「连接」；只有收到 GRBL 回应才会显示已连接。');
      lines.push('');
      lines.push('提示：doiot-SPP 是蓝牙虚拟串口，不是 USB 串口。蓝牙未连上时它也能被打开，但雕刻机不会回应。');
    }
    lines.push('');
    lines.push('连接后软件会发送 $I / $$ / $G 握手，6 秒内收不到 GRBL 回应会自动断开并提示。');
    return UI.alert(lines.join('\n'), { title: '端口诊断', width: 660 });
  }

  /* ---------------------------------------------------------- connections */
  function grblHandlers() {
    return {
      onLine(raw, parsed) {
        if (typeof raw !== 'string') return;
        if (app.handshaking && isGrblReply(parsed)) noteGrblActivity();
        if (parsed && parsed.type === 'other' && parsed.subtype) {
          const sub = parsed.subtype;
          if (/^g5[4-9]$|^g92$/.test(sub)) {
            const v = String(parsed.text || '').split(',').map(Number);
            if (v.length >= 2 && v.slice(0, 2).every((n) => Number.isFinite(n))) { app.coordOffsets[sub.toUpperCase()] = v; recomputeWco(); }
          } else if (sub === 'gc') {
            const m = /\bG5[4-9]\b/.exec(parsed.gcode || '');
            if (m && m[0] !== app.activeWcs) { app.activeWcs = m[0]; recomputeWco(); }
          }
        }
        if (app.streaming && parsed && (parsed.type === 'ok' || parsed.type === 'status')) return;
        if (parsed && parsed.type === 'other' && parsed.subtype === 'ver' && parsed.version) {
          app.grblVersion = 'Grbl ' + parsed.version;
          if (app.connected && app.grblReady) setMsg('已连接 · ' + app.grblVersion);
        }
        addLog('rx', raw);
      },
      onStatus(st) { app.status = st; if (st && Array.isArray(st.wco) && st.wco.length >= 2) app.wco = st.wco.slice(0, 3); updateStatusUI(); },
      onOk() { const a = app.pendingAcks.shift(); if (a) { clearTimeout(a.timer); a.resolve({ ok: true }); } },
      onError(a, b) {
        let code = a, text = b;
        if (a && typeof a === 'object') { code = a.code != null ? a.code : a.value; text = a.text || a.message; }
        if (!text && typeof root.SL.Grbl.errorText === 'function') text = root.SL.Grbl.errorText(Number(code));
        const msg = '错误 ' + code + (text ? '：' + text : '');
        addLog('err', msg); setMsg(msg); UI.toast(msg, 'error');
        const p = app.pendingAcks.shift(); if (p) { clearTimeout(p.timer); p.resolve({ ok: false, error: msg }); }
      },
      onAlarm(a, b) {
        let code = a, text = b;
        if (a && typeof a === 'object') { code = a.code != null ? a.code : a.value; text = a.text || a.message; }
        if (!text && typeof root.SL.Grbl.alarmText === 'function') text = root.SL.Grbl.alarmText(Number(code));
        const msg = '报警 ' + code + (text ? '：' + text : '');
        addLog('err', msg); setMsg(msg); UI.toast(msg, 'error');
      },
      onMessage(m) { addLog('info', '[MSG] ' + (typeof m === 'string' ? m : (m && m.text) || JSON.stringify(m))); },
      onBanner(b) {
        const text = typeof b === 'string' ? b : (b && b.raw) || '';
        app.grblVersion = text; addLog('info', 'GRBL ' + text);
        if (app.connected && app.grblReady) {
          setMsg('已连接 · ' + text);
          if (app.focusOn) { clearFocusTimer(); app.focusOn = false; addLog('info', 'GRBL 已复位，对焦激光关闭'); updateFocusUI(); updateSendButtons(); }
          app.coordOffsets.G92 = [0, 0, 0]; recomputeWco();
          try { app.grbl.send('$G'); app.grbl.send('$#'); app.grbl.requestStatus(); } catch (e) {}
        }
      },
      onConfig(a, b) {
        let key, value;
        if (a && typeof a === 'object') { key = a.key; value = a.value; } else { key = a; value = b; }
        if (key != null) app.grblSettings[key] = value;
      },
      onClose() { handleSerialClose(); }
    };
  }
  function isGrblReply(parsed) {
    if (!parsed || !parsed.type) return false;
    if (parsed.type !== 'other') return true;
    return parsed.subtype === 'ver' || parsed.subtype === 'gc' || parsed.subtype === 'opt' || parsed.subtype === 'echo';
  }
  function clearHandshake() {
    clearTimeout(app.handshakeTimer); clearInterval(app.handshakePoll); clearTimeout(app.handshakeTimeout);
    app.handshakeTimer = app.handshakePoll = app.handshakeTimeout = null;
    app.handshaking = false;
  }
  function noteGrblActivity() {
    if (!app.handshaking) return;
    clearHandshake();
    app.grblReady = true;
    if (app.grbl) { try { app.grbl.send('$$'); app.grbl.send('$G'); app.grbl.send('$#'); app.grbl.requestStatus(); } catch (e) {} }
    startStatusPoll();
    addLog('info', '已收到 GRBL 回应，握手成功。');
    setMsg('已连接');
    updateStatusUI(); updateSendButtons();
  }
  function beginHandshake(path) {
    clearHandshake(); stopStatusPoll();
    app.handshaking = true; app.grblReady = false; app.grblVersion = '';
    setMsg('等待 GRBL 响应…'); updateStatusUI(); updateSendButtons();
    addLog('info', '串口已打开 ' + path + '，等待 GRBL 握手…');
    const poll = () => {
      if (!app.grbl || !app.connected) return;
      try { app.grbl.send('$I'); app.grbl.requestStatus(); } catch (e) { /* ignore */ }
    };
    app.handshakeTimer = setTimeout(() => {
      poll();
      app.handshakePoll = setInterval(poll, 600);
    }, 60);
    app.handshakeTimeout = setTimeout(() => {
      if (!app.handshaking) return;
      clearHandshake();
      addLog('err', '握手超时：' + path + ' 在 6 秒内没有收到 GRBL 回应，已断开。');
      disconnect().then(() => {
        setMsg('串口无响应');
        const kind = portUtils().kindOf(path);
        const lines = IS_ANDROID ? [
          '已打开蓝牙串口 ' + path + '，但 6 秒内没有收到 GRBL 的任何回应，已自动断开。',
          '',
          '请按顺序排查（Android）：',
          '  1. 确认雕刻机已开机：电源开关打开、急停/安全锁已释放、主板已上电。只给蓝牙模块供电时蓝牙也能连上，但 GRBL 不会回应。',
          '  2. 在系统设置 → 蓝牙里取消配对 / 忽略该设备；关掉雕刻机电源等 10 秒再开；重新配对（PIN 常用 1234 或 0000）。',
          '  3. 回到本软件点「刷新串口列表」→ 选择蓝牙 SPP 设备 → 点「连接」。',
          '  4. 确认已授予「附近设备」权限（Android 12+）或「位置信息」权限（旧版本）。',
          '  5. 换用厂家 App 连接机器蓝牙试一次：若手机发了也没反应，问题在机器/蓝牙模块一侧，不在本软件。',
          '  6. 关闭可能占用蓝牙连接的其他 App，然后重试。',
          '  7. 波特率通常为 115200；Android 版不支持 USB 串口适配器。'
        ] : kind === 'bt' ? [
          '已打开蓝牙串口 ' + path + '，但 6 秒内没有收到 GRBL 的任何回应，已自动断开。',
          '',
          '系统蓝牙显示「已连接」只说明蓝牙链路通了；如果雕刻机主控没运行，或模块与主板之间没有数据，仍然不会有回应。',
          '',
          '请按顺序排查：',
          '  1. 确认雕刻机已开机：电源开关打开、急停/安全锁已释放、主板已上电。只给蓝牙模块供电时蓝牙也能连上，但 GRBL 不会回应。',
          '  2. 在「系统设置 → 蓝牙」里点 doiot-SPP 右侧的 ⓘ → 忽略此设备；关掉雕刻机电源等 10 秒再开；重新配对连接。',
          '  3. 回到本软件点「刷新串口列表」→ 选择 cu.doiot-SPP → 点「连接」。',
          '  4. 换用手机或厂家 App 连接机器蓝牙试一次：若手机发了也没反应，问题在机器/蓝牙模块一侧，不在本软件。',
          '  5. 若 USB 连接可用，优先用 USB 串口排查（蓝牙与 USB 不能同时工作）。',
          '  6. 关闭可能占用该串口的其他程序（LaserGRBL、浏览器 Web Serial 等）。'
        ] : [
          '已打开端口 ' + path + '，但 6 秒内没有收到 GRBL 的回应，已自动断开。',
          '',
          '常见原因：',
          '  1. 选中的不是雕刻机串口（例如系统调试串口，或未连接的蓝牙虚拟串口）。',
          '  2. CH340/CH34x 驱动未生效，USB 串口没有出现在列表中。',
          '  3. USB 线不支持数据传输，或经过拓展坞接触不良。',
          '  4. 波特率不对（GRBL 通常为 115200）。',
          '  5. 串口被其他程序占用（另一个软件、浏览器 Web Serial）。',
          '',
          '修复后点「刷新串口列表」，选择类别为「USB 串口」的端口再连接。'
        ];
        UI.alert(lines.join('\n'), { title: 'GRBL 无响应', width: 620 });
      });
    }, 6000);
  }
  function handleSerialClose() {
    if (!app.connected) return;
    clearHandshake(); stopStatusPoll(); app.grblReady = false;
    app.connected = false;
    const hadFocus = app.focusOn;
    clearFocusTimer();
    if (hadFocus) {
      app.focusOn = false;
      addLog('err', '连接在对焦常亮期间断开：GRBL 不会因断开串口自动熄灯，请立即关闭机器电源！');
      UI.toast('连接已断开：对焦激光可能仍在出光，请立即关机或断电！', 'error');
    }
    if (app.grbl) { try { app.grbl.detach(); } catch (e) {} }
    app.grbl = null; app.streaming = false; app.sender = null; app.finishedSend = true; app.paused = false;
    app.status = null; app.wco = [0, 0, 0]; app.coordOffsets = {}; app.activeWcs = 'G54';
    for (const p of app.pendingAcks.splice(0)) { clearTimeout(p.timer); p.resolve({ ok: false, error: '连接已关闭' }); }
    updateFocusUI(); updateConnUI(); addLog('info', '连接已关闭'); setMsg('未连接');
  }
  function updateConnUI() {
    const btn = $('btn-connect');
    btn.textContent = app.connected ? '断开' : '连接';
    btn.classList.toggle('connected', app.connected);
    btn.title = app.connected ? ('断开 ' + ($('port-select').value || '')) : ('连接 ' + ($('port-select').value || ''));
    $('chk-mock').disabled = app.connected;
    $('port-select').disabled = app.connected;
    updateSendButtons();
    updateStatusUI();
  }
  async function connect() {
    const path = $('port-select').value;
    const baud = Number($('baud-select').value) || 115200;
    if (!path) { UI.toast('请选择串口', 'error'); return; }
    const PU = portUtils();
    if (path !== 'MOCK') {
      const kind = PU.kindOf(path);
      const ports = app.ports || [];
      if (!PU.hasUsb(ports) || kind === 'debug' || kind === 'bt') {
        const btHint = IS_ANDROID
          ? '这是蓝牙 SPP 串口。请先在系统蓝牙设置里配对并连接雕刻机，再回到本软件连接。连接后软件会主动向 GRBL 发握手指令；如果 6 秒内没有回应会给出蓝牙排查步骤。'
          : '这是蓝牙虚拟串口。请先在 macOS 系统设置 → 蓝牙里确认 doiot-SPP 显示为已连接。连接后软件会主动向 GRBL 发握手指令；如果 6 秒内没有回应会给出蓝牙排查步骤。';
        const hint = kind === 'debug' ? '这是系统调试串口，不是雕刻机串口。'
          : (kind === 'bt' ? btHint : PU.hintFor(ports));
        const title = kind === 'debug' ? '这不是雕刻机串口' : (kind === 'bt' ? '连接蓝牙串口 ' + path : (IS_ANDROID ? '请选择蓝牙 SPP 串口' : '未发现 USB 串口'));
        const ok = await UI.confirm((hint ? hint + '\n\n' : '') + '仍要连接 ' + path + ' 吗？',
          { title, okText: '仍要连接', cancelText: '取消', width: 560 });
        if (!ok) return;
      }
    }
    setMsg('正在打开 ' + path + ' …');
    let res;
    try { res = await app.serial.connect(path, baud); } catch (e) { res = { ok: false, error: e.message }; }
    if (!res || !res.ok) { UI.toast('连接失败：' + ((res && res.error) || '未知错误'), 'error'); setMsg('连接失败'); return; }
    app.connected = true; app.paused = false; app.status = null; app.grblSettings = {};
    app.wco = [0, 0, 0]; app.coordOffsets = {}; app.activeWcs = 'G54'; app.focusOn = false; clearFocusTimer();
    app.grbl = new root.SL.Grbl.GrblClient(app.serial, grblHandlers());
    for (const chunk of app.pendingData.splice(0)) { try { app.grbl.feed(chunk); } catch (e) {} }
    app.appSettings.port = path; app.appSettings.baud = baud; saveAppSettingsDebounced();
    addLog('info', '串口已打开 ' + path + ' @ ' + baud);
    updateConnUI();
    beginHandshake(path);
  }
  async function disconnect() {
    if (app.focusOn && app.grbl && app.connected) { stopFocus(null, true); await new Promise((r) => setTimeout(r, 180)); }
    try { await app.serial.close(); } catch (e) {}
    handleSerialClose();
  }
  async function toggleConnect() { if (app.connected) await disconnect(); else await connect(); }

  /* --------------------------------------------------------------- status */
  const STATE_LABEL = { Idle: '空闲', Run: '运行', Hold: '已暂停', Jog: 'Jog', Alarm: '报警', Door: '门开', Check: '检查', Home: '回零', Sleep: '休眠', Queue: '队列', Tool: '换刀' };
  function updateStatusUI() {
    const st = app.status;
    const chip = $('st-status');
    if (!app.connected || !st) {
      chip.textContent = app.connected ? (app.handshaking ? '等待 GRBL…' : '已连接') : '未连接';
      chip.className = 'st-chip' + (app.handshaking ? ' hold' : '');
      if (root.SL.Preview && root.SL.Preview.setHeadPos) root.SL.Preview.setHeadPos(null, null, false);
      return;
    }
    const raw = String(st.state || 'Idle');
    const base = raw.split(':')[0];
    chip.textContent = (STATE_LABEL[base] || raw) + (raw.includes(':') ? ' ' + raw.split(':')[1] : '');
    chip.className = 'st-chip ' + (base === 'Idle' ? 'idle' : base === 'Run' ? 'run' : /Hold|Alarm/.test(base) ? 'hold' : '');
    const pos = root.SL.Grbl.workPosition(st, app.wco);
    if (pos) {
      $('st-position').textContent = 'X: ' + (pos[0] || 0).toFixed(3) + '  Y: ' + (pos[1] || 0).toFixed(3);
      const jp = $('jog-pos');
      if (jp) jp.textContent = 'X ' + (pos[0] || 0).toFixed(2) + '   Y ' + (pos[1] || 0).toFixed(2) + '   Z ' + (pos[2] || 0).toFixed(2);
    }
    if (root.SL.Preview && root.SL.Preview.setHeadPos) root.SL.Preview.setHeadPos(pos ? pos[0] : null, pos ? pos[1] : null, !!app.focusOn);
    if (st.ov) $('st-overrides').textContent = 'S: ' + st.ov.spindle + '%  G1: ' + st.ov.feed + '%  G0: ' + st.ov.rapid + '%';
  }

  /* ------------------------------------------------- coordinates · focus */
  function recomputeWco() {
    const wcs = app.coordOffsets[app.activeWcs || 'G54'] || [0, 0, 0];
    const g92 = app.coordOffsets.G92 || [0, 0, 0];
    app.wco = [(Number(wcs[0]) || 0) + (Number(g92[0]) || 0), (Number(wcs[1]) || 0) + (Number(g92[1]) || 0), (Number(wcs[2]) || 0) + (Number(g92[2]) || 0)];
    updateStatusUI();
  }
  function startStatusPoll() {
    stopStatusPoll();
    app.statusPoll = setInterval(() => {
      if (!app.grbl || !app.connected || !app.grblReady || app.handshaking || app.streaming) return;
      try { app.grbl.requestStatus(); } catch (e) { /* ignore */ }
    }, 500);
  }
  function stopStatusPoll() { if (app.statusPoll) clearInterval(app.statusPoll); app.statusPoll = null; }
  function grblReadyOrToast() {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机（或选择模拟 GRBL）', 'error'); return false; }
    if (app.handshaking || !app.grblReady) { UI.toast('尚未收到 GRBL 回应，请稍候', 'error'); return false; }
    return true;
  }
  async function goWorkOrigin() {
    if (!grblReadyOrToast()) return;
    if (app.streaming) { UI.toast('正在发送任务', 'error'); return; }
    if (app.focusOn) { UI.toast('对焦激光正在常亮，请先点击「关闭激光」', 'error'); return; }
    const r1 = await sendAndWait('G90'); if (!r1.ok) { UI.toast('G90 失败：' + r1.error, 'error'); return; }
    const r2 = await sendAndWait('G0 X0 Y0'); if (!r2.ok) { UI.toast('回原点失败：' + r2.error, 'error'); return; }
    setMsg('已回到工作原点 X0 Y0'); try { app.grbl.requestStatus(); } catch (e) {}
  }
  async function setWorkOrigin() {
    if (!grblReadyOrToast()) return;
    if (app.streaming) { UI.toast('正在发送任务', 'error'); return; }
    if (app.focusOn) { UI.toast('对焦激光正在常亮，请先点击「关闭激光」', 'error'); return; }
    const ok = await UI.confirm('把当前激光头位置设为工作原点 (X0 Y0)。\n\n画布左下角 (0,0) 与所有坐标都以该点为原点；原点保存在 GRBL 中（复位或重新上电后仍然有效）。\n\n软件将依次发送：G21 / G90 / G92.1 / G10 P1 L20 X0 Y0 / G54', { title: '设置工作原点', okText: '设为零点' });
    if (!ok) return;
    if (!grblReadyOrToast() || app.streaming) return;
    const seq = ['G21', 'G90', 'G92.1', 'G10 P1 L20 X0 Y0', 'G54'];
    for (const c of seq) {
      const r = await sendAndWait(c);
      if (!r.ok) { const msg = '设置工作原点失败（' + c + '）：' + (r.error || '未知错误'); addLog('err', msg); UI.toast(msg, 'error'); setMsg('设置工作原点失败'); return; }
    }
    app.coordOffsets.G92 = [0, 0, 0];
    addLog('info', '已设置工作原点：当前位置 = X0 Y0（保存在 GRBL 的 G54 工作坐标偏移中）');
    setMsg('已设工作原点：当前位置 = X0 Y0');
    UI.toast('已把当前位置设为工作原点 X0 Y0', 'ok');
    try { app.grbl.send('$#'); app.grbl.send('$G'); app.grbl.requestStatus(); } catch (e) {}
  }
  function focusParams() {
    const s = State.getDoc().settings;
    const pct = clamp(Number(s.focusPowerPct == null ? 1 : s.focusPowerPct) || 1, 0.1, 20);
    const sec = Math.round(clamp(Number(s.focusTimeSec == null ? 30 : s.focusTimeSec) || 30, 5, 600));
    const S = Math.max(1, Math.round(s.sMin + (s.sMax - s.sMin) * pct / 100));
    return { pct, sec, S };
  }
  function clearFocusTimer() { if (app.focusTimer) { clearTimeout(app.focusTimer); app.focusTimer = null; } }
  function updateFocusUI() {
    const btn = $('btn-focus');
    if (btn) {
      btn.textContent = app.focusOn ? '关闭激光' : '对焦';
      btn.classList.toggle('tb-focus-on', !!app.focusOn);
      btn.title = app.focusOn ? '对焦激光常亮中 — 点击关闭 (M5)' : '开启低功率激光常亮，用于手动调整透镜对焦';
    }
    const lb = app.laserRefs && app.laserRefs.focusBtn;
    if (lb) { lb.textContent = app.focusOn ? '关闭对焦激光 (M5)' : '开启对焦常亮'; lb.classList.toggle('sl-btn-danger', !app.focusOn); }
    const hint = $('focus-state-hint');
    if (hint) {
      const p = focusParams();
      hint.textContent = app.focusOn ? ('⚠ 激光常亮中：S' + p.S + '（' + p.pct + '%），' + p.sec + ' 秒后自动关闭。点击「关闭激光」立即熄灭。') : '点击后激光以低功率持续常亮（M3 S…），再次点击或发送 M5 关闭。';
      hint.classList.toggle('focus-warn', !!app.focusOn);
    }
  }
  async function startFocus() {
    if (!grblReadyOrToast()) return;
    if (app.streaming) { UI.toast('正在发送任务，请先完成或停止', 'error'); return; }
    const { pct, sec, S } = focusParams();
    const ok = await UI.confirm('开启后激光会以低功率持续常亮，用于手动调整透镜对焦。\n\n功率 ' + pct + '%（S' + S + '）· ' + sec + ' 秒后自动关闭（可随时手动关闭）\n\n请佩戴护目镜，确认光路周围无人、无可燃物。', { title: '对焦常亮', okText: '开启激光', danger: true });
    if (!ok) return;
    if (!grblReadyOrToast() || app.streaming) return;
    addLog('tx', 'M3 S' + S); app.grbl.send('M3 S' + S);
    app.focusOn = true;
    clearFocusTimer();
    app.focusTimer = setTimeout(() => { if (app.focusOn) stopFocus('对焦超时（' + sec + ' 秒），已自动关闭激光'); }, sec * 1000);
    addLog('info', '对焦激光已开启：M3 S' + S + '，最长 ' + sec + ' 秒');
    setMsg('对焦中：激光常亮 S' + S + ' · 点击「关闭激光」关闭');
    updateFocusUI(); updateSendButtons(); updateStatusUI();
    try { app.grbl.requestStatus(); } catch (e) {}
  }
  function stopFocus(reason, silent) {
    clearFocusTimer();
    const was = app.focusOn;
    app.focusOn = false;
    if (was && app.grbl && app.connected) { try { addLog('tx', 'M5'); app.grbl.send('M5'); } catch (e) {} }
    updateFocusUI(); updateSendButtons(); updateStatusUI();
    if (was) { addLog('info', '对焦激光已关闭' + (reason ? '：' + reason : '')); if (!silent) { UI.toast(reason || '对焦激光已关闭', 'ok'); setMsg(reason || '对焦激光已关闭'); } }
  }
  function toggleFocus() { if (app.focusOn) stopFocus(); else startFocus(); }

  /* ------------------------------------------------------------- elements */
  function defaultFont() {
    const f = app.fonts.filter(x => x.path);
    if (IS_ANDROID) { const a = f.find(x => /系统默认|无衬线|Noto.*(CJK|SC)|Source Han/i.test(x.family || '')); if (a) return a; return f[0] || { family: '', path: '' }; }
    const pref = ['PingFang SC', 'PingFangSC-Regular', 'STHeiti', 'Heiti SC', 'Songti SC', 'Hiragino Sans GB', 'Arial Unicode MS'];
    for (const name of pref) { const hit = f.find(x => (x.family || '').toLowerCase().includes(name.toLowerCase().split(' ')[0].toLowerCase())); if (hit) return hit; }
    return f[0] || { family: '', path: '' };
  }
  async function addText() {
    const doc = State.getDoc();
    const wa = doc.settings.workArea;
    let def = app.fonts.find(f => /PingFang SC|Heiti SC|Songti SC|STHeiti/i.test(f.family) && f.path) || null;
    if (!def && IS_ANDROID) def = app.fonts.find(f => f.path && /系统默认|无衬线（中文）|Noto|Source Han/i.test(f.family || '')) || null;
    if (!def) { try { if (!app.fontListLoaded) await loadFonts(); } catch (e) {} def = defaultFont(); }
    const el = State.createTextElement({
      fontFamily: def.family || '', fontPath: def.path || '',
      x: Math.round(wa.w * 0.2), y: Math.round(wa.h * 0.6)
    });
    State.addElement(el);
    switchTab('props');
    mobileShowProps();
    setTimeout(() => { const ta = $('prop-text'); if (ta) { ta.focus(); ta.select(); } }, 50);
  }
  function loadImageElementData(dataUrl) {
    if (root.SL.Preview && root.SL.Preview.loadImageData) return root.SL.Preview.loadImageData(dataUrl);
    if (app.imageDataCache.has(dataUrl)) return app.imageDataCache.get(dataUrl);
    const p = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1000;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height));
        const w = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        let imageData = null;
        try { imageData = ctx.getImageData(0, 0, w, h); } catch (e) {}
        resolve({ imageData, naturalW: img.naturalWidth || img.width, naturalH: img.naturalHeight || img.height });
      };
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
    app.imageDataCache.set(dataUrl, p);
    return p;
  }
  async function addImage() {
    if (!root.laserAPI) { UI.toast('仅桌面应用可用', 'error'); return; }
    let res = null;
    try { res = await root.laserAPI.dialog.openImage(); } catch (e) { UI.toast('打开图片失败：' + e.message, 'error'); return; }
    if (!res || !res.dataUrl) return;
    await addImageFromDataURL(res.name, res.dataUrl);
  }
  async function addImageFromDataURL(name, dataUrl, opts) {
    const res = { name: name || '图片', dataUrl };
    const info = await loadImageElementData(res.dataUrl);
    if (!info || !info.imageData) { UI.toast('无法解析图片', 'error'); return; }
    const doc = State.getDoc();
    const wa = doc.settings.workArea;
    let widthMm = Math.min(wa.w * 0.4, 100);
    let heightMm = widthMm * info.naturalH / Math.max(1, info.naturalW);
    if (heightMm > wa.h * 0.8) { heightMm = wa.h * 0.8; widthMm = heightMm * info.naturalW / Math.max(1, info.naturalH); }
    widthMm = round2(widthMm); heightMm = round2(heightMm);
    let x = round2((wa.w - widthMm) / 2), y = round2((wa.h + heightMm) / 2);
    if (opts && opts.placeAt) {
      // 以拖放点的世界坐标作为元素中心，并限制在工作区内
      x = round2(opts.placeAt[0] - widthMm / 2);
      y = round2(opts.placeAt[1] + heightMm / 2);
      x = Math.min(Math.max(0, x), Math.max(0, wa.w - widthMm));
      y = Math.min(Math.max(heightMm, y), Math.max(heightMm, wa.h));
    }
    const el = State.createImageElement(res.name.replace(/\.[a-z0-9]+$/i, ''), res.dataUrl, info.naturalW, info.naturalH, {
      widthMm, heightMm, x, y
    });
    State.addElement(el);
    switchTab('props');
    UI.toast('已导入图片 ' + res.name, 'ok');
  }
  async function importSvg() {
    if (!root.laserAPI) { UI.toast('仅桌面应用可用', 'error'); return; }
    let res = null;
    try { res = await root.laserAPI.dialog.openSvg(); } catch (e) { UI.toast('打开 SVG 失败：' + e.message, 'error'); return; }
    if (!res || !res.text) return;
    let parsed;
    try { parsed = root.SL.SvgImport.parse(res.text, {}); } catch (e) { UI.toast('SVG 解析失败：' + e.message, 'error'); return; }
    if (!parsed || !parsed.ops || !parsed.ops.length) { UI.toast('SVG 中没有可雕刻的轮廓', 'error'); return; }
    const W = parsed.widthMm || 50, H = parsed.heightMm || 50;
    const opsUp = parsed.ops.map(op => Object.assign({}, op, { y: H - op.y }));
    const settings = Object.assign({}, State.getDoc().settings, { powerPct: 100 });
    const out = root.SL.GcodeEmitter.emit(opsUp, settings);
    const doc = State.getDoc(); const wa = doc.settings.workArea;
    const s = Math.min(1, (wa.w * 0.8) / W, (wa.h * 0.8) / H);
    const el = State.createGcodeElement(res.name.replace(/\.svg$/i, ''), out.gcode, {
      widthMm: W * s, heightMm: H * s, x: round2((wa.w - W * s) / 2) + (parsed.bbox ? parsed.bbox.x0 || 0 : 0), y: round2((wa.h + H * s) / 2), power: null
    });
    State.addElement(el);
    if (parsed.warnings && parsed.warnings.length) UI.toast('SVG 有 ' + parsed.warnings.length + ' 条提示：' + parsed.warnings[0], 'ok');
    UI.toast('已导入 SVG ' + res.name, 'ok');
  }
  async function loadGcodeFile() {
    if (!root.laserAPI) { UI.toast('仅桌面应用可用', 'error'); return; }
    let res = null;
    try { res = await root.laserAPI.dialog.openGcode(); } catch (e) { UI.toast('打开 G-code 失败：' + e.message, 'error'); return; }
    if (!res || !res.text) return;
    const el = makeGcodeElementFromText(res.name, res.text);
    if (!el) { UI.toast('G-code 解析失败或没有移动指令', 'error'); return; }
    State.addElement(el);
    UI.toast('已加载 ' + res.name, 'ok');
  }
  function makeGcodeElementFromText(name, text) {
    let parsed;
    try { parsed = root.SL.GcodeParser.parse(text); } catch (e) { return null; }
    if (!parsed || !parsed.ops || !parsed.ops.length) return null;
    const b = parsed.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
    const w = Math.max(0.01, b.x1 - b.x0), h = Math.max(0.01, b.y1 - b.y0);
    const doc = State.getDoc(); const wa = doc.settings.workArea;
    // 将机床坐标平移居中到工作区（保持绝对几何形状）
    const el = State.createGcodeElement(name.replace(/\.[a-z0-9]+$/i, ''), text, {
      widthMm: round2(w), heightMm: round2(h),
      x: round2((wa.w - w) / 2), y: round2((wa.h + h) / 2), power: null, homeX: b.x0, homeY: b.y1
    });
    return el;
  }

  /* ----------------------------------------------------------- ops / build */
  function localSignature(el) {
    if (el.type === 'image') return JSON.stringify(['img', el.widthMm, el.heightMm, el.params]);
    if (el.type === 'text') return JSON.stringify(['txt', el.text, el.fontPath, el.sizeMm, el.mode, el.fillSpacingMm, el.letterSpacingMm, el.lineHeight, el.align]);
    return JSON.stringify(['gc', el.gcode]);
  }
  async function textLocalOps(el) {
    if (!el.fontPath) {
      if (!app.fontListLoaded) { try { await loadFonts(); } catch (e) {} }
      if (!el.fontPath) { const def = defaultFont(); if (def.path) { State.updateElement(el.id, { fontPath: def.path, fontFamily: def.family }, { noHistory: true, noLayout: true }); el.fontPath = def.path; el.fontFamily = def.family; } }
    }
    if (!el.fontPath) throw new Error('没有可用字体，请选择系统字体');
    const shaped = await root.SL.Preview.ensureShaped(el);
    if (!shaped) throw new Error('字体解析失败：' + (el.fontFamily || el.fontPath));
    const res = root.SL.TextEngine.generate(shaped, {
      sizeMm: el.sizeMm, mode: el.mode, fillSpacingMm: el.fillSpacingMm,
      letterSpacingMm: el.letterSpacingMm, lineHeight: el.lineHeight, align: el.align
    });
    if (res && res.widthMm != null) {
      const w = round2(Math.max(0.1, res.widthMm)), h = round2(Math.max(0.1, res.heightMm));
      if (Math.abs(w - (el.widthMm || 0)) > 0.02 || Math.abs(h - (el.heightMm || 0)) > 0.02) {
        State.updateElement(el.id, { widthMm: w, heightMm: h }, { noHistory: true, noLayout: true });
      }
    }
    return res;
  }
  async function getLocalOps(el) {
    const sig = localSignature(el);
    const cached = app.localOpsCache.get(el.id);
    if (cached && cached.sig === sig) return cached.value;
    let value = null;
    if (el.type === 'image') {
      const info = await loadImageElementData(el.dataUrl);
      if (!info || !info.imageData) throw new Error('图片数据不可用');
      const params = Object.assign({}, el.params, { widthMm: el.widthMm, heightMm: el.heightMm });
      value = root.SL.Raster.generate(info.imageData, params);
    } else if (el.type === 'text') {
      value = await textLocalOps(el);
    } else if (el.type === 'gcode') {
      const parsed = root.SL.GcodeParser.parse(el.gcode || '');
      const b = parsed.bbox || { x0: 0, y0: 0, x1: 0, y1: 0 };
      const ops = (parsed.ops || []).map(op => Object.assign({}, op, { x: op.x - b.x0, y: b.y1 - op.y }));
      value = { ops, bbox: { x0: 0, y0: 0, x1: b.x1 - b.x0, y1: b.y1 - b.y0 }, parsed, raw: el.gcode || '', rawBBox: b };
    }
    app.localOpsCache.set(el.id, { sig, value });
    return value;
  }
  async function rebuildJob() {
    const seq = ++app.buildSeq;
    const doc = State.getDoc();
    const settings = doc.settings;
    const allOps = [];
    const rawParts = [];
    const errors = [];
    let bb = null;
    const grow = (x, y) => { if (!isFinite(x) || !isFinite(y)) return; if (!bb) bb = { x0: x, y0: y, x1: x, y1: y }; else { if (x < bb.x0) bb.x0 = x; if (x > bb.x1) bb.x1 = x; if (y < bb.y0) bb.y0 = y; if (y > bb.y1) bb.y1 = y; } };
    for (const el of doc.elements) {
      if (el.visible === false) continue;
      let local = null;
      try { local = await getLocalOps(el); } catch (e) { errors.push((el.name || el.type) + '：' + e.message); continue; }
      if (!local) continue;
      if (el.type === 'gcode' && el.power == null && !el.rotation && Math.abs((el.x || 0) - ((local.rawBBox && local.rawBBox.x0) || 0)) < 0.01 && Math.abs((el.y || 0) - ((local.rawBBox && local.rawBBox.y1) || 0)) < 0.01) {
        rawParts.push(local.raw);
        if (local.rawBBox) { grow(local.rawBBox.x0, local.rawBBox.y0); grow(local.rawBBox.x1, local.rawBBox.y1); }
        continue;
      }
      const ops = (local.ops || []).map(op => {
        if (op.t !== 'line') return Object.assign({}, op);
        const o = Object.assign({}, op);
        if (el.feed) o.f = el.feed;
        if (el.power != null) o.pw = el.power;
        return o;
      });
      const world = root.SL.Transform.applyOps(el, ops);
      for (const op of world) allOps.push(op);
      for (const op of world) if (op.t === 'line' && (op.p == null || op.p > 0)) grow(op.x, op.y);
    }
    if (!bb) {
      for (const el of doc.elements) { if (el.visible === false) continue; const c = root.SL.Transform.corners(el); for (const [x, y] of c) grow(x, y); }
    }
    const opJob = allOps.length ? root.SL.GcodeEmitter.emit(allOps, settings) : null;
    if (seq !== app.buildSeq) return app.job;
    let job;
    if (rawParts.length) {
      const rawText = rawParts.join('\n');
      const rawLines = rawText.split(/\r?\n/);
      if (opJob) {
        const lines = opJob.lines.concat(rawLines);
        job = { gcode: lines.join('\n'), lines, lineCount: lines.length, timeMs: (opJob.timeMs || 0) + root.SL.GcodeParser.estimateTime(rawText), stats: opJob.stats || {} };
      } else {
        job = { gcode: rawText, lines: rawLines, lineCount: rawLines.length, timeMs: root.SL.GcodeParser.estimateTime(rawText), stats: {} };
      }
    } else if (opJob) { job = opJob; }
    else { job = { gcode: '', lines: [], lineCount: 0, timeMs: 0, stats: {} }; }
    app.job = job; app.jobOps = allOps; app.jobErrors = errors;
    app.jobBBox = bb ? { x0: +bb.x0.toFixed(3), y0: +bb.y0.toFixed(3), x1: +bb.x1.toFixed(3), y1: +bb.y1.toFixed(3) } : null;
    root.SL.Preview.overlayOps = allOps;
    root.SL.Preview.render();
    updateJobUI(job, errors);
    return job;
  }
  function scheduleBuild() { clearTimeout(app.buildTimer); app.buildTimer = setTimeout(() => { rebuildJob().catch((e) => console.error('buildJob', e)); }, 250); }
  function updateJobUI(job, errors) {
    $('st-lines').textContent = '行 ' + (job.lineCount || 0);
    $('st-time').textContent = '预计 ' + UI.formatDuration(job.timeMs || 0);
    const doc = State.getDoc();
    const hud = $('hud-info');
    if (hud) hud.textContent = (doc.name || '未命名') + ' · ' + doc.elements.length + ' 个元素 · ' + (job.lineCount || 0) + ' 行 G-code · 预计 ' + UI.formatDuration(job.timeMs || 0) + ' · ' + (IS_ANDROID ? '单指拖动 · 双指缩放 · 双击文字编辑' : '拖拽移动 · 滚轮缩放 · 双击文字编辑');
    document.title = (doc.name || '未命名') + ' — 星光激光雕刻 Studio';
    if (errors && errors.length) setMsg(errors[0]);
  }

  /* ------------------------------------------------------------- fonts */
  async function loadFonts(force) {
    if (!root.laserAPI || !root.laserAPI.fonts) { app.fontListLoaded = true; return; }
    if (force) app.fontListLoaded = false;
    try {
      const res = await root.laserAPI.fonts.list();
      if (res && res.families) app.fonts = res.families;
      app.fontListLoaded = true;
      if (force && root.SL.Preview && root.SL.Preview.clearShapedCache) root.SL.Preview.clearShapedCache();
      addLog('info', '已加载 ' + app.fonts.length + ' 个系统字体');
    } catch (e) { app.fontListLoaded = true; addLog('info', '字体列表加载失败：' + e.message); }
  }
  app.reloadFonts = () => loadFonts(true);

  async function importFont(targetId) {
    if (!root.laserAPI || !root.laserAPI.fonts || !root.laserAPI.fonts.importFont) { UI.toast('当前环境不支持导入字体', 'error'); return; }
    let res = null;
    try { res = await root.laserAPI.fonts.importFont(); } catch (e) { UI.toast('导入字体失败：' + (e && e.message ? e.message : e), 'error'); return; }
    if (res == null) return; // 用户取消
    if (!res || res.ok === false || !res.ok) { UI.toast('导入字体失败：' + ((res && res.error) || '未知错误'), 'error'); return; }
    await loadFonts(true);
    if (!res.path && res.family) { const rec = app.fonts.find(f => f.family === res.family); if (rec) res.path = rec.path; }
    if (!res.family && res.path) { const rec = app.fonts.find(f => f.path === res.path); if (rec) res.family = rec.family; }
    let target = targetId ? State.getElement(targetId) : State.selectedElement();
    if (!target || target.type !== 'text') target = null;
    if (target && res.family && res.path) {
      State.updateElement(target.id, { fontFamily: res.family, fontPath: res.path }); // 带历史，可撤销
      app.propsKey = null;
      renderProps(true);
      root.SL.Preview.render();
      scheduleBuild();
    }
    UI.toast('已导入字体：' + (res.family || res.path || ''), 'ok');
  }

  async function removeFont(targetId) {
    const el = targetId ? State.getElement(targetId) : State.selectedElement();
    if (!el || el.type !== 'text' || !el.fontPath || /^system:/.test(el.fontPath)) { UI.toast('当前字体不是导入字体，无法删除', 'error'); return; }
    if (!root.laserAPI || !root.laserAPI.fonts || !root.laserAPI.fonts.removeFont) { UI.toast('当前环境不支持删除字体', 'error'); return; }
    const fam = el.fontFamily || el.fontPath;
    if (typeof root.confirm === 'function' && !root.confirm('确定删除导入的字体「' + fam + '」吗？\n使用该字体的文字会切换为默认字体。')) return;
    let res = null;
    try { res = await root.laserAPI.fonts.removeFont({ path: el.fontPath }); } catch (e) { UI.toast('删除字体失败：' + (e && e.message ? e.message : e), 'error'); return; }
    if (res && res.ok === false) { UI.toast('删除字体失败：' + (res.error || '未知错误'), 'error'); return; }
    await loadFonts(true);
    const cur = State.getElement(el.id);
    if (cur && cur.type === 'text') {
      const def = defaultFont();
      State.updateElement(cur.id, { fontFamily: def.family || '', fontPath: def.path || '' });
      app.propsKey = null;
      renderProps(true);
      root.SL.Preview.render();
      scheduleBuild();
    }
    UI.toast('已删除字体：' + fam, 'ok');
  }

  function openBluetoothSettings() {
    if (!root.laserAPI || !root.laserAPI.android || !root.laserAPI.android.openBluetoothSettings) { UI.toast('当前环境不支持打开蓝牙设置', 'error'); return; }
    try {
      const p = root.laserAPI.android.openBluetoothSettings();
      if (p && p.catch) p.catch(e => UI.toast('打开蓝牙设置失败：' + (e && e.message ? e.message : e), 'error'));
    } catch (e) { UI.toast('打开蓝牙设置失败：' + (e && e.message ? e.message : e), 'error'); }
  }

  /* ---------------------------------------------------------- properties */
  function propsHasFocus() {
    const host = $('tab-props');
    return !!(host && document.activeElement && host.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName));
  }
  function fieldRow(label, control) { return UI.field(label, control); }
  function numField(label, value, opts, commit) {
    opts = opts || {};
    const inp = UI.el('input', { class: 'sl-input', type: 'number', step: opts.step != null ? opts.step : 'any', value: value == null ? '' : value });
    if (opts.min != null) inp.min = opts.min; if (opts.max != null) inp.max = opts.max;
    inp.addEventListener('focus', () => State.snapshot());
    inp.addEventListener('change', () => { const v = Number(inp.value); if (!isFinite(v)) return; if (opts.min != null) inp.value = clamp(v, opts.min, opts.max); else inp.value = v; commit(Number(inp.value)); });
    return fieldRow(label, inp);
  }
  function selectField(label, value, options, commit) {
    const sel = UI.el('select', { class: 'sl-select' });
    for (const o of options) sel.add(new Option(o[1], o[0]));
    if (value != null && ![...sel.options].some(o => o.value === String(value))) sel.add(new Option(String(value), String(value)));
    sel.value = value == null ? '' : String(value);
    sel.addEventListener('focus', () => State.snapshot());
    sel.addEventListener('change', () => commit(sel.value));
    return fieldRow(label, sel);
  }
  function checkField(label, checked, commit) {
    const inp = UI.el('input', { type: 'checkbox' }); inp.checked = !!checked;
    inp.addEventListener('focus', () => State.snapshot());
    inp.addEventListener('change', () => commit(inp.checked));
    return UI.el('label', { class: 'sl-check' }, [inp, UI.el('span', { text: label })]);
  }
  function textField(label, value, commit, multiline, id) {
    const inp = multiline ? UI.el('textarea', { class: 'sl-input' }) : UI.el('input', { class: 'sl-input', type: 'text' });
    if (id) inp.id = id;
    inp.value = value == null ? '' : value;
    inp.addEventListener('focus', () => State.snapshot());
    if (multiline) {
      inp.addEventListener('input', () => commit(inp.value));
    } else {
      inp.addEventListener('change', () => commit(inp.value));
    }
    return fieldRow(label, inp);
  }
  function btnRow(list) {
    const row = UI.el('div', { class: 'sl-btns' });
    for (const b of list) row.appendChild(UI.el('button', { class: 'sl-btn' + (b.cls ? ' ' + b.cls : ''), text: b.label, onClick: b.action }));
    return row;
  }
  function sectionTitle(text) { return UI.el('div', { class: 'section-title', text }); }

  function renderProps(force) {
    const host = $('tab-props');
    const el = State.selectedElement();
    const key = el ? el.id + '|' + el.type + '|' + JSON.stringify(Object.assign({}, el, { x: 0, y: 0, rotation: 0, widthMm: 0, heightMm: 0 })) : 'none';
    if (!force && key === app.propsKey) { syncPropsGeometry(el); return; }
    if (!force && propsHasFocus() && app.propsKey) return;
    app.propsKey = key;
    host.innerHTML = '';
    app.propsRefs = {};
    if (!el) {
      host.appendChild(UI.el('div', { class: 'empty-props', text: '未选中元素。\n在画布中选择元素，或在左侧添加图片 / 文字。' }));
      host.appendChild(btnRow([{ label: '导入图片…', action: addImage }, { label: '添加文字', action: addText }]));
      host.appendChild(UI.el('div', { class: 'sl-hint', text: '提示：选中元素后可在此调整尺寸、位置、雕刻参数与功率。' }));
      return;
    }
    const upd = (patch) => State.updateElement(el.id, patch, { noHistory: true });
    if (!el.type) return;
    host.appendChild(sectionTitle(el.type === 'image' ? '图片元素' : el.type === 'text' ? '文字元素' : 'G-code 元素'));
    host.appendChild(textField('名称', el.name || '', (v) => upd({ name: v })));
    const scope = UI.el('div', { class: 'sl-row' });
    host.appendChild(scope);
    app.propsRefs.x = UI.numInput(el.x, { step: 0.1 });
    app.propsRefs.y = UI.numInput(el.y, { step: 0.1 });
    for (const [key2, label] of [['x', 'X (mm)'], ['y', 'Y (mm)']]) {
      const inp = app.propsRefs[key2]; inp.addEventListener('focus', () => State.snapshot());
      inp.addEventListener('change', () => { const v = Number(inp.value); if (isFinite(v)) upd({ [key2]: v }); });
      scope.appendChild(fieldRow(label, inp));
    }
    app.propsRefs.rot = UI.numInput(el.rotation || 0, { step: 1 });
    app.propsRefs.rot.addEventListener('focus', () => State.snapshot());
    app.propsRefs.rot.addEventListener('change', () => { const v = Number(app.propsRefs.rot.value); if (isFinite(v)) upd({ rotation: v }); });
    host.appendChild(fieldRow('旋转 (°)', app.propsRefs.rot));
    if (el.type !== 'text') {
      app.propsRefs.w = UI.numInput(el.widthMm, { step: 0.5, min: 0.1 });
      app.propsRefs.h = UI.numInput(el.heightMm, { step: 0.5, min: 0.1 });
      for (const [key2, label] of [['w', '宽 (mm)'], ['h', '高 (mm)']]) {
        const inp = app.propsRefs[key2]; inp.addEventListener('focus', () => State.snapshot());
        inp.addEventListener('change', () => { const v = Number(inp.value); if (isFinite(v) && v > 0) upd({ [key2 === 'w' ? 'widthMm' : 'heightMm']: v }); });
        host.appendChild(fieldRow(label, inp));
      }
    }

    if (el.type === 'image') {
      host.appendChild(sectionTitle('雕刻参数'));
      host.appendChild(selectField('模式', el.params.mode, [['line', '逐行灰度（功率调制）'], ['dither', '1-bit 抖动（黑白点阵）'], ['vector', '轮廓描摹（矢量线）']], (v) => upd({ params: { mode: v } })));
      host.appendChild(selectField('扫描方向', el.params.direction, [['horizontal', '水平'], ['vertical', '垂直'], ['diagonal', '对角']], (v) => upd({ params: { direction: v } })));
      host.appendChild(numField('线密度 (线/mm)', el.params.linesPerMm, { step: 0.5, min: 0.5, max: 40 }, (v) => upd({ params: { linesPerMm: v } })));
      host.appendChild(selectField('抖动算法', el.params.dither, [['floyd-steinberg', 'Floyd–Steinberg'], ['atkinson', 'Atkinson'], ['threshold', '阈值'], ['ordered', '有序 Bayer']], (v) => upd({ params: { dither: v } })));
      host.appendChild(numField('阈值 (0–255)', el.params.threshold, { step: 1, min: 0, max: 255 }, (v) => upd({ params: { threshold: v } })));
      host.appendChild(numField('亮度 (-100–100)', el.params.brightness, { step: 1, min: -100, max: 100 }, (v) => upd({ params: { brightness: v } })));
      host.appendChild(numField('对比度 (-100–100)', el.params.contrast, { step: 1, min: -100, max: 100 }, (v) => upd({ params: { contrast: v } })));
      host.appendChild(numField('Gamma (0.1–5)', el.params.gamma, { step: 0.05, min: 0.1, max: 5 }, (v) => upd({ params: { gamma: v } })));
      host.appendChild(numField('简化容差 (mm，矢量模式)', el.params.simplifyMm, { step: 0.05, min: 0, max: 5 }, (v) => upd({ params: { simplifyMm: v } })));
      host.appendChild(checkField('反相（黑白互换）', el.params.invert, (v) => upd({ params: { invert: v } })));
      host.appendChild(checkField('双向扫描', el.params.bidirectional, (v) => upd({ params: { bidirectional: v } })));
      host.appendChild(checkField(el.flipH ? '水平翻转 ✓' : '水平翻转', el.flipH, (v) => upd({ flipH: v })));
      host.appendChild(checkField(el.flipV ? '垂直翻转 ✓' : '垂直翻转', el.flipV, (v) => upd({ flipV: v })));
    } else if (el.type === 'text') {
      host.appendChild(sectionTitle('文字内容'));
      host.appendChild(textField('文本', el.text, (v) => upd({ text: v }), true, 'prop-text'));
      const fams = app.fonts.filter(f => f.path).map(f => [f.family, f.family]);
      const cur = el.fontFamily || '';
      const fontSel = UI.el('select', { class: 'sl-select' });
      if (cur && !fams.some(f => f[0] === cur)) fontSel.add(new Option(cur, cur));
      for (const f of fams) fontSel.add(new Option(f[1], f[0]));
      fontSel.value = cur;
      fontSel.addEventListener('change', () => {
        const rec = app.fonts.find(f => f.family === fontSel.value);
        if (rec) upd({ fontFamily: rec.family, fontPath: rec.path });
      });
      if (!app.fontListLoaded) { loadFonts().then(() => { if (State.selectedElement() && State.selectedElement().id === el.id) renderProps(true); }); }
      host.appendChild(fieldRow('字体', fontSel));
      const fontBtns = [];
      const fontApi = root.laserAPI && root.laserAPI.fonts;
      if (fontApi && fontApi.importFont) fontBtns.push({ label: '导入字体…', action: () => { importFont(el.id); } });
      if (fontApi && fontApi.removeFont && el.fontPath && !/^system:/.test(el.fontPath)) fontBtns.push({ label: '删除当前字体', cls: 'sl-btn-danger', action: () => { removeFont(el.id); } });
      if (fontBtns.length) host.appendChild(btnRow(fontBtns));
      host.appendChild(UI.el('div', { class: 'sl-hint', text: '字体列表：' + (app.fontListLoaded ? app.fonts.filter(f => f.path).length + (IS_ANDROID ? ' 个可雕刻字体（系统字体 + 导入字体）' : ' 个可雕刻字体（含系统中文字体）') : '正在加载系统字体…') }));
      host.appendChild(numField('字号 (mm)', el.sizeMm, { step: 0.5, min: 0.5, max: 200 }, (v) => upd({ sizeMm: v })));
      host.appendChild(selectField('模式', el.mode, [['fill', '实心填充'], ['outline', '轮廓描线']], (v) => upd({ mode: v })));
      host.appendChild(numField('填充线距 (mm)', el.fillSpacingMm, { step: 0.01, min: 0.02, max: 2 }, (v) => upd({ fillSpacingMm: v })));
      host.appendChild(numField('字间距 (mm)', el.letterSpacingMm, { step: 0.1 }, (v) => upd({ letterSpacingMm: v })));
      host.appendChild(numField('行高（倍字号）', el.lineHeight, { step: 0.05, min: 0.5, max: 4 }, (v) => upd({ lineHeight: v })));
      host.appendChild(selectField('对齐', el.align, [['left', '左对齐'], ['center', '居中'], ['right', '右对齐']], (v) => upd({ align: v })));
    } else if (el.type === 'gcode') {
      host.appendChild(sectionTitle('G-code 信息'));
      host.appendChild(UI.el('div', { class: 'sl-hint', text: '已加载 ' + (el.gcode || '').split(/\r?\n/).length + ' 行。拖动 / 旋转 / 缩放后会按矢量重新生成位置。' }));
      host.appendChild(checkField('应用全局功率（勾选则按当前功率重算 S；不勾选保留原 G-code S 值）', el.power == null, (v) => upd({ power: v ? null : (State.getDoc().settings.powerPct || 100) })));
    }
    if (el.type !== 'gcode' || el.power != null) {
      host.appendChild(sectionTitle('功率与进给（覆盖全局）'));
      const useGlobalPower = el.power == null;
      host.appendChild(checkField(useGlobalPower ? '使用全局功率 ✓' : '使用全局功率', useGlobalPower, (v) => upd({ power: v ? null : State.getDoc().settings.powerPct })));
      host.appendChild(numField('功率 (%)', el.power == null ? State.getDoc().settings.powerPct : el.power, { step: 1, min: 0, max: 100 }, (v) => upd({ power: v })));
      const useGlobalFeed = el.feed == null;
      host.appendChild(checkField(useGlobalFeed ? '使用全局进给 ✓' : '使用全局进给', useGlobalFeed, (v) => upd({ feed: v ? null : State.getDoc().settings.feed })));
      host.appendChild(numField('进给 (mm/min)', el.feed == null ? State.getDoc().settings.feed : el.feed, { step: 10, min: 1 }, (v) => upd({ feed: v })));
    }
    host.appendChild(sectionTitle('操作'));
    host.appendChild(btnRow([
      { label: '复制元素', action: () => State.duplicateElement(el.id) },
      { label: '删除元素', cls: 'sl-btn-danger', action: () => State.removeElement(el.id) }
    ]));
  }
  function syncPropsGeometry(el) {
    if (!el) return;
    const refs = app.propsRefs;
    const active = document.activeElement;
    const set = (inp, v) => { if (inp && inp !== active) inp.value = v == null ? '' : v; };
    set(refs.x, el.x); set(refs.y, el.y); set(refs.rot, el.rotation || 0); set(refs.w, el.widthMm); set(refs.h, el.heightMm);
  }

  /* ---------------------------------------------------------------- laser */
  function buildLaserPanel() {
    const host = $('tab-laser');
    host.innerHTML = '';
    host.appendChild(sectionTitle('激光功率'));
    const pRow = UI.el('div', { class: 'sl-row' });
    app.laserRefs = {};
    app.laserRefs.power = UI.numInput(80, { step: 1, min: 0, max: 100 });
    app.laserRefs.power.addEventListener('change', () => { const v = clamp(Number(app.laserRefs.power.value) || 0, 0, 100); State.updateSettings({ powerPct: v }); });
    host.appendChild(fieldRow('功率 (%)', app.laserRefs.power));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: '全局功率作用于所有未单独覆盖功率的元素；也可在工具栏滑块上实时调整。' }));
    app.laserRefs.sMin = UI.numInput(0, { step: 1, min: 0 });
    app.laserRefs.sMin.addEventListener('change', () => State.updateSettings({ sMin: Number(app.laserRefs.sMin.value) || 0 }));
    host.appendChild(fieldRow('S 最小值', app.laserRefs.sMin));
    app.laserRefs.sMax = UI.numInput(1000, { step: 1, min: 1 });
    app.laserRefs.sMax.addEventListener('change', () => State.updateSettings({ sMax: Math.max(1, Number(app.laserRefs.sMax.value) || 1000) }));
    host.appendChild(fieldRow('S 最大值（GRBL $30）', app.laserRefs.sMax));
    const modeSel = UI.el('select', { class: 'sl-select' });
    modeSel.add(new Option('M4 动态功率（推荐）', 'M4')); modeSel.add(new Option('M3 恒定功率', 'M3'));
    modeSel.addEventListener('change', () => State.updateSettings({ laserOn: modeSel.value }));
    host.appendChild(fieldRow('激光模式', modeSel));
    app.laserRefs.mode = modeSel;
    app.laserRefs.feed = UI.numInput(1000, { step: 10, min: 1 });
    app.laserRefs.feed.addEventListener('change', () => State.updateSettings({ feed: Math.max(1, Number(app.laserRefs.feed.value) || 1000) }));
    host.appendChild(fieldRow('雕刻进给 (mm/min)', app.laserRefs.feed));
    app.laserRefs.travel = UI.numInput(3000, { step: 10, min: 1 });
    app.laserRefs.travel.addEventListener('change', () => State.updateSettings({ travelFeed: Math.max(1, Number(app.laserRefs.travel.value) || 3000) }));
    host.appendChild(fieldRow('空走进给 (mm/min)', app.laserRefs.travel));
    app.laserRefs.waW = UI.numInput(200, { step: 1, min: 10 });
    app.laserRefs.waW.addEventListener('change', () => State.updateSettings({ workArea: Object.assign({}, State.getDoc().settings.workArea, { w: Math.max(10, Number(app.laserRefs.waW.value) || 200) }) }));
    host.appendChild(fieldRow('画布宽度 (mm)', app.laserRefs.waW));
    app.laserRefs.waH = UI.numInput(200, { step: 1, min: 10 });
    app.laserRefs.waH.addEventListener('change', () => State.updateSettings({ workArea: Object.assign({}, State.getDoc().settings.workArea, { h: Math.max(10, Number(app.laserRefs.waH.value) || 200) }) }));
    host.appendChild(fieldRow('画布高度 (mm)', app.laserRefs.waH));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: '画布 / 网格范围（工作坐标，左下角为 X0 Y0），默认 200 × 200 mm。修改后画布立即按新尺寸重绘。' }));
    host.appendChild(btnRow([{ label: '恢复默认画布 200 × 200', action: () => { State.updateSettings({ workArea: { w: 200, h: 200 } }); UI.toast('画布已恢复默认 200 × 200 mm', 'ok'); } }]));
    const ro = UI.el('input', { type: 'checkbox' });
    ro.addEventListener('change', () => State.updateSettings({ returnToOrigin: ro.checked }));
    app.laserRefs.returnOrigin = ro;
    host.appendChild(UI.el('label', { class: 'sl-check' }, [ro, UI.el('span', { text: '完成后回到原点 (G0 X0 Y0)' })]));
    host.appendChild(btnRow([{ label: '把全局功率应用到所有元素', action: () => applyGlobalPowerToAll() }]));

    host.appendChild(sectionTitle('测试出光'));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: '⚠ 会让激光点燃：务必佩戴护目镜并确认光路安全。' }));
    const tfRow = UI.el('div', { class: 'sl-row' });
    app.laserRefs.tfPower = UI.numInput(5, { step: 1, min: 1, max: 100 });
    app.laserRefs.tfMs = UI.numInput(300, { step: 50, min: 50, max: 5000 });
    tfRow.append(fieldRow('功率 %', app.laserRefs.tfPower), fieldRow('时长 ms', app.laserRefs.tfMs));
    host.appendChild(tfRow);
    host.appendChild(btnRow([{ label: '测试出光', cls: 'sl-btn-danger', action: testFire }]));

    host.appendChild(sectionTitle('对焦（激光常亮）'));
    host.appendChild(UI.el('div', { class: 'sl-hint', id: 'focus-state-hint', text: '点击「对焦」后激光以低功率持续常亮（M3 S…），用于手动调整透镜对焦；再次点击或发送 M5 关闭。' }));
    const foRow = UI.el('div', { class: 'sl-row' });
    app.laserRefs.focusPower = UI.numInput(1, { step: 0.5, min: 0.1, max: 20 });
    app.laserRefs.focusPower.addEventListener('change', () => State.updateSettings({ focusPowerPct: clamp(Number(app.laserRefs.focusPower.value) || 1, 0.1, 20) }));
    app.laserRefs.focusSec = UI.numInput(30, { step: 5, min: 5, max: 600 });
    app.laserRefs.focusSec.addEventListener('change', () => State.updateSettings({ focusTimeSec: Math.round(clamp(Number(app.laserRefs.focusSec.value) || 30, 5, 600)) }));
    foRow.append(fieldRow('对焦功率 % (0.1–20)', app.laserRefs.focusPower), fieldRow('自动关闭 (秒)', app.laserRefs.focusSec));
    host.appendChild(foRow);
    const focusBtn = UI.el('button', { class: 'sl-btn sl-btn-danger', text: '开启对焦常亮', onClick: toggleFocus });
    app.laserRefs.focusBtn = focusBtn;
    const focusRow = UI.el('div', { class: 'sl-btns' }); focusRow.appendChild(focusBtn); host.appendChild(focusRow);

    host.appendChild(sectionTitle('区域预览（低功率轮廓）'));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: '点击「预览区域」后，激光头会以低功率沿实际雕刻范围外框走一圈，便于确认位置和大小。' }));
    const frRow = UI.el('div', { class: 'sl-row' });
    app.laserRefs.framePower = UI.numInput(1, { step: 0.5, min: 0.1, max: 100 });
    app.laserRefs.framePower.addEventListener('change', () => State.updateSettings({ framePowerPct: clamp(Number(app.laserRefs.framePower.value) || 1, 0.1, 100) }));
    app.laserRefs.frameFeed = UI.numInput(3000, { step: 100, min: 100 });
    app.laserRefs.frameFeed.addEventListener('change', () => State.updateSettings({ frameFeed: Math.max(100, Number(app.laserRefs.frameFeed.value) || 3000) }));
    frRow.append(fieldRow('轮廓功率 %', app.laserRefs.framePower), fieldRow('轮廓进给 (mm/min)', app.laserRefs.frameFeed));
    host.appendChild(frRow);
    host.appendChild(btnRow([{ label: '预览区域', action: framePreview }]));

    host.appendChild(sectionTitle('GRBL 设备配置'));
    host.appendChild(btnRow([{ label: '打开 GRBL 配置 ($$)…', action: openGrblConfig }]));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: 'LaserGRBL 兼容：状态 / Real-time Overrides / Alarm / Error 解码 / $$ 配置读写 / 自定义按钮 / 颜色方案。' }));
  }
  function syncLaserPanel() {
    const refs = app.laserRefs; if (!refs) return;
    const s = State.getDoc().settings; const active = document.activeElement;
    const set = (inp, v) => { if (inp && inp !== active) inp.value = v; };
    set(refs.power, s.powerPct); set(refs.sMin, s.sMin); set(refs.sMax, s.sMax); set(refs.feed, s.feed); set(refs.travel, s.travelFeed);
    set(refs.mode, s.laserOn || 'M4'); set(refs.waW, s.workArea.w); set(refs.waH, s.workArea.h);
    set(refs.framePower, s.framePowerPct == null ? 1 : s.framePowerPct); set(refs.frameFeed, s.frameFeed == null ? 3000 : s.frameFeed);
    set(refs.focusPower, s.focusPowerPct == null ? 1 : s.focusPowerPct); set(refs.focusSec, s.focusTimeSec == null ? 30 : s.focusTimeSec);
    if (refs.returnOrigin && refs.returnOrigin !== active) refs.returnOrigin.checked = !!s.returnToOrigin;
    updateFocusUI();
  }
  function applyGlobalPowerToAll() {
    State.snapshot();
    const doc = State.getDoc();
    for (const el of doc.elements) el.power = null;
    State.emit('change', { doc, selection: State.getSelection(), layout: true });
    UI.toast('已把全局功率应用到所有元素');
    scheduleBuild();
  }
  async function testFire() {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机', 'error'); return; }
    if (app.handshaking || !app.grblReady) { UI.toast('尚未收到 GRBL 回应，请稍候', 'error'); return; }
    if (app.streaming) { UI.toast('正在发送任务，请等它完成或先停止', 'error'); return; }
    if (app.focusOn) { UI.toast('对焦激光正在常亮，请先点击「关闭激光」', 'error'); return; }
    const pct = Number(app.laserRefs.tfPower.value), ms = Number(app.laserRefs.tfMs.value);
    if (!(pct > 0 && pct <= 100) || !(ms >= 50 && ms <= 5000)) { UI.toast('参数无效：功率 1–100%，时长 50–5000 ms', 'error'); return; }
    const s = State.getDoc().settings;
    const S = Math.round(s.sMin + (s.sMax - s.sMin) * pct / 100);
    const ok = await UI.confirm('测试出光会让激光点燃。\n请佩戴护目镜、确认光路无人、材料不可燃。\n\n功率 ' + pct + '%（S' + S + '）· 持续 ' + ms + ' ms', { title: '测试出光', okText: '出光', danger: true });
    if (!ok) return;
    addLog('tx', 'M3 S' + S); app.grbl.send('M3 S' + S);
    setTimeout(() => { if (app.grbl) { addLog('tx', 'M5'); app.grbl.send('M5'); } }, ms);
    setMsg('测试出光 ' + ms + ' ms');
  }

  /* -------------------------------------------------------------- grbl cfg */
  function openGrblConfig() {
    if (!root.SL.GrblConfigDialog) { UI.toast('配置对话框不可用', 'error'); return; }
    const handleRef = { h: null };
    const settingsObj = app.grblSettings;
    const h = root.SL.GrblConfigDialog.open({
      settings: settingsObj, connected: app.connected,
      onWrite: async (key, value) => { const r = await sendAndWait('$' + key + '=' + value); if (r && r.ok) app.grblSettings[key] = value; return r; },
      onReadAll: () => { if (sendCommand('$$')) setTimeout(() => { if (handleRef.h && typeof handleRef.h.setRows === 'function') handleRef.h.setRows(app.grblSettings); }, 700); },
      onImport: async (obj) => { for (const k of Object.keys(obj || {})) { await sendAndWait('$' + k + '=' + obj[k]); app.grblSettings[k] = obj[k]; } if (handleRef.h && handleRef.h.setRows) handleRef.h.setRows(app.grblSettings); },
      onExport: (obj) => downloadJson(obj, 'grbl-settings.json')
    });
    handleRef.h = h;
    return h;
  }
  function sendAndWait(text, timeoutMs) {
    timeoutMs = timeoutMs || 2000;
    return new Promise((resolve) => {
      if (!app.grbl || !app.connected) { resolve({ ok: false, error: '未连接' }); return; }
      const entry = { resolve, timer: setTimeout(() => { const i = app.pendingAcks.indexOf(entry); if (i >= 0) app.pendingAcks.splice(i, 1); resolve({ ok: false, error: '响应超时' }); }, timeoutMs) };
      app.pendingAcks.push(entry);
      addLog('tx', text); try { app.grbl.send(text); } catch (e) { clearTimeout(entry.timer); const i = app.pendingAcks.indexOf(entry); if (i >= 0) app.pendingAcks.splice(i, 1); resolve({ ok: false, error: e.message }); }
    });
  }
  function downloadJson(obj, name) {
    try {
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
      UI.toast('已导出 ' + name, 'ok');
    } catch (e) { UI.toast('导出失败：' + e.message, 'error'); }
  }

  /* ----------------------------------------------------------------- jog */
  function buildJogPanel() {
    const host = $('tab-jog');
    host.innerHTML = '';
    host.appendChild(sectionTitle('工作位置 (mm)'));
    host.appendChild(UI.el('div', { class: 'pos-display', id: 'jog-pos', text: 'X 0.00   Y 0.00   Z 0.00', title: '工作坐标：以工作原点为 (0,0)，与画布坐标一致（MPos − WCO）' }));
    host.appendChild(sectionTitle('步进距离'));
    const stepSel = UI.el('select', { class: 'sl-select', id: 'jog-step' });
    for (const v of ['0.1', '1', '5', '10', '50']) stepSel.add(new Option(v + ' mm', v));
    stepSel.value = '10';
    host.appendChild(fieldRow('步长', stepSel));
    const feedInp = UI.numInput(1000, { step: 100, min: 1, id: 'jog-feed' });
    host.appendChild(fieldRow('Jog 进给', feedInp));
    const pad = UI.el('div', { class: 'jog-pad' });
    const addPad = (label, dx, dy, cls) => pad.appendChild(UI.el('button', { class: cls || '', text: label, title: 'Jog X' + (dx || 0) + ' Y' + (dy || 0), onClick: () => jogBy(dx, dy) }));
    pad.appendChild(UI.el('span')); addPad('Y ↑', 0, 1); pad.appendChild(UI.el('span'));
    addPad('X ←', -1, 0); pad.appendChild(UI.el('button', { class: 'jog-center', text: '⌂', title: '回到工作原点 G0 X0 Y0', onClick: () => goWorkOrigin() })); addPad('X →', 1, 0);
    pad.appendChild(UI.el('span')); addPad('Y ↓', 0, -1); pad.appendChild(UI.el('span'));
    host.appendChild(pad);
    host.appendChild(btnRow([
      { label: '回到工作原点 (G0 X0 Y0)', action: () => goWorkOrigin() },
      { label: '设当前位置为工作原点 (G54，保存到 GRBL)', action: () => setWorkOrigin() }
    ]));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: '设置工作原点会发送 G92.1 → G10 P1 L20 X0 Y0 → G54：当前位置即画布 (0,0)，并保存在 GRBL 中（复位/断电后仍有效）。' }));
    host.appendChild(sectionTitle('设备'));
    host.appendChild(btnRow([
      { label: '解除报警 ($X)', action: () => sendCommand('$X') },
      { label: '回零 ($H)', action: () => sendCommand('$H') },
      { label: '软复位 (Ctrl-X)', action: () => softReset() },
      { label: '查询状态 (?)', action: () => { if (app.grbl) app.grbl.requestStatus(); } }
    ]));
    host.appendChild(UI.el('div', { class: 'sl-hint', text: 'Jog 使用 GRBL 1.1 相对 $J 指令（$J=G91 G21 X10 F1000），运行时可被实时指令中断。' }));
  }
  function jogBy(dx, dy) {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机', 'error'); return; }
    const step = Number($('jog-step').value) || 1;
    const feed = Number($('jog-feed').value) || 1000;
    const parts = ['$J=G91', 'G21'];
    if (dx) parts.push('X' + (dx * step));
    if (dy) parts.push('Y' + (dy * step));
    parts.push('F' + feed);
    sendCommand(parts.join(' '));
  }
  function sendCommand(text) {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机', 'error'); return false; }
    addLog('tx', text);
    try { app.grbl.send(text); } catch (e) { addLog('err', e.message); return false; }
    return true;
  }
  function softReset() {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机', 'error'); return; }
    if (app.focusOn) { clearFocusTimer(); app.focusOn = false; updateFocusUI(); updateSendButtons(); }
    app.coordOffsets.G92 = [0, 0, 0]; recomputeWco();
    addLog('tx', 'Ctrl-X (软复位)'); app.grbl.softReset(); setMsg('已发送软复位（GRBL 会熄灭激光并清除临时 G92 偏移；工作原点 G54 保留）');
  }

  /* ------------------------------------------------------- frame preview */
  function formatMm(v) { return Number(v).toFixed(2); }
  function framePreview() {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机（或选择模拟 GRBL）', 'error'); return; }
    if (app.handshaking || !app.grblReady) { UI.toast('尚未收到 GRBL 回应，请稍候', 'error'); return; }
    if (app.streaming) { UI.toast('正在发送任务，请等它完成或先停止', 'error'); return; }
    if (app.focusOn) { UI.toast('对焦激光正在常亮，请先点击「关闭激光」', 'error'); return; }
    rebuildJob().then(async () => {
      const bb = app.jobBBox;
      if (!bb) { UI.toast('没有可预览的雕刻内容', 'error'); return; }
      const s = State.getDoc().settings;
      const pct = clamp(Number(s.framePowerPct == null ? 1 : s.framePowerPct), 0.1, 100);
      const feed = Math.max(100, Number(s.frameFeed) || 3000);
      const S = Math.max(1, Math.round(s.sMin + (s.sMax - s.sMin) * pct / 100));
      const w = bb.x1 - bb.x0, h = bb.y1 - bb.y0;
      const timeMs = ((2 * (w + h)) / feed) * 60000;
      const f = (n) => Number(n).toFixed(3);
      const lines = [
        'G21', 'G90', 'G54', 'M5',
        'G0 X' + f(bb.x0) + ' Y' + f(bb.y0),
        'M3 S' + S,
        'G1 X' + f(bb.x1) + ' Y' + f(bb.y0) + ' F' + feed,
        'G1 X' + f(bb.x1) + ' Y' + f(bb.y1),
        'G1 X' + f(bb.x0) + ' Y' + f(bb.y1),
        'G1 X' + f(bb.x0) + ' Y' + f(bb.y0),
        'M5'
      ];
      if (app.streaming) return;
      addLog('info', '区域预览：X ' + formatMm(bb.x0) + '–' + formatMm(bb.x1) + '  Y ' + formatMm(bb.y0) + '–' + formatMm(bb.y1) + '  ·  ' + formatMm(w) + ' × ' + formatMm(h) + ' mm  ·  ' + pct + '%（S' + S + '）· F' + feed);
      beginSend({ lines, lineCount: lines.length, timeMs }, 'frame');
    }).catch((e) => UI.toast('预览失败：' + e.message, 'error'));
  }

  /* ------------------------------------------------------------- sending */
  function updateSendButtons() {
    const running = !!app.streaming;
    const ready = app.connected && !!app.grblReady && !app.handshaking;
    const focus = !!app.focusOn;
    $('btn-send').disabled = !ready || running || focus;
    $('btn-frame').disabled = !ready || running || focus;
    if ($('btn-focus')) $('btn-focus').disabled = !ready || running;
    $('btn-pause').disabled = !app.connected || focus;
    $('btn-resume').disabled = !app.connected || focus;
    $('btn-stop').disabled = !app.connected;
    $('btn-send').textContent = running ? '发送中…' : '开始雕刻';
    $('btn-pause').classList.toggle('active', running && app.paused);
    $('btn-resume').classList.toggle('active', running && !app.paused);
    updateFocusUI();
  }
  async function startSend() {
    if (!app.grbl || !app.connected) { UI.toast('请先连接雕刻机（或选择模拟 GRBL）', 'error'); return; }
    if (app.handshaking || !app.grblReady) { UI.toast('尚未收到 GRBL 回应，请稍候', 'error'); return; }
    if (app.streaming) return;
    if (app.focusOn) { UI.toast('对焦激光正在常亮，请先点击「关闭激光」', 'error'); return; }
    const job = await rebuildJob();
    if (!job || !job.lines || !job.lines.length) { UI.toast('没有可发送的内容', 'error'); return; }
    const doc = State.getDoc();
    const ok = await UI.confirm('将向雕刻机发送 ' + job.lineCount + ' 行 G-code。\n预计耗时 ' + UI.formatDuration(job.timeMs) + ' · 激光功率 ' + doc.settings.powerPct + '%\n\n请确认已放置好材料并佩戴护目镜。', { title: '开始雕刻', okText: '开始' });
    if (!ok) return;
    beginSend(job);
  }
  function beginSend(job, kind) {
    app.sendKind = kind === 'frame' ? 'frame' : 'job';
    app.streaming = true; app.paused = false; app.finished = false; app.finishedSend = false;
    updateSendButtons();
    $('st-progress').textContent = '已发 0 / ' + job.lines.length;
    $('st-buffer').value = 0;
    addLog('info', (app.sendKind === 'frame' ? '开始区域预览 ' : '开始发送 ') + job.lines.length + ' 行 …');
    const sender = new root.SL.Grbl.StreamSender(app.grbl, {
      onProgress: (p) => { updateProgress(p); },
      onFinish: (res) => { finishSend(res); }
    });
    app.sender = sender;
    let promise;
    try { promise = sender.start(job.lines); } catch (e) { finishSend({ ok: false, error: e.message }); return; }
    promise.then((res) => finishSend(res)).catch((e) => finishSend({ ok: false, error: e.message }));
  }
  function updateProgress(p) {
    if (!p) return;
    $('st-progress').textContent = '已发 ' + p.sent + ' / ' + p.total;
    $('st-buffer').value = p.total ? Math.round(128 * p.sent / p.total) : 0;
  }
  function finishSend(res) {
    if (app.finishedSend) return; app.finishedSend = true;
    app.streaming = false; app.paused = false; app.sender = null;
    updateSendButtons();
    if (res && res.cancelled) { addLog('info', '发送已取消（软复位）'); setMsg('已停止'); }
    else if (res && res.ok) {
      if (app.sendKind === 'frame') { UI.toast('区域预览完成', 'ok'); addLog('info', '区域预览完成'); setMsg('预览完成'); }
      else { UI.toast('雕刻完成', 'ok'); addLog('info', '雕刻完成'); setMsg('完成'); }
    }
    else {
      let e = res && res.error;
      if (e && typeof e === 'object') e = '错误 ' + (e.code != null ? e.code : '') + (e.text ? '：' + e.text : '');
      const msg = '发送失败' + (e ? '：' + e : '');
      UI.toast(msg, 'error'); addLog('err', msg); setMsg(msg);
    }
  }
  function pauseSend() {
    if (!app.grbl || !app.connected) return;
    if (app.streaming && app.sender) { app.sender.pause(); app.paused = true; addLog('info', '已暂停（Feed Hold）'); setMsg('已暂停'); updateSendButtons(); }
    else { app.grbl.feedHold(); addLog('tx', '! (Feed Hold)'); setMsg('已暂停'); }
  }
  function resumeSend() {
    if (!app.grbl || !app.connected) return;
    if (app.streaming && app.sender) { app.sender.resume(); app.paused = false; addLog('info', '继续'); setMsg('继续'); updateSendButtons(); }
    else { app.grbl.resume(); addLog('tx', '~ (Resume)'); setMsg('继续'); }
  }
  function stopSend() {
    if (!app.grbl || !app.connected) return;
    if (app.focusOn) { stopFocus('已停止对焦，激光关闭'); return; }
    if (app.streaming && app.sender) { try { app.sender.cancel(); } catch (e) {} addLog('info', '已请求停止（软复位）'); setMsg('已停止'); }
    else softReset();
  }

  /* -------------------------------------------------------------- project */
  function promptText(title, label, value) {
    return new Promise((resolve) => {
      let done = false;
      const m = UI.modal({ title, width: 420, onClose: () => { if (!done) resolve(null); } });
      const input = UI.el('input', { class: 'sl-input', type: 'text', value: value || '' });
      input.style.width = '100%';
      m.body.appendChild(UI.field(label, input));
      const row = UI.el('div', { class: 'sl-modal-actions' });
      const cancel = UI.el('button', { class: 'sl-btn', text: '取消', onClick: () => m.close() });
      const ok = UI.el('button', { class: 'sl-btn sl-btn-primary', text: '确定', onClick: () => { done = true; resolve(input.value); m.close(); } });
      row.append(cancel, ok); m.body.appendChild(row);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok.click(); });
      setTimeout(() => { input.focus(); input.select(); }, 40);
    });
  }
  async function saveProject(saveAs) {
    if (!root.laserAPI || !root.laserAPI.projects) { UI.toast('仅桌面应用可用', 'error'); return; }
    let name = State.getDoc().name;
    if (saveAs || !State.getProjectId() || name === '未命名项目') {
      const entered = await promptText(saveAs ? '另存为项目' : '保存项目', '项目名称', name === '未命名项目' ? '我的雕刻' : name);
      if (entered == null) return;
      name = (entered || '').trim() || name;
      State.setDocName(name);
    }
    let thumbnail = null;
    try { thumbnail = root.SL.Preview.makeThumbnail(320); } catch (e) {}
    const project = State.toProject(thumbnail);
    if (saveAs) delete project.id;
    try {
      const res = await root.laserAPI.projects.save({ project });
      if (res && res.id) { State.setProjectId(res.id); }
      State.markSaved();
      UI.toast('项目已保存：' + name, 'ok');
    } catch (e) { UI.toast('保存失败：' + e.message, 'error'); }
  }
  function openLibrary() {
    if (!root.SL.ProjectLibrary) { UI.toast('项目库不可用', 'error'); return; }
    root.SL.ProjectLibrary.open({ onLoad: (project) => {
      State.loadProject(project);
      UI.toast('已打开项目：' + (project.name || ''), 'ok');
    } });
  }
  async function exportGcode() {
    const job = await rebuildJob();
    if (!job || !job.lines.length) { UI.toast('没有可导出的 G-code', 'error'); return; }
    try {
      const res = await root.laserAPI.dialog.saveGcode({ text: job.gcode, defaultName: (State.getDoc().name || 'engraving') + '.gcode' });
      if (res && res.path) UI.toast('已导出：' + res.path, 'ok');
    } catch (e) { UI.toast('导出失败：' + e.message, 'error'); }
  }
  async function newProject() {
    if (State.isDirty()) { const ok = await UI.confirm('当前项目有未保存的修改，确定新建？', { danger: true, okText: '新建' }); if (!ok) return; }
    State.init();
    const doc = State.newDoc('未命名项目');
    doc.settings = Object.assign({}, State.defaultSettings(), app.appSettings.docSettings || {});
    app.localOpsCache.clear(); root.SL.Preview.gcodeCache.clear(); if (root.SL.Preview.clearSimCache) root.SL.Preview.clearSimCache();
    State.replaceDoc(doc);
    app.propsKey = null;
    UI.toast('已新建项目');
  }
  async function openProject() { openLibrary(); }

  /* ------------------------------------------------------------------ ui */
  function switchTab(name) {
    for (const btn of document.querySelectorAll('#right-tabs .tab')) btn.classList.toggle('active', btn.dataset.tab === name);
    for (const n of ['props', 'laser', 'jog', 'console']) { const body = $('tab-' + n); if (body) body.classList.toggle('hidden', n !== name); }
    if (root.SLAndroidUI && root.SLAndroidUI.setTab && document.body.classList.contains('mobile')) root.SLAndroidUI.setTab(name);
  }
  function syncAndroidChrome() {
    if (!IS_ANDROID) return;
    const api = root.laserAPI && root.laserAPI.android;
    if (!api || !api.setChrome) return;
    try {
      const cs = root.getComputedStyle(document.body);
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(cs.backgroundColor || '');
      if (!m) return;
      const hex = '#' + [m[1], m[2], m[3]].map((v) => ('0' + Number(v).toString(16)).slice(-2)).join('');
      api.setChrome(hex);
    } catch (e) { /* 状态栏配色仅影响观感 */ }
  }
  function setScheme(scheme) {
    document.body.dataset.scheme = scheme || 'default';
    try { root.localStorage.setItem('star.scheme', scheme || 'default'); } catch (e) {}
    app.appSettings.scheme = scheme || 'default';
    saveAppSettingsDebounced();
    root.SL.Preview.render();
    syncAndroidChrome();
  }
  function applyDocToPanels() {
    const doc = State.getDoc();
    const s = doc.settings;
    const slider = $('power-slider');
    if (slider && slider !== document.activeElement) slider.value = s.powerPct;
    if ($('power-value')) $('power-value').textContent = s.powerPct + '%';
    syncLaserPanel();
  }

  const MENUS = {
    grbl() {
      return [
        { label: app.connected ? '断开连接' : '连接雕刻机', action: toggleConnect },
        { sep: true },
        { label: '查询状态 (?)', action: () => { if (app.grbl) app.grbl.requestStatus(); } },
        { label: '读取版本 ($I)', action: () => sendCommand('$I') },
        { label: '读取配置 ($$)', action: () => sendCommand('$$') },
        { label: '读取运行模式 ($G)', action: () => sendCommand('$G') },
        { sep: true },
        { label: '解除报警 ($X)', action: () => sendCommand('$X') },
        { label: '回零 ($H)', action: () => sendCommand('$H') },
        { label: '软复位 (Ctrl-X)', action: softReset },
        { sep: true },
        { label: 'GRBL 配置 ($$)…', action: openGrblConfig },
        { label: '刷新串口列表', action: refreshPortsAndKeep }
      ].concat(IS_ANDROID ? [
        { sep: true },
        { label: '蓝牙设置…', action: openBluetoothSettings }
      ] : []);
    },
    file() {
      return [
        { label: '新建项目', kbd: '⌘N', action: newProject },
        { sep: true },
        { label: '导入图片…', kbd: '⌘I', action: addImage },
        { label: '导入 SVG…', action: importSvg },
        { label: '加载 G-code 文件…', action: loadGcodeFile },
        ...(IS_ANDROID ? [
          { sep: true },
          { label: '导入字体（TTF/OTF/TTC）…', action: () => importFont(null) }
        ] : []),
        { sep: true },
        { label: '保存项目', kbd: '⌘S', action: () => saveProject(false) },
        { label: '另存为项目…', action: () => saveProject(true) },
        { label: '项目库…', kbd: '⌘O', action: openLibrary },
        { sep: true },
        { label: '导出 G-code…', kbd: '⌘E', action: exportGcode }
      ];
    },
    tools() {
      return [
        { label: '添加文字', action: addText },
        { label: '显示刀路', checked: !!root.SL.Preview.showToolpath, action: toggleToolpath },
        { sep: true },
        { label: '撤销', kbd: '⌘Z', action: () => State.undo() },
        { label: '重做', kbd: '⇧⌘Z', action: () => State.redo() },
        { label: '复制所选元素', kbd: '⌘D', action: () => { const e = State.selectedElement(); if (e) State.duplicateElement(e.id); } },
        { label: '删除所选元素', kbd: '⌫', action: () => { const e = State.selectedElement(); if (e) State.removeElement(e.id); } },
        { sep: true },
        { label: '把所有元素功率重置为全局', action: resetAllPower },
        { label: '预览雕刻区域（低功率轮廓）', action: () => { switchTab('laser'); framePreview(); } },
        { label: '测试出光…', action: () => { switchTab('laser'); testFire(); } }
      ];
    },
    scheme() {
      const cur = document.body.dataset.scheme || 'default';
      return [
        { label: '默认（浅色）', checked: cur === 'default', action: () => setScheme('default') },
        { label: '深色', checked: cur === 'dark', action: () => setScheme('dark') },
        { label: 'CAD 工业风', checked: cur === 'cad', action: () => setScheme('cad') },
        { label: '蓝激光', checked: cur === 'blue-laser', action: () => setScheme('blue-laser') },
        { label: '红激光', checked: cur === 'red-laser', action: () => setScheme('red-laser') }
      ];
    },
    help() {
      return [
        { label: '操作说明…', action: () => showHelp('guide') },
        { label: '快捷键…', action: () => showHelp('keys') },
        { label: '关于 StarLaser Studio…', action: showAbout }
      ];
    }
  };
  function toggleToolpath() {
    const chk = $('chk-toolpath'); chk.checked = !chk.checked; root.SL.Preview.showToolpath = chk.checked; root.SL.Preview.render();
  }
  function resetAllPower() {
    State.snapshot(); const doc = State.getDoc();
    for (const el of doc.elements) el.power = null;
    State.emit('change', { doc, selection: State.getSelection(), layout: true });
    UI.toast('已重置为全局功率');
    scheduleBuild();
  }
  function showHelp(kind) {
    const m = UI.modal({ title: kind === 'keys' ? '快捷键' : '操作说明', width: 620 });
    const pcLines = kind === 'keys' ? [
      '⌘S — 保存项目', '⌘O — 项目库', '⌘I — 导入图片（文件菜单）', '⌘E — 导出 G-code', '⌘N — 新建项目',
      '⌘Z / ⇧⌘Z — 撤销 / 重做', '⌘D — 复制所选元素', 'Delete / Backspace — 删除所选元素', 'Esc — 取消选择',
      '滚轮 — 缩放画布', '拖拽元素 — 移动', '拖拽四角手柄 — 缩放', '双击文字 — 编辑文字'
    ] : [
      '1. 连接：在工具栏选择串口（蓝牙模块为 cu.doiot-SPP，115200），点击「连接」。没有硬件时可选择「模拟 GRBL」体验完整流程。',
      '2. 导入图片：左侧「+ 图片」、文件 → 导入图片，或直接把 PNG / JPG / GIF / BMP / WebP 拖到画布上（落在拖放位置）。选中图片后在右侧「属性」里调整模式（逐行灰度 / 1-bit 抖动 / 轮廓描摹）、线密度、亮度、对比度等。',
      '2b. 画布模拟：图片按当前模式、参数和功率实时显示近似烧灼效果（逐行灰度按扫描线显示、抖动模式显示黑白点阵、轮廓模式显示描摹线、功率越低越浅），调整参数后画布立即同步。',
      '3. 文字：工具栏「添加文字」，在右侧输入文字、选择系统字体（含中文）、字号、填充或轮廓。',
      '4. 保存与复用：文件 → 保存项目（项目库可搜索、收藏、打开），下次可直接从项目库调用。',
      '5. 功率：工具栏滑块或「激光」页设置全局功率；也可为单个元素单独设功率。S 映射为 sMin + (sMax - sMin) × 功率% × 灰度。',
      '6. 预览区域：点击工具栏「预览区域」立即开始（无需确认），激光头以最低功率沿实际雕刻范围外框走一圈（功率/速度在「激光」页设置，默认 1% / 3000 mm/min）。',
      '6b. 画布大小：「激光」页的「画布宽度 / 画布高度」可随时修改，点「恢复默认画布 200 × 200」即可还原。',
      '7. 雕刻：点击「开始雕刻」，软件按 GRBL 字符计数流控发送；可暂停（Feed Hold）、继续、停止（软复位）。',
      '8. 兼容 LaserGRBL：GRBL 配置 $$、Alarm/Error 中文解码、Jog、实时 Overrides、自定义按钮、配色方案、G-code 文件加载。'
    ];
    const lines = IS_ANDROID ? (kind === 'keys' ? [
      'Android 版以触摸手势和工具栏为主，不显示桌面快捷键。',
      '单指拖动 — 移动元素', '拖动四角手柄 — 缩放元素', '双指捏合 — 缩放画布', '双击文字 — 编辑文字',
      '点按画布空白处 — 取消选择',
      '文件菜单：新建 / 导入图片 / 导入 SVG / 加载 G-code / 导入字体 / 保存项目 / 项目库 / 导出 G-code',
      '右侧「属性」标签中可编辑文字、尺寸、模式、功率与进给参数'
    ] : [
      '1. 连接：先在系统蓝牙设置里配对雕刻机（PIN 常用 1234 或 0000），回到本软件点「刷新串口列表」，选择蓝牙 SPP 设备（波特率通常 115200），点「连接」。没有硬件时可选择「模拟 GRBL（无需硬件）」体验完整流程。',
      '2. 触摸手势：单指拖动元素移动；拖动四角手柄缩放；点按空白处取消选择；双指捏合缩放画布；双击文字进入编辑。',
      '3. 文字：工具栏「添加文字」，在右侧「属性」里输入文字、选择字体（系统字体 + 导入字体），调整字号、模式、行距等。',
      '4. 导入字体：文件 → 导入字体（TTF/OTF/TTC）…，或在文字的「属性」里点「导入字体…」，导入后自动应用到当前文字。删除导入字体：属性 → 删除当前字体。',
      '5. 导入图片 / SVG / G-code：工具栏「文件」下拉、左侧「+ 图片」或「文件」菜单。选中图片后在「属性」里调整模式（逐行灰度 / 1-bit 抖动 / 轮廓描摹）、线密度、亮度、对比度等，画布会实时显示近似烧灼效果。',
      '6. 画布大小与功率：在「属性」→「激光」页设置画布宽度 / 画布高度、全局功率与速度；也可为单个元素单独设功率。',
      '7. 预览、对焦与雕刻：工具栏「预览区域」以最低功率沿实际雕刻范围外框走一圈；「对焦」低功率常亮定位；「开始雕刻」后可按「暂停」「继续」「停止」控制。激光功率由 S 值控制（$30），请佩戴护目镜。',
      '8. 项目与导出：文件 → 保存项目 / 项目库（搜索、收藏、打开、导入导出）；文件 → 导出 G-code 把刀路保存为文件。',
      '9. 模拟 GRBL：没有硬件时选择「模拟 GRBL（无需硬件）」，可离线体验连接、对焦、预览、雕刻完整流程。',
      '10. 兼容 GRBL 配置 $$、Alarm/Error 中文解码、Jog、实时 Overrides、自定义按钮、配色方案、G-code 文件加载。'
    ]) : pcLines;
    for (const t of lines) m.body.appendChild(UI.el('div', { class: 'sl-confirm-text', style: { margin: '4px 0' }, text: t }));
  }
  async function showAbout() {
    let info = {};
    try { info = await root.laserAPI.app.info(); } catch (e) {}
    const m = UI.modal({ title: '关于 StarLaser Studio', width: 460 });
    const appName = info.name || '星光激光雕刻 Studio';
    const platform = IS_ANDROID ? ('Android ' + (info.android || '')) : (info.platform || navigator.platform);
    const platformLine = IS_ANDROID ? ('平台：' + platform) : ('平台：' + platform + '\nElectron：' + (info.electron || '-'));
    const text = appName + (info.version ? ' v' + info.version : '') + '\n\n面向 星光 4N6.5 蓝牙激光雕刻机（GRBL 1.1）的本机控制软件，操作逻辑与界面参考 LaserGRBL。\n\n' + platformLine + '\n数据目录：' + (info.userData || '-') + '\n\n功能：图片导入与实时烧灼模拟 / 可编辑文字与字体导入 / 项目保存与复用 / 功率调整 / 低功率区域预览 / G-code 流式发送 / 蓝牙 SPP 串口 / GRBL 配置';
    m.body.appendChild(UI.el('div', { class: 'sl-confirm-text', text }));
  }
  function closeMenus() {
    for (const n of document.querySelectorAll('.menu-pop')) n.remove();
    for (const n of document.querySelectorAll('.menu-root.open')) n.classList.remove('open');
  }
  function showMenuAt(rootEl, items) {
    closeMenus();
    const pop = UI.el('div', { class: 'menu-pop' });
    for (const it of items) {
      if (it.sep) { pop.appendChild(UI.el('div', { class: 'menu-sep' })); continue; }
      pop.appendChild(UI.el('button', { class: 'menu-item' + (it.checked ? ' checked' : ''), onClick: () => { closeMenus(); if (it.action) it.action(); } }, [
        UI.el('span', { text: it.label }), (!IS_ANDROID && it.kbd) ? UI.el('span', { class: 'kbd', text: it.kbd }) : null
      ]));
    }
    document.body.appendChild(pop);
    const r = rootEl.getBoundingClientRect();
    const left = Math.min(window.innerWidth - pop.offsetWidth - 6, r.left);
    let top = r.bottom + 2;
    if (top + pop.offsetHeight > window.innerHeight - 4) top = Math.max(4, r.top - pop.offsetHeight - 2);
    pop.style.left = Math.max(4, left) + 'px'; pop.style.top = top + 'px';
    return pop;
  }
  function wireMenus() {
    for (const rootEl of document.querySelectorAll('.menu-root')) {
      const btn = rootEl.querySelector('.menu-btn');
      btn.addEventListener('click', (ev) => { ev.stopPropagation(); const wasOpen = rootEl.classList.contains('open'); closeMenus(); if (wasOpen) return; rootEl.classList.add('open'); showMenuAt(rootEl, MENUS[rootEl.dataset.menu]()); });
      btn.addEventListener('mouseenter', () => { if (document.querySelector('.menu-root.open') && !rootEl.classList.contains('open')) { closeMenus(); rootEl.classList.add('open'); showMenuAt(rootEl, MENUS[rootEl.dataset.menu]()); } });
    }
    document.addEventListener('mousedown', (ev) => { if (!ev.target.closest('.menu-pop') && !ev.target.closest('.menu-root')) closeMenus(); });
    window.addEventListener('blur', closeMenus);
  }
  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(fr.error || new Error('读取失败'));
      fr.readAsDataURL(file);
    });
  }
  function isFileDrag(ev) {
    const dt = ev.dataTransfer; if (!dt) return false;
    if (dt.types) { for (const t of dt.types) if (t === 'Files') return true; }
    return !!(dt.files && dt.files.length);
  }
  function setupDragDrop() {
    const wrap = $('preview-wrap');
    let depth = 0;
    window.addEventListener('dragenter', (ev) => {
      if (!isFileDrag(ev)) return;
      ev.preventDefault(); depth++;
      if (wrap && !document.querySelector('.sl-modal')) wrap.classList.add('drop-active');
    });
    window.addEventListener('dragover', (ev) => {
      if (!isFileDrag(ev)) return;
      ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (ev) => {
      if (!isFileDrag(ev)) return;
      depth = Math.max(0, depth - 1);
      if (!depth && wrap) wrap.classList.remove('drop-active');
    });
    window.addEventListener('drop', async (ev) => {
      if (!isFileDrag(ev)) return;
      ev.preventDefault(); depth = 0; if (wrap) wrap.classList.remove('drop-active');
      if (document.querySelector('.sl-modal')) return;
      const files = Array.from(ev.dataTransfer.files || []);
      const imgs = files.filter(f => /^image\//.test(f.type || '') || /\.(png|jpe?g|gif|bmp|webp)$/i.test(f.name || ''));
      if (!imgs.length) { UI.toast(files.length ? '只支持拖入图片文件（PNG / JPG / GIF / BMP / WebP）' : '没有可导入的图片文件', 'error'); return; }
      let placeAt = null;
      const canvas = $('preview-canvas');
      if (canvas) {
        const r = canvas.getBoundingClientRect();
        if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
          placeAt = root.SL.Preview.screenToWorld(ev.clientX - r.left, ev.clientY - r.top);
        }
      }
      for (let i = 0; i < imgs.length; i++) {
        const f = imgs[i];
        try {
          const dataUrl = await readFileAsDataURL(f);
          const at = placeAt ? [placeAt[0] + i * 6, placeAt[1] - i * 6] : null;
          await addImageFromDataURL(f.name || '图片', dataUrl, { placeAt: at });
        } catch (e) { UI.toast('导入 ' + (f.name || '图片') + ' 失败：' + e.message, 'error'); }
      }
    });
  }
  function wireUi() {
    setupDragDrop();
    wireMenus();
    $('btn-connect').addEventListener('click', toggleConnect);
    const btBtn = $('btn-bt-settings');
    if (btBtn) btBtn.addEventListener('click', openBluetoothSettings);
    $('btn-open-file').addEventListener('click', (ev) => {
      ev.stopPropagation();
      const r = ev.currentTarget.getBoundingClientRect();
      const items = [
        { label: '导入图片…', action: addImage },
        { label: '导入 SVG…', action: importSvg },
        { label: '加载 G-code / .nc 文件…', action: loadGcodeFile }
      ];
      closeMenus(); showMenuAt(ev.currentTarget, items);
    });
    $('btn-add-text').addEventListener('click', addText);
    $('btn-add-image').addEventListener('click', addImage);
    $('btn-save-project').addEventListener('click', () => saveProject(false));
    $('btn-library').addEventListener('click', openLibrary);
    $('btn-export-gcode').addEventListener('click', exportGcode);
    $('btn-send').addEventListener('click', startSend);
    $('btn-frame').addEventListener('click', framePreview);
    $('btn-focus').addEventListener('click', toggleFocus);
    $('btn-pause').addEventListener('click', pauseSend);
    $('btn-resume').addEventListener('click', resumeSend);
    $('btn-stop').addEventListener('click', stopSend);
    $('chk-toolpath').addEventListener('change', () => { root.SL.Preview.showToolpath = $('chk-toolpath').checked; root.SL.Preview.render(); });
    $('btn-port-warn').addEventListener('click', () => { openPortDiagnostics(); });
    let focusRefreshTimer = null;
    const schedulePortsRefresh = () => {
      if (app.connected) return;
      clearTimeout(focusRefreshTimer);
      focusRefreshTimer = setTimeout(() => { refreshPortsAndKeep().catch(() => {}); }, 250);
    };
    window.addEventListener('focus', schedulePortsRefresh);
    if (IS_ANDROID) document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedulePortsRefresh(); });
    $('chk-mock').addEventListener('change', () => {
      const sel = $('port-select');
      if ($('chk-mock').checked) { if ([...sel.options].some(o => o.value === 'MOCK')) sel.value = 'MOCK'; }
      else if (sel.value === 'MOCK') { const first = [...sel.options].find(o => o.value !== 'MOCK'); if (first) sel.value = first.value; }
    });
    $('port-select').addEventListener('change', () => { $('chk-mock').checked = $('port-select').value === 'MOCK'; });
    $('baud-select').addEventListener('change', () => { app.appSettings.baud = Number($('baud-select').value); saveAppSettingsDebounced(); });
    const slider = $('power-slider');
    slider.addEventListener('input', () => { $('power-value').textContent = slider.value + '%'; });
    slider.addEventListener('change', () => { State.updateSettings({ powerPct: clamp(Number(slider.value) || 0, 0, 100) }); });
    $('btn-zoom-out').addEventListener('click', () => root.SL.Preview.zoomBy(1 / 1.2));
    $('btn-zoom-in').addEventListener('click', () => root.SL.Preview.zoomBy(1.2));
    $('btn-zoom-fit').addEventListener('click', () => root.SL.Preview.fit());
    for (const btn of document.querySelectorAll('#right-tabs .tab')) btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    $('btn-console-clear').addEventListener('click', () => { $('console-log').innerHTML = ''; });
    const cInput = $('console-input');
    const cSend = $('btn-console-send');
    if (cInput && cSend) {
      const doSend = () => { const text = cInput.value; if (!text.trim()) return; if (sendCommand(text)) cInput.value = ''; };
      cSend.addEventListener('click', doSend);
      cInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSend(); } });
    }
    document.addEventListener('focusout', (e) => {
      if (e.target && e.target.closest && e.target.closest('#tab-props')) {
        setTimeout(() => { if (!propsHasFocus()) renderProps(false); }, 0);
      }
    });
    document.addEventListener('keydown', (e) => {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      const typing = /INPUT|TEXTAREA|SELECT/.test(tag);
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProject(false); return; }
      if (mod && e.key.toLowerCase() === 'e') { e.preventDefault(); exportGcode(); return; }
      if (mod && e.key.toLowerCase() === 'o') { e.preventDefault(); openLibrary(); return; }
      if (mod && e.key.toLowerCase() === 'i') { e.preventDefault(); addImage(); return; }
      if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); newProject(); return; }
      if (mod && e.key.toLowerCase() === 'z') { if (typing) return; e.preventDefault(); if (e.shiftKey) State.redo(); else State.undo(); return; }
      if (mod && e.key.toLowerCase() === 'd') { if (typing) return; e.preventDefault(); const s = State.selectedElement(); if (s) State.duplicateElement(s.id); return; }
      if (e.key === 'Escape') { closeMenus(); if (!typing) State.select([]); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !typing) { const s = State.selectedElement(); if (s) { e.preventDefault(); State.removeElement(s.id); } }
    });
  }

  /* --------------------------------------------------------------- layers */
  const LAYER_ICON = { text: 'T', image: '▣', gcode: 'G' };
  function refreshLayers() {
    const host = $('layer-list'); if (!host) return;
    const doc = State.getDoc();
    const selIds = new Set(State.getSelection());
    host.innerHTML = '';
    const els = doc.elements || [];
    if (!els.length) {
      host.appendChild(UI.el('div', { class: 'layer-empty', text: '还没有内容。\n把图片直接拖到画布，或用上方「+ 图片」/「文件」菜单导入图片 / SVG / G-code，或添加文字。' }));
      return;
    }
    for (const el of els.slice().reverse()) {
      const row = UI.el('div', { class: 'layer-item' + (selIds.has(el.id) ? ' selected' : ''), title: el.name || '' });
      row.addEventListener('click', () => { State.select([el.id]); mobileShowProps(); });
      row.addEventListener('dblclick', () => { if (el.type === 'text') { State.select([el.id]); switchTab('props'); const ta = $('prop-text'); if (ta) { ta.focus(); ta.select(); } } });
      const icon = UI.el('span', { class: 'li-icon', text: LAYER_ICON[el.type] || '•' });
      const name = UI.el('span', { class: 'li-name', text: el.name || '(未命名)' });
      const sub = UI.el('span', { class: 'li-sub', text: Math.round(el.widthMm || 0) + '×' + Math.round(el.heightMm || 0) });
      const vis = UI.el('button', { class: 'li-btn', text: el.visible === false ? '○' : '●', title: el.visible === false ? '显示' : '隐藏' });
      vis.addEventListener('click', (e) => { e.stopPropagation(); State.updateElement(el.id, { visible: el.visible === false }); });
      const del = UI.el('button', { class: 'li-btn', text: '×', title: '删除' });
      del.addEventListener('click', (e) => { e.stopPropagation(); State.removeElement(el.id); });
      row.append(icon, name, sub, vis, del);
      host.appendChild(row);
    }
  }

  /* ----------------------------------------------------------------- boot */
  async function boot() {
    app.serial = new root.SL.SerialClient();
    // GrblClient 构造时自行订阅 transport.onData；此处仅缓存未连接时的数据，避免重复 feed。
    app.serial.onData((chunk) => { if (!app.grbl) app.pendingData.push(chunk); });
    app.serial.onClose(() => handleSerialClose());
    app.finishedSend = false;
    try { if (root.laserAPI) app.appSettings = (await root.laserAPI.settings.get()) || {}; } catch (e) { app.appSettings = {}; }
    if (!app.appSettings || typeof app.appSettings !== 'object') app.appSettings = {};
    if (app.appSettings.customButtons == null) app.appSettings.customButtons = [];
    setScheme(app.appSettings.scheme || 'dark');
    const doc = State.newDoc('未命名项目');
    doc.settings = Object.assign({}, State.defaultSettings(), app.appSettings.docSettings || {});
    State.replaceDoc(doc);
    app.lastSettingsSig = JSON.stringify(State.getDoc().settings);
    buildLaserPanel(); buildJogPanel();
    wireUi();
    root.SL.Preview.init($('preview-canvas'), {
      onZoom: (z) => { const n = $('zoom-label'); if (n) n.textContent = Math.round(z * 100) + '%'; },
      onDragEnd: () => { rebuildJob().catch((e) => console.error(e)); },
      onEditText: (el) => { State.select(el.id); switchTab('props'); mobileShowProps(); setTimeout(() => { const ta = $('prop-text'); if (ta) { ta.focus(); ta.select(); } }, 60); },
      onTextShaped: () => { /* dims get updated by textLocalOps during build */ }
    });
    State.on('change', (e) => {
      refreshLayers();
      if (e && e.selection) {}
      if (!propsHasFocus()) renderProps(false);
      applyDocToPanels();
      root.SL.Preview.render();
      persistDocSettings();
      scheduleBuild();
    });
    State.on('selection', () => { refreshLayers(); app.propsKey = null; renderProps(true); root.SL.Preview.render(); });
    State.on('load', () => { app.localOpsCache.clear(); app.propsKey = null; root.SL.Preview.gcodeCache.clear(); if (root.SL.Preview.clearSimCache) root.SL.Preview.clearSimCache(); });
    State.on('saved', () => { setMsg('已保存'); });
    if (root.SL.CustomButtonsPanel) {
      root.SL.CustomButtonsPanel.render($('custom-buttons-host'), {
        getButtons: () => app.appSettings.customButtons || [],
        setButtons: (list) => { app.appSettings.customButtons = list; saveAppSettingsDebounced(); },
        send: (text) => { if (sendCommand(text)) setMsg('已发送自定义按钮指令'); }
      });
    }
    await refreshPorts();
    updateConnUI();
    refreshLayers(); renderProps(true); applyDocToPanels();
    root.SL.Preview.render();
    setTimeout(() => rebuildJob().catch((e) => console.error(e)), 100);
    loadFonts().then(() => { if (State.selectedElement() && State.selectedElement().type === 'text') app.propsKey = null; });
    addLog('info', 'StarLaser Studio 就绪。请选择串口并连接，或选择「模拟 GRBL」体验完整流程。');
  }

  app.addImageFromDataURL = addImageFromDataURL;
  app.addText = addText;
  app.rebuildJob = rebuildJob;
  app.getJob = () => app.job;
  app.saveProject = saveProject;
  app.openGrblConfig = openGrblConfig;
  app.framePreview = framePreview;
  app.openPortDiagnostics = openPortDiagnostics;
  app.refreshPortsAndKeep = refreshPortsAndKeep;
  app.getJobBBox = () => app.jobBBox;
  app.setScheme = setScheme;
  app.jobSettingsSig = () => JSON.stringify(State.getDoc().settings);
  app.setWorkOrigin = setWorkOrigin;
  app.goWorkOrigin = goWorkOrigin;
  app.toggleFocus = toggleFocus;
  app.stopFocus = stopFocus;
  app.getWorkPosition = () => root.SL.Grbl.workPosition(app.status, app.wco);
  app.importFont = importFont;
  app.removeFont = removeFont;
  app.menus = MENUS;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => boot()); else boot();

  return { App: app };
});
