'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const { Grbl } = require('../renderer/js/grbl.js');
const { MockGrblTransport } = require('../renderer/js/mock-grbl.js');

const { parseStatus, parseLine, parseConfigLine, errorText, alarmText, OVERRIDES, GrblClient, StreamSender } = Grbl;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 可控的假传输：记录写入，测试手动 push 响应。 */
function createFakeTransport() {
  const t = {
    written: [],
    bytes: [],
    _dataCbs: new Set(),
    _closeCbs: new Set(),
    onData(cb) { this._dataCbs.add(cb); return () => this._dataCbs.delete(cb); },
    onClose(cb) { this._closeCbs.add(cb); return () => this._closeCbs.delete(cb); },
    write(text) { this.written.push(text); return Promise.resolve({ ok: true }); },
    writeBytes(bytes) { for (const b of bytes) this.bytes.push(b); return Promise.resolve({ ok: true }); },
    push(chunk) { for (const cb of Array.from(this._dataCbs)) cb(chunk); },
  };
  return t;
}

// ---------------------------------------------------------------- parseStatus

test('parseStatus: 解析 Idle/MPos/FS', () => {
  const s = parseStatus('<Idle|MPos:0.000,0.000,0.000|FS:0,0>');
  assert.ok(s);
  assert.equal(s.state, 'Idle');
  assert.deepEqual(s.mpos, [0, 0, 0]);
  assert.equal(s.wpos, null);
  assert.deepEqual(s.fs, { feed: 0, spindle: 0 });
  assert.deepEqual(s.ov, { feed: 100, rapid: 100, spindle: 100 });
});

test('parseStatus: 解析 Run/WPos/F/Ov/WCO', () => {
  const s = parseStatus('<Run|WPos:12.500,-3.250,0.000|F:1000,0|Ov:90,75,100|WCO:0.000,0.000,0.000>');
  assert.equal(s.state, 'Run');
  assert.deepEqual(s.wpos, [12.5, -3.25, 0]);
  assert.equal(s.fs.feed, 1000);
  assert.deepEqual(s.ov, { feed: 90, rapid: 75, spindle: 100 });
  assert.deepEqual(s.wco, [0, 0, 0]);
});

test('parseStatus: FS 主轴与 WPos/MPos 同时存在', () => {
  const s = parseStatus('<Run|MPos:1.000,2.000,3.000|WPos:0.500,1.500,2.500|FS:500,1200|Ov:100,50,80>');
  assert.deepEqual(s.mpos, [1, 2, 3]);
  assert.deepEqual(s.wpos, [0.5, 1.5, 2.5]);
  assert.deepEqual(s.fs, { feed: 500, spindle: 1200 });
  assert.deepEqual(s.ov, { feed: 100, rapid: 50, spindle: 80 });
});

test('parseStatus: Home/Alarm/Hold/Door/Check/Sleep 及 Pin', () => {
  const home = parseStatus('<Home|MPos:0.000,0.000,0.000|S:0|Pin:XYZ>');
  assert.equal(home.state, 'Home');
  assert.equal(home.pins, 'XYZ');
  assert.equal(home.fs.spindle, 0);

  const alarm = parseStatus('<Alarm|MPos:1.000,2.000,0.000|FS:0,0|Ov:100,100,100>');
  assert.equal(alarm.state, 'Alarm');
  assert.deepEqual(alarm.mpos, [1, 2, 0]);

  const hold = parseStatus('<Hold:0|MPos:1.000,1.000,0.000|FS:100,0|Ov:100,100,100>');
  assert.equal(hold.state, 'Hold');
  assert.equal(hold.substate, 0);

  assert.equal(parseStatus('<Door:0|MPos:0.000,0.000,0.000>').state, 'Door');
  assert.equal(parseStatus('<Door:0|MPos:0.000,0.000,0.000>').substate, 0);
  assert.equal(parseStatus('<Check|MPos:0.000,0.000,0.000>').state, 'Check');
  assert.equal(parseStatus('<Sleep|MPos:0.000,0.000,0.000>').state, 'Sleep');
});

test('parseStatus: 非状态行返回 null', () => {
  assert.equal(parseStatus('ok'), null);
  assert.equal(parseStatus(''), null);
  assert.equal(parseStatus(null), null);
  assert.equal(parseStatus(undefined), null);
  assert.equal(parseStatus('<Idle|MPos:1.000,2.000,3.000'), null);
  assert.equal(parseStatus('error:20'), null);
});

// ---------------------------------------------------------------- parseConfigLine

