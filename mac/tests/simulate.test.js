'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Raster } = require('../renderer/js/gcode/raster.js');

function solid(w, h, rgb) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i*4] = rgb[0]; data[i*4+1] = rgb[1]; data[i*4+2] = rgb[2]; data[i*4+3] = 255; }
  return { width: w, height: h, data };
}
function halfBlackHalfWhite(w, h) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = x < w / 2 ? 0 : 255; const i = (y*w + x) * 4;
    data[i] = v; data[i+1] = v; data[i+2] = v; data[i+3] = 255;
  }
  return { width: w, height: h, data };
}
const baseParams = { widthMm: 20, heightMm: 20, linesPerMm: 8, mode: 'line', direction: 'horizontal' };
function alphaStats(sim) {
  let burned = 0, maxA = 0, sum = 0;
  for (let i = 3; i < sim.data.length; i += 4) { const a = sim.data[i]; if (a > 0) burned++; if (a > maxA) maxA = a; sum += a; }
  return { burned, maxA, sum, total: sim.width * sim.height };
}
function hash(sim) {
  let h = 0x811c9dc5;
  for (let i = 0; i < sim.data.length; i++) { h ^= sim.data[i]; h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

test('simulate: black field burns in line mode, white field does not', () => {
  const black = Raster.simulate(solid(20, 20, [0, 0, 0]), baseParams, { powerPct: 100 });
  assert.equal(black.mode, 'line');
  assert.ok(black.width > 0 && black.height > 0);
  assert.equal(black.data.length, black.width * black.height * 4);
  const sb = alphaStats(black);
  assert.ok(sb.burned > 0, 'black should burn');
  assert.ok(sb.maxA > 240, 'full power on black should saturate near 255, got ' + sb.maxA);
  // burn colour is dark brown
  const i = black.data.findIndex((v, k) => k % 4 === 3 && v > 200);
  assert.deepEqual([black.data[i - 3], black.data[i - 2], black.data[i - 1]], [44, 26, 12]);
  const white = Raster.simulate(solid(20, 20, [255, 255, 255]), baseParams, { powerPct: 100 });
  assert.equal(alphaStats(white).burned, 0, 'white should not burn');
});

test('simulate: power scales burn intensity', () => {
  const img = solid(20, 20, [0, 0, 0]);
  const a = alphaStats(Raster.simulate(img, baseParams, { powerPct: 100 }));
  const b = alphaStats(Raster.simulate(img, baseParams, { powerPct: 50 }));
  const c = alphaStats(Raster.simulate(img, baseParams, { powerPct: 0 }));
  assert.equal(c.burned, 0, 'zero power must not mark');
  assert.ok(Math.abs(b.maxA / a.maxA - 0.5) < 0.02, 'half power should halve alpha: ' + b.maxA + '/' + a.maxA);
  assert.ok(b.sum < a.sum * 0.6 && b.sum > a.sum * 0.4);
});

test('simulate: scanline density changes coverage', () => {
  const img = solid(20, 20, [0, 0, 0]);
  const coarse = alphaStats(Raster.simulate(img, Object.assign({}, baseParams, { linesPerMm: 3 }), { powerPct: 100 }));
  const fine = alphaStats(Raster.simulate(img, Object.assign({}, baseParams, { linesPerMm: 10 }), { powerPct: 100 }));
  assert.ok(coarse.burned > 0 && fine.burned > 0);
  assert.ok(fine.burned / fine.total > coarse.burned / coarse.total, 'denser lines cover more area');
});

test('simulate: invert burns a white field and leaves black clean', () => {
  const img = solid(20, 20, [255, 255, 255]);
  const normal = alphaStats(Raster.simulate(img, baseParams, { powerPct: 100 }));
  const inv = alphaStats(Raster.simulate(img, Object.assign({}, baseParams, { invert: true }), { powerPct: 100 }));
  assert.equal(normal.burned, 0);
  assert.ok(inv.burned > 0, 'inverted white should burn');
  const black = alphaStats(Raster.simulate(solid(20, 20, [0, 0, 0]), Object.assign({}, baseParams, { invert: true }), { powerPct: 100 }));
  assert.equal(black.burned, 0);
});

test('simulate: brightness, contrast and gamma alter burn amount', () => {
  const gray = solid(20, 20, [80, 80, 80]);
  const base = alphaStats(Raster.simulate(gray, baseParams, { powerPct: 100 })).sum;
  const bright = alphaStats(Raster.simulate(gray, Object.assign({}, baseParams, { brightness: 50 }), { powerPct: 100 })).sum;
  const dark = alphaStats(Raster.simulate(gray, Object.assign({}, baseParams, { brightness: -50 }), { powerPct: 100 })).sum;
  const contrast = alphaStats(Raster.simulate(gray, Object.assign({}, baseParams, { contrast: 60 }), { powerPct: 100 })).sum;
  const gammaBright = alphaStats(Raster.simulate(gray, Object.assign({}, baseParams, { gamma: 2.2 }), { powerPct: 100 })).sum;
  const gammaDark = alphaStats(Raster.simulate(gray, Object.assign({}, baseParams, { gamma: 0.5 }), { powerPct: 100 })).sum;
  assert.ok(bright < base, 'brighter source → less burn');
  assert.ok(dark > base, 'darker source → more burn');
  assert.ok(contrast > base, 'contrast > 0 darkens mid-gray → more burn');
  assert.ok(gammaBright < base, 'gamma > 1 brightens mid-gray → less burn');
  assert.ok(gammaDark > base, 'gamma < 1 darkens mid-gray → more burn');
  const noBurn = alphaStats(Raster.simulate(gray, Object.assign({}, baseParams, { brightness: 100 }), { powerPct: 100 }));
  assert.equal(noBurn.burned, 0);
});

test('simulate: dither threshold follows threshold, and algorithm changes the pattern', () => {
  const gray = solid(20, 20, [128, 128, 128]);
  const p = Object.assign({}, baseParams, { mode: 'dither', dither: 'threshold' });
  const dark = Raster.simulate(gray, Object.assign({}, p, { threshold: 100 }), { powerPct: 100 });
  const light = Raster.simulate(gray, Object.assign({}, p, { threshold: 150 }), { powerPct: 100 });
  assert.equal(dark.mode, 'dither');
  assert.ok(alphaStats(dark).burned > 0, 'gray darker than threshold → burn');
  assert.equal(alphaStats(light).burned, 0, 'gray brighter than threshold → no burn');
  // threshold yields full rows (all lit); Floyd-Steinberg on a mid gray mixes on/off
  const fs = Raster.simulate(gray, Object.assign({}, p, { dither: 'floyd-steinberg', threshold: 100 }), { powerPct: 100 });
  const ordered = Raster.simulate(gray, Object.assign({}, p, { dither: 'ordered', threshold: 100 }), { powerPct: 100 });
  assert.notEqual(hash(fs), hash(ordered));
  assert.ok(alphaStats(fs).burned > 0);
});

test('simulate: line direction and diagonal produce distinct patterns', () => {
  const img = halfBlackHalfWhite(20, 20);
  const dirParams = Object.assign({}, baseParams, { linesPerMm: 4 });
  const h = Raster.simulate(img, dirParams, { powerPct: 100 });
  const v = Raster.simulate(img, Object.assign({}, dirParams, { direction: 'vertical' }), { powerPct: 100 });
  const d = Raster.simulate(img, Object.assign({}, dirParams, { direction: 'diagonal' }), { powerPct: 100 });
  assert.notEqual(hash(h), hash(v));
  assert.notEqual(hash(h), hash(d));
  // horizontal scan: left half burns, right half clean
  const sh = alphaStats(h);
  assert.ok(sh.burned > 0);
  const halfW = Math.floor(h.width / 2);
  let left = 0, right = 0;
  for (let y = 0; y < h.height; y++) for (let x = 0; x < h.width; x++) {
    const a = h.data[(y * h.width + x) * 4 + 3];
    if (a > 0) { if (x < halfW - 2) left++; else if (x > halfW + 2) right++; }
  }
  assert.ok(left > 0 && right < left * 0.05, 'horizontal scan should burn the dark half only (bilinear edge bleed allowed): left=' + left + ' right=' + right);
  // vertical scan lines inside the dark half burn full columns; the white half stays clean
  let vLeft = 0, vRight = 0;
  for (let y = 0; y < v.height; y++) for (let x = 0; x < v.width; x++) {
    const a = v.data[(y * v.width + x) * 4 + 3];
    if (a > 0) { if (x < halfW - 2) vLeft++; else if (x > halfW + 2) vRight++; }
  }
  assert.ok(vLeft > 0 && vRight < vLeft * 0.05, 'vertical scan should burn the dark half only (bilinear edge bleed allowed): left=' + vLeft + ' right=' + vRight);
});

test('simulate: vector mode draws only contours (fewer marks than filled line mode)', () => {
  const img = solid(20, 20, [0, 0, 0]);
  const vec = Raster.simulate(img, Object.assign({}, baseParams, { mode: 'vector', simplifyMm: 0.2 }), { powerPct: 100 });
  const line = Raster.simulate(img, baseParams, { powerPct: 100 });
  assert.equal(vec.mode, 'vector');
  const sv = alphaStats(vec), sl = alphaStats(line);
  assert.ok(sv.burned > 0, 'vector contour should mark something');
  assert.ok(sv.burned < sl.burned * 0.5, 'vector outline marks far fewer pixels than filled raster: ' + sv.burned + ' vs ' + sl.burned);
  // interior centre should be clean in vector mode
  const cx = Math.floor(vec.width / 2), cy = Math.floor(vec.height / 2);
  assert.equal(vec.data[(cy * vec.width + cx) * 4 + 3], 0, 'vector interior should be unburned');
  const scaled = Raster.simulate(img, Object.assign({}, baseParams, { mode: 'vector' }), { powerPct: 40 });
  assert.ok(alphaStats(scaled).maxA < sv.maxA, 'lower power reduces vector burn alpha');
});

test('simulate: empty/invalid input and dimension limits are safe', () => {
  const empty = Raster.simulate(null, baseParams, { powerPct: 100 });
  assert.equal(empty.width, 0);
  assert.equal(empty.data.length, 0);
  const big = solid(200, 200, [0, 0, 0]);
  const sim = Raster.simulate(big, Object.assign({}, baseParams, { widthMm: 200, heightMm: 200, linesPerMm: 16 }), { powerPct: 100, maxDim: 128 });
  assert.ok(Math.max(sim.width, sim.height) <= 128, 'maxDim caps output size: ' + sim.width + 'x' + sim.height);
  assert.ok(Math.min(sim.width, sim.height) >= 8);
});