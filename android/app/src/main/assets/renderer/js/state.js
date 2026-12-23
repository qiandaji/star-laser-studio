(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const listeners = new Map();
  let doc = null;
  let selection = [];
  let projectId = null;
  let dirty = false;
  let history = [];
  let future = [];

  function defaultSettings() {
    return {
      powerPct: 80, sMin: 0, sMax: 1000, feed: 1000, travelFeed: 3000,
      laserOn: 'M4', laserOff: 'M5', origin: 'bottom-left', returnToOrigin: false,
      workArea: { w: 200, h: 200 },
      framePowerPct: 1, frameFeed: 3000,
      focusPowerPct: 1, focusTimeSec: 30
    };
  }

  function defaultImageParams() {
    return { mode: 'line', direction: 'horizontal', linesPerMm: 10, dither: 'floyd-steinberg', threshold: 128, invert: false, brightness: 0, contrast: 0, gamma: 1, bidirectional: true, simplifyMm: 0.2 };
  }

  function newDoc(name) {
    return { name: name || '未命名项目', version: 1, elements: [], settings: defaultSettings() };
  }

  function uid(prefix) {
    return (prefix || 'el') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function clean(el) {
    return el && typeof el === 'object' ? JSON.parse(JSON.stringify(el)) : el;
  }

  function on(evt, cb) {
    if (!listeners.has(evt)) listeners.set(evt, new Set());
    listeners.get(evt).add(cb);
    return () => listeners.get(evt).delete(cb);
  }

  function emit(evt, payload) {
    const set = listeners.get(evt);
    if (set) for (const cb of [...set]) { try { cb(payload); } catch (e) { console.error('listener error', e); } }
  }

  function snapshot() {
    history.push(JSON.stringify(doc));
    if (history.length > 30) history.shift();
    future = [];
  }

  function getDoc() { return doc; }

  function init() { doc = newDoc(); selection = []; history = []; future = []; projectId = null; dirty = false; }
  init();

  function touch(layoutChange) {
    dirty = true;
    emit('change', { doc, selection, layout: !!layoutChange });
  }

  function replaceDoc(next, opts) {
    doc = next;
    doc.settings = Object.assign(defaultSettings(), doc.settings || {});
    doc.elements = Array.isArray(doc.elements) ? doc.elements : [];
    selection = [];
    history = []; future = [];
    projectId = (opts && opts.id) || next.id || null;
    dirty = false;
    emit('load', { doc });
    emit('change', { doc, selection, layout: true });
  }

  function setDocName(name) { doc.name = String(name || '未命名项目'); touch(false); }

  function addElement(el, opts) {
    snapshot();
    el.id = el.id || uid(el.type || 'el');
    doc.elements.push(el);
    selection = [el.id];
    touch(true);
    emit('selection', selection);
    return el;
  }

  function removeElement(id) {
    const i = doc.elements.findIndex(e => e.id === id);
    if (i < 0) return;
    snapshot();
    doc.elements.splice(i, 1);
    selection = selection.filter(s => s !== id);
    touch(true);
    emit('selection', selection);
  }

  function duplicateElement(id) {
    const el = doc.elements.find(e => e.id === id);
    if (!el) return null;
    const copy = clean(el);
    copy.id = uid(el.type || 'el');
    copy.name = (el.name || '元素') + ' 副本';
    copy.x = (copy.x || 0) + 5; copy.y = (copy.y || 0) - 5;
    return addElement(copy);
  }

  function updateElement(id, patch, opts) {
    const el = doc.elements.find(e => e.id === id);
    if (!el) return;
    if (!(opts && opts.noHistory)) snapshot();
    for (const k of Object.keys(patch || {})) {
      if (k === 'params' && el.type === 'image') el.params = Object.assign({}, el.params, patch.params);
      else el[k] = patch[k];
    }
    touch(!(opts && opts.noLayout));
  }

  function getElement(id) { return doc.elements.find(e => e.id === id) || null; }
  function getSelection() { return selection.slice(); }
  function selectedElement() { return selection.length ? getElement(selection[0]) : null; }
  function select(ids) {
    const list = Array.isArray(ids) ? ids.filter(id => doc.elements.some(e => e.id === id)) : (ids ? [ids] : []);
    if (list.length === selection.length && list.every((v, i) => v === selection[i])) return;
    selection = list;
    emit('selection', selection);
  }

  function updateSettings(patch) {
    snapshot();
    doc.settings = Object.assign({}, doc.settings, patch);
    touch(false);
  }

  function undo() {
    if (!history.length) return false;
    future.push(JSON.stringify(doc));
    doc = JSON.parse(history.pop());
    if (!doc.elements.some(e => selection.includes(e.id))) selection = [];
    touch(true); emit('selection', selection);
    return true;
  }

  function redo() {
    if (!future.length) return false;
    history.push(JSON.stringify(doc));
    doc = JSON.parse(future.pop());
    touch(true); emit('selection', selection);
    return true;
  }

  function toProject(thumbnail) {
    const project = { id: projectId || undefined, name: doc.name, version: 1, elements: clean(doc.elements), settings: clean(doc.settings) };
    if (thumbnail) project.thumbnail = thumbnail;
    return project;
  }

  function loadProject(project) {
    const copy = clean(project || {});
    copy.name = copy.name || '未命名项目';
    const next = { name: copy.name, version: 1, elements: copy.elements || [], settings: copy.settings || {} };
    replaceDoc(next, { id: copy.id });
  }

  function setProjectId(id) { projectId = id || null; }
  function getProjectId() { return projectId; }
  function markSaved() { dirty = false; emit('saved'); }
  function isDirty() { return dirty; }

  function createTextElement(overrides) {
    const el = Object.assign({
      id: ud('txt'), type: 'text', name: '文字', text: '星光雕刻', fontFamily: '', fontPath: '',
      sizeMm: 12, x: 20, y: 60, widthMm: 50, heightMm: 14, rotation: 0,
      letterSpacingMm: 0, lineHeight: 1.2, align: 'left', mode: 'fill', fillSpacingMm: 0.1,
      power: null, feed: null, visible: true
    }, overrides || {});
    return el;
  }

  function createGcodeElement(name, text, overrides) {
    return Object.assign({ id: ud('gc'), type: 'gcode', name: name || 'G-code', gcode: text || '', x: 0, y: 0, widthMm: 0, heightMm: 0, rotation: 0, power: null, feed: null, visible: true }, overrides || {});
  }

  function createImageElement(name, dataUrl, widthPx, heightPx, overrides) {
    const widthMm = overrides && overrides.widthMm ? overrides.widthMm : 50;
    const ratio = heightPx / Math.max(1, widthPx);
    const el = Object.assign({
      id: ud('img'), type: 'image', name: name || '图片', dataUrl, widthPx, heightPx,
      x: 10, y: 80, widthMm, heightMm: Math.round(widthMm * ratio * 100) / 100, rotation: 0,
      flipH: false, flipV: false, visible: true, params: defaultImageParams(), power: null, feed: null
    }, overrides || {});
    return el;
  }

  function ud(prefix) { return uid(prefix); }

  const Transform = {
    toWorldPoint(el, lx, ly) {
      const w = Number(el.widthMm) || 0, h = Number(el.heightMm) || 0;
      const sx = el.flipH ? w - lx : lx;
      const sy = el.flipV ? h - ly : ly;
      const ux = (Number(el.x) || 0) + sx;
      const uy = (Number(el.y) || 0) - sy;
      const rot = Number(el.rotation) || 0;
      if (!rot) return [ux, uy];
      const cx = (Number(el.x) || 0) + w / 2, cy = (Number(el.y) || 0) - h / 2;
      const a = rot * Math.PI / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      const vx = ux - cx, vy = uy - cy;
      return [cx + vx * cos + vy * sin, cy - vx * sin + vy * cos];
    },
    applyOps(el, ops) {
      const out = [];
      for (const op of ops || []) {
        const [x, y] = Transform.toWorldPoint(el, op.x, op.y);
        const o = Object.assign({}, op, { x, y });
        out.push(o);
      }
      return out;
    },
    corners(el) {
      const w = Number(el.widthMm) || 0, h = Number(el.heightMm) || 0;
      return [Transform.toWorldPoint(el, 0, 0), Transform.toWorldPoint(el, w, 0), Transform.toWorldPoint(el, w, h), Transform.toWorldPoint(el, 0, h)];
    },
    bbox(el) {
      const pts = Transform.corners(el);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    }
  };

  return {
    State: {
      on, emit, init, getDoc, replaceDoc, setDocName, addElement, removeElement, duplicateElement,
      updateElement, getElement, getSelection, selectedElement, select, updateSettings,
      snapshot, undo, redo, toProject, loadProject, setProjectId, getProjectId, markSaved, isDirty,
      createTextElement, createGcodeElement, createImageElement, defaultSettings, defaultImageParams, uid,
      newDoc
    },
    Transform
  };
});