test('parseConfigLine: 解析 $N=value', () => {
  assert.deepEqual(parseConfigLine('$30=1000'), { key: 30, value: '1000', raw: '$30=1000' });
  assert.deepEqual(parseConfigLine('$12=0.002'), { key: 12, value: '0.002', raw: '$12=0.002' });
  assert.equal(parseConfigLine('$$'), null);
  assert.equal(parseConfigLine('$X'), null);
  assert.equal(parseConfigLine('$N0=G54'), null);
  assert.equal(parseConfigLine('ok'), null);
  assert.equal(parseConfigLine(''), null);
});

// ---------------------------------------------------------------- parseLine

test('parseLine: ok/error/alarm/banner/config/status', () => {
  assert.equal(parseLine('ok').type, 'ok');
  assert.equal(parseLine('ok\r').type, 'ok');

  const err = parseLine('error:20');
  assert.equal(err.type, 'error');
  assert.equal(err.code, 20);
  assert.equal(err.text, errorText(20));
  assert.ok(err.text.length > 0);
  assert.equal(err.raw, 'error:20');

  const alarm = parseLine('ALARM:2');
  assert.equal(alarm.type, 'alarm');
  assert.equal(alarm.code, 2);
  assert.equal(alarm.text, alarmText(2));
  assert.ok(alarm.text.length > 0);

  const banner = parseLine("Grbl 1.1f ['$' for help]");
  assert.equal(banner.type, 'banner');
  assert.equal(banner.version, '1.1f');
  assert.equal(parseLine('Grbl 1.1f').type, 'banner');

  const cfg = parseLine('$30=1000');
  assert.equal(cfg.type, 'config');
  assert.equal(cfg.key, 30);
  assert.equal(cfg.value, '1000');

  const st = parseLine('<Run|MPos:1.000,2.000,0.000|FS:500,0|Ov:100,100,100>');
  assert.equal(st.type, 'status');
  assert.equal(st.state, 'Run');
  assert.deepEqual(st.mpos, [1, 2, 0]);

  const other = parseLine('some unknown text');
  assert.equal(other.type, 'other');
  assert.equal(other.text, 'some unknown text');
});

test('parseLine: message/help/gc/ver/other 括号行', () => {
  const msg = parseLine('[MSG:Hello: world]');
  assert.equal(msg.type, 'message');
  assert.equal(msg.text, 'Hello: world');

  const hlp = parseLine('[HLP:$$ $# $G $I]');
  assert.equal(hlp.type, 'help');
  assert.equal(hlp.text, '$$ $# $G $I');

  const gc = parseLine('[GC:G0 G54 G17 G21 G90 G94 M5 M9 T0 F0 S0]');
  assert.equal(gc.type, 'other');
  assert.equal(gc.subtype, 'gc');
  assert.equal(gc.text, 'G0 G54 G17 G21 G90 G94 M5 M9 T0 F0 S0');

  const ver = parseLine('[VER:1.1f.20170801:]');
  assert.equal(ver.type, 'other');
  assert.equal(ver.subtype, 'ver');
  assert.equal(ver.version, '1.1f.20170801');

  const opt = parseLine('[OPT:V,15,128]');
  assert.equal(opt.type, 'other');
  assert.equal(opt.subtype, 'opt');
  assert.equal(opt.text, 'V,15,128');

  assert.equal(Grbl.isBannerLine("Grbl 1.1f ['$' for help]"), true);
  assert.equal(Grbl.isBannerLine('ok'), false);
});

test('errorText/alarmText: 1..38 与 1..10 全部非空，未知码有兜底', () => {
  for (let c = 1; c <= 38; c++) {
    const t = errorText(c);
    assert.equal(typeof t, 'string');
    assert.ok(t.length > 0, 'errorText(' + c + ') empty');
    assert.ok(!/未知错误/.test(t), 'errorText(' + c + ') fell back');
  }
  for (let c = 1; c <= 10; c++) {
    const t = alarmText(c);
    assert.equal(typeof t, 'string');
    assert.ok(t.length > 0, 'alarmText(' + c + ') empty');
    assert.ok(!/未知报警/.test(t), 'alarmText(' + c + ') fell back');
  }
  assert.ok(errorText(999).includes('999'));
  assert.ok(alarmText(99).includes('99'));
});

test('OVERRIDES 常量与契约一致', () => {
  assert.deepEqual(OVERRIDES, {
    feedReset: 0x90, feedMinus: 0x91, feedPlus: 0x92,
    rapidReset: 0x93, rapidMinus: 0x94, rapidPlus: 0x95,
    spindleReset: 0x96, spindleMinus: 0x97, spindlePlus: 0x98,
  });
});

