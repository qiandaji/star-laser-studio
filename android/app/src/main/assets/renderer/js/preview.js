(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';
  const { el, toast, formatDuration } = root.SL.UIKit;
  const BURN_ON_DARK = [255, 170, 70];
  const BURN_ON_LIGHT = [44, 26, 12];

  function canvasLuminance() {
    const styles = getComputedStyle(document.body);
    const hex = (styles.getPropertyValue('--canvas-work').trim() || '#22262b');
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
    if (!m) return 0;
    let h = m[1];
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const r = parseInt(h.slice(0, 2), 16) / 255, g = parseInt(h.slice(2, 4), 16) / 255, b = parseInt(h.slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function fnv1aBytes(bytes) {
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16);
  }

  const preview = {
    canvas: null, ctx: null, wrap: null,
    dpr: 1, cssW: 800, cssH: 600,
    zoom: 1, scale: 1, ox: 0, oy: 0, workW: 200, workH: 200,
    showToolpath: false, overlayOps: null,
    shapedCache: new Map(), imageCache: new Map(), gcodeCache: new Map(),
    imageDataCache: new Map(), simCache: new Map(), simLast: new Map(), urlHash: new Map(), simMax: 24,
    drag: null, hoverHandle: null, lastClick: 0,
    panX: 0, panY: 0,
    pointers: new Map(), pinch: null,
    lastTapTime: 0, lastTapPos: null, tapBlocked: false,
    _lastPointerType: 'mouse',
    head: null,
    callbacks: {},

    init(canvas, callbacks) {
      this.canvas = canvas; this.ctx = canvas.getContext('2d');
      this.wrap = canvas.parentElement;
      this.callbacks = callbacks || {};
      this._bind();
      this._ro = new ResizeObserver(() => { this.resize(); });
      this._ro.observe(this.wrap);
      this.resize();
    },

    resize() {
      const r = this.wrap.getBoundingClientRect();
      this.dpr = window.devicePixelRatio || 1;
      this.cssW = Math.max(50, r.width); this.cssH = Math.max(50, r.height);
      this.canvas.width = Math.round(this.cssW * this.dpr);
      this.canvas.height = Math.round(this.cssH * this.dpr);
      this.render();
    },

    setHeadPos(x, y, focusOn) {
      const nx = (x == null || !isFinite(x)) ? null : Math.round(x * 1000) / 1000;
      const ny = (y == null || !isFinite(y)) ? null : Math.round(y * 1000) / 1000;
      const prev = this.head;
      if (prev && prev.x === nx && prev.y === ny && prev.focus === !!focusOn) return;
      if (!prev && nx == null && ny == null) return;
      this.head = (nx == null || ny == null) ? null : { x: nx, y: ny, focus: !!focusOn };
      this.render();
    },
    setZoom(z) { this.zoom = Math.min(40, Math.max(0.2, z)); this.render(); if (this.callbacks.onZoom) this.callbacks.onZoom(this.zoom); },
    zoomBy(f) { this.setZoom(this.zoom * f); },
    fit() { this.panX = 0; this.panY = 0; this.setZoom(1); },

    _computeView() {
      const st = root.SL.State.getDoc().settings || {};
      const wa = st.workArea || { w: 200, h: 200 };
      this.workW = wa.w || 200; this.workH = wa.h || 200;
      const pad = 36;
      const availW = Math.max(10, this.cssW - pad * 2), availH = Math.max(10, this.cssH - pad * 2 - 16);
      this.scale = Math.min(availW / this.workW, availH / this.workH) * this.zoom;
      this.ox = (this.cssW - this.workW * this.scale) / 2 + this.panX;
      this.oy = (this.cssH - 16 - this.workH * this.scale) / 2 + this.panY;
    },

    worldToScreen(x, y) { return [this.ox + x * this.scale, this.oy + (this.workH - y) * this.scale]; },
    screenToWorld(sx, sy) { return [(sx - this.ox) / this.scale, this.workH - (sy - this.oy) / this.scale]; },
    localFromWorld(e, wx, wy) {
      const w = Number(e.widthMm) || 0, h = Number(e.heightMm) || 0;
      let vx = wx - (e.x + w / 2), vy = wy - (e.y - h / 2);
      const rot = Number(e.rotation) || 0;
      if (rot) {
        const a = -rot * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
        const rx = vx * cos - vy * sin, ry = vx * sin + vy * cos; vx = rx; vy = ry;
      }
      const ux = e.x + w / 2 + vx, uy = e.y - h / 2 + vy;
      let lx = ux - e.x, ly = e.y - uy;
      if (e.flipH) lx = w - lx;
      if (e.flipV) ly = h - ly;
      return [lx, ly];
    },
    hitTest(wx, wy, pointerType) {
      const doc = root.SL.State.getDoc();
      const tol = ((pointerType === 'touch' || pointerType === 'pen') ? 8 : 3) / this.scale;
      for (let i = doc.elements.length - 1; i >= 0; i--) {
        const e = doc.elements[i];
        if (e.visible === false) continue;
        const [lx, ly] = this.localFromWorld(e, wx, wy);
        if (lx >= -tol && ly >= -tol && lx <= (e.widthMm || 0) + tol && ly <= (e.heightMm || 0) + tol) return e;
      }
      return null;
    },

    handlePoints(e) {
      const w = e.widthMm || 0, h = e.heightMm || 0;
      const T = root.SL.Transform;
      return [
        { id: 'nw', x: 0, y: 0 }, { id: 'ne', x: w, y: 0 },
        { id: 'se', x: w, y: h }, { id: 'sw', x: 0, y: h }
      ].map(pt => { const [wx, wy] = T.toWorldPoint(e, pt.x, pt.y); const [sx, sy] = this.worldToScreen(wx, wy); return { id: pt.id, sx, sy }; });
    },
    handleAt(sx, sy, pointerType) {
      const e = root.SL.State.selectedElement();
      if (!e) return null;
      const r = (pointerType === 'touch' || pointerType === 'pen') ? 16 : 7;
      for (const h of this.handlePoints(e)) { if (Math.hypot(h.sx - sx, h.sy - sy) <= r) return h; }
      return null;
    },

    _bind() {
      const c = this.canvas;
      c.addEventListener('pointerdown', (ev) => this._onPointerDown(ev));
      window.addEventListener('pointermove', (ev) => this._onPointerMove(ev));
      window.addEventListener('pointerup', (ev) => this._onPointerUp(ev, false));
      window.addEventListener('pointercancel', (ev) => this._onPointerUp(ev, true));
      c.addEventListener('dblclick', (ev) => this._onDblClick(ev));
      c.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        this.setZoom(this.zoom * (ev.deltaY < 0 ? 1.1 : 1 / 1.1));
      }, { passive: false });
      c.addEventListener('contextmenu', (ev) => ev.preventDefault());
    },
    _pos(ev) { const r = this.canvas.getBoundingClientRect(); return [ev.clientX - r.left, ev.clientY - r.top]; },
    _isTouchType(t) { return t === 'touch' || t === 'pen'; },
    _onPointerDown(ev) {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      this._lastPointerType = ev.pointerType || 'mouse';
      const [sx, sy] = this._pos(ev);
      this.pointers.set(ev.pointerId, { x: sx, y: sy, startX: sx, startY: sy, type: ev.pointerType || 'mouse' });
      try { this.canvas.setPointerCapture(ev.pointerId); } catch (e) {}
      if (this.pinch) return;
      if (this.pointers.size >= 2) {
        const pair = [];
        for (const [id, p] of this.pointers) { pair.push({ id, p }); if (pair.length === 2) break; }
        if (pair.length === 2 && this._isTouchType(pair[0].p.type) && this._isTouchType(pair[1].p.type)) {
          this._cancelDragForPinch();
          this._beginPinch(pair);
        }
        return;
      }
      const h = this.handleAt(sx, sy, ev.pointerType);
      if (h) {
        const e = root.SL.State.selectedElement();
        root.SL.State.snapshot();
        this.drag = { mode: 'resize', handle: h.id, pointerId: ev.pointerId, start: this.screenToWorld(sx, sy), el0: JSON.parse(JSON.stringify(e)), elId: e.id };
        return;
      }
      const [wx, wy] = this.screenToWorld(sx, sy);
      const hit = this.hitTest(wx, wy, ev.pointerType);
      if (hit) {
        root.SL.State.select(hit.id);
        this.drag = { mode: 'move', pointerId: ev.pointerId, start: [wx, wy], el0: { x: hit.x, y: hit.y }, elId: hit.id, pushed: false };
      } else {
        root.SL.State.select([]);
      }
    },
    _cancelDragForPinch() {
      if (!this.drag) return;
      const d = this.drag; this.drag = null;
      try {
        if (d.mode === 'move') root.SL.State.updateElement(d.elId, { x: d.el0.x, y: d.el0.y }, { noHistory: true });
        else if (d.mode === 'resize' && d.el0) {
          const patch = { widthMm: d.el0.widthMm, heightMm: d.el0.heightMm };
          if (d.el0.type === 'text') patch.sizeMm = d.el0.sizeMm;
          if (!d.el0.rotation) { patch.x = d.el0.x; patch.y = d.el0.y; }
          root.SL.State.updateElement(d.elId, patch, { noHistory: true });
        }
      } catch (e) {}
      if (this.callbacks.onDragEnd) this.callbacks.onDragEnd(d.elId);
    },
    _beginPinch(pair) {
      if (!pair) {
        pair = [];
        for (const [id, p] of this.pointers) { pair.push({ id, p }); if (pair.length === 2) break; }
      }
      if (pair.length < 2) return;
      const a = pair[0].p, b = pair[1].p;
      const dist0 = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      this._computeView();
      this.pinch = { ids: [pair[0].id, pair[1].id], dist0, zoom0: this.zoom, world: this.screenToWorld(mid[0], mid[1]) };
    },
    _updatePinch() {
      const pn = this.pinch;
      if (!pn) return;
      const a = this.pointers.get(pn.ids[0]), b = this.pointers.get(pn.ids[1]);
      if (!a || !b) return;
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      this.zoom = Math.min(40, Math.max(0.2, pn.zoom0 * (dist / pn.dist0)));
      this._computeView();
      const wp = this.worldToScreen(pn.world[0], pn.world[1]);
      this.panX += mid[0] - wp[0]; this.panY += mid[1] - wp[1];
      this._computeView();
      this.render();
      if (this.callbacks.onZoom) this.callbacks.onZoom(this.zoom);
    },
    _onHover(ev) {
      const [sx, sy] = this._pos(ev);
      const h = this.handleAt(sx, sy, 'mouse');
      if (h !== this.hoverHandle) { this.hoverHandle = h; this.canvas.style.cursor = h ? (h.id === 'nw' || h.id === 'se' ? 'nwse-resize' : 'nesw-resize') : 'default'; }
      if (!h) {
        const [wx, wy] = this.screenToWorld(sx, sy);
        this.canvas.style.cursor = this.hitTest(wx, wy, 'mouse') ? 'move' : 'default';
      }
    },
    _onPointerMove(ev) {
      const p = this.pointers.get(ev.pointerId);
      const [sx, sy] = this._pos(ev);
      if (!p) { if (ev.pointerType === 'mouse') this._onHover(ev); return; }
      p.x = sx; p.y = sy;
      if (this.pinch) { this._updatePinch(); return; }
      if (!this.drag || this.drag.pointerId !== ev.pointerId) { return; }
      const el = root.SL.State.getElement(this.drag.elId);
      if (!el) return;
      const [wx, wy] = this.screenToWorld(sx, sy);
      if (this.drag.mode === 'move') {
        const dx = wx - this.drag.start[0], dy = wy - this.drag.start[1];
        root.SL.State.updateElement(el.id, { x: round1(this.drag.el0.x + dx), y: round1(this.drag.el0.y + dy) }, { noHistory: true });
      } else if (this.drag.mode === 'resize') {
        const e0 = this.drag.el0;
        const h0 = this.handlePoints(e0).find(p => p.id === this.drag.handle);
        const opp = this.handlePoints(e0).find(p => p.id === ({ nw: 'se', ne: 'sw', se: 'nw', sw: 'ne' })[this.drag.handle]);
        if (!h0 || !opp) return;
        const [o0x, o0y] = this.screenToWorld(opp.sx, opp.sy);
        const dist0 = Math.hypot(this.drag.start[0] - o0x, this.drag.start[1] - o0y);
        const dist1 = Math.hypot(wx - o0x, wy - o0y);
        if (dist0 < 1e-6) return;
        const f = Math.max(0.05, dist1 / dist0);
        const patch = { widthMm: round2(e0.widthMm * f), heightMm: round2(e0.heightMm * f) };
        if (el.type === 'text') patch.sizeMm = round2(e0.sizeMm * f);
        // keep opposite corner fixed (only for unrotated elements)
        if (!e0.rotation) {
          const w = e0.widthMm * f, h = e0.heightMm * f;
          patch.x = round2(opp.id === 'nw' || opp.id === 'sw' ? o0x : o0x - w);
          patch.y = round2(opp.id === 'nw' || opp.id === 'ne' ? o0y : o0y + h);
        }
        root.SL.State.updateElement(el.id, patch, { noHistory: true });
      }
    },
    _onPointerUp(ev, cancelled) {
      const p = this.pointers.get(ev.pointerId);
      if (!p) return;
      const [sx, sy] = this._pos(ev);
      p.x = sx; p.y = sy;
      this.pointers.delete(ev.pointerId);
      try { this.canvas.releasePointerCapture(ev.pointerId); } catch (e) {}
      if (this.pinch) {
        if (this.pointers.size < 2) { this.pinch = null; this.tapBlocked = true; }
        return;
      }
      if (this.drag && this.drag.pointerId === ev.pointerId) {
        const d = this.drag; this.drag = null;
        if (this.callbacks.onDragEnd) this.callbacks.onDragEnd(d.elId);
      }
      if (this.pointers.size === 0) {
        const moved = Math.hypot(sx - p.startX, sy - p.startY);
        if (!cancelled && this._isTouchType(p.type) && !this.tapBlocked && moved < 10) {
          const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          if (this.lastTapPos && now - this.lastTapTime < 350 && Math.hypot(sx - this.lastTapPos[0], sy - this.lastTapPos[1]) < 30) {
            this.lastTapTime = 0; this.lastTapPos = null;
            this._editTextAt(sx, sy, p.type);
          } else {
            this.lastTapTime = now; this.lastTapPos = [sx, sy];
          }
        }
        if (this.tapBlocked) this.tapBlocked = false;
      }
    },
    _editTextAt(sx, sy, pointerType) {
      const [wx, wy] = this.screenToWorld(sx, sy);
      const hit = this.hitTest(wx, wy, pointerType);
      if (hit && hit.type === 'text' && this.callbacks.onEditText) this.callbacks.onEditText(hit);
    },
    _onDblClick(ev) {
      if (this._isTouchType(this._lastPointerType)) return;
      const [sx, sy] = this._pos(ev);
      this._editTextAt(sx, sy, 'mouse');
    },

    getImage(dataUrl, onload) {
      let entry = this.imageCache.get(dataUrl);
      if (!entry) {
        const img = new Image();
        entry = { img, loaded: false };
        entry.promise = new Promise((resolve) => {
          img.onload = () => { entry.loaded = true; resolve(img); if (onload) onload(); };
          img.onerror = () => resolve(null);
        });
        img.src = dataUrl;
        this.imageCache.set(dataUrl, entry);
      }
      return entry;
    },

    /* ---- image simulation: what the laser will actually burn ---- */
    _hashUrl(url) {
      if (this.urlHash.has(url)) return this.urlHash.get(url);
      let h = 0x811c9dc5;
      for (let i = 0; i < url.length; i++) { h ^= url.charCodeAt(i); h = Math.imul(h, 0x01000193); }
      const out = (h >>> 0).toString(16);
      if (this.urlHash.size > 64) this.urlHash.clear();
      this.urlHash.set(url, out);
      return out;
    },
    loadImageData(dataUrl) {
      if (this.imageDataCache.has(dataUrl)) return this.imageDataCache.get(dataUrl);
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
      this.imageDataCache.set(dataUrl, p);
      return p;
    },
    _imagePower(e) {
      const doc = root.SL.State.getDoc();
      const pct = e.power != null ? e.power : (doc.settings && doc.settings.powerPct);
      return Math.max(0, Math.min(100, pct == null ? 100 : Number(pct) || 0));
    },
    _simKey(e, powerPct) {
      const p = e.params || {};
      return [this._hashUrl(e.dataUrl), e.widthMm, e.heightMm, p.mode, p.direction, p.linesPerMm, p.dither,
        p.threshold, p.invert ? 1 : 0, p.brightness, p.contrast, p.gamma, p.simplifyMm, powerPct].join('|');
    },
    simState(elId) {
      const e = root.SL.State.getElement(elId);
      if (!e || e.type !== 'image') return null;
      const powerPct = this._imagePower(e);
      const key = this._simKey(e, powerPct);
      const entry = this.simCache.get(key);
      return { state: entry ? entry.state : 'missing', key, width: entry && entry.width, height: entry && entry.height, mode: entry && entry.mode, hash: entry && entry.hash, error: entry && entry.error };
    },
    _trimSimCache() {
      if (this.simCache.size <= this.simMax) return;
      for (const [k, v] of this.simCache) {
        if (this.simCache.size <= this.simMax) break;
        if (v.state !== 'pending') this.simCache.delete(k);
      }
    },
    ensureSim(e) {
      const R = root.SL.Raster;
      if (!R || typeof R.simulate !== 'function') return null;
      const powerPct = this._imagePower(e);
      const key = this._simKey(e, powerPct);
      let entry = this.simCache.get(key);
      if (entry) return entry;
      entry = { key, state: 'pending', canvas: null, width: 0, height: 0, hash: '', mode: '' };
      this.simCache.set(key, entry);
      this._trimSimCache();
      const params = Object.assign({}, e.params, { widthMm: e.widthMm, heightMm: e.heightMm });
      const elId = e.id, dataUrl = e.dataUrl;
      entry.promise = new Promise((resolve) => setTimeout(resolve, 0))
        .then(async () => {
          const info = await this.loadImageData(dataUrl);
          if (!info || !info.imageData) throw new Error('图片数据不可用');
          const res = R.simulate(info.imageData, params, { powerPct });
          if (!(res.width > 0)) throw new Error('模拟结果为空');
          const c = document.createElement('canvas'); c.width = res.width; c.height = res.height;
          const cctx = c.getContext('2d');
          // No material backdrop: keep only the burn alpha, tinted to stay visible on the canvas background.
          const dark = canvasLuminance() < 0.5;
          const tint = dark ? BURN_ON_DARK : BURN_ON_LIGHT;
          const px = new Uint8ClampedArray(res.data);
          if (dark) { for (let i = 3; i < px.length; i += 4) { const a = px[i]; if (a) px[i] = Math.min(255, Math.round(a * 1.8)); } }
          cctx.putImageData(new ImageData(px, res.width, res.height), 0, 0);
          cctx.globalCompositeOperation = 'source-in';
          cctx.fillStyle = 'rgb(' + tint[0] + ',' + tint[1] + ',' + tint[2] + ')';
          cctx.fillRect(0, 0, c.width, c.height);
          cctx.globalCompositeOperation = 'source-over';
          entry.canvas = c; entry.width = res.width; entry.height = res.height; entry.mode = res.mode;
          entry.hash = fnv1aBytes(res.data);
          entry.state = 'ready';
          this.simLast.set(elId, { canvas: c, width: res.width, height: res.height });
          this.render();
        })
        .catch((err) => { entry.state = 'error'; entry.error = String((err && err.message) || err); this.render(); });
      return entry;
    },
    clearSimCache() { this.simCache.clear(); this.simLast.clear(); },

    async ensureShaped(el) {
      const key = el.fontPath + '|' + el.text;
      if (this.shapedCache.has(key)) return this.shapedCache.get(key);
      if (!el.fontPath) return null;
      const p = root.laserAPI.fonts.shape({ text: el.text, fontPath: el.fontPath }).then((res) => {
        if (!res || !res.ok) { this.shapedCache.set(key, null); return null; }
        this.shapedCache.set(key, res);
        if (this.callbacks.onTextShaped) this.callbacks.onTextShaped(el, res);
        return res;
      }).catch(() => { this.shapedCache.set(key, null); return null; });
      this.shapedCache.set(key, p);
      return p;
    },
    clearShapedCache(fontPath) {
      if (!fontPath) { this.shapedCache.clear(); return; }
      const prefix = fontPath + '|';
      for (const k of Array.from(this.shapedCache.keys())) { if (k.indexOf(prefix) === 0) this.shapedCache.delete(k); }
    },

    parsedGcode(el) {
      if (this.gcodeCache.has(el.id)) return this.gcodeCache.get(el.id);
      if (!root.SL.GcodeParser) return null;
      let parsed;
      try { parsed = root.SL.GcodeParser.parse(el.gcode || ''); } catch (e) { parsed = null; }
      this.gcodeCache.set(el.id, parsed);
      return parsed;
    },
    invalidateGcode(elId) { this.gcodeCache.delete(elId); },

    render() {
      const ctx = this.ctx;
      if (!ctx) return;
      this._computeView();
      const W = this.cssW, H = this.cssH;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      const styles = getComputedStyle(document.body);
      const bg = styles.getPropertyValue('--canvas-bg').trim() || '#1a1c1f';
      const grid = styles.getPropertyValue('--canvas-grid').trim() || '#2b2f35';
      const gridStrong = styles.getPropertyValue('--canvas-grid-strong').trim() || '#3a4048';
      const workBg = styles.getPropertyValue('--canvas-work').trim() || '#22262b';
      const pathColor = styles.getPropertyValue('--path-color').trim() || '#ffb347';
      const accent = styles.getPropertyValue('--accent').trim() || '#2a8bf2';

      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

      // work area
      const [x0, y0] = this.worldToScreen(0, this.workH);
      const wpx = this.workW * this.scale, hpx = this.workH * this.scale;
      ctx.fillStyle = workBg; ctx.fillRect(x0, y0, wpx, hpx);

      // grid
      const gridStep = this.scale * 10 >= 8 ? 10 : 50;
      const gridStep2 = gridStep === 10 ? 50 : 100;
      ctx.lineWidth = 1;
      for (let gx = 0; gx <= this.workW + 1e-6; gx += gridStep) {
        const sx = Math.round(x0 + gx * this.scale) + 0.5;
        ctx.strokeStyle = (Math.round(gx / gridStep2) * gridStep2 === gx % gridStep2 ? gridStrong : grid);
        ctx.beginPath(); ctx.moveTo(sx, y0); ctx.lineTo(sx, y0 + hpx); ctx.stroke();
      }
      for (let gy = 0; gy <= this.workH + 1e-6; gy += gridStep) {
        const sy = Math.round(y0 + (this.workH - gy) * this.scale) + 0.5;
        ctx.strokeStyle = (Math.round(gy / gridStep2) * gridStep2 === gy % gridStep2 ? gridStrong : grid);
        ctx.beginPath(); ctx.moveTo(x0, sy); ctx.lineTo(x0 + wpx, sy); ctx.stroke();
      }
      ctx.strokeStyle = gridStrong; ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, Math.round(wpx), Math.round(hpx));

      // rulers / labels
      ctx.fillStyle = '#8792a0'; ctx.font = '10px -apple-system, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      for (let gx = 0; gx <= this.workW + 1e-6; gx += gridStep2) {
        ctx.fillText(String(gx), x0 + gx * this.scale, y0 + hpx + 4);
      }
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (let gy = 0; gy <= this.workH + 1e-6; gy += gridStep2) {
        ctx.fillText(String(gy), x0 - 4, y0 + (this.workH - gy) * this.scale);
      }
      ctx.fillStyle = '#8792a0'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText('X →', x0, y0 - 4); ctx.save(); ctx.translate(x0 - 8, y0 + hpx); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'left'; ctx.fillText('Y ↑', 0, 0); ctx.restore();

      // elements
      const doc = root.SL.State.getDoc();
      for (const e of doc.elements) {
        if (e.visible === false) continue;
        if (e.type === 'image') this._drawImageEl(ctx, e);
        else if (e.type === 'text') this._drawTextEl(ctx, e, pathColor);
        else if (e.type === 'gcode') this._drawGcodeEl(ctx, e, pathColor, accent);
      }

      // toolpath overlay
      if (this.showToolpath && this.overlayOps && this.overlayOps.length) {
        ctx.save();
        ctx.strokeStyle = pathColor; ctx.globalAlpha = 0.75; ctx.lineWidth = 0.8;
        ctx.beginPath();
        for (const op of this.overlayOps) {
          if (op.t !== 'line') continue;
          const [sx, sy] = this.worldToScreen(op.x, op.y);
          ctx.lineTo(sx, sy);
        }
        ctx.stroke(); ctx.restore();
      }

      // selection
      const sel = root.SL.State.selectedElement();
      if (sel && sel.visible !== false) {
        const pts = root.SL.Transform.corners(sel).map(([wx, wy]) => this.worldToScreen(wx, wy));
        ctx.save();
        ctx.strokeStyle = accent; ctx.lineWidth = 1.5; ctx.setLineDash([5, 3]);
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < 4; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
        for (const h of this.handlePoints(sel)) {
          ctx.fillStyle = '#ffffff'; ctx.strokeStyle = accent; ctx.lineWidth = 1.5;
          ctx.fillRect(h.sx - 4, h.sy - 4, 8, 8); ctx.strokeRect(h.sx - 4, h.sy - 4, 8, 8);
        }
        ctx.restore();
      }

      // 激光头实时位置（工作坐标，与画布一致）
      if (this.head) {
        const hx = this.head.x, hy = this.head.y;
        const inside = hx >= 0 && hy >= 0 && hx <= this.workW && hy <= this.workH;
        const cx = Math.max(0, Math.min(this.workW, hx)), cy = Math.max(0, Math.min(this.workH, hy));
        const [sx, sy] = this.worldToScreen(cx, cy);
        const col = this.head.focus ? '#ff5a52' : '#3ddc97';
        ctx.save();
        ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(sx, sy, 6, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx - 13, sy); ctx.lineTo(sx - 3, sy); ctx.moveTo(sx + 3, sy); ctx.lineTo(sx + 13, sy);
        ctx.moveTo(sx, sy - 13); ctx.lineTo(sx, sy - 3); ctx.moveTo(sx, sy + 3); ctx.lineTo(sx, sy + 13);
        ctx.stroke();
        ctx.beginPath(); ctx.arc(sx, sy, 1.6, 0, Math.PI * 2); ctx.fill();
        const label = '激光头 X ' + hx.toFixed(1) + ' Y ' + hy.toFixed(1) + (inside ? '' : '（工作区外）');
        ctx.font = '11px -apple-system, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
        const tw = ctx.measureText(label).width;
        const lx = Math.min(this.cssW - tw - 10, Math.max(4, sx + 12));
        const ly = Math.min(this.cssH - 4, Math.max(16, sy - 10));
        ctx.fillStyle = 'rgba(12,14,18,.82)'; ctx.fillRect(lx - 4, ly - 13, tw + 8, 16);
        ctx.fillStyle = col; ctx.fillText(label, lx, ly);
        ctx.restore();
      }
      ctx.restore();
    },

    _drawImageEl(ctx, e) {
      const w = e.widthMm, h = e.heightMm;
      const cx = e.x + w / 2, cy = e.y - h / 2;
      const [scx, scy] = this.worldToScreen(cx, cy);
      ctx.save();
      ctx.translate(scx, scy);
      ctx.rotate((e.rotation || 0) * Math.PI / 180);
      const pw = w * this.scale, ph = h * this.scale;
      const sim = this.ensureSim(e);
      let src = null;
      if (sim && sim.state === 'ready') src = sim.canvas;
      else if (sim && sim.state === 'pending') {
        const prev = this.simLast.get(e.id);
        if (prev) src = prev.canvas;
      }
      ctx.save();
      ctx.scale((e.flipH ? -1 : 1), (e.flipV ? -1 : 1));
      if (src) {
        ctx.drawImage(src, -pw / 2, -ph / 2, pw, ph);
      } else {
        ctx.fillStyle = 'rgba(200,205,215,.7)'; ctx.font = '12px -apple-system, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(sim ? '生成雕刻模拟…' : '加载图片…', 0, 0);
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(160,170,185,.5)'; ctx.lineWidth = 1; ctx.strokeRect(-pw / 2, -ph / 2, pw, ph);
      ctx.restore();
    },

    _drawTextEl(ctx, e, color) {
      const key = e.fontPath + '|' + e.text;
      if (!e.fontPath) {
        const w = e.widthMm || 20, h = e.heightMm || 10;
        const [bx, by] = this.worldToScreen(e.x, e.y);
        ctx.save();
        ctx.strokeStyle = 'rgba(160,170,185,.6)'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
        ctx.strokeRect(bx, by - h * this.scale, w * this.scale, h * this.scale);
        ctx.setLineDash([]);
        ctx.fillStyle = '#8792a0'; ctx.font = '12px -apple-system, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('未选择字体', bx + w * this.scale / 2, by - h * this.scale / 2);
        ctx.restore(); return;
      }
      const shaped = this.shapedCache.get(key);
      if (shaped && shaped.then) { this.ensureShaped(e).then(() => this.render()); return; }
      if (!shaped) {
        if (this.shapedCache.has(key)) return; // 已失败：不重试，避免无限重绘；换字体/改文字会生成新 key
        this.ensureShaped(e).then((res) => { if (res) this.render(); });
        return;
      }
      const s = (e.sizeMm || 10) / shaped.unitsPerEm;
      const lines = shaped.lines || [];
      const lh = (e.lineHeight || 1.2) * e.sizeMm;
      const letter = e.letterSpacingMm || 0;
      // compute line widths
      const widths = lines.map(line => {
        let w = 0;
        for (let i = 0; i < line.glyphs.length; i++) { w += (line.glyphs[i].advance || 0) * s + (i < line.glyphs.length - 1 ? letter : 0); }
        return w;
      });
      const maxW = Math.max(1, ...widths);
      const totalH = Math.max(1, lines.length * lh);
      // path in local coords (x right, y down)
      const path2d = new Path2D();
      let penX0 = 0;
      for (let li = 0; li < lines.length; li++) {
        const line = lines[li];
        const baseY = (shaped.ascent || shaped.unitsPerEm * 0.8) * s + li * lh;
        let penX = 0;
        if (e.align === 'center') penX = (maxW - widths[li]) / 2;
        else if (e.align === 'right') penX = maxW - widths[li];
        for (const g of line.glyphs) {
          for (const cmd of g.commands || []) {
            const c = cmd[0];
            if (c === 'M') path2d.moveTo(penX + cmd[1] * s, baseY - cmd[2] * s);
            else if (c === 'L') path2d.lineTo(penX + cmd[1] * s, baseY - cmd[2] * s);
            else if (c === 'Q') path2d.quadraticCurveTo(penX + cmd[1] * s, baseY - cmd[2] * s, penX + cmd[3] * s, baseY - cmd[4] * s);
            else if (c === 'C') path2d.bezierCurveTo(penX + cmd[1] * s, baseY - cmd[2] * s, penX + cmd[3] * s, baseY - cmd[4] * s, penX + cmd[5] * s, baseY - cmd[6] * s);
            else if (c === 'Z') path2d.closePath();
          }
          penX += (g.advance || 0) * s + letter;
        }
      }
      const w = maxW, h = totalH;
      const [wx, wy] = [e.x + w / 2, e.y - h / 2];
      const [scx, scy] = this.worldToScreen(wx, wy);
      ctx.save();
      ctx.translate(scx, scy);
      ctx.rotate((e.rotation || 0) * Math.PI / 180);
      ctx.translate(-w * this.scale / 2, -h * this.scale / 2);
      ctx.scale(this.scale, this.scale);
      ctx.fillStyle = color; ctx.strokeStyle = color; ctx.lineJoin = 'round';
      if (e.mode === 'outline') { ctx.lineWidth = Math.max(0.15, 1 / this.scale); ctx.stroke(path2d); }
      else { ctx.fill(path2d, 'evenodd'); }
      ctx.restore();
    },

    _drawGcodeEl(ctx, e, color, accent) {
      const parsed = this.parsedGcode(e);
      if (!parsed || !parsed.ops) return;
      const w = e.widthMm || 1, h = e.heightMm || 1;
      const cx = e.x + w / 2, cy = e.y - h / 2;
      const [scx, scy] = this.worldToScreen(cx, cy);
      ctx.save();
      ctx.translate(scx, scy);
      ctx.rotate((e.rotation || 0) * Math.PI / 180);
      ctx.translate(-w * this.scale / 2, -h * this.scale / 2);
      ctx.scale(this.scale, this.scale);
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(0.1, 0.8 / this.scale);
      // parsed ops are in world coords with Y up; convert local y-down
      const b = parsed.bbox || { x0: 0, y1: 1 };
      ctx.beginPath();
      for (const op of parsed.ops) {
        const lx = op.x - b.x0, ly = b.y1 - op.y;
        if (op.t === 'move') ctx.moveTo(lx, ly); else ctx.lineTo(lx, ly);
      }
      ctx.stroke();
      ctx.restore();
    },

    makeThumbnail(maxW) {
      maxW = maxW || 320;
      const src = this.canvas;
      const ratio = src.height / Math.max(1, src.width);
      const c = document.createElement('canvas');
      c.width = maxW; c.height = Math.max(1, Math.round(maxW * ratio));
      try {
        c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
        return c.toDataURL('image/jpeg', 0.72);
      } catch (e) { return null; }
    }
  };

  function round1(v) { return Math.round(v * 10) / 10; }
  function round2(v) { return Math.round(v * 100) / 100; }

  return { Preview: preview };
});
