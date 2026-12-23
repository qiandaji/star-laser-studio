/*
 * SL.SvgImport — SVG 文本 → toolpath ops（无 DOM，正则 tokenizer）
 * 坐标约定：本地坐标，原点左上角，X 向右、Y 向下，单位 mm（0..widthMm, 0..heightMm）。
 * 支持 path(M/L/H/V/C/S/Q/T/A/Z，相对命令)、rect(含 rx/ry)、circle、ellipse、line、polyline、polygon，
 * 以及元素与 <g> 上的 transform(translate/scale/matrix/rotate/skewX/skewY)。输出 p=1 描边线。
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const PX2MM = 25.4 / 96;
  const TAG_RE = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)\s*>/g;
  const ATTR_RE = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  const NUM_RE = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g;
  const NONRENDER = { defs: 1, clippath: 1, mask: 1, symbol: 1, marker: 1, pattern: 1, style: 1, title: 1, desc: 1, metadata: 1, text: 1 };
  const SHAPES = { path: 1, rect: 1, circle: 1, ellipse: 1, line: 1, polyline: 1, polygon: 1 };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function clean(v) { return Math.abs(v) < 1e-12 ? 0 : v; }

  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
      if (e === 'amp') return '&';
      if (e === 'lt') return '<';
      if (e === 'gt') return '>';
      if (e === 'quot') return '"';
      if (e === 'apos') return "'";
      if (e[1] === 'x' || e[1] === 'X') return String.fromCodePoint(parseInt(e.slice(2), 16));
      return String.fromCodePoint(parseInt(e.slice(1), 10));
    });
  }

  function parseAttrs(str) {
    const attrs = {};
    ATTR_RE.lastIndex = 0;
    let m;
    while ((m = ATTR_RE.exec(str))) attrs[m[1]] = decodeEntities(m[2] != null ? m[2] : m[3]);
    return attrs;
  }

  function parseLength(v) {
    if (v == null) return null;
    const m = String(v).trim().match(/^([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)\s*([a-zA-Z%]*)$/);
    if (!m) return null;
    const val = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    let factor = PX2MM;
    if (unit === 'mm') factor = 1;
    else if (unit === 'cm') factor = 10;
    else if (unit === 'in') factor = 25.4;
    else if (unit === 'pt') factor = 25.4 / 72;
    else if (unit === 'pc') factor = 25.4 / 6;
    else if (unit === '%' || unit === 'em' || unit === 'ex') return null;
    return val * factor;
  }

  function parseViewBox(v) {
    if (!v) return null;
    const nums = (String(v).match(NUM_RE) || []).map(Number);
    if (nums.length < 4 || !(nums[2] > 0) || !(nums[3] > 0)) return null;
    return nums.slice(0, 4);
  }

  // 2D affine [a,b,c,d,e,f]: x' = a*x + c*y + e, y' = b*x + d*y + f
  function mul(A, B) {
    const a = A[0], b = A[1], c = A[2], d = A[3], e = A[4], f = A[5];
    const a2 = B[0], b2 = B[1], c2 = B[2], d2 = B[3], e2 = B[4], f2 = B[5];
    return [
      a * a2 + c * b2, b * a2 + d * b2,
      a * c2 + c * d2, b * c2 + d * d2,
      a * e2 + c * f2 + e, b * e2 + d * f2 + f
    ];
  }

  function parseTransform(str) {
    let m = [1, 0, 0, 1, 0, 0];
    if (!str) return m;
    const re = /([A-Za-z]+)\s*\(([^)]*)\)/g;
    let t;
    while ((t = re.exec(str))) {
      const name = t[1].toLowerCase();
      const nums = (t[2].match(NUM_RE) || []).map(Number);
      let op = [1, 0, 0, 1, 0, 0];
      if (name === 'translate') {
        op = [1, 0, 0, 1, nums[0] || 0, nums.length > 1 ? nums[1] : 0];
      } else if (name === 'scale') {
        const sx = nums[0] === undefined ? 1 : nums[0];
        const sy = nums.length > 1 ? nums[1] : sx;
        op = [sx, 0, 0, sy, 0, 0];
      } else if (name === 'matrix' && nums.length >= 6) {
        op = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
      } else if (name === 'rotate') {
        const a = (nums[0] || 0) * Math.PI / 180;
        const c = Math.cos(a), s = Math.sin(a);
        op = [c, s, -s, c, 0, 0];
        if (nums.length >= 3) {
          const cx = nums[1], cy = nums[2];
          op = mul(mul([1, 0, 0, 1, cx, cy], op), [1, 0, 0, 1, -cx, -cy]);
        }
      } else if (name === 'skewx') {
        op = [1, 0, Math.tan((nums[0] || 0) * Math.PI / 180), 1, 0, 0];
      } else if (name === 'skewy') {
        op = [1, Math.tan((nums[0] || 0) * Math.PI / 180), 0, 1, 0, 0];
      }
      m = mul(m, op);
    }
    return m;
  }

  function hiddenByAttrs(attrs) {
    if (attrs.display && String(attrs.display).trim().toLowerCase() === 'none') return true;
    if (attrs.visibility && String(attrs.visibility).trim().toLowerCase() === 'hidden') return true;
    if (attrs.opacity != null && parseFloat(attrs.opacity) === 0) return true;
    const style = attrs.style;
    if (style) {
      const s = String(style).toLowerCase();
      if (/display\s*:\s*none/.test(s)) return true;
      if (/visibility\s*:\s*hidden/.test(s)) return true;
      if (/opacity\s*:\s*0(\.0+)?\s*(;|$)/.test(s)) return true;
    }
    return false;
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

  function arcToPoints(x1, y1, rx, ry, phiDeg, largeArc, sweep, x2, y2, out) {
    rx = Math.abs(rx); ry = Math.abs(ry);
    if (rx < 1e-12 || ry < 1e-12 || (Math.abs(x1 - x2) < 1e-12 && Math.abs(y1 - y2) < 1e-12)) { out.push({ x: x2, y: y2 }); return; }
    const phi = phiDeg * Math.PI / 180;
    const cosP = Math.cos(phi), sinP = Math.sin(phi);
    const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
    const x1p = cosP * dx + sinP * dy;
    const y1p = -sinP * dx + cosP * dy;
    let rx2 = rx * rx, ry2 = ry * ry;
    const x1p2 = x1p * x1p, y1p2 = y1p * y1p;
    const lambda = x1p2 / rx2 + y1p2 / ry2;
    if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; rx2 = rx * rx; ry2 = ry * ry; }
    const num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
    const den = rx2 * y1p2 + ry2 * x1p2;
    let coef = den === 0 ? 0 : Math.sqrt(Math.max(0, num / den));
    if (!!largeArc === !!sweep) coef = -coef;
    const cxp = coef * (rx * y1p / ry);
    const cyp = coef * (-ry * x1p / rx);
    const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2;
    const cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2;
    const vecAngle = (ux, uy, vx, vy) => {
      const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
      const dot = len === 0 ? 1 : clamp((ux * vx + uy * vy) / len, -1, 1);
      let a = Math.acos(dot);
      if (ux * vy - uy * vx < 0) a = -a;
      return a;
    };
    const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
    let dTheta = vecAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
    if (!sweep && dTheta > 0) dTheta -= 2 * Math.PI;
    else if (sweep && dTheta < 0) dTheta += 2 * Math.PI;
    const segs = Math.max(4, Math.ceil(Math.abs(dTheta) / (Math.PI / 18)));
    for (let k = 1; k <= segs; k++) {
      const t = theta1 + dTheta * k / segs;
      if (k === segs) { out.push({ x: x2, y: y2 }); break; }
      const ex = cosP * (rx * Math.cos(t)) - sinP * (ry * Math.sin(t)) + cx;
      const ey = sinP * (rx * Math.cos(t)) + cosP * (ry * Math.sin(t)) + cy;
      out.push({ x: ex, y: ey });
    }
  }

  function parsePath(d, tol) {
    const subpaths = [];
    if (!d) return subpaths;
    const tokens = [];
    const re = /([MmLlHhVvCcSsQqTtAaZz])|([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)/g;
    let mm;
    while ((mm = re.exec(d))) {
      if (mm[1]) tokens.push({ cmd: mm[1] });
      else tokens.push({ num: parseFloat(mm[2]) });
    }
    let i = 0, cmd = '';
    let cx = 0, cy = 0, sx = 0, sy = 0;
    let cur = null, lastCtrl = null, lastCmd = '';
    const finish = (closed) => {
      if (cur && cur.pts.length > 1) { cur.closed = !!closed; subpaths.push(cur); }
      cur = null;
    };
    const ensureCur = () => { if (!cur) cur = { pts: [{ x: cx, y: cy }], closed: false }; };
    const hasNum = () => i < tokens.length && tokens[i].num !== undefined;
    const num = () => tokens[i++].num;
    while (i < tokens.length) {
      if (tokens[i].cmd !== undefined) { cmd = tokens[i].cmd; i++; }
      else if (!cmd) { i++; continue; }
      const rel = cmd === cmd.toLowerCase();
      const C = cmd.toUpperCase();
      if (C === 'Z') {
        if (cur) { cx = sx; cy = sy; finish(true); }
        cmd = ''; lastCtrl = null; lastCmd = 'Z';
        continue;
      }
      if (!hasNum()) { cmd = ''; continue; }
      if (C === 'M') {
        let x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        finish(false);
        cx = sx = x; cy = sy = y;
        cur = { pts: [{ x: cx, y: cy }], closed: false };
        lastCtrl = null; lastCmd = 'M';
        cmd = rel ? 'l' : 'L';
      } else if (C === 'L') {
        let x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        ensureCur(); cx = x; cy = y; cur.pts.push({ x, y });
        lastCtrl = null; lastCmd = 'L';
      } else if (C === 'H') {
        let x = num(); if (rel) x += cx;
        ensureCur(); cx = x; cur.pts.push({ x, y: cy });
        lastCtrl = null; lastCmd = 'H';
      } else if (C === 'V') {
        let y = num(); if (rel) y += cy;
        ensureCur(); cy = y; cur.pts.push({ x: cx, y });
        lastCtrl = null; lastCmd = 'V';
      } else if (C === 'C') {
        let x1 = num(), y1 = num(), x2 = num(), y2 = num(), x = num(), y = num();
        if (rel) { x1 += cx; y1 += cy; x2 += cx; y2 += cy; x += cx; y += cy; }
        ensureCur();
        flattenCubic({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }, tol, cur.pts, 0);
        lastCtrl = { x: x2, y: y2 }; lastCmd = 'C'; cx = x; cy = y;
      } else if (C === 'S') {
        let x2 = num(), y2 = num(), x = num(), y = num();
        if (rel) { x2 += cx; y2 += cy; x += cx; y += cy; }
        const p1 = (lastCmd === 'C' || lastCmd === 'S') && lastCtrl ? { x: 2 * cx - lastCtrl.x, y: 2 * cy - lastCtrl.y } : { x: cx, y: cy };
        ensureCur();
        flattenCubic({ x: cx, y: cy }, p1, { x: x2, y: y2 }, { x, y }, tol, cur.pts, 0);
        lastCtrl = { x: x2, y: y2 }; lastCmd = 'S'; cx = x; cy = y;
      } else if (C === 'Q') {
        let x1 = num(), y1 = num(), x = num(), y = num();
        if (rel) { x1 += cx; y1 += cy; x += cx; y += cy; }
        ensureCur();
        flattenQuad({ x: cx, y: cy }, { x: x1, y: y1 }, { x, y }, tol, cur.pts, 0);
        lastCtrl = { x: x1, y: y1 }; lastCmd = 'Q'; cx = x; cy = y;
      } else if (C === 'T') {
        let x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        const p1 = (lastCmd === 'Q' || lastCmd === 'T') && lastCtrl ? { x: 2 * cx - lastCtrl.x, y: 2 * cy - lastCtrl.y } : { x: cx, y: cy };
        ensureCur();
        flattenQuad({ x: cx, y: cy }, p1, { x, y }, tol, cur.pts, 0);
        lastCtrl = p1; lastCmd = 'T'; cx = x; cy = y;
      } else if (C === 'A') {
        let rx = num(), ry = num(), rot = num(), laf = num(), sf = num(), x = num(), y = num();
        if (rel) { x += cx; y += cy; }
        ensureCur();
        arcToPoints(cx, cy, rx, ry, rot, laf !== 0, sf !== 0, x, y, cur.pts);
        lastCtrl = null; lastCmd = 'A'; cx = x; cy = y;
      }
    }
    finish(false);
    return subpaths;
  }

  function ellipsePoints(cx, cy, rx, ry, tol) {
    const r = Math.max(Math.abs(rx), Math.abs(ry));
    let n = 24;
    if (r > tol) n = clamp(Math.ceil(2 * Math.PI / Math.max(1e-3, Math.acos(clamp(1 - tol / r, -1, 1)))), 16, 180);
    const pts = [];
    for (let i = 0; i < n; i++) {
      const t = 2 * Math.PI * i / n;
      pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
    }
    return pts;
  }

  function addEllipseArc(pts, cx, cy, rx, ry, a0, a1, tol) {
    const r = Math.max(Math.abs(rx), Math.abs(ry));
    let n = 8;
    if (r > tol) {
      const step = Math.max(1e-3, Math.acos(clamp(1 - tol / r, -1, 1)));
      n = Math.max(4, Math.ceil(Math.abs(a1 - a0) / step));
    }
    for (let i = 1; i <= n; i++) {
      const t = a0 + (a1 - a0) * i / n;
      pts.push({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
    }
  }

  function parseRect(a, tol) {
    const f = (v, d) => { const n = parseFloat(v); return isFinite(n) ? n : d; };
    const x = f(a.x, 0), y = f(a.y, 0), w = f(a.width, 0), h = f(a.height, 0);
    if (!(w > 0) || !(h > 0)) return [];
    let rx = a.rx !== undefined ? f(a.rx, 0) : (a.ry !== undefined ? f(a.ry, 0) : 0);
    let ry = a.ry !== undefined ? f(a.ry, 0) : rx;
    rx = clamp(rx, 0, w / 2); ry = clamp(ry, 0, h / 2);
    if (rx <= 0 || ry <= 0) {
      return [{ pts: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], closed: true }];
    }
    const pts = [{ x: x + rx, y }];
    pts.push({ x: x + w - rx, y });
    addEllipseArc(pts, x + w - rx, y + ry, rx, ry, -Math.PI / 2, 0, tol);
    pts.push({ x: x + w, y: y + h - ry });
    addEllipseArc(pts, x + w - rx, y + h - ry, rx, ry, 0, Math.PI / 2, tol);
    pts.push({ x: x + rx, y: y + h });
    addEllipseArc(pts, x + rx, y + h - ry, rx, ry, Math.PI / 2, Math.PI, tol);
    pts.push({ x, y: y + ry });
    addEllipseArc(pts, x + rx, y + ry, rx, ry, Math.PI, 1.5 * Math.PI, tol);
    return [{ pts, closed: true }];
  }

  function parseShape(name, a, tol) {
    const f = (v, d) => { const n = parseFloat(v); return isFinite(n) ? n : d; };
    if (name === 'path') return parsePath(a.d || '', tol);
    if (name === 'rect') return parseRect(a, tol);
    if (name === 'circle') {
      const cx = f(a.cx, 0), cy = f(a.cy, 0), r = f(a.r, 0);
      if (!(r > 0)) return [];
      return [{ pts: ellipsePoints(cx, cy, r, r, tol), closed: true }];
    }
    if (name === 'ellipse') {
      const cx = f(a.cx, 0), cy = f(a.cy, 0), rx = f(a.rx, 0), ry = f(a.ry, 0);
      if (!(rx > 0) || !(ry > 0)) return [];
      return [{ pts: ellipsePoints(cx, cy, rx, ry, tol), closed: true }];
    }
    if (name === 'line') {
      const x1 = f(a.x1, 0), y1 = f(a.y1, 0), x2 = f(a.x2, 0), y2 = f(a.y2, 0);
      if (x1 === x2 && y1 === y2) return [];
      return [{ pts: [{ x: x1, y: y1 }, { x: x2, y: y2 }], closed: false }];
    }
    if (name === 'polyline' || name === 'polygon') {
      const nums = (String(a.points || '').match(NUM_RE) || []).map(Number);
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
      if (pts.length < 2) return [];
      return [{ pts, closed: name === 'polygon' }];
    }
    return [];
  }

  function parse(svgText, opts) {
    opts = opts || {};
    const warnings = [];
    const ops = [];
    const text = String(svgText || '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<\?[\s\S]*?\?>/g, '')
      .replace(/<!DOCTYPE[^>]*>/gi, '')
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');

    // 根 <svg> 属性与视口
    let rootAttrs = {};
    TAG_RE.lastIndex = 0;
    let tm;
    while ((tm = TAG_RE.exec(text))) {
      if (tm[1] !== '/' && tm[2].toLowerCase() === 'svg') { rootAttrs = parseAttrs(tm[3] || ''); break; }
    }
    const vb = parseViewBox(rootAttrs.viewBox);
    const wAttr = parseLength(rootAttrs.width);
    const hAttr = parseLength(rootAttrs.height);
    let vbMinX = 0, vbMinY = 0, vbW, vbH, intrinsicW, intrinsicH;
    if (vb) {
      vbMinX = vb[0]; vbMinY = vb[1]; vbW = vb[2]; vbH = vb[3];
      if (wAttr && hAttr) { intrinsicW = wAttr; intrinsicH = hAttr; }
      else if (wAttr) { intrinsicW = wAttr; intrinsicH = wAttr * vbH / vbW; }
      else if (hAttr) { intrinsicH = hAttr; intrinsicW = hAttr * vbW / vbH; }
      else { intrinsicW = vbW * PX2MM; intrinsicH = vbH * PX2MM; }
    } else {
      // 无 viewBox：用户单位即 px
      const wPx = wAttr != null ? wAttr / PX2MM : 300;
      const hPx = hAttr != null ? hAttr / PX2MM : 150;
      vbW = wPx; vbH = hPx;
      intrinsicW = wPx * PX2MM; intrinsicH = hPx * PX2MM;
    }
    let outW = intrinsicW, outH = intrinsicH;
    const reqW = opts.widthMm != null && isFinite(+opts.widthMm) && +opts.widthMm > 0 ? +opts.widthMm : null;
    const reqH = opts.heightMm != null && isFinite(+opts.heightMm) && +opts.heightMm > 0 ? +opts.heightMm : null;
    if (reqW && reqH) { outW = reqW; outH = reqH; }
    else if (reqW) { outW = reqW; outH = intrinsicH * (reqW / intrinsicW); }
    else if (reqH) { outH = reqH; outW = intrinsicW * (reqH / intrinsicH); }
    const scaleX = outW / vbW, scaleY = outH / vbH;
    const tolUser = 0.05 / Math.max(1e-9, Math.min(Math.abs(scaleX), Math.abs(scaleY)));

    const stack = [{ name: '#root', matrix: [1, 0, 0, 1, 0, 0], hidden: false }];
    let shapeCount = 0, subpathCount = 0;
    TAG_RE.lastIndex = 0;
    let m;
    while ((m = TAG_RE.exec(text))) {
      const closing = m[1] === '/';
      const rawName = m[2];
      const name = rawName.toLowerCase();
      if (closing) {
        for (let k = stack.length - 1; k > 0; k--) {
          if (stack[k].name === name) { stack.length = k; break; }
        }
        continue;
      }
      const attrs = parseAttrs(m[3] || '');
      const parent = stack[stack.length - 1];
      const ownHidden = hiddenByAttrs(attrs);
      const hidden = parent.hidden || ownHidden || NONRENDER[name] === 1;
      const ownMatrix = parseTransform(attrs.transform || '');
      const matrix = mul(parent.matrix, ownMatrix);
      if (SHAPES[name]) {
        if (!hidden) {
          try {
            const subs = parseShape(name, attrs, tolUser);
            let used = false;
            for (const sub of subs) {
              const pts = [];
              for (const pt of sub.pts) {
                const ux = matrix[0] * pt.x + matrix[2] * pt.y + matrix[4];
                const uy = matrix[1] * pt.x + matrix[3] * pt.y + matrix[5];
                const mx = (ux - vbMinX) * scaleX, my = (uy - vbMinY) * scaleY;
                const last = pts[pts.length - 1];
                if (!last || Math.hypot(mx - last.x, my - last.y) > 1e-9) pts.push({ x: clean(mx), y: clean(my) });
              }
              if (sub.closed && pts.length > 1) {
                const first = pts[0], last = pts[pts.length - 1];
                if (Math.hypot(first.x - last.x, first.y - last.y) > 1e-9) pts.push({ x: first.x, y: first.y });
              }
              if (pts.length < 2) continue;
              ops.push({ t: 'move', x: pts[0].x, y: pts[0].y });
              for (let i = 1; i < pts.length; i++) ops.push({ t: 'line', x: pts[i].x, y: pts[i].y, p: 1 });
              subpathCount++; used = true;
            }
            if (used) shapeCount++;
          } catch (e) {
            warnings.push('SVG <' + name + '> 解析失败: ' + (e && e.message ? e.message : String(e)));
          }
        }
      } else if (name === 'text' && !parent.hidden && !ownHidden) {
        warnings.push('SVG <text> 未支持，已忽略');
      } else if (name === 'use' && !hidden) {
        warnings.push('SVG <use> 未支持，已忽略');
      }
      if (m[4] !== '/') stack.push({ name, matrix, hidden });
    }

    if (shapeCount === 0 && text.trim()) warnings.push('SVG 中没有可导出的图形');

    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    let segments = 0;
    for (const op of ops) {
      if (op.x < x0) x0 = op.x; if (op.x > x1) x1 = op.x;
      if (op.y < y0) y0 = op.y; if (op.y > y1) y1 = op.y;
      if (op.t === 'line') segments++;
    }
    const bbox = isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 0, y1: 0 };
    return {
      ops, bbox, widthMm: outW, heightMm: outH,
      stats: { shapes: shapeCount, subpaths: subpathCount, segments, points: ops.length },
      warnings
    };
  }

  return { SvgImport: { parse } };
});
