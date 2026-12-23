/*
 * SL.Raster — 图片 → toolpath ops
 * 坐标约定：本地坐标，原点为图片左上角，X 向右、Y 向下，单位 mm（0..widthMm, 0..heightMm）。
 * Lead 的 SL.Transform.applyOps 负责把本地 y-down 映射到世界 y-up。
 * ops: {t:'move',x,y} | {t:'line',x,y,p}  (p=0..1，Raster 的 dither/vector 输出 p=1)
 */
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';

  const DEFAULTS = {
    widthMm: 50, heightMm: null, mode: 'line', direction: 'horizontal', linesPerMm: 10,
    dither: 'floyd-steinberg', threshold: 128, invert: false, brightness: 0, contrast: 0,
    gamma: 1, bidirectional: true, simplifyMm: 0.2
  };

  const BAYER8 = [
    0, 32, 8, 40, 2, 34, 10, 42,
    48, 16, 56, 24, 50, 18, 58, 26,
    12, 44, 4, 36, 14, 46, 6, 38,
    60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41,
    51, 19, 59, 27, 49, 17, 57, 25,
    15, 47, 7, 39, 13, 45, 5, 37,
    63, 31, 55, 23, 61, 29, 53, 21
  ];

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
  function clean(v) { return Math.abs(v) < 1e-12 ? 0 : v; }

  function bboxOf(ops) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const op of ops) {
      if (op.x < x0) x0 = op.x; if (op.x > x1) x1 = op.x;
      if (op.y < y0) y0 = op.y; if (op.y > y1) y1 = op.y;
    }
    if (!isFinite(x0)) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    return { x0, y0, x1, y1 };
  }

  // 预处理：透明按白底合成，Rec.601 亮度，亮度/对比度/gamma，输出 darkness（0..255，越大越该雕刻）
  function luminanceField(imageData, p) {
    const w = imageData.width | 0, h = imageData.height | 0, d = imageData.data;
    const out = new Float32Array(w * h);
    const br = clamp(+p.brightness || 0, -100, 100) * 2.55;
    const c = clamp(+p.contrast || 0, -100, 100) * 2.55;
    const cf = (259 * (c + 255)) / (255 * (259 - c));
    const gamma = +p.gamma > 0 ? +p.gamma : 1;
    const invert = !!p.invert;
    for (let i = 0, j = 0; i < w * h; i++, j += 4) {
      const a = d[j + 3] / 255;
      const r = d[j] * a + 255 * (1 - a);
      const g = d[j + 1] * a + 255 * (1 - a);
      const b = d[j + 2] * a + 255 * (1 - a);
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lum = clamp(cf * (lum - 128) + 128 + br, 0, 255);
      if (gamma !== 1) lum = clamp(255 * Math.pow(lum / 255, 1 / gamma), 0, 255);
      let dark = 255 - lum;
      if (invert) dark = 255 - dark;
      out[i] = dark;
    }
    return out;
  }

  // 双线性采样：x∈[0,W], y∈[0,H] → darkness 0..255
  function makeSampler(field, w, h, W, H) {
    return function (x, y) {
      let px = (x / W) * w - 0.5;
      let py = (y / H) * h - 0.5;
      if (px < 0) px = 0; else if (px > w - 1) px = w - 1;
      if (py < 0) py = 0; else if (py > h - 1) py = h - 1;
      const x0 = Math.floor(px), y0 = Math.floor(py);
      const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
      const fx = px - x0, fy = py - y0;
      const v00 = field[y0 * w + x0], v10 = field[y0 * w + x1];
      const v01 = field[y1 * w + x0], v11 = field[y1 * w + x1];
      return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
    };
  }

  function makeScanLines(W, H, lpm, direction, bidirectional) {
    const step = 0.1;
    const scans = [];
    if (direction === 'vertical') {
      const N = Math.max(1, Math.round(W * lpm));
      for (let i = 0; i < N; i++) {
        const x = (i + 0.5) / lpm;
        if (x > W + 1e-9) continue;
        const n = Math.max(2, Math.ceil(H / step) + 1);
        const pts = [];
        for (let k = 0; k < n; k++) pts.push({ x, y: (k * H) / (n - 1) });
        if (bidirectional && i % 2 === 1) pts.reverse();
        scans.push(pts);
      }
    } else if (direction === 'diagonal') {
      const dStep = Math.SQRT2 / lpm;
      let idx = 0;
      for (let d = -H + dStep * 0.5; d < W; d += dStep, idx++) {
        const xlo = Math.max(0, d), xhi = Math.min(W, H + d);
        if (xhi - xlo < 1e-9) continue;
        const arc = (xhi - xlo) * Math.SQRT2;
        const n = Math.max(2, Math.ceil(arc / step) + 1);
        const pts = [];
        for (let k = 0; k < n; k++) {
          const x = xlo + (xhi - xlo) * k / (n - 1);
          pts.push({ x, y: x - d });
        }
        if (bidirectional && idx % 2 === 1) pts.reverse();
        scans.push(pts);
      }
    } else {
      const N = Math.max(1, Math.round(H * lpm));
      for (let i = 0; i < N; i++) {
        const y = (i + 0.5) / lpm;
        if (y > H + 1e-9) continue;
        const n = Math.max(2, Math.ceil(W / step) + 1);
        const pts = [];
        for (let k = 0; k < n; k++) pts.push({ x: (k * W) / (n - 1), y });
        if (bidirectional && i % 2 === 1) pts.reverse();
        scans.push(pts);
      }
    }
    return scans;
  }

  // line 模式：沿扫描线逐点灰度调制（p = darkness/255），p<0.02 视为空走
  function emitModulated(samples, ops) {
    const n = samples.length;
    if (!n) return;
    const PIN = 0.02;
    let i = 0;
    while (i < n) {
      if (samples[i].p < PIN) { i++; continue; }
      let end = i;
      while (end + 1 < n && samples[end + 1].p >= PIN) end++;
      let sx, sy;
      if (i === 0) { sx = samples[0].x; sy = samples[0].y; }
      else {
        const a = samples[i - 1], b = samples[i];
        sx = (a.x + b.x) / 2; sy = (a.y + b.y) / 2;
      }
      let ex, ey, ep;
      if (end === n - 1) { ex = samples[n - 1].x; ey = samples[n - 1].y; ep = samples[n - 1].p; }
      else {
        const a = samples[end], b = samples[end + 1];
        ex = (a.x + b.x) / 2; ey = (a.y + b.y) / 2;
        ep = Math.max(PIN, (a.p + b.p) / 2);
      }
      ops.push({ t: 'move', x: clean(sx), y: clean(sy) });
      let lx = sx, ly = sy;
      const add = (x, y, pv) => {
        if (Math.hypot(x - lx, y - ly) < 1e-9) return;
        ops.push({ t: 'line', x: clean(x), y: clean(y), p: clamp(pv, 0, 1) });
        lx = x; ly = y;
      };
      add(samples[i].x, samples[i].y, samples[i].p);
      for (let k = i + 1; k <= end; k++) add(samples[k].x, samples[k].y, samples[k].p);
      add(ex, ey, ep);
      i = end + 1;
    }
  }

  function ditherBits(field, w, h, p) {
    const thr = clamp(Number(p.threshold) || 0, 0, 255);
    const on = new Uint8Array(w * h);
    const kind = p.dither || 'floyd-steinberg';
    if (kind === 'threshold') {
      for (let i = 0; i < w * h; i++) on[i] = field[i] >= thr ? 1 : 0;
      return on;
    }
    if (kind === 'ordered') {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const t = (BAYER8[(y & 7) * 8 + (x & 7)] + 0.5) / 64 * 255;
          on[y * w + x] = field[y * w + x] >= t ? 1 : 0;
        }
      }
      return on;
    }
    const buf = Float32Array.from(field);
    const atkinson = kind === 'atkinson';
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const old = buf[i];
        const bit = old >= thr ? 1 : 0;
        on[i] = bit;
        const err = old - (bit ? 255 : 0);
        if (atkinson) {
          const e = err / 8;
          if (x + 1 < w) buf[i + 1] += e;
          if (x + 2 < w) buf[i + 2] += e;
          if (y + 1 < h) {
            if (x > 0) buf[i + w - 1] += e;
            buf[i + w] += e;
            if (x + 1 < w) buf[i + w + 1] += e;
          }
          if (y + 2 < h) buf[i + 2 * w] += e;
        } else {
          if (x + 1 < w) buf[i + 1] += err * 7 / 16;
          if (y + 1 < h) {
            if (x > 0) buf[i + w - 1] += err * 3 / 16;
            buf[i + w] += err * 5 / 16;
            if (x + 1 < w) buf[i + w + 1] += err * 1 / 16;
          }
        }
      }
    }
    return on;
  }

  function emitDitherSpans(on, w, h, W, H, p, ops) {
    const lpm = clamp(+p.linesPerMm > 0 ? +p.linesPerMm : 10, 0.01, 1000);
    const bidir = p.bidirectional !== false;
    let count = 0;
    if (p.direction === 'vertical') {
      const N = Math.max(1, Math.round(W * lpm));
      for (let i = 0; i < N; i++) {
        const x = (i + 0.5) / lpm;
        if (x > W + 1e-9) continue;
        const col = clamp(Math.floor(x / W * w), 0, w - 1);
        const spans = [];
        let start = -1;
        for (let y = 0; y < h; y++) {
          const bit = on[y * w + col];
          if (bit && start < 0) start = y;
          else if (!bit && start >= 0) { spans.push([start, y]); start = -1; }
        }
        if (start >= 0) spans.push([start, h]);
        const rev = bidir && i % 2 === 1;
        if (rev) spans.reverse();
        for (const sp of spans) {
          let y0 = sp[0] / h * H, y1 = sp[1] / h * H;
          if (rev) { const t = y0; y0 = y1; y1 = t; }
          ops.push({ t: 'move', x, y: clean(y0) });
          ops.push({ t: 'line', x, y: clean(y1), p: 1 });
        }
        count++;
      }
    } else {
      const N = Math.max(1, Math.round(H * lpm));
      for (let i = 0; i < N; i++) {
        const y = (i + 0.5) / lpm;
        if (y > H + 1e-9) continue;
        const row = clamp(Math.floor(y / H * h), 0, h - 1);
        const spans = [];
        let start = -1;
        for (let x = 0; x < w; x++) {
          const bit = on[row * w + x];
          if (bit && start < 0) start = x;
          else if (!bit && start >= 0) { spans.push([start, x]); start = -1; }
        }
        if (start >= 0) spans.push([start, w]);
        const rev = bidir && i % 2 === 1;
        if (rev) spans.reverse();
        for (const sp of spans) {
          let x0 = sp[0] / w * W, x1 = sp[1] / w * W;
          if (rev) { const t = x0; x0 = x1; x1 = t; }
          ops.push({ t: 'move', x: clean(x0), y });
          ops.push({ t: 'line', x: clean(x1), y, p: 1 });
        }
        count++;
      }
    }
    return count;
  }

  function simplifyDP(points, tol) {
    if (points.length <= 2 || !(tol > 0)) return points.slice();
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    while (stack.length) {
      const seg = stack.pop();
      const a = seg[0], b = seg[1];
      if (b - a < 2) continue;
      const ax = points[a].x, ay = points[a].y, bx = points[b].x, by = points[b].y;
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy);
      let maxD = -1, idx = -1;
      for (let i = a + 1; i < b; i++) {
        let d;
        if (len < 1e-12) d = Math.hypot(points[i].x - ax, points[i].y - ay);
        else d = Math.abs(dy * points[i].x - dx * points[i].y + bx * ay - by * ax) / len;
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > tol && idx > a) {
        keep[idx] = 1;
        stack.push([a, idx], [idx, b]);
      }
    }
    const out = [];
    for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
    return out;
  }

  function simplifyClosed(pts, tol) {
    const cleanPts = [];
    for (const pt of pts) {
      const last = cleanPts[cleanPts.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 1e-9) cleanPts.push(pt);
    }
    if (cleanPts.length > 1) {
      const first = cleanPts[0], last = cleanPts[cleanPts.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) cleanPts.pop();
    }
    const n = cleanPts.length;
    if (n < 4) { const r = cleanPts.slice(); if (r.length) r.push(r[0]); return r; }
    let far = 0, maxD = -1;
    for (let i = 1; i < n; i++) {
      const d = Math.hypot(cleanPts[i].x - cleanPts[0].x, cleanPts[i].y - cleanPts[0].y);
      if (d > maxD) { maxD = d; far = i; }
    }
    if (maxD < 1e-9) return [cleanPts[0], cleanPts[0]];
    const a = simplifyDP(cleanPts.slice(0, far + 1), tol);
    const b = simplifyDP(cleanPts.slice(far).concat([cleanPts[0]]), tol);
    return a.concat(b.slice(1));
  }

  // vector 模式：二值图像像素边界轮廓追踪 + Douglas-Peucker 简化
  function emitVector(field, w, h, W, H, p, ops) {
    const thr = clamp(Number(p.threshold) || 0, 0, 255);
    const on = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) on[i] = field[i] >= thr ? 1 : 0;
    const gw = w + 1;
    const edges = new Map();
    const addEdge = (x1, y1, x2, y2) => {
      const k = y1 * gw + x1;
      let list = edges.get(k);
      if (!list) { list = []; edges.set(k, list); }
      list.push({ x: x2, y: y2, key: y2 * gw + x2 });
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!on[y * w + x]) continue;
        if (y === 0 || !on[(y - 1) * w + x]) addEdge(x, y, x + 1, y);
        if (x === w - 1 || !on[y * w + x + 1]) addEdge(x + 1, y, x + 1, y + 1);
        if (y === h - 1 || !on[(y + 1) * w + x]) addEdge(x + 1, y + 1, x, y + 1);
        if (x === 0 || !on[y * w + x - 1]) addEdge(x, y + 1, x, y);
      }
    }
    const tol = +p.simplifyMm >= 0 ? +p.simplifyMm : 0.2;
    let contours = 0;
    const sx = W / w, sy = H / h;
    const maxSteps = 4 * w * h + 16;
    while (edges.size > 0) {
      const startKey = edges.keys().next().value;
      const startX = startKey % gw, startY = Math.floor(startKey / gw);
      const raw = [{ x: startX, y: startY }];
      let curKey = startKey;
      let curX = startX, curY = startY;
      let steps = 0;
      while (steps++ < maxSteps) {
        const list = edges.get(curKey);
        if (!list || !list.length) break;
        const next = list.pop();
        if (!list.length) edges.delete(curKey);
        raw.push({ x: next.x, y: next.y });
        curKey = next.key; curX = next.x; curY = next.y;
        if (curKey === startKey) break;
      }
      if (raw.length < 4) continue;
      const mm = raw.map(pt => ({ x: pt.x * sx, y: pt.y * sy }));
      const loop = simplifyClosed(mm, tol);
      if (loop.length < 2) continue;
      ops.push({ t: 'move', x: clean(loop[0].x), y: clean(loop[0].y) });
      for (let i = 1; i < loop.length; i++) {
        const a = loop[i - 1], b = loop[i];
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-9) continue;
        ops.push({ t: 'line', x: clean(b.x), y: clean(b.y), p: 1 });
      }
      contours++;
    }
    return contours;
  }

  function generate(imageData, params) {
    const p = Object.assign({}, DEFAULTS, params || {});
    if (!imageData || !imageData.data || !(imageData.width > 0) || !(imageData.height > 0)) {
      return { ops: [], bbox: bboxOf([]), stats: { lines: 0, segments: 0, points: 0 } };
    }
    const iw = imageData.width | 0, ih = imageData.height | 0;
    const W = +p.widthMm > 0 ? +p.widthMm : 50;
    const H = +p.heightMm > 0 ? +p.heightMm : W * ih / iw;
    const field = luminanceField(imageData, p);
    const ops = [];
    let linesCount = 0;
    const mode = p.mode === 'dither' || p.mode === 'vector' ? p.mode : 'line';
    if (mode === 'line') {
      const sampler = makeSampler(field, iw, ih, W, H);
      const lpm = clamp(+p.linesPerMm > 0 ? +p.linesPerMm : 10, 0.01, 1000);
      const scans = makeScanLines(W, H, lpm, p.direction || 'horizontal', p.bidirectional !== false);
      for (const pts of scans) {
        const samples = pts.map(pt => ({ x: pt.x, y: pt.y, p: clamp(sampler(pt.x, pt.y) / 255, 0, 1) }));
        emitModulated(samples, ops);
      }
      linesCount = scans.length;
    } else if (mode === 'dither') {
      const on = ditherBits(field, iw, ih, p);
      linesCount = emitDitherSpans(on, iw, ih, W, H, p, ops);
    } else {
      linesCount = emitVector(field, iw, ih, W, H, p, ops);
    }
    let segments = 0;
    for (const op of ops) if (op.t === 'line') segments++;
    const stats = { lines: linesCount, segments, points: ops.length };
    if (mode === 'vector') stats.contours = linesCount;
    return { ops, bbox: bboxOf(ops), stats };
  }

  // ---- canvas simulation: mirrors generate()'s laser behaviour for preview ----
  const BEAM_HALF_MM = 0.06; // half of ~0.12 mm laser spot
  const BURN_RGB = [44, 26, 12];

  function simulate(imageData, params, opts) {
    const p = Object.assign({}, DEFAULTS, params || {});
    const o = opts || {};
    const powerPct = clamp(o.powerPct != null ? +o.powerPct : 100, 0, 100) / 100;
    if (!imageData || !imageData.data || !(imageData.width > 0) || !(imageData.height > 0)) {
      return { width: 0, height: 0, data: new Uint8ClampedArray(0), mode: 'line' };
    }
    const iw = imageData.width | 0, ih = imageData.height | 0;
    const W = +p.widthMm > 0 ? +p.widthMm : 50;
    const H = +p.heightMm > 0 ? +p.heightMm : W * ih / iw;
    const mode = p.mode === 'dither' || p.mode === 'vector' ? p.mode : 'line';
    const lpm = clamp(+p.linesPerMm > 0 ? +p.linesPerMm : 10, 0.01, 1000);
    const ppm = (mode === 'line' || mode === 'dither') ? Math.max(8, Math.min(16, lpm)) : 12;
    const maxDim = clamp(+o.maxDim || 900, 64, 1600);
    let ow = Math.max(8, Math.round(W * ppm)), oh = Math.max(8, Math.round(H * ppm));
    const shrink = Math.min(1, maxDim / Math.max(ow, oh));
    if (shrink < 1) { ow = Math.max(8, Math.round(ow * shrink)); oh = Math.max(8, Math.round(oh * shrink)); }
    const data = new Uint8ClampedArray(ow * oh * 4);
    const put = (idx, alpha) => {
      if (alpha <= 0.002) return;
      const j = idx * 4, a = Math.round(255 * clamp(alpha, 0, 1));
      if (a > data[j + 3]) { data[j] = BURN_RGB[0]; data[j + 1] = BURN_RGB[1]; data[j + 2] = BURN_RGB[2]; data[j + 3] = a; }
    };
    const field = luminanceField(imageData, p);
    const pxPerMmX = ow / W, pxPerMmY = oh / H;

    if (mode === 'line') {
      const sampler = makeSampler(field, iw, ih, W, H);
      const dir = p.direction || 'horizontal';
      const centers = [];
      if (dir === 'vertical') {
        const N = Math.max(1, Math.round(W * lpm));
        for (let i = 0; i < N; i++) { const c = (i + 0.5) / lpm; if (c <= W + 1e-9) centers.push(c); }
      } else if (dir === 'diagonal') {
        const dStep = Math.SQRT2 / lpm;
        for (let d = -H + dStep * 0.5; d < W; d += dStep) centers.push(d);
      } else {
        const N = Math.max(1, Math.round(H * lpm));
        for (let i = 0; i < N; i++) { const c = (i + 0.5) / lpm; if (c <= H + 1e-9) centers.push(c); }
      }
      const dStep = Math.SQRT2 / lpm;
      // at least 0.75 output px of beam so thin line spacing stays visible after rasterising
      const tolH = Math.max(BEAM_HALF_MM, 0.75 * H / oh);
      const tolV = Math.max(BEAM_HALF_MM, 0.75 * W / ow);
      const tolD = Math.max(BEAM_HALF_MM, 0.75 * Math.max(W / ow, H / oh));
      for (let py = 0; py < oh; py++) {
        const mmy = (py + 0.5) / oh * H;
        for (let px = 0; px < ow; px++) {
          const mmx = (px + 0.5) / ow * W;
          let dist, sx, sy;
          if (dir === 'vertical') {
            const ci = Math.round(mmx * lpm - 0.5);
            if (ci < 0 || ci >= centers.length) continue;
            dist = Math.abs(mmx - centers[ci]); sx = centers[ci]; sy = mmy;
          } else if (dir === 'diagonal') {
            const d0 = mmx - mmy;
            const ci = Math.round((d0 + H - dStep * 0.5) / dStep);
            if (ci < 0 || ci >= centers.length) continue;
            const off = d0 - centers[ci];
            dist = Math.abs(off) / Math.SQRT2;
            sx = mmx - off / 2; sy = mmy + off / 2;
            if (sx < 0 || sx > W || sy < 0 || sy > H) continue;
          } else {
            const ci = Math.round(mmy * lpm - 0.5);
            if (ci < 0 || ci >= centers.length) continue;
            dist = Math.abs(mmy - centers[ci]); sx = mmx; sy = centers[ci];
          }
          const tol = dir === 'vertical' ? tolV : dir === 'diagonal' ? tolD : tolH;
          if (dist > tol) continue;
          const profile = 1 - dist / tol;
          const pv = clamp(sampler(sx, sy) / 255, 0, 1);
          if (pv < 0.02) continue;
          put(py * ow + px, pv * powerPct * profile);
        }
      }
    } else if (mode === 'dither') {
      const on = ditherBits(field, iw, ih, p);
      const vertical = p.direction === 'vertical';
      const tolH = Math.max(BEAM_HALF_MM, 0.75 * H / oh);
      const tolV = Math.max(BEAM_HALF_MM, 0.75 * W / ow);
      const N = Math.max(1, Math.round((vertical ? W : H) * lpm));
      for (let py = 0; py < oh; py++) {
        const mmy = (py + 0.5) / oh * H;
        for (let px = 0; px < ow; px++) {
          const mmx = (px + 0.5) / ow * W;
          if (!vertical) {
            const ci = Math.round(mmy * lpm - 0.5);
            if (ci < 0 || ci >= N) continue;
            const y = (ci + 0.5) / lpm;
            if (y > H + 1e-9) continue;
            const dist = Math.abs(mmy - y);
            if (dist > tolH) continue;
            const row = clamp(Math.floor(y / H * ih), 0, ih - 1);
            const col = clamp(Math.floor(mmx / W * iw), 0, iw - 1);
            if (on[row * iw + col]) put(py * ow + px, powerPct * (1 - dist / tolH));
          } else {
            const ci = Math.round(mmx * lpm - 0.5);
            if (ci < 0 || ci >= N) continue;
            const x = (ci + 0.5) / lpm;
            if (x > W + 1e-9) continue;
            const dist = Math.abs(mmx - x);
            if (dist > tolV) continue;
            const col = clamp(Math.floor(x / W * iw), 0, iw - 1);
            const row = clamp(Math.floor(mmy / H * ih), 0, ih - 1);
            if (on[row * iw + col]) put(py * ow + px, powerPct * (1 - dist / tolV));
          }
        }
      }
    } else {
      const ops = [];
      emitVector(field, iw, ih, W, H, p, ops);
      const stamp = (fx, fy) => {
        const cx = Math.round(fx - 0.5), cy = Math.round(fy - 0.5);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= ow || y >= oh) continue;
          const wgt = (dx === 0 && dy === 0) ? 1 : (dx === 0 || dy === 0) ? 0.55 : 0.25;
          put(y * ow + x, powerPct * wgt);
        }
      };
      let lx = null, ly = null;
      for (const op of ops) {
        const fx = op.x * pxPerMmX, fy = op.y * pxPerMmY;
        if (op.t === 'move') { lx = fx; ly = fy; continue; }
        if (lx == null) { lx = fx; ly = fy; }
        const steps = Math.max(1, Math.ceil(Math.hypot(fx - lx, fy - ly) / 0.75));
        for (let k = 0; k <= steps; k++) stamp(lx + (fx - lx) * k / steps, ly + (fy - ly) * k / steps);
        lx = fx; ly = fy;
      }
    }
    return { width: ow, height: oh, data, mode };
  }

  return { Raster: { generate, simulate } };
});