// ---------------------------------------------------------------- GrblClient

test('GrblClient: 分片 feed、handlers、settings 与 state 更新', () => {
  const t = createFakeTransport();
  const log = [];
  const client = new GrblClient(t, {
    onLine: (line, parsed) => log.push(['line', line, parsed.type]),
    onOk: () => log.push(['ok']),
    onError: (e) => log.push(['error', e.code, e.text]),
    onAlarm: (a) => log.push(['alarm', a.code, a.text]),
    onBanner: (b) => log.push(['banner', b.version]),
    onStatus: (s) => log.push(['status', s.state, s.mpos]),
    onConfig: (c) => log.push(['config', c.key, c.value]),
    onMessage: (m) => log.push(['message', m.text]),
    onHelp: (h) => log.push(['help', h.text]),
    onGcode: (g) => log.push(['gcode', g.text]),
  });

  client.feed('Grbl 1.1f [');
  client.feed("'$' for help]\r\n$30=10");
  client.feed('00\r\nok\r\n<Run|MPos:1.000,');
  client.feed('2.000,0.000|FS:500,0|Ov:90,100,100>\r\n[MSG:你好]');
  client.feed('\r\nerror:20\r\nALARM:2\r\nok\r\n[HLP:$$ $#]\r\n[GC:G0 G54]\r\n[VER:1.1f.20170801:]\r\n');

  assert.equal(client.state.version, '1.1f');
  assert.equal(client.state.connected, true);
  assert.equal(client.settings[30], '1000');
  assert.equal(client.state.status.state, 'Run');
  assert.deepEqual(client.state.status.mpos, [1, 2, 0]);
  assert.deepEqual(client.state.status.fs, { feed: 500, spindle: 0 });
  assert.deepEqual(client.state.status.ov, { feed: 90, rapid: 100, spindle: 100 });

  const lines = log.filter((e) => e[0] === 'line');
  assert.equal(lines.length, 11);
  assert.equal(lines[0][1], "Grbl 1.1f ['$' for help]");
  assert.ok(log.some((e) => e[0] === 'banner' && e[1] === '1.1f'));
  assert.ok(log.some((e) => e[0] === 'config' && e[1] === 30 && e[2] === '1000'));
  assert.ok(log.some((e) => e[0] === 'ok'));
  assert.ok(log.some((e) => e[0] === 'error' && e[1] === 20 && e[2].length > 0));
  assert.ok(log.some((e) => e[0] === 'alarm' && e[1] === 2 && e[2].length > 0));
  assert.ok(log.some((e) => e[0] === 'message' && e[1] === '你好'));
  assert.ok(log.some((e) => e[0] === 'help' && e[1] === '$$ $#'));
  assert.ok(log.some((e) => e[0] === 'gcode' && e[1] === 'G0 G54'));
  assert.ok(log.some((e) => e[0] === 'status' && e[1] === 'Run'));

  // 仅 CR / 仅 LF / 跨分片 CRLF
  const okBefore = log.filter((e) => e[0] === 'ok').length;
  client.feed('ok\rok\nok\r\n');
  assert.equal(log.filter((e) => e[0] === 'ok').length, okBefore + 3);
  client.feed('ok\r');
  client.feed('\n');
  assert.equal(log.filter((e) => e[0] === 'ok').length, okBefore + 4);
});

test('GrblClient: 实时/命令接口发送正确字节与文本', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);

  await client.requestStatus();
  assert.deepEqual(t.bytes, [0x3F]);

  await client.send('G1 X0 Y0');
  assert.equal(t.written[t.written.length - 1], 'G1 X0 Y0\n');
  await client.send('$X\n');
  assert.equal(t.written[t.written.length - 1], '$X\n');

  await client.requestConfig();
  assert.equal(t.written[t.written.length - 1], '$$\n');
  await client.unlock();
  assert.equal(t.written[t.written.length - 1], '$X\n');
  await client.home();
  assert.equal(t.written[t.written.length - 1], '$H\n');

  await client.softReset();
  assert.equal(t.bytes[t.bytes.length - 1], 0x18);
  await client.feedHold();
  assert.equal(t.bytes[t.bytes.length - 1], 0x21);
  await client.resume();
  assert.equal(t.bytes[t.bytes.length - 1], 0x7E);

  for (const name of Object.keys(OVERRIDES)) {
    await client.override(name);
    assert.equal(t.bytes[t.bytes.length - 1], OVERRIDES[name], 'override ' + name);
  }
  const bad = await client.override('nope');
  assert.equal(bad.ok, false);

  await client.sendRealtime('status');
  assert.equal(t.bytes[t.bytes.length - 1], 0x3F);
  await client.sendRealtime('feedHold');
  assert.equal(t.bytes[t.bytes.length - 1], 0x21);
  await client.sendRealtime('resume');
  assert.equal(t.bytes[t.bytes.length - 1], 0x7E);
  await client.sendRealtime('reset');
  assert.equal(t.bytes[t.bytes.length - 1], 0x18);
  await client.sendRealtime(0x3F);
  assert.equal(t.bytes[t.bytes.length - 1], 0x3F);

  assert.equal(client.isBannerLine("Grbl 1.1f ['$' for help]"), true);
  assert.equal(client.isBannerLine('ok'), false);
  assert.equal(client.parseStatus('<Idle|MPos:0,0,0>').state, 'Idle');
});

// ---------------------------------------------------------------- StreamSender

test('StreamSender: 遵守 120 字节窗口、不超窗、完成全部行并回调进度/完成', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const lines = [];
  for (let i = 0; i < 40; i++) lines.push('G1 X' + i + ' Y' + i + ' F1000');

  const progress = [];
  let finished = null;
  const sender = new StreamSender(client, {
    onProgress: (p) => progress.push(p),
    onFinish: (r) => { finished = r; },
  });

  let outstanding = 0;
  let maxOutstanding = 0;
  const writtenBytes = [];
  const origWrite = t.write;
  t.write = function (text) {
    outstanding += text.length;
    if (outstanding > maxOutstanding) maxOutstanding = outstanding;
    writtenBytes.push(text.length);
    assert.ok(outstanding <= 120, 'in-flight bytes exceeded 120: ' + outstanding);
    return origWrite.call(this, text);
  };

  const promise = sender.start(lines);
  assert.equal(sender.running, true);
  assert.equal(sender.total, 40);
  assert.ok(t.written.length > 0, 'should send immediately');
  assert.ok(t.written.length < 40, 'should be window-limited initially, wrote ' + t.written.length);

  let acked = 0;
  while (acked < lines.length) {
    if (acked < t.written.length) {
      outstanding -= writtenBytes[acked];
      acked += 1;
      t.push('ok\r\n');
    } else {
      await sleep(1);
    }
  }
  const res = await promise;
  assert.equal(res.ok, true);
  assert.equal(res.sent, 40);
  assert.equal(res.total, 40);
  assert.equal(sender.sent, 40);
  assert.equal(sender.running, false);
  assert.equal(t.written.length, 40);
  assert.deepEqual(t.written.map((s) => s.replace(/\n$/, '')), lines);
  assert.ok(t.written.every((s) => s.endsWith('\n')));
  assert.ok(maxOutstanding <= 120, 'max outstanding ' + maxOutstanding);
  assert.ok(maxOutstanding > 100, 'window should be filled, max=' + maxOutstanding);
  assert.equal(outstanding, 0);
  assert.ok(progress.length >= 40);
  assert.ok(progress.every((p) => typeof p.sent === 'number' && p.total === 40 && typeof p.state === 'string'));
  assert.deepEqual(finished, res);
});

test('StreamSender: 空行与注释行也发送并计数；字符串输入按行拆分', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const sender = new StreamSender(client, { window: 120 });
  const lines = ['G0 X0', '', '; comment', '(comment)', 'M5'];
  const p = sender.start(lines);
  assert.equal(sender.total, 5);
  let acked = 0;
  while (acked < 5) {
    if (acked < t.written.length) { acked += 1; t.push('ok\r\n'); } else { await sleep(1); }
  }
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.sent, 5);
  assert.equal(t.written.length, 5);
  assert.deepEqual(t.written, ['G0 X0\n', '\n', '; comment\n', '(comment)\n', 'M5\n']);

  const t2 = createFakeTransport();
  const client2 = new GrblClient(t2);
  const sender2 = new StreamSender(client2);
  const p2 = sender2.start('G0 X0\nG1 X1 F100\n');
  assert.equal(sender2.total, 2);
  let acked2 = 0;
  while (acked2 < 2) {
    if (acked2 < t2.written.length) { acked2 += 1; t2.push('ok\r\n'); } else { await sleep(1); }
  }
  const res2 = await p2;
  assert.equal(res2.ok, true);
  assert.deepEqual(t2.written, ['G0 X0\n', 'G1 X1 F100\n']);

  // 空输入立即完成
  const empty = await new StreamSender(client2).start([]);
  assert.equal(empty.ok, true);
  assert.equal(empty.sent, 0);
  assert.equal(empty.total, 0);
});

