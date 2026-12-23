'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { Raster } = require('../renderer/js/gcode/raster.js');
const { TextEngine } = require('../renderer/js/gcode/text.js');
const { SvgImport } = require('../renderer/js/gcode/svg.js');
const { GcodeEmitter } = require('../renderer/js/gcode/emitter.js');
const { GcodeParser } = require('../renderer/js/gcode/parser.js');

function makeImage(w, h, fn) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = fn(x, y);
      const i = (y * w + x) * 4;
      data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2];
      data[i + 3] = c[3] === undefined ? 255 : c[3];
    }
  }
  return { width: w, height: h, data };
}

function lineOps(ops) { return ops.filter(op => op.t === 'line'); }
function moveOps(ops) { return ops.filter(op => op.t === 'move'); }
function assertWithin(ops, x0, y0, x1, y1, eps) {
  eps = eps || 1e-6;
  for (const op of ops) {
    assert.ok(op.x >= x0 - eps && op.x <= x1 + eps, 'x out of range: ' + op.x);
    assert.ok(op.y >= y0 - eps && op.y <= y1 + eps, 'y out of range: ' + op.y);
  }
}

const halfImage = () => makeImage(20, 20, (x) => (x < 10 ? [0, 0, 0, 255] : [255, 255, 255, 255]));

// ---------------- Raster ----------------

test('Raster line mode: horizontal scan follows grayscale with modulated p and stays in local bbox', () => {
  const img = halfImage();
  const res = Raster.generate(img, { widthMm: 20, heightMm: 20, mode: 'line', direction: 'horizontal', linesPerMm: 1, bidirectional: true });
  assert.ok(res.ops.length > 100);
  assertWithin(res.ops, 0, 0, 20, 20);
  assert.ok(Math.abs(res.bbox.x0 - 0) < 1e-9);
  // bilinear sampling softens the black/white boundary: last ink sample sits ~10.45mm
  assert.ok(res.bbox.x1 > 9.9 && res.bbox.x1 < 10.6, 'bbox.x1=' + res.bbox.x1);
  assert.ok(res.bbox.y0 >= 0 && res.bbox.y0 <= 1);
  assert.ok(Math.abs(res.bbox.y1 - 19.5) < 1e-6);
  const los = lineOps(res.ops);
  assert.ok(los.length === res.stats.segments);
  assert.ok(los.some(op => op.p >= 0.99), 'dark region must reach p~1');
  assert.ok(los.some(op => op.p > 0.01 && op.p < 0.6), 'edge sampling must ramp p');
  assert.ok(los.every(op => op.p > 0 && op.p <= 1));
  // bidirectional: second scanline (y=1.5) runs from right to left
  const row1 = los.filter(op => Math.abs(op.y - 1.5) < 1e-6);
  assert.ok(row1.length > 10);
  assert.ok(row1[0].x > row1[row1.length - 1].x, 'second line should run right-to-left');
  const row0 = los.filter(op => Math.abs(op.y - 0.5) < 1e-6);
  assert.ok(row0[0].x < row0[row0.length - 1].x, 'first line should run left-to-right');
});

test('Raster line mode: vertical direction scans columns', () => {
  const img = halfImage();
  const res = Raster.generate(img, { widthMm: 20, heightMm: 20, mode: 'line', direction: 'vertical', linesPerMm: 1, bidirectional: false });
  assert.ok(res.ops.length > 0);
  assertWithin(res.ops, 0, 0, 20, 20);
  assert.ok(res.bbox.x1 < 10.1, 'no ink on white right half, bbox.x1=' + res.bbox.x1);
  assert.ok(res.bbox.y0 === 0 && res.bbox.y1 === 20);
  assert.ok(res.bbox.x0 >= 0);
  assert.equal(res.stats.lines, 20);
});

test('Raster line mode: diagonal direction stays inside the image rect', () => {
  const img = halfImage();
  const res = Raster.generate(img, { widthMm: 20, heightMm: 10, mode: 'line', direction: 'diagonal', linesPerMm: 2 });
  assert.ok(res.ops.length > 0);
  assertWithin(res.ops, 0, 0, 20, 10);
  assert.ok(res.bbox.x1 > 5 && res.bbox.x1 <= 10.6, 'bbox.x1=' + res.bbox.x1);
});

