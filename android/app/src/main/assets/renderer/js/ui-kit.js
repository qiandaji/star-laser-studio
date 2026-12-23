(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const k of Object.keys(attrs || {})) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of [].concat(children == null ? [] : children)) {
      if (c == null || c === false) continue;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    }
    return node;
  }

  function modal(opts) {
    opts = opts || {};
    const rootEl = document.getElementById('modal-root') || document.body;
    const overlay = el('div', { class: 'sl-modal-overlay' });
    const dialog = el('div', { class: 'sl-modal', style: { width: (opts.width || 560) + 'px' }, role: 'dialog', 'aria-modal': 'true' });
    const header = el('div', { class: 'sl-modal-header' });
    const titleEl = el('div', { class: 'sl-modal-title', text: opts.title || '' });
    const closeBtn = el('button', { class: 'sl-modal-close', title: '关闭', text: '✕' });
    header.append(titleEl, closeBtn);
    const body = el('div', { class: 'sl-modal-body' });
    dialog.append(header, body);
    overlay.appendChild(dialog);
    let closed = false;
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    function close() {
      if (closed) return; closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (typeof opts.onClose === 'function') opts.onClose();
    }
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay && opts.closeOnBackdrop !== false) close(); });
    document.addEventListener('keydown', onKey);
    rootEl.appendChild(overlay);
    return { overlay, dialog, header, titleEl, body, close };
  }

  function toast(msg, kind) {
    let host = document.getElementById('toast-host');
    if (!host) { host = el('div', { id: 'toast-host' }); document.body.appendChild(host); }
    const node = el('div', { class: 'sl-toast' + (kind ? ' sl-toast-' + kind : ''), text: String(msg) });
    host.appendChild(node);
    setTimeout(() => { node.classList.add('sl-toast-out'); setTimeout(() => node.remove(), 350); }, kind === 'error' ? 4200 : 2400);
  }

  function confirm(msg, opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const m = modal({ title: opts.title || '确认', width: 420, onClose: () => resolve(false) });
      m.body.appendChild(el('div', { class: 'sl-confirm-text', text: msg }));
      const row = el('div', { class: 'sl-modal-actions' });
      const cancel = el('button', { class: 'sl-btn', text: opts.cancelText || '取消', onClick: () => m.close() });
      const ok = el('button', { class: 'sl-btn ' + (opts.danger ? 'sl-btn-danger' : 'sl-btn-primary'), text: opts.okText || '确定', onClick: () => { resolve(true); m.close(); } });
      row.append(cancel, ok);
      m.body.appendChild(row);
    });
  }

  function alert(msg, opts) {
    opts = opts || {};
    return new Promise((resolve) => {
      const m = modal({ title: opts.title || '提示', width: opts.width || 520, onClose: () => resolve(true) });
      m.body.appendChild(el('div', { class: 'sl-confirm-text sl-alert-text', text: msg }));
      const row = el('div', { class: 'sl-modal-actions' });
      row.appendChild(el('button', { class: 'sl-btn sl-btn-primary', text: opts.okText || '知道了', onClick: () => m.close() }));
      m.body.appendChild(row);
    });
  }

  function formatDuration(ms) {
    if (!isFinite(ms) || ms <= 0) return '00:00';
    const s = Math.round(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h > 0 ? p(h) + ':' + p(m) + ':' + p(sec) : p(m) + ':' + p(sec);
  }

  function formatDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function bytes(n) {
    if (n == null) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function field(label, control) {
    const row = el('div', { class: 'sl-field' });
    row.appendChild(el('label', { class: 'sl-field-label', text: label }));
    row.appendChild(control);
    return row;
  }

  function numInput(value, attrs) {
    return el('input', Object.assign({ type: 'number', value: value == null ? '' : value, class: 'sl-input' }, attrs || {}));
  }

  return { UIKit: { el, modal, toast, confirm, alert, formatDuration, formatDate, bytes, field, numInput } };
});