test('StreamSender: error:N 中止并 resolve {ok:false, error}', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const lines = ['G1 X1', 'G1 X2', 'G1 X3', 'G1 X4', 'G1 X5', 'G1 X6', 'G1 X7', 'G1 X8'];
  const sender = new StreamSender(client, { window: 20 });
  const p = sender.start(lines);
  assert.equal(t.written.length, 3);

  t.push('ok\r\n');
  assert.equal(t.written.length, 4);
  assert.equal(sender.sent, 1);

  t.push('error:20\r\n');
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.sent, 1);
  assert.equal(res.total, 8);
  assert.equal(res.error.type, 'error');
  assert.equal(res.error.code, 20);
  assert.ok(res.error.text.length > 0);
  assert.equal(sender.running, false);

  const writtenAtAbort = t.written.length;
  t.push('ok\r\n');
  t.push('ok\r\n');
  await sleep(5);
  assert.equal(t.written.length, writtenAtAbort, 'no queued line may be written after abort');
});

test('StreamSender: ALARM:N 中止并 resolve {ok:false, error}', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const sender = new StreamSender(client);
  const p = sender.start(['G0 X0', 'G0 X1']);
  assert.equal(t.written.length, 2);
  t.push('ALARM:1\r\n');
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.error.type, 'alarm');
  assert.equal(res.error.code, 1);
  assert.ok(res.error.text.length > 0);
});

test('StreamSender: pause 发送 ! 并停止发送，in-flight ok 继续消耗；resume 发送 ~ 并继续', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const lines = ['G1 X1', 'G1 X2', 'G1 X3', 'G1 X4', 'G1 X5', 'G1 X6', 'G1 X7', 'G1 X8'];
  const sender = new StreamSender(client, { window: 20 });
  const p = sender.start(lines);
  assert.equal(t.written.length, 3);
  assert.deepEqual(t.bytes, []);

  sender.pause();
  assert.deepEqual(t.bytes, [0x21]);
  t.push('ok\r\n');
  t.push('ok\r\n');
  t.push('ok\r\n');
  await sleep(3);
  assert.equal(t.written.length, 3, 'must not send while paused');
  assert.equal(sender.sent, 3);

  sender.resume();
  assert.deepEqual(t.bytes, [0x21, 0x7E]);
  assert.equal(t.written.length, 6, 'resume should pump up to the window again');

  let acked = 3;
  while (acked < lines.length) {
    if (acked < t.written.length) { acked += 1; t.push('ok\r\n'); } else { await sleep(1); }
  }
  const res = await p;
  assert.equal(res.ok, true);
  assert.equal(res.sent, 8);
  assert.equal(t.written.length, 8);
});

test('StreamSender: cancel 发送 0x18，停止后续写入并 resolve {ok:false, cancelled:true}', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const lines = ['G1 X1', 'G1 X2', 'G1 X3', 'G1 X4', 'G1 X5', 'G1 X6', 'G1 X7', 'G1 X8'];
  const sender = new StreamSender(client, { window: 20 });
  const p = sender.start(lines);
  assert.equal(t.written.length, 3);

  sender.cancel();
  assert.deepEqual(t.bytes, [0x18]);
  assert.equal(sender.running, false);
  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.cancelled, true);
  assert.equal(res.sent, 0);

  t.push('ok\r\n');
  t.push('ok\r\n');
  await sleep(5);
  assert.equal(t.written.length, 3, 'queued lines must not be written after cancel');
});

// 某些固件在长运动后会丢掉最后一条 ok：空闲状态看门狗应把流标记为完成并补发 M5。
async function waitForStatusQuery(t, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 1000)) {
    if (t.bytes.includes(0x3F)) return true;
    await sleep(5);
  }
  return false;
}

test('StreamSender: lost final ack completes when a fresh Idle status arrives, re-sends M5', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const lines = ['G21', 'G90', 'M5'];
  const sender = new StreamSender(client, { window: 120, ackTimeoutMs: 40 });
  const promise = sender.start(lines);
  assert.deepEqual(t.written.slice(0, 3), ['G21\n', 'G90\n', 'M5\n']);
  t.push('ok\r\n');
  t.push('ok\r\n');
  assert.equal(sender.running, true);
  assert.equal(await waitForStatusQuery(t), true, 'watchdog should request status');
  // machine still executing -> stay running; then Idle -> finish
  t.push('<Run|MPos:1.000,0.000,0.000|FS:1000,0>\r\n');
  await sleep(30);
  assert.equal(sender.running, true, 'must stay running while machine is Run');
  t.push('<Idle|MPos:9.000,0.000,0.000|FS:0,0>\r\n');
  const res = await promise;
  assert.equal(res.ok, true);
  assert.equal(res.inferred, true);
  assert.equal(res.sent, 3);
  assert.equal(sender.running, false);
  assert.equal(t.written.filter((x) => x === 'M5\n').length, 2, 'should re-send M5');
});

