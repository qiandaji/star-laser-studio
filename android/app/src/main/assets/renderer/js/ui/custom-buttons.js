(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  let memoryButtons = [];

  function errText(e) {
    return e && e.message ? e.message : String(e);
  }

  function toast(msg, kind) {
    const SL = root.SL;
    if (SL && SL.UIKit && typeof SL.UIKit.toast === 'function') SL.UIKit.toast(msg, kind);
  }

  function render(container, opts) {
    if (!container) return { refresh: function () {} };
    opts = opts || {};
    const SL = root.SL;
    const UI = SL && SL.UIKit;
    if (!UI || typeof UI.el !== 'function') throw new Error('SL.UIKit 未加载');
    const el = UI.el;
    let busy = false;

    function readButtons() {
      let list;
      if (typeof opts.getButtons === 'function') {
        try { list = opts.getButtons(); }
        catch (e) { toast('读取自定义按钮失败：' + errText(e), 'error'); list = []; }
      } else {
        list = memoryButtons;
      }
      if (!Array.isArray(list)) return [];
      return list.filter(function (b) { return b && typeof b === 'object'; }).map(function (b) {
        const code = b.code != null ? b.code : (b.gcode != null ? b.gcode : '');
        return Object.assign({}, b, {
          name: String(b.name == null ? '' : b.name),
          code: String(code)
        });
      });
    }

    async function writeButtons(list) {
      if (typeof opts.setButtons === 'function') return await opts.setButtons(list);
      memoryButtons = list;
      return undefined;
    }

    async function sendCode(b) {
      if (busy) return;
      if (typeof opts.send !== 'function') { toast('当前未提供发送接口', 'error'); return; }
      try {
        const res = opts.send(b.code);
        if (res && typeof res.then === 'function') await res;
      } catch (e) {
        toast('发送失败：' + errText(e), 'error');
      }
    }

    async function removeAt(idx) {
      if (busy) return;
      busy = true;
      try {
        const next = readButtons().filter(function (_, i) { return i !== idx; });
        await writeButtons(next);
        busy = false;
        build();
      } catch (e) {
        busy = false;
        toast('删除自定义按钮失败：' + errText(e), 'error');
      }
    }

    function build() {
      container.textContent = '';
      const rootEl = el('div', { class: 'sl-cbtn' });
      rootEl.appendChild(el('div', { class: 'sl-cbtn-hint', text: '自定义按钮会直接向 GRBL 发送原始命令（G-code）。' }));

      const buttons = readButtons();
      const listEl = el('div', { class: 'sl-cbtn-list' });
      if (!buttons.length) {
        listEl.appendChild(el('div', { class: 'sl-cbtn-empty', text: '还没有自定义按钮' }));
      } else {
        buttons.forEach(function (b, idx) {
          const sendBtn = el('button', {
            type: 'button', class: 'sl-cbtn-send',
            text: b.name || b.code || ('按钮 ' + (idx + 1)),
            title: b.code || b.name || ''
          });
          const delBtn = el('button', {
            type: 'button', class: 'sl-cbtn-del', text: '删除', title: '删除该按钮'
          });
          sendBtn.addEventListener('click', function () { sendCode(b); });
          delBtn.addEventListener('click', function () { removeAt(idx); });
          listEl.appendChild(el('div', { class: 'sl-cbtn-row' }, [sendBtn, delBtn]));
        });
      }
      rootEl.appendChild(listEl);

      const nameInput = el('input', {
        type: 'text', class: 'sl-cbtn-name', placeholder: '名称，例如：回原点',
        'aria-label': '按钮名称'
      });
      const codeInput = el('textarea', {
        class: 'sl-cbtn-code', rows: '2', placeholder: 'G-code，例如：G0 X0 Y0',
        'aria-label': 'G-code 文本'
      });
      const addBtn = el('button', { type: 'button', class: 'sl-cbtn-add', text: '添加' });
      const addRow = el('div', { class: 'sl-cbtn-add-row' }, [addBtn]);
      const form = el('div', { class: 'sl-cbtn-form' }, [nameInput, codeInput, addRow]);
      rootEl.appendChild(form);

      addBtn.addEventListener('click', async function () {
        if (busy) return;
        const name = String(nameInput.value || '').trim();
        const code = String(codeInput.value || '').trim();
        if (!name) { toast('请输入按钮名称', 'error'); return; }
        if (!code) { toast('请输入 G-code 文本', 'error'); return; }
        busy = true;
        addBtn.disabled = true;
        try {
          const next = readButtons();
          next.push({ name: name, code: code });
          await writeButtons(next);
          busy = false;
          build();
        } catch (e) {
          busy = false;
          addBtn.disabled = false;
          toast('保存自定义按钮失败：' + errText(e), 'error');
        }
      });

      container.appendChild(rootEl);
    }

    build();
    return { refresh: build };
  }

  return { CustomButtonsPanel: { render: render } };
});