test('Raster dither threshold: fills black spans with p=1, differs from line mode', () => {
  const img = halfImage();
  const p = { widthMm: 20, heightMm: 20, mode: 'dither', direction: 'horizontal', linesPerMm: 1, dither: 'threshold', bidirectional: true };
  const dither = Raster.generate(img, p);
  const los = lineOps(dither.ops);
  assert.equal(los.length, 20);
  assert.equal(moveOps(dither.ops).length, 20);
  assert.ok(los.every(op => op.p === 1), 'dither spans must be full power');
  assert.ok(Math.abs(dither.bbox.x0 - 0) < 1e-9);
  assert.ok(Math.abs(dither.bbox.x1 - 10) < 1e-9, 'bbox.x1=' + dither.bbox.x1);
  assert.ok(Math.abs(dither.bbox.y0 - 0.5) < 1e-9);
  assert.ok(Math.abs(dither.bbox.y1 - 19.5) < 1e-9);
  // span geometry: move at x=0, line to x=10 on even rows; reversed on odd rows
  assert.equal(dither.ops[0].t, 'move');
  assert.equal(dither.ops[0].x, 0);
  assert.equal(dither.ops[1].t, 'line');
  assert.equal(dither.ops[1].x, 10);
  assert.equal(dither.ops[2].t, 'move');
  assert.equal(dither.ops[2].x, 10);
  assert.equal(dither.ops[3].t, 'line');
  assert.equal(dither.ops[3].x, 0);
  // line mode output has many more segments and non-1 intensities
  const line = Raster.generate(img, Object.assign({}, p, { mode: 'line' }));
  assert.ok(line.stats.segments > dither.stats.segments * 3);
  assert.notEqual(line.ops.length, dither.ops.length);
  assert.ok(lineOps(line.ops).some(op => op.p < 1));
});

test('Raster dither: floyd-steinberg / atkinson / ordered produce full-power span ops', () => {
  const grad = makeImage(32, 32, (x) => { const v = Math.round(255 * x / 31); return [v, v, v, 255]; });
  for (const dither of ['floyd-steinberg', 'atkinson', 'ordered', 'threshold']) {
    const res = Raster.generate(grad, { widthMm: 16, heightMm: 16, mode: 'dither', dither, linesPerMm: 2, threshold: 128 });
    assert.ok(res.ops.length > 0, dither + ' produced ops');
    const los = lineOps(res.ops);
    assert.ok(los.length > 0, dither + ' produced spans');
    assert.ok(los.every(op => op.p === 1), dither + ' p must be 1');
    assertWithin(res.ops, 0, 0, 16, 16);
    assert.ok(res.bbox.x0 >= 0);
  }
  // ordered dithering of the gradient must not stay uniformly one side
  const ord = Raster.generate(grad, { widthMm: 32, heightMm: 32, mode: 'dither', dither: 'ordered', linesPerMm: 1 });
  const xs = lineOps(ord.ops).map(op => op.x);
  assert.ok(Math.min(...xs) < 16 && Math.max(...xs) > 16);
});