test('StreamSender: normal ack path finishes without status watchdog', async () => {
  const t = createFakeTransport();
  const client = new GrblClient(t);
  const sender = new StreamSender(client, { window: 120, ackTimeoutMs: 30 });
  const promise = sender.start(['G21', 'M5']);
  t.push('ok\r\nok\r\n');
  const res = await promise;
  assert.equal(res.ok, true);
  assert.equal(res.inferred, undefined);
  assert.ok(!t.bytes.includes(0x3F), 'should not poll status when all acks arrive');
  assert.equal(t.written.filter((x) => x === 'M5\n').length, 1);
});

// ---------------------------------------------------------------- MockGrblTransport

test('MockGrblTransport: 连接横幅、$$ 配置、$I、$G 往返', async () => {
  const mock = new MockGrblTransport({ latencyMs: 1 });
  const seen = { banners: [], errors: [], lines: [], configs: [], oks: 0 };
  const client = new GrblClient(mock, {
    onBanner: (b) => seen.banners.push(b),
    onError: (e) => seen.errors.push(e),
    onLine: (l, p) => seen.lines.push(p),
    onConfig: (c) => seen.configs.push(c),
    onOk: () => { seen.oks += 1; },
  });
  await mock.connect();
  await sleep(30);
  assert.equal(seen.banners.length, 1);
  assert.equal(seen.banners[0].version, '1.1f');
  assert.equal(client.state.version, '1.1f');
  assert.equal(client.state.connected, true);
  assert.ok(seen.oks >= 1);

  client.requestConfig();
  await sleep(30);
  assert.equal(client.settings[30], '1000');
  assert.equal(client.settings[31], '0');
  assert.equal(client.settings[32], '0');
  assert.equal(client.settings[110], '1000');
  assert.equal(client.settings[120], '500');
  assert.equal(client.settings[22], '0');
  assert.equal(client.settings[21], '0');
  const keys = Object.keys(client.settings).map(Number);
  for (let k = 0; k <= 40; k++) assert.ok(keys.includes(k), 'missing $' + k);
  for (let k = 100; k <= 132; k++) assert.ok(keys.includes(k), 'missing $' + k);
  assert.equal(seen.configs.length, 74);

  client.send('$I');
  await sleep(30);
  const ver = seen.lines.filter((p) => p.subtype === 'ver').pop();
  assert.ok(ver, '[VER] line expected');
  assert.equal(ver.version, '1.1f.20170801');

  client.send('$G');
  await sleep(30);
  const gc = seen.lines.filter((p) => p.subtype === 'gc').pop();
  assert.ok(gc, '[GC] line expected');
  assert.ok(/^G0 G54/.test(gc.text));

  client.send('$30=1200');
  await sleep(20);
  assert.equal(mock.settings[30], '1200');
  client.requestConfig();
  await sleep(30);
  assert.equal(client.settings[30], '1200');
  assert.equal(seen.errors.length, 0);
  await mock.close();
});

test('MockGrblTransport: 状态查询、G1 走位、覆盖、暂停/恢复、$X/$H、软复位', async () => {
  const mock = new MockGrblTransport({ latencyMs: 1 });
  const seen = { statuses: [], banners: [], errors: [], oks: 0 };
  const client = new GrblClient(mock, {
    onStatus: (s) => seen.statuses.push(s),
    onBanner: (b) => seen.banners.push(b),
    onError: (e) => seen.errors.push(e),
    onOk: () => { seen.oks += 1; },
  });
  const lastStatus = () => seen.statuses[seen.statuses.length - 1];
  await mock.connect();
  await sleep(25);

  client.requestStatus();
  await sleep(20);
  let st = lastStatus();
  assert.equal(st.state, 'Idle');
  assert.deepEqual(st.mpos, [0, 0, 0]);
  assert.deepEqual(st.fs, { feed: 0, spindle: 0 });
  assert.deepEqual(st.ov, { feed: 100, rapid: 100, spindle: 100 });

  client.send('G1 X10 Y5 F800 S500');
  await sleep(20);
  client.requestStatus();
  await sleep(20);
  st = lastStatus();
  assert.deepEqual(st.mpos, [10, 5, 0]);
  assert.deepEqual(st.fs, { feed: 800, spindle: 500 });

  client.send('G0 X2 Y3');
  await sleep(20);
  client.requestStatus();
  await sleep(20);
  assert.deepEqual(lastStatus().mpos, [2, 3, 0]);

  client.send('G91');
  client.send('G1 X1 Y1');
  await sleep(25);
  client.requestStatus();
  await sleep(20);
  assert.deepEqual(lastStatus().mpos, [3, 4, 0]);
  client.send('G90');
  await sleep(20);

  client.override('feedMinus');
  client.override('rapidMinus');
  client.override('spindlePlus');
  client.requestStatus();
  await sleep(25);
  st = lastStatus();
  assert.equal(st.ov.feed, 90);
  assert.equal(st.ov.rapid, 75);
  assert.equal(st.ov.spindle, 110);
  client.override('feedReset');
  client.override('rapidReset');
  client.override('spindleReset');
  client.requestStatus();
  await sleep(25);
  assert.deepEqual(lastStatus().ov, { feed: 100, rapid: 100, spindle: 100 });

  client.send('G99 X1');
  await sleep(20);
  assert.equal(seen.errors.length, 1);
  assert.equal(seen.errors[0].type, 'error');
  assert.equal(seen.errors[0].code, 20);
  assert.ok(seen.errors[0].text.length > 0);

  client.unlock();
  await sleep(20);
  assert.equal(seen.errors.length, 1);
  client.home();
  await sleep(25);
  st = lastStatus();
  assert.equal(st.state, 'Idle');
  assert.deepEqual(st.mpos, [0, 0, 0]);

  client.send('$J=G91 X10 Y5 F1000');
  await sleep(20);
  client.requestStatus();
  await sleep(20);
  assert.deepEqual(lastStatus().mpos, [10, 5, 0]);

  client.feedHold();
  await sleep(20);
  st = lastStatus();
  assert.equal(st.state, 'Hold');
  assert.equal(st.substate, 0);
  client.resume();
  await sleep(20);
  st = lastStatus();
  assert.equal(st.state, 'Run');

  const bannersBefore = seen.banners.length;
  const oksBefore = seen.oks;
  client.softReset();
  await sleep(30);
  assert.equal(seen.banners.length, bannersBefore + 1);
  assert.ok(seen.oks > oksBefore);
  assert.equal(client.state.version, '1.1f');
  client.requestStatus();
  await sleep(20);
  assert.equal(lastStatus().state, 'Idle');

  const errorsBefore = seen.errors.length;
  client.send('(comment)');
  client.send('; comment');
  client.send('');
  client.send('M5');
  await sleep(30);
  assert.equal(seen.errors.length, errorsBefore);
  await mock.close();
});

test('MockGrblTransport: onClose 通知、close 清定时器，关闭后写入失败', async () => {
  const mock = new MockGrblTransport({ latencyMs: 5 });
  let closed = 0;
  let dataAfterClose = 0;
  mock.onClose(() => { closed += 1; });
  mock.onData(() => { dataAfterClose += 1; });
  await mock.connect();
  mock.write('G0 X1\n');
  const res = await mock.close();
  assert.equal(res.ok, true);
  assert.equal(closed, 1);
  await sleep(20);
  assert.equal(dataAfterClose, 0, 'pending timers must be cleared on close');
  const wr = await mock.write('G0 X1\n');
  assert.equal(wr.ok, false);
});

test('StreamSender + MockGrblTransport: 端到端流式发送', async () => {
  const mock = new MockGrblTransport({ latencyMs: 1 });
  const seen = { errors: [], statuses: [] };
  const client = new GrblClient(mock, {
    onError: (e) => seen.errors.push(e),
    onStatus: (s) => seen.statuses.push(s),
  });
  await mock.connect();
  await sleep(25);

  const lines = ['G21', 'G90', 'G0 X0 Y0', 'M4', 'S800'];
  for (let i = 1; i <= 25; i++) lines.push('G1 X' + i + ' Y' + i + ' F1000');
  lines.push('M5');
  const progress = [];
  const sender = new StreamSender(client, { window: 120, onProgress: (p) => progress.push(p) });
  const res = await sender.start(lines);
  assert.equal(res.ok, true);
  assert.equal(res.sent, lines.length);
  assert.equal(res.total, lines.length);
  assert.equal(sender.running, false);
  assert.equal(seen.errors.length, 0);
  client.requestStatus();
  await sleep(20);
  const st = seen.statuses[seen.statuses.length - 1];
  assert.deepEqual(st.mpos, [25, 25, 0]);
  assert.equal(st.fs.spindle, 0, 'M5 should turn laser off');
  assert.ok(progress.some((p) => p.total === lines.length));
  await mock.close();
});

