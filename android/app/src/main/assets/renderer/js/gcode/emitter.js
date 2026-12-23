/*
 * SL.GcodeEmitter — ops → GRBL G-code 文本
 * 输入 ops 必须是机器/世界坐标（mm，Y 向上），发射器不做坐标变换，只负责模态与功率映射。
 * S = round(sMin + (sMax - sMin) * (pw/100) * p)；pw 缺省用全局 powerPct；op.pw / op.f 可覆盖。
 * 数值 X/Y 固定 3 位小数；F/S 模态（变化时才写）。
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const DEFAULTS = { sMin: 0, sMax: 1000, powerPct: 80, feed: 1000, travelFeed: 3000, laserOn: 'M4', laserOff: 'M5', returnToOrigin: false };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  function fmtCoord(v) {
    let n = Number(v);
    if (!isFinite(n)) n = 0;
    if (Math.abs(n) < 0.0005) n = 0;
    return n.toFixed(3);
  }

  function fmtNum(v) {
    let n = Number(v);
    if (!isFinite(n)) n = 0;
    const s = n.toFixed(3);
    return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  }

  function emit(ops, settings) {
    const s = Object.assign({}, DEFAULTS, settings || {});
    const sMin = isFinite(+s.sMin) ? +s.sMin : 0;
    const sMax = isFinite(+s.sMax) ? +s.sMax : 1000;
    const powerPct = clamp(isFinite(+s.powerPct) ? +s.powerPct : 80, 0, 100);
    const feed = +s.feed > 0 ? +s.feed : 1000;
    const travelFeed = +s.travelFeed > 0 ? +s.travelFeed : 3000;
    const laserOnCmd = s.laserOn || 'M4';
    const laserOffCmd = s.laserOff || 'M5';

    const lines = ['G21', 'G90', 'G54']; // G54 = 工作坐标（与画布一致）；G92/G10 设置的也是 G54
    let curX = 0, curY = 0;
    let laserOn = false;
    let curF = null, curS = null;
    let timeMs = 0;
    let moves = 0, cuts = 0, cutMm = 0, travelMm = 0;

    function pushMove(x, y) {
      if (laserOn) { lines.push(laserOffCmd); laserOn = false; }
      const dist = Math.hypot(x - curX, y - curY);
      travelMm += dist;
      timeMs += dist / travelFeed * 60000;
      lines.push('G0 X' + fmtCoord(x) + ' Y' + fmtCoord(y));
      curX = x; curY = y; moves++;
    }

    for (const op of ops || []) {
      if (!op) continue;
      if (op.t === 'move') { pushMove(Number(op.x) || 0, Number(op.y) || 0); continue; }
      if (op.t !== 'line') continue;
      const x = Number(op.x) || 0, y = Number(op.y) || 0;
      const p = op.p == null ? 1 : Number(op.p);
      if (!(p > 0)) { pushMove(x, y); continue; }
      const pw = op.pw != null && isFinite(+op.pw) ? +op.pw : powerPct;
      const S = Math.round(sMin + (sMax - sMin) * (pw / 100) * p);
      const f = op.f != null && +op.f > 0 ? +op.f : feed;
      if (!laserOn) { lines.push(laserOnCmd); laserOn = true; }
      const dist = Math.hypot(x - curX, y - curY);
      cutMm += dist;
      timeMs += dist / f * 60000;
      let line = 'G1 X' + fmtCoord(x) + ' Y' + fmtCoord(y);
      if (curS === null || S !== curS) { line += ' S' + S; curS = S; }
      if (curF === null || f !== curF) { line += ' F' + fmtNum(f); curF = f; }
      lines.push(line);
      curX = x; curY = y; cuts++;
    }

    if (laserOn) { lines.push(laserOffCmd); laserOn = false; }
    else if (lines[lines.length - 1] !== laserOffCmd) lines.push(laserOffCmd);

    if (s.returnToOrigin) {
      const dist = Math.hypot(curX, curY);
      travelMm += dist;
      timeMs += dist / travelFeed * 60000;
      lines.push('G0 X' + fmtCoord(0) + ' Y' + fmtCoord(0));
      curX = 0; curY = 0;
    }

    const stats = { moves, cuts, segments: moves + cuts, lengthCutMm: cutMm, lengthTravelMm: travelMm, timeMs };
    return { gcode: lines.join('\n') + '\n', lines, lineCount: lines.length, timeMs, stats };
  }

  return { GcodeEmitter: { emit } };
});