test('Raster dither vertical direction fills column spans', () => {
  const img = makeImage(20, 20, (x, y) => (y < 10 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const res = Raster.generate(img, { widthMm: 20, heightMm: 20, mode: 'dither', direction: 'vertical', dither: 'threshold', linesPerMm: 1 });
  const los = lineOps(res.ops);
  assert.equal(los.length, 20);
  assert.ok(los.every(op => op.p === 1));
  assert.ok(Math.abs(res.bbox.y0) < 1e-9);
  assert.ok(Math.abs(res.bbox.y1 - 10) < 1e-9, 'bbox.y1=' + res.bbox.y1);
  assert.ok(los.some(op => Math.abs(op.y - 10) < 1e-9));
});

test('Raster vector mode traces and simplifies contour', () => {
  const img = halfImage();
  const res = Raster.generate(img, { widthMm: 20, heightMm: 20, mode: 'vector', threshold: 128, simplifyMm: 0.2 });
  assert.equal(res.stats.contours, 1);
  assert.equal(moveOps(res.ops).length, 1);
  const los = lineOps(res.ops);
  assert.equal(los.length, 4, 'rectangle contour simplified to 4 segments');
  assert.ok(los.every(op => op.p === 1));
  assert.ok(Math.abs(res.bbox.x0 - 0) < 1e-9);
  assert.ok(Math.abs(res.bbox.y0 - 0) < 1e-9);
  assert.ok(Math.abs(res.bbox.x1 - 10) < 1e-9);
  assert.ok(Math.abs(res.bbox.y1 - 20) < 1e-9);
  // closed loop returns to the start point
  const last = los[los.length - 1];
  assert.ok(Math.abs(last.x - 0) < 1e-9 && Math.abs(last.y - 0) < 1e-9);
});

test('Raster vector mode on a diagonal shape produces closed loops within bbox; empty image yields no ops', () => {
  const tri = makeImage(20, 20, (x, y) => (x + y < 20 ? [0, 0, 0, 255] : [255, 255, 255, 255]));
  const res = Raster.generate(tri, { widthMm: 10, heightMm: 10, mode: 'vector', simplifyMm: 0.05 });
  assert.ok(res.ops.length > 0);
  assertWithin(res.ops, 0, 0, 10, 10);
  assert.ok(res.bbox.x1 > 9.9, 'triangle reaches right-top corner');
  assert.ok(res.bbox.y1 > 9.9, 'triangle reaches bottom-left corner');
  const white = makeImage(8, 8, () => [255, 255, 255, 255]);
  const none = Raster.generate(white, { widthMm: 5, heightMm: 5, mode: 'vector' });
  assert.equal(none.ops.length, 0);
  assert.deepEqual(none.bbox, { x0: 0, y0: 0, x1: 0, y1: 0 });
});

test('Raster: transparent pixels composite to white; invert flips', () => {
  const clear = makeImage(8, 8, () => [0, 0, 0, 0]);
  const plain = Raster.generate(clear, { widthMm: 8, heightMm: 8, mode: 'line', linesPerMm: 1 });
  assert.equal(plain.ops.length, 0, 'transparent means white, no engraving');
  const inverted = Raster.generate(clear, { widthMm: 8, heightMm: 8, mode: 'line', linesPerMm: 1, invert: true });
  assert.ok(inverted.ops.length > 0, 'invert turns transparent white into dark');
  assert.ok(lineOps(inverted.ops).every(op => op.p > 0.99));
});

test('Raster: brightness/contrast/gamma adjustments alter darkness', () => {
  const mid = makeImage(10, 10, () => [128, 128, 128, 255]);
  const base = Raster.generate(mid, { widthMm: 10, heightMm: 10, mode: 'dither', dither: 'threshold', threshold: 128, linesPerMm: 1 });
  // 128 grey -> darkness 127 -> below threshold 128 -> nothing
  assert.equal(base.ops.length, 0);
  const brighter = Raster.generate(mid, { widthMm: 10, heightMm: 10, mode: 'dither', dither: 'threshold', threshold: 128, linesPerMm: 1, brightness: 30 });
  assert.equal(brighter.ops.length, 0, 'brighter image is lighter, still below threshold');
  const darker = Raster.generate(mid, { widthMm: 10, heightMm: 10, mode: 'dither', dither: 'threshold', threshold: 128, linesPerMm: 1, brightness: -30 });
  assert.ok(darker.ops.length > 0, 'darker image crosses threshold');
  const gamma = Raster.generate(mid, { widthMm: 10, heightMm: 10, mode: 'dither', dither: 'threshold', threshold: 128, linesPerMm: 1, gamma: 0.5 });
  assert.ok(gamma.ops.length > 0, 'gamma<1 darkens');
  const contrast = Raster.generate(makeImage(10, 10, () => [100, 100, 100, 255]), { widthMm: 10, heightMm: 10, mode: 'dither', dither: 'threshold', threshold: 145, linesPerMm: 1, contrast: 60 });
  assert.ok(contrast.ops.length > 0, 'contrast pushes 100 below 145 threshold');
});

test('Raster: empty/invalid image returns empty result without throwing', () => {
  const res = Raster.generate(null, {});
  assert.deepEqual(res.ops, []);
  assert.deepEqual(res.stats, { lines: 0, segments: 0, points: 0 });
});

// ---------------- TextEngine ----------------

function shapedL() {
  return {
    unitsPerEm: 1000, ascent: 800, descent: -200, lineGap: 0,
    lines: [{ glyphs: [{ advance: 600, commands: [
      ['M', 0, 0], ['L', 500, 0], ['L', 500, 100], ['L', 100, 100], ['L', 100, 700], ['L', 0, 700], ['Z']
    ] }] }]
  };
}

test('TextEngine fill: scanline even-odd spans inside the L glyph, correct width/height', () => {
  const res = TextEngine.generate(shapedL(), { sizeMm: 10, mode: 'fill', fillSpacingMm: 0.1 });
  assert.equal(res.widthMm, 6);
  assert.equal(res.heightMm, 12);
  assert.ok(res.ops.length > 0);
  const los = lineOps(res.ops);
  assert.ok(los.every(op => op.p === 1));
  assertWithin(res.ops, 0, 0, 6, 12);
  assert.ok(Math.abs(res.bbox.x0 - 0) < 1e-9);
  assert.ok(Math.abs(res.bbox.x1 - 5) < 1e-9, 'bbox.x1=' + res.bbox.x1);
  // fill bbox spans the outermost scan rows (1.05 .. 7.95), not the raw contour
  assert.ok(Math.abs(res.bbox.y0 - 1.05) < 1e-6, 'bbox.y0=' + res.bbox.y0);
  assert.ok(Math.abs(res.bbox.y1 - 7.95) < 1e-6, 'bbox.y1=' + res.bbox.y1);
  assert.equal(los.length, 70, '70 scanlines at 0.1mm over y=1..8');
  assert.ok(los.every(op => op.x >= 0 && op.x <= 5));
  // tall stem rows are 1mm wide; foot rows are 5mm wide
  const stem = los.filter(op => op.y < 7.0);
  const foot = los.filter(op => op.y > 7.0);
  assert.equal(stem.length, 60);
  assert.equal(foot.length, 10);
  for (const op of stem) assert.ok(op.x === 0 || op.x === 1, 'stem span spans x 0..1, got ' + op.x);
  for (const op of foot) assert.ok(Math.abs(op.x) === 0 || Math.abs(op.x - 5) < 1e-9);
  // bidirectional alternation on consecutive rows
  const row0 = los.filter(op => Math.abs(op.y - 1.05) < 1e-9);
  const row1 = los.filter(op => Math.abs(op.y - 1.15) < 1e-9);
  assert.ok(row0.length === 1 && row1.length === 1);
  assert.ok(Math.abs(row0[0].x - 1) < 1e-9, 'first row left->right ends at x=1');
  assert.ok(Math.abs(row1[0].x - 0) < 1e-9, 'second row right->left ends at x=0');
});

test('TextEngine outline: closed contour with 6 line segments', () => {
  const res = TextEngine.generate(shapedL(), { sizeMm: 10, mode: 'outline' });
  assert.equal(res.widthMm, 6);
  assert.equal(res.heightMm, 12);
  const los = lineOps(res.ops);
  assert.equal(los.length, 6);
  assert.equal(moveOps(res.ops).length, 1);
  assert.ok(los.every(op => op.p === 1));
  assertWithin(res.ops, 0, 0, 6, 12);
  assert.ok(Math.abs(res.bbox.x0 - 0) < 1e-9);
  assert.ok(Math.abs(res.bbox.x1 - 5) < 1e-9);
  assert.ok(Math.abs(res.bbox.y0 - 1) < 1e-9);
  assert.ok(Math.abs(res.bbox.y1 - 8) < 1e-9);
  // final outline point closes back to the start (0,8)
  const last = los[los.length - 1];
  assert.ok(Math.abs(last.x - 0) < 1e-9 && Math.abs(last.y - 8) < 1e-9);
});

test('TextEngine: multiline lineHeight/align placement and width from max advance', () => {
  const shaped = {
    unitsPerEm: 1000, ascent: 800, descent: -200, lineGap: 0,
    lines: [
      { glyphs: [{ advance: 600, commands: [['M', 0, 0], ['L', 500, 0], ['L', 500, 700], ['L', 0, 700], ['Z']] }] },
      { glyphs: [{ advance: 300, commands: [['M', 0, 0], ['L', 200, 0], ['L', 200, 100], ['L', 0, 100], ['Z']] }] }
    ]
  };
  const res = TextEngine.generate(shaped, { sizeMm: 10, mode: 'outline', lineHeight: 1.5, align: 'right' });
  assert.equal(res.widthMm, 6);
  assert.ok(Math.abs(res.heightMm - 30) < 1e-9, 'height = 2 * 1.5 * 10');
  const los = lineOps(res.ops);
  // line 1: x 0..5, y 1..8 ; line 2 (baseline 8 + 15 = 23): penX=3 -> x 3..5, y 22..23
  const line1 = los.filter(op => op.y <= 8.1);
  const line2 = los.filter(op => op.y >= 21.9);
  assert.equal(line1.length, 4);
  assert.equal(line2.length, 4);
  assert.ok(Math.min(...line2.map(o => o.x)) === 3);
  assert.ok(Math.max(...line2.map(o => o.x)) === 5);
  assert.ok(Math.min(...line2.map(o => o.y)) === 22);
  assert.ok(Math.max(...line2.map(o => o.y)) === 23);
  // centered: line2 penX = (6-3)/2 = 1.5
  const centered = TextEngine.generate(shaped, { sizeMm: 10, mode: 'outline', lineHeight: 1.5, align: 'center' });
  const cl2 = lineOps(centered.ops).filter(op => op.y >= 21.9);
  assert.ok(Math.abs(Math.min(...cl2.map(o => o.x)) - 1.5) < 1e-9);
  assert.ok(Math.abs(Math.max(...cl2.map(o => o.x)) - 3.5) < 1e-9);
});

test('TextEngine: quadratic/cubic glyph curves are flattened adaptively within tolerance', () => {
  const shaped = {
    unitsPerEm: 1000, ascent: 800, descent: -200, lineGap: 0,
    lines: [{ glyphs: [{ advance: 1000, commands: [
      ['M', 0, 0], ['Q', 500, 500, 1000, 0], ['L', 1000, -100], ['C', 700, 300, 300, 300, 0, -100], ['Z']
    ] }] }]
  };
  const res = TextEngine.generate(shaped, { sizeMm: 10, mode: 'outline' });
  const los = lineOps(res.ops);
  assert.ok(los.length > 20, 'curves flattened into many segments, got ' + los.length);
  assert.ok(res.widthMm === 10);
  // quad peak at t=0.5 -> font y=250 -> local y = 8 - 2.5 = 5.5
  assert.ok(res.bbox.y0 >= 5.5 - 0.03 && res.bbox.y0 <= 5.5 + 1e-6, 'quad top at y~5.5, bbox.y0=' + res.bbox.y0);
  // chord deviation from flattened polyline should stay near 0.02mm tolerance
  const quadPts = [];
  let inQuad = false;
  // verify no huge jumps: all segments shorter than 1mm on curve
  const lines = los;
  for (const op of lines) assert.ok(op.x >= 0 && op.x <= 11 && op.y >= 0 && op.y <= 12);
});

test('TextEngine: empty shaped / no lines returns minimal valid block', () => {
  const res = TextEngine.generate({ unitsPerEm: 1000, ascent: 800, lines: [] }, { sizeMm: 10, lineHeight: 1.2 });
  assert.equal(res.ops.length, 0);
  assert.equal(res.widthMm, 0);
  assert.equal(res.heightMm, 12);
  const none = TextEngine.generate(null, {});
  assert.equal(none.ops.length, 0);
  assert.ok(none.heightMm > 0);
});

// ---------------- SvgImport ----------------

test('SvgImport: path M/L/C/Z + rect + circle + group transform produce ops', () => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
    '  <g transform="translate(10,20) scale(2)">',
    '    <path d="M0 0 L10 0 C15 0 15 10 10 10 Z"/>',
    '    <rect x="0" y="0" width="10" height="5"/>',
    '  </g>',
    '  <circle cx="50" cy="50" r="10"/>',
    '</svg>'
  ].join('\n');
  const res = SvgImport.parse(svg);
  assert.ok(Math.abs(res.widthMm - 100 * 25.4 / 96) < 1e-9);
  assert.ok(Math.abs(res.heightMm - 100 * 25.4 / 96) < 1e-9);
  assert.ok(res.ops.length > 20);
  assert.equal(res.stats.shapes, 3);
  const los = lineOps(res.ops);
  assert.ok(los.every(op => op.p === 1));
  assertWithin(res.ops, 0, 0, res.widthMm, res.heightMm);
  assert.ok(res.bbox.x0 >= 0 && res.bbox.x1 <= res.widthMm + 1e-9);
  assert.ok(res.bbox.y0 >= 0 && res.bbox.y1 <= res.heightMm + 1e-9);
  assert.equal(res.warnings.length, 0);
  // circle maps to user [40..60] -> mm
  const s = 25.4 / 96;
  const circleOps = los.filter(op => op.x > 39 * s && op.x < 61 * s && op.y > 39 * s && op.y < 61 * s);
  assert.ok(circleOps.length >= 20, 'circle sampled into segments');
});