// ---------------------------------------------------------------- browser-like UMD

test('UMD: grbl.js 与 mock-grbl.js 可在无 require/module 的浏览器式上下文加载', () => {
  const sandbox = { console: console };
  vm.createContext(sandbox);
  for (const f of ['grbl.js', 'mock-grbl.js']) {
    const code = fs.readFileSync(path.join(__dirname, '../renderer/js', f), 'utf8');
    vm.runInContext(code, sandbox, { filename: f });
  }
  assert.ok(sandbox.SL);
  assert.equal(typeof sandbox.SL.Grbl.parseStatus, 'function');
  assert.equal(typeof sandbox.SL.Grbl.parseLine, 'function');
  assert.equal(typeof sandbox.SL.Grbl.errorText, 'function');
  assert.equal(typeof sandbox.SL.Grbl.GrblClient, 'function');
  assert.equal(typeof sandbox.SL.Grbl.StreamSender, 'function');
  assert.equal(typeof sandbox.SL.MockGrblTransport, 'function');
  const st = sandbox.SL.Grbl.parseStatus('<Idle|MPos:1.000,2.000,3.000|FS:0,0>');
  assert.equal(st.state, 'Idle');
  assert.equal(st.mpos[0], 1);
  assert.equal(st.mpos[1], 2);
  assert.equal(st.mpos[2], 3);
  const mock = new sandbox.SL.MockGrblTransport({});
  assert.equal(typeof mock.writeBytes, 'function');
  assert.equal(typeof mock.connect, 'function');
});

test('Grbl.workPosition: prefers WPos, subtracts WCO from MPos when only MPos is reported', () => {
  const { workPosition } = Grbl;
  const wp = workPosition({ wpos: [1, 2, 3], mpos: [10, 20, 30] }, [0, 0, 0]);
  assert.deepEqual(wp, [1, 2, 3]);
  const mp = workPosition({ mpos: [15.309, 11.306, 0] }, [15.313, 11.31, 0]);
  assert.ok(Math.abs(mp[0] + 0.004) < 1e-9 && Math.abs(mp[1] + 0.004) < 1e-9);
  const fromStatusWco = workPosition({ mpos: [10, 20, 0], wco: [10, 20, 0] });
  assert.deepEqual(fromStatusWco, [0, 0, 0]);
  const mpNoWco = workPosition({ mpos: [5, 6, 0] });
  assert.deepEqual(mpNoWco, [5, 6, 0]);
  assert.equal(workPosition(null), null);
  assert.equal(workPosition({}), null);
});

test('MockGrblTransport: G10 L20 sets WCO so work position is 0, G92 is temporary, G54 persists', async () => {
  const { workPosition } = Grbl;
  const t = new MockGrblTransport({ latencyMs: 1 });
  const lines = [];
  t.onData((d) => lines.push(d));
  await t.connect();
  const send = async (s) => { lines.length = 0; t.write(s + '\n'); await sleep(20); return lines.join(''); };
  await send('G0 X15.309 Y11.306');
  let out = await send('G10 P1 L20 X0 Y0');
  assert.ok(/ok/.test(out));
  out = await send('?');
  const st = parseStatus(out.split(/\r?\n/).find(l => l.startsWith('<')));
  let wp = workPosition(st);
  assert.ok(Math.abs(wp[0]) < 0.001 && Math.abs(wp[1]) < 0.001);
  out = await send('G92 X5 Y0');
  out = await send('?');
  const st2 = parseStatus(out.split(/\r?\n/).find(l => l.startsWith('<')));
  wp = workPosition(st2);
  assert.ok(Math.abs(wp[0] - 5) < 0.001 && Math.abs(wp[1]) < 0.001);
  await send('G92.1');
  out = await send('?');
  const st3 = parseStatus(out.split(/\r?\n/).find(l => l.startsWith('<')));
  wp = workPosition(st3);
  assert.ok(Math.abs(wp[0]) < 0.001 && Math.abs(wp[1]) < 0.001, 'G54 offset persists after G92.1');
  out = await send('$#');
  assert.ok(/\[G54:15\.309,11\.306,0\.000\]/.test(out));
  assert.ok(/\[G92:0\.000,0\.000,0\.000\]/.test(out));
});