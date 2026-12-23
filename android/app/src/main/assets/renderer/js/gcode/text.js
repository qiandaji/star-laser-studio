/*
 * SL.TextEngine — fonts:shape 结果 → toolpath ops
 * 坐标约定：本地坐标，原点为文本块左上角，X 向右、Y 向下，单位 mm；
 * 宽度 = 最大行 advance，高度 = 行数 * lineHeight * sizeMm（基线 = ascent*scale + lineIndex*lineHeight*sizeMm）。
 * 字形命令为字体单位、y 向上、相对 glyph 原点；输出 p=1 的 line ops。
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const FLATTEN_TOL_MM = 0.02;

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function clean(v) { return Math.abs(v) < 1e-12 ? 0 : v; }

  function bboxOf(ops, widthMm, heightMm) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const op of ops) {
      if (op.x < x0) x0 = op.x; if (op.x > x1) x1 = op.x;
      if (op.y < y0) y0 = op.y; if (op.y > y1) y1 = op.y;
    }
    if (!isFinite(x0)) return { x0: clean(widthMm), y0: 0, x1: clean(widthMm), y1: clean(heightMm) };
    return { x0, y0, x1, y1 };
  }

  function distToLine(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
    return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / len;
  }

  function flattenQuad(p0, p1, p2, tol, out, depth) {
    depth = depth || 0;
    const dx = 2 * p1.x - p0.x - p2.x, dy = 2 * p1.y - p0.y - p2.y;
    if (depth >= 16 || Math.hypot(dx, dy) / 4 <= tol) { out.push(p2); return; }
    const m1 = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const m2 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const mid = { x: (m1.x + m2.x) / 2, y: (m1.y + m2.y) / 2 };
    flattenQuad(p0, m1, mid, tol, out, depth + 1);
    flattenQuad(mid, m2, p2, tol, out, depth + 1);
  }

  function flattenCubic(p0, p1, p2, p3, tol, out, depth) {
    depth = depth || 0;
    const d1 = distToLine(p1, p0, p3), d2 = distToLine(p2, p0, p3);
    if (depth >= 16 || Math.max(d1, d2) <= tol) { out.push(p3); return; }
    const a = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
    const b = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const c = { x: (p2.x + p3.x) / 2, y: (p2.y + p3.y) / 2 };
    const ab = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const bc = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
    const mid = { x: (ab.x + bc.x) / 2, y: (ab.y + bc.y) / 2 };
    flattenCubic(p0, a, ab, mid, tol, out, depth + 1);
    flattenCubic(mid, bc, c, p3, tol, out, depth + 1);
  }

  function contourLen(pts) {
    let n = 0;
    for (let i = 1; i < pts.length; i++) n += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    return n;
  }

  function generate(shaped, params) {
    const p = Object.assign({ sizeMm: 10, mode: 'fill', fillSpacingMm: 0.1, letterSpacingMm: 0, lineHeight: 1.2, align: 'left', bidirectional: true }, params || {});
    const lines = (shaped && Array.isArray(shaped.lines)) ? shaped.lines : [];
    const upm = shaped && shaped.unitsPerEm > 0 ? shaped.unitsPerEm : 1000;
    const ascent = shaped && typeof shaped.ascent === 'number' ? shaped.ascent : upm * 0.8;
    const sizeMm = +p.sizeMm > 0 ? +p.sizeMm : 10;
    const scale = sizeMm / upm;
    const lh = (+p.lineHeight > 0 ? +p.lineHeight : 1.2) * sizeMm;
    const letter = +p.letterSpacingMm || 0;
    const tol = FLATTEN_TOL_MM;
    const heightMm = Math.max(lh, lines.length * lh);
    const mode = p.mode === 'outline' ? 'outline' : 'fill';
    const align = p.align === 'center' || p.align === 'right' ? p.align : 'left';

    const lineData = lines.map(line => {
      const glyphs = (line && Array.isArray(line.glyphs)) ? line.glyphs : [];
      let w = 0;
      for (let i = 0; i < glyphs.length; i++) {
        w += (+glyphs[i].advance || 0) * scale + (i < glyphs.length - 1 ? letter : 0);
      }
      return { glyphs, width: w };
    });
    let widthMm = 0;
    for (const ld of lineData) if (ld.width > widthMm) widthMm = ld.width;

    const ops = [];
    let totalContours = 0;
    let rowIndex = 0;

    for (let li = 0; li < lineData.length; li++) {
      const ld = lineData[li];
      const baseY = ascent * scale + li * lh;
      let penX = align === 'center' ? (widthMm - ld.width) / 2 : align === 'right' ? (widthMm - ld.width) : 0;
      const contours = [];
      let cur = null;
      const finishSubpath = () => {
        if (!cur) return;
        let pts = cur.pts;
        if (pts.length > 1) {
          const first = pts[0], last = pts[pts.length - 1];
          if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) pts = pts.slice(0, -1);
        }
        if (pts.length > 1) contours.push({ pts, closed: cur.closed });
        cur = null;
      };
      const toLocal = (cmd, off) => ({ x: penX + cmd[off] * scale, y: baseY - cmd[off + 1] * scale });
      for (const g of ld.glyphs) {
        for (const cmd of (g && g.commands) || []) {
          const c = String(cmd[0]).toUpperCase();
          if (c === 'M') {
            finishSubpath();
            cur = { pts: [toLocal(cmd, 1)], closed: false };
          } else if (c === 'L') {
            const pt = toLocal(cmd, 1);
            if (!cur) cur = { pts: [pt], closed: false };
            else cur.pts.push(pt);
          } else if (c === 'Q') {
            const ctrl = toLocal(cmd, 1), end = toLocal(cmd, 3);
            if (!cur) cur = { pts: [ctrl], closed: false };
            const p0 = cur.pts[cur.pts.length - 1];
            flattenQuad(p0, ctrl, end, tol, cur.pts, 0);
          } else if (c === 'C') {
            const c1 = toLocal(cmd, 1), c2 = toLocal(cmd, 3), end = toLocal(cmd, 5);
            if (!cur) cur = { pts: [c1], closed: false };
            const p0 = cur.pts[cur.pts.length - 1];
            flattenCubic(p0, c1, c2, end, tol, cur.pts, 0);
          } else if (c === 'Z') {
            if (cur) { cur.closed = true; finishSubpath(); }
          }
        }
        penX += (+g.advance || 0) * scale + letter;
      }
      finishSubpath();
      totalContours += contours.length;

      if (mode === 'outline') {
        for (const ct of contours) {
          const pts = ct.pts;
          // glyph contours are always closed loops (TrueType semantics)
          ops.push({ t: 'move', x: clean(pts[0].x), y: clean(pts[0].y) });
          for (let i = 1; i < pts.length; i++) {
            ops.push({ t: 'line', x: clean(pts[i].x), y: clean(pts[i].y), p: 1 });
          }
          const a = pts[pts.length - 1], b = pts[0];
          if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-9) ops.push({ t: 'line', x: clean(b.x), y: clean(b.y), p: 1 });
        }
        continue;
      }

      // fill：扫描线奇偶规则，横线间距 fillSpacingMm
      if (!contours.length) continue;
      const spacing = +p.fillSpacingMm > 0 ? +p.fillSpacingMm : 0.1;
      let ymin = Infinity, ymax = -Infinity;
      for (const ct of contours) for (const pt of ct.pts) { if (pt.y < ymin) ymin = pt.y; if (pt.y > ymax) ymax = pt.y; }
      if (!(ymax > ymin)) continue;
      const eps = 1e-9;
      for (let y = ymin + spacing * 0.5; y < ymax - eps; y += spacing) {
        const xs = [];
        for (const ct of contours) {
          const pts = ct.pts, n = pts.length;
          for (let i = 0; i < n; i++) {
            const a = pts[i], b = pts[(i + 1) % n];
            if (a.y === b.y) continue;
            if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
              const t = (y - a.y) / (b.y - a.y);
              xs.push(a.x + t * (b.x - a.x));
            }
          }
        }
        xs.sort((a, b) => a - b);
        const rev = p.bidirectional !== false && (rowIndex % 2 === 1);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          let x0 = xs[k], x1 = xs[k + 1];
          if (x1 - x0 < 1e-6) continue;
          if (rev) { const t = x0; x0 = x1; x1 = t; }
          ops.push({ t: 'move', x: clean(x0), y: clean(y) });
          ops.push({ t: 'line', x: clean(x1), y: clean(y), p: 1 });
        }
        rowIndex++;
      }
    }

    let segments = 0;
    for (const op of ops) if (op.t === 'line') segments++;
    const stats = { lines: lines.length, contours: totalContours, segments, points: ops.length, mode };
    return { ops, bbox: bboxOf(ops, widthMm, heightMm), stats, widthMm, heightMm };
  }

  return { TextEngine: { generate } };
});