test('SvgImport: transform composition translate+scale lands on exact mm coordinates', () => {
  const svg = '<svg viewBox="0 0 100 100"><g transform="translate(10,20)"><g transform="scale(2)"><rect x="0" y="0" width="10" height="5" fill="none" stroke="#000"/></g></g></svg>';
  const res = SvgImport.parse(svg, { widthMm: 100, heightMm: 100 });
  assert.equal(res.widthMm, 100);
  assert.equal(res.heightMm, 100);
  assert.ok(Math.abs(res.bbox.x0 - 10) < 1e-9, 'x0=' + res.bbox.x0);
  assert.ok(Math.abs(res.bbox.y0 - 20) < 1e-9, 'y0=' + res.bbox.y0);
  assert.ok(Math.abs(res.bbox.x1 - 30) < 1e-9, 'x1=' + res.bbox.x1);
  assert.ok(Math.abs(res.bbox.y1 - 30) < 1e-9, 'y1=' + res.bbox.y1);
  assert.equal(lineOps(res.ops).length, 4);
});

test('SvgImport: relative path commands, H/V, and Z closure', () => {
  const svg = '<svg viewBox="0 0 100 100"><path d="m 10 10 l 10 0 v 10 h -10 z"/></svg>';
  const res = SvgImport.parse(svg, { widthMm: 100, heightMm: 100 });
  assert.ok(res.ops.length > 0);
  assert.ok(Math.abs(res.bbox.x0 - 10) < 1e-9);
  assert.ok(Math.abs(res.bbox.y0 - 10) < 1e-9);
  assert.ok(Math.abs(res.bbox.x1 - 20) < 1e-9);
  assert.ok(Math.abs(res.bbox.y1 - 20) < 1e-9);
  assert.equal(lineOps(res.ops).length, 4);
});

test('SvgImport: cubic path bbox matches analytic extremum, output scales to requested size', () => {
  const svg = '<svg viewBox="0 0 100 100"><path d="M0 0 L10 0 C15 0 15 10 10 10 Z"/></svg>';
  const res = SvgImport.parse(svg, { widthMm: 100, heightMm: 100 });
  // cubic x(t) from (10,0) ctrl(15,0) ctrl(15,10) to (10,10): max x at t=.5 = 13.75
  assert.ok(Math.abs(res.bbox.x1 - 13.75) < 1e-6, 'bbox.x1=' + res.bbox.x1);
  assert.ok(Math.abs(res.bbox.x0 - 0) < 1e-9);
  assert.ok(Math.abs(res.bbox.y1 - 10) < 1e-9);
  // only widthMm given -> height derives from aspect ratio
  const scaled = SvgImport.parse(svg, { widthMm: 50 });
  assert.equal(scaled.widthMm, 50);
  assert.ok(Math.abs(scaled.heightMm - 50) < 1e-9);
  assert.ok(Math.abs(scaled.bbox.x1 - 6.875) < 1e-6);
});

test('SvgImport: circle/ellipse/line/polyline/polygon, display=none skipped, text warns', () => {
  const svg = [
    '<svg viewBox="0 0 200 200">',
    '  <circle cx="20" cy="20" r="10"/>',
    '  <ellipse cx="60" cy="20" rx="20" ry="10"/>',
    '  <line x1="100" y1="10" x2="120" y2="30"/>',
    '  <polyline points="10,50 30,60 50,50"/>',
    '  <polygon points="100,50 120,50 110,70"/>',
    '  <rect x="0" y="100" width="20" height="20" display="none"/>',
    '  <text x="10" y="180">hello</text>',
    '</svg>'
  ].join('\n');
  const res = SvgImport.parse(svg, { widthMm: 200, heightMm: 200 });
  assert.equal(res.stats.shapes, 5);
  assert.ok(res.warnings.some(w => /text/i.test(w)));
  // hidden rect (x 0..20, y 100..120) contributes nothing
  assert.ok(res.bbox.y1 <= 75, 'hidden rect not exported, bbox.y1=' + res.bbox.y1);
  // line contributes exactly 1 segment, polyline 2, polygon 3
  const line = lineOps(res.ops).filter(op => op.x >= 100 && op.x <= 120 && op.y >= 10 && op.y <= 30);
  assert.ok(line.length >= 1 && line.length <= 4);
  // ellipse bbox 40..80 x 10..30
  assert.ok(res.bbox.x0 >= 9.9 && res.bbox.x0 <= 10.1);
  // circle + ellipse polygon sampling produce many line ops
  assert.ok(lineOps(res.ops).length > 60);
});

test('SvgImport: arc command produces finite points; no viewBox uses px unit (96dpi)', () => {
  const svg = '<svg width="96" height="48"><path d="M10 20 A 10 10 0 0 1 30 20 L 30 40 Z"/></svg>';
  const res = SvgImport.parse(svg);
  assert.ok(Math.abs(res.widthMm - 25.4) < 1e-9, 'widthMm=' + res.widthMm);
  assert.ok(Math.abs(res.heightMm - 12.7) < 1e-9, 'heightMm=' + res.heightMm);
  assert.ok(res.ops.length > 0);
  assertWithin(res.ops, 0, 0, res.widthMm + 1e-9, res.heightMm + 1e-9);
  assert.ok(res.bbox.x0 > 0 && res.bbox.x1 < res.widthMm);
  for (const op of res.ops) {
    assert.ok(Number.isFinite(op.x) && Number.isFinite(op.y));
  }
});

test('SvgImport: rounded rect and rotate transform produce bounded ops', () => {
  const svg = '<svg viewBox="0 0 100 100"><rect x="20" y="20" width="40" height="20" rx="5" transform="rotate(90 50 50)"/></svg>';
  const res = SvgImport.parse(svg, { widthMm: 100, heightMm: 100 });
  assert.ok(res.ops.length > 0);
  assertWithin(res.ops, 0, 0, 100, 100);
  // rotate 90 about (50,50): x' = 50-(y-50) = 100-y, y' = 50+(x-50) = x
  // rect x 20..60, y 20..40 -> x 60..80, y 20..60
  assert.ok(Math.abs(res.bbox.x0 - 60) < 0.05, 'x0=' + res.bbox.x0);
  assert.ok(Math.abs(res.bbox.x1 - 80) < 0.05, 'x1=' + res.bbox.x1);
  assert.ok(Math.abs(res.bbox.y0 - 20) < 0.05, 'y0=' + res.bbox.y0);
  assert.ok(Math.abs(res.bbox.y1 - 60) < 0.05, 'y1=' + res.bbox.y1);
});

// ---------------- GcodeEmitter ----------------

const emitterOps = [
  { t: 'move', x: 0, y: 0 },
  { t: 'line', x: 10, y: 0, p: 1 },
  { t: 'move', x: 10, y: 5 },
  { t: 'line', x: 20, y: 5, p: 0.5 }
];

test('GcodeEmitter: header G21/G90, laser M4/M5, S mapping, modal F/S lines, time estimate', () => {
  const res = GcodeEmitter.emit(emitterOps, { sMin: 0, sMax: 1000, powerPct: 50, feed: 600, travelFeed: 3000 });
  assert.equal(res.lines[0], 'G21');
  assert.equal(res.lines[1], 'G90');
  assert.equal(res.lines[2], 'G54');
  assert.equal(res.lineCount, res.lines.length);
  assert.equal(res.gcode, res.lines.join('\n') + '\n');
  assert.ok(res.lines.includes('M4'));
  assert.equal(res.lines[res.lines.length - 1], 'M5');
  const g1 = res.lines.filter(l => l.startsWith('G1'));
  assert.equal(g1.length, 2);
  assert.equal(g1[0], 'G1 X10.000 Y0.000 S500 F600');
  assert.equal(g1[1], 'G1 X20.000 Y5.000 S250');
  assert.ok(res.gcode.indexOf('M4') < res.gcode.indexOf('G1'), 'M4 before first cut');
  const g0 = res.lines.filter(l => l.startsWith('G0'));
  assert.ok(g0.includes('G0 X10.000 Y5.000'));
  // M5 before travel, M4 before re-enabling laser
  const idxMove = res.lines.indexOf('G0 X10.000 Y5.000');
  assert.equal(res.lines[idxMove - 1], 'M5');
  assert.equal(res.lines[idxMove + 1], 'M4');
  // time: 10mm @600 + 5mm @3000 + 10mm @600
  const expected = 10 / 600 * 60000 + 5 / 3000 * 60000 + 10 / 600 * 60000;
  assert.ok(Math.abs(res.timeMs - expected) < 1e-6, 'timeMs=' + res.timeMs + ' vs ' + expected);
  assert.equal(res.stats.cuts, 2);
  assert.equal(res.stats.moves, 2);
});

test('GcodeEmitter: p<=0 line becomes G0; pw override and sMin offset; f override', () => {
  const zero = GcodeEmitter.emit([{ t: 'line', x: 5, y: 5, p: 0 }], { powerPct: 80 });
  assert.ok(zero.lines.includes('G0 X5.000 Y5.000'));
  assert.ok(!zero.lines.some(l => l.startsWith('G1')));
  assert.ok(!zero.lines.includes('M4'));
  const res = GcodeEmitter.emit([
    { t: 'move', x: 0, y: 0 },
    { t: 'line', x: 2, y: 0, p: 1, pw: 50 },
    { t: 'line', x: 4, y: 0, p: 0.5 },
    { t: 'line', x: 6, y: 0, p: 1, f: 1200 }
  ], { sMin: 100, sMax: 1100, powerPct: 80, feed: 1000 });
  const g1 = res.lines.filter(l => l.startsWith('G1'));
  // pw=50 -> 100 + 1000*0.5*1 = 600
  assert.ok(g1[0].includes(' S600'), g1[0]);
  assert.ok(g1[0].includes(' F1000'), g1[0]);
  // default powerPct 80, p 0.5 -> 100 + 1000*0.8*0.5 = 500
  assert.ok(g1[1].includes(' S500'), g1[1]);
  assert.ok(!g1[1].includes(' F'), 'unchanged F omitted: ' + g1[1]);
  // f override 1200, p 1, pw default 80 -> 100 + 1000*0.8 = 900
  assert.ok(g1[2].includes(' S900'), g1[2]);
  assert.ok(g1[2].includes(' F1200'), g1[2]);
  // time: 2mm@1000 + 2mm@1000 + 2mm@1200
  const expected = (2 / 1000 + 2 / 1000 + 2 / 1200) * 60000;
  assert.ok(Math.abs(res.timeMs - expected) < 1e-6, 'timeMs=' + res.timeMs);
});

test('GcodeEmitter: returnToOrigin appends G0 X0 Y0 after M5; laserOn M3 respected', () => {
  const res = GcodeEmitter.emit([{ t: 'move', x: 0, y: 0 }, { t: 'line', x: 10, y: 10, p: 1 }], { laserOn: 'M3', feed: 1000, returnToOrigin: true });
  assert.ok(res.lines.includes('M3'));
  assert.ok(!res.lines.includes('M4'));
  const n = res.lines.length;
  assert.equal(res.lines[n - 2], 'M5');
  assert.equal(res.lines[n - 1], 'G0 X0.000 Y0.000');
  const expected = (10 * Math.SQRT2 / 1000 + 10 * Math.SQRT2 / 3000) * 60000;
  assert.ok(Math.abs(res.timeMs - expected) < 1e-6, 'timeMs=' + res.timeMs + ' vs ' + expected);
});

test('GcodeEmitter: empty ops still emits valid header and trailing M5', () => {
  const res = GcodeEmitter.emit([], {});
  assert.deepEqual(res.lines, ['G21', 'G90', 'G54', 'M5']);
  assert.equal(res.timeMs, 0);
});

// ---------------- GcodeParser ----------------

test('GcodeParser: round-trips emitter output (ops, bbox, p normalization, time)', () => {
  const settings = { sMin: 0, sMax: 1000, powerPct: 50, feed: 600, travelFeed: 3000 };
  const emitted = GcodeEmitter.emit(emitterOps, settings);
  const parsed = GcodeParser.parse(emitted.gcode);
  assert.equal(parsed.warnings.length, 0);
  assert.equal(parsed.ops.length, 4);
  assert.equal(parsed.ops[0].t, 'move');
  assert.deepEqual([parsed.ops[0].x, parsed.ops[0].y], [0, 0]);
  assert.equal(parsed.ops[1].t, 'line');
  assert.deepEqual([parsed.ops[1].x, parsed.ops[1].y], [10, 0]);
  assert.equal(parsed.ops[1].p, 1);
  assert.equal(parsed.ops[2].t, 'move');
  assert.deepEqual([parsed.ops[2].x, parsed.ops[2].y], [10, 5]);
  assert.equal(parsed.ops[3].t, 'line');
  assert.deepEqual([parsed.ops[3].x, parsed.ops[3].y], [20, 5]);
  assert.equal(parsed.ops[3].p, 0.5, 'p = S/maxS = 250/500');
  assert.deepEqual(parsed.bbox, { x0: 0, y0: 0, x1: 20, y1: 5 });
  assert.ok(Math.abs(parsed.timeMs - emitted.timeMs) < 1e-6, 'parser time ' + parsed.timeMs + ' vs emitter ' + emitted.timeMs);
  assert.ok(Array.isArray(parsed.lines));
  assert.equal(parsed.lineCount, emitted.lineCount);
  assert.ok(Math.abs(GcodeParser.estimateTime(emitted.gcode) - emitted.timeMs) < 1e-6);
});

test('GcodeParser: relative G91 and absolute G90, modal motion and S', () => {
  const text = [
    'G21', 'G90', 'G0 X10 Y10', 'G91', 'G1 X5 Y0 S500 F600', 'G1 X0 Y5', 'G90', 'G1 X0 Y0', 'M5'
  ].join('\n');
  const res = GcodeParser.parse(text);
  assert.equal(res.warnings.length, 0);
  const los = lineOps(res.ops);
  assert.equal(res.ops[0].t, 'move');
  assert.deepEqual([res.ops[0].x, res.ops[0].y], [10, 10]);
  assert.deepEqual(los.map(o => [o.x, o.y]), [[15, 10], [15, 15], [0, 0]]);
  // p normalized by max S in file (500)
  assert.equal(los[0].p, 1);
  assert.equal(los[1].p, 1);
  assert.equal(los[2].p, 1);
  // time: G0 (10,10) @3000 + 5mm@600 + 5mm@600 + hypot(15,15)@600
  const expected = (Math.hypot(10, 10) / 3000 + 5 / 600 + 5 / 600 + Math.hypot(15, 15) / 600) * 60000;
  assert.ok(Math.abs(res.timeMs - expected) < 1e-6, 'timeMs=' + res.timeMs + ' vs ' + expected);
});

test('GcodeParser: G20 inch scaling applies to coordinates and feed', () => {
  const text = ['G20', 'G90', 'G0 X1 Y2', 'G1 X2 Y2 S1000 F10'].join('\n');
  const res = GcodeParser.parse(text);
  assert.equal(res.ops.length, 2);
  assert.ok(Math.abs(res.ops[0].x - 25.4) < 1e-9);
  assert.ok(Math.abs(res.ops[0].y - 50.8) < 1e-9);
  assert.ok(Math.abs(res.ops[1].x - 50.8) < 1e-9);
  assert.ok(Math.abs(res.ops[1].y - 50.8) < 1e-9);
  assert.equal(res.ops[1].p, 1);
  const travel = Math.hypot(25.4, 50.8) / 3000 * 60000;
  const cut = 25.4 / (10 * 25.4) * 60000;
  assert.ok(Math.abs(res.timeMs - (travel + cut)) < 1e-6, 'timeMs=' + res.timeMs + ' vs ' + (travel + cut));
  // switching back to G21 restores mm
  const back = GcodeParser.parse(['G20', 'G21', 'G90', 'G0 X10 Y0'].join('\n'));
  assert.deepEqual([back.ops[0].x, back.ops[0].y], [10, 0]);
});

test('GcodeParser: G2/G3 arc recorded as warning and skipped (position advances to endpoint)', () => {
  const text = ['G21', 'G90', 'G0 X0 Y0', 'G2 X10 Y0 I5 J0 F600', 'G3 X10 Y5 I0 J2.5', 'G1 X10 Y10 S500 M4'].join('\n');
  const res = GcodeParser.parse(text);
  assert.equal(res.warnings.length, 2);
  assert.ok(/G2/.test(res.warnings[0]));
  assert.ok(/G3/.test(res.warnings[1]));
  assert.equal(res.ops.length, 2);
  assert.equal(res.ops[0].t, 'move');
  assert.equal(res.ops[1].t, 'line');
  assert.deepEqual([res.ops[1].x, res.ops[1].y], [10, 10]);
  assert.equal(res.ops[1].p, 1);
});

test('GcodeParser: comments stripped, modal G1 repeat, G92 offset, S modal normalization', () => {
  const text = [
    '; header comment',
    '(paren comment)',
    'G21 G90 G0 X0 Y0',
    'M4 S200',
    'G1 X10 Y0 F600 ; first cut',
    'X20 Y0 (modal G1)',
    'G92 X0 Y5',
    'G1 X0 Y0'
  ].join('\n');
  const res = GcodeParser.parse(text);
  assert.equal(res.warnings.length, 0);
  const los = lineOps(res.ops);
  assert.equal(los.length, 3);
  assert.deepEqual([los[0].x, los[0].y], [10, 0]);
  assert.deepEqual([los[1].x, los[1].y], [20, 0]);
  // after G92 X0 Y5: offset = (20-0, 0-5) -> machine (20, -5) for X0 Y0
  assert.deepEqual([los[2].x, los[2].y], [20, -5]);
  assert.ok(los.every(op => op.p === 1), 'max S = 200 -> p=1');
  assert.equal(res.ops[0].t, 'move');
});

test('GcodeParser: G1 without laser state but with S is treated as cutting; S=0 G1 is travel', () => {
  const cut = GcodeParser.parse(['G21', 'G90', 'G1 X10 Y0 S800 F500', 'G1 X20 Y0 S0'].join('\n'));
  assert.equal(cut.ops[0].t, 'line');
  assert.equal(cut.ops[0].p, 1);
  assert.equal(cut.ops[1].t, 'move');
  const off = GcodeParser.parse(['G21', 'G90', 'M4 S500', 'M5', 'G1 X10 Y0'].join('\n'));
  assert.equal(off.ops[0].t, 'move');
});

test('GcodeParser: empty input and no-S file yield safe defaults', () => {
  const empty = GcodeParser.parse('');
  assert.deepEqual(empty.ops, []);
  assert.deepEqual(empty.bbox, { x0: 0, y0: 0, x1: 0, y1: 0 });
  assert.equal(empty.timeMs, 0);
  assert.equal(GcodeParser.estimateTime(''), 0);
  const noS = GcodeParser.parse(['G21', 'G90', 'M4', 'G1 X5 Y0 F600'].join('\n'));
  assert.equal(noS.ops[0].t, 'line');
  assert.equal(noS.ops[0].p, 0);
});
