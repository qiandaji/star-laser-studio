/*
 * SL.GcodeParser — GRBL G-code 文本 → ops（机器坐标，mm，Y 向上）
 * 支持 G0/G1/G2/G3(记 warning 并跳过)/G90/G91/G20/G21/G92/F/S/M3/M4/M5。
 * ops 中 line 的 p = S/sMax（按文件内最大 S 归一）；G2/G3 不产生 ops（定位推进到终点）。
 * 时间估算：G1 用模态 F（缺省 1000 mm/min），G0 用 3000 mm/min；输入单位随 G20/G21 换算。
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const TRAVEL_FEED = 3000;
  const DEFAULT_FEED = 1000;

  function stripComments(text) {
    let out = '';
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === ';') {
        while (i < s.length && s[i] !== '\n') i++;
        out += '\n';
      } else if (c === '(') {
        while (i < s.length && s[i] !== ')') i++;
      } else if (c === '\r') {
        // skip
      } else {
        out += c;
      }
    }
    return out;
  }

  function parse(text) {
    const cleaned = stripComments(text);
    const rawLines = cleaned.split('\n');
    const lines = [];
    for (const r of rawLines) if (r.trim() !== '') lines.push(r.trim());
    const warnings = [];
    const ops = [];

    let abs = true;
    let scale = 1;           // 1 = mm, 25.4 = inch
    let motion = 0;          // 0 or 1; 2/3 = arc (skip)
    let feedRaw = DEFAULT_FEED;
    let sVal = 0;
    let laser = null;        // null 未知 / true 开 / false 关
    let curX = 0, curY = 0;
    let offX = 0, offY = 0;  // G92 offset (work = machine - offset)
    let maxS = 0;
    let timeMs = 0;

    const wordRe = /([A-Za-z])\s*([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;

    for (let li = 0; li < lines.length; li++) {
      const raw = lines[li];
      const words = [];
      wordRe.lastIndex = 0;
      let wm;
      while ((wm = wordRe.exec(raw))) words.push({ letter: wm[1].toUpperCase(), value: parseFloat(wm[2]) });
      if (!words.length) continue;

      let targetMotion = null;
      let arcCommand = null;
      let setAbs = null;
      let setUnits = null;
      let g92 = false;
      let g921 = false;
      let hasX = false, hasY = false, xVal = 0, yVal = 0;
      let fWord = null, sWord = null;
      let mOn = false, mOff = false;

      for (const w of words) {
        if (w.letter === 'G') {
          const g = w.value;
          if (g === 0 || g === 1) targetMotion = g;
          else if (g === 2 || g === 3) { targetMotion = g; arcCommand = g; }
          else if (g === 90) setAbs = true;
          else if (g === 91) setAbs = false;
          else if (g === 20) setUnits = 25.4;
          else if (g === 21) setUnits = 1;
          else if (g === 92) {
            // G92.1 is tokenized as G92 + '.1'? numbers are consumed by regex value 92; handle text separately
            g92 = true;
          }
        } else if (w.letter === 'X') { hasX = true; xVal = w.value; }
        else if (w.letter === 'Y') { hasY = true; yVal = w.value; }
        else if (w.letter === 'F') fWord = w.value;
        else if (w.letter === 'S') sWord = w.value;
        else if (w.letter === 'M') {
          if (w.value === 3 || w.value === 4) mOn = true;
          else if (w.value === 5) mOff = true;
        }
      }
      // G92.1 检测（词法器会把 92.1 读成 G92 后跟 .1 无字母，这里直接看原文）
      if (/(?:^|\s)G92\.1(?:\s|$)/i.test(raw)) { g921 = true; g92 = false; }

      if (setAbs !== null) abs = setAbs;
      if (setUnits !== null) scale = setUnits;
      if (targetMotion !== null) motion = targetMotion;
      if (fWord !== null) feedRaw = fWord > 0 ? fWord : DEFAULT_FEED;
      if (sWord !== null) { sVal = sWord; if (sWord > maxS) maxS = sWord; }
      if (mOn) laser = true;
      if (mOff) laser = false;

      if (g921) { offX = 0; offY = 0; continue; }
      if (g92) {
        if (!hasX && !hasY) { offX = curX; offY = curY; }
        else {
          if (hasX) offX = curX - xVal * scale;
          if (hasY) offY = curY - yVal * scale;
        }
        continue;
      }

      if (arcCommand !== null) {
        warnings.push('第 ' + (li + 1) + ' 行: 不支持圆弧指令 G' + arcCommand + '，已跳过');
        if (hasX || hasY) {
          const tx = hasX ? (abs ? xVal * scale + offX : curX + xVal * scale) : curX;
          const ty = hasY ? (abs ? yVal * scale + offY : curY + yVal * scale) : curY;
          curX = tx; curY = ty;
        }
        continue;
      }

      if (!hasX && !hasY) continue;
      const tx = hasX ? (abs ? xVal * scale + offX : curX + xVal * scale) : curX;
      const ty = hasY ? (abs ? yVal * scale + offY : curY + yVal * scale) : curY;
      const dist = Math.hypot(tx - curX, ty - curY);

      if (motion === 0) {
        ops.push({ t: 'move', x: tx, y: ty });
        timeMs += dist / TRAVEL_FEED * 60000;
      } else if (motion === 1) {
        const cutting = laser === true || (laser === null && sVal > 0);
        const feedMm = Math.max(1e-6, feedRaw * scale);
        if (cutting) ops.push({ t: 'line', x: tx, y: ty, p: 0, _s: sVal });
        else ops.push({ t: 'move', x: tx, y: ty });
        timeMs += dist / (feedRaw > 0 ? feedMm : DEFAULT_FEED) * 60000;
      }
      curX = tx; curY = ty;
    }

    for (const op of ops) {
      if (op.t === 'line') {
        op.p = maxS > 0 ? Math.max(0, Math.min(1, op._s / maxS)) : 0;
        delete op._s;
      }
    }

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const op of ops) {
      if (op.x < x0) x0 = op.x; if (op.x > x1) x1 = op.x;
      if (op.y < y0) y0 = op.y; if (op.y > y1) y1 = op.y;
    }
    const bbox = isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };

    return { ops, bbox, lines, lineCount: lines.length, timeMs, warnings };
  }

  function estimateTime(text) {
    return parse(text).timeMs;
  }

  return { GcodeParser: { parse, estimateTime } };
});
