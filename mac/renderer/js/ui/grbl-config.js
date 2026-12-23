(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const DESC = {
    0: '步进脉冲时间 (微秒)',
    1: '步进空闲延时 (毫秒)',
    2: '步进信号反转掩码',
    3: '方向信号反转掩码',
    4: '使能信号反转',
    5: '限位开关输入反转',
    6: '探针输入反转',
    10: '状态报告选项掩码',
    11: '拐角连接速度偏差 (mm)',
    12: '圆弧插补容差 (mm)',
    13: '以英寸报告位置',
    20: '软限位使能',
    21: '硬限位使能',
    22: '回零循环使能',
    23: '回零方向反转掩码',
    24: '回零进给速度 (mm/min)',
    25: '回零搜索速度 (mm/min)',
    26: '限位去抖延时 (毫秒)',
    27: '回零脱离开关距离 (mm)',
    30: '最大主轴转速（激光功率 S 上限）',
    31: '最小主轴转速',
    32: '激光模式 (0=关闭, 1=动态功率)',
    100: 'X 轴步进数/毫米',
    101: 'Y 轴步进数/毫米',
    102: 'Z 轴步进数/毫米',
    110: 'X 轴最大速率 (mm/min)',
    111: 'Y 轴最大速率 (mm/min)',
    112: 'Z 轴最大速率 (mm/min)',
    120: 'X 轴加速度 (mm/s²)',
    121: 'Y 轴加速度 (mm/s²)',
    122: 'Z 轴加速度 (mm/s²)',
    130: 'X 轴最大行程 (mm)',
    131: 'Y 轴最大行程 (mm)',
    132: 'Z 轴最大行程 (mm)'
  };

  function getUIKit() {
    const SL = root.SL;
    if (!SL || !SL.UIKit) throw new Error('SL.UIKit 未加载');
    return SL.UIKit;
  }

  function errText(e) {
    return e && e.message ? e.message : String(e);
  }

  // 行 key 统一为不带 '$' 的数字字符串（如 '0'、'30'），与 app.grblSettings、
  // onWrite(key,value)、onImport/onExport(flatObj) 一致；表格显示时再加 '$' 前缀。
  function parseKey(k) {
    if (typeof k === 'number' && isFinite(k)) return String(Math.trunc(k));
    if (typeof k === 'string') {
      const m = /^\$?(\d+)$/.exec(k.trim());
      if (m) return String(Number(m[1]));
    }
    return null;
  }

  function parseAssign(s) {
    const m = /^\s*\$?(\d+)\s*=\s*([\s\S]*?)\s*$/.exec(String(s));
    return m ? { key: String(Number(m[1])), value: m[2] } : null;
  }

  function normalizeRows(input) {
    const map = new Map();
    function put(k, v) {
      const key = parseKey(k);
      if (!key) return;
      map.set(key, v == null ? '' : String(v));
    }
    function putParsed(p) {
      if (p) put(p.key, p.value);
    }
    if (input == null) return [];
    if (typeof Map !== 'undefined' && input instanceof Map) {
      for (const entry of input.entries()) put(entry[0], entry[1]);
    } else if (Array.isArray(input)) {
      for (const item of input) {
        if (item == null) continue;
        if (Array.isArray(item)) put(item[0], item[1]);
        else if (typeof item === 'string') putParsed(parseAssign(item));
        else if (typeof item === 'object') {
          if (item.key != null) {
            const key = parseKey(item.key);
            if (!key) continue;
            if (item.value != null) put(key, item.value);
            else if (typeof item.raw === 'string') {
              const p = parseAssign(item.raw);
              if (p) put(p.key, p.value); else put(key, '');
            } else put(key, '');
          } else if (typeof item.raw === 'string') {
            putParsed(parseAssign(item.raw));
          }
        }
      }
    } else if (typeof input === 'object') {
      for (const k of Object.keys(input)) put(k, input[k]);
    }
    const out = [];
    for (const entry of map.entries()) out.push({ key: entry[0], value: entry[1] });
    out.sort(function (a, b) { return Number(a.key) - Number(b.key); });
    return out;
  }

  function looksLikeSettings(v) {
    if (!v) return false;
    if (typeof Map !== 'undefined' && v instanceof Map) return v.size > 0;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') {
      const keys = Object.keys(v);
      for (const k of keys) { if (parseKey(k)) return true; }
    }
    return false;
  }

  function readFileText(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise(function (resolve, reject) {
      const FR = root.FileReader;
      if (!FR) { reject(new Error('当前环境不支持读取文件')); return; }
      const fr = new FR();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(fr.error || new Error('读取文件失败')); };
      fr.readAsText(file);
    });
  }

  function open(opts) {
    opts = opts || {};
    const UI = getUIKit();
    const el = UI.el;
    let closed = false;
    let busy = false;
    let rows = [];
    let rowsVersion = 0;

    const modal = UI.modal({
      title: 'GRBL 配置',
      width: 720,
      onClose: function () { closed = true; }
    });

    function numOf(key) { return Number(String(key).replace(/^\$/, '')); }
    function keyLabel(key) { return '$' + key; }
    function makeRows(input) {
      return normalizeRows(input).map(function (r) {
        return { key: r.key, desc: DESC[numOf(r.key)] || '', value: r.value, original: r.value, tr: null, input: null };
      });
    }

    const note = el('div', { class: 'sl-cfg-note' });
    if (opts.connected === true) {
      note.classList.add('sl-cfg-online');
      note.textContent = '已连接：修改数值后点击“写入修改”，将逐项发送到 GRBL。';
    } else if (opts.connected === false) {
      note.classList.add('sl-cfg-offline');
      note.textContent = '未连接：可查看或编辑配置，读取与写入需要先连接设备。';
    } else {
      note.textContent = '连接状态未知：修改数值后点击“写入修改”发送到 GRBL。';
    }

    const wrap = el('div', { class: 'sl-cfg-table-wrap' });
    const table = el('table', { class: 'sl-cfg-table' });
    const thead = el('thead', {}, [
      el('tr', {}, [
        el('th', { text: '设置' }),
        el('th', { text: '说明' }),
        el('th', { class: 'sl-cfg-value', text: '值' })
      ])
    ]);
    const tbody = el('tbody');
    table.append(thead, tbody);
    wrap.appendChild(table);

    const empty = el('div', { class: 'sl-cfg-empty', text: '尚无配置数据，点击“读取”从 GRBL 获取当前 $$ 设置。' });

    const fileInput = el('input', {
      type: 'file', accept: '.json,application/json', class: 'sl-cfg-file hidden',
      'aria-label': '导入 GRBL 配置 JSON'
    });
    fileInput.addEventListener('change', onFilePicked);

    const readBtn = el('button', { type: 'button', class: 'sl-btn', text: '读取' });
    const writeBtn = el('button', { type: 'button', class: 'sl-btn sl-btn-primary', text: '写入修改' });
    const exportBtn = el('button', { type: 'button', class: 'sl-btn', text: '导出' });
    const importBtn = el('button', { type: 'button', class: 'sl-btn', text: '导入' });
    const closeBtn = el('button', { type: 'button', class: 'sl-btn', text: '关闭' });
    readBtn.addEventListener('click', function () { onRead(); });
    writeBtn.addEventListener('click', function () { onWriteChanged(); });
    exportBtn.addEventListener('click', function () { onExport(); });
    importBtn.addEventListener('click', function () { if (!busy) fileInput.click(); });
    closeBtn.addEventListener('click', function () { close(); });
    const foot = el('div', { class: 'sl-cfg-foot' }, [
      readBtn, writeBtn,
      el('span', { class: 'sl-cfg-spacer' }),
      exportBtn, importBtn, closeBtn, fileInput
    ]);

    const rootEl = el('div', { class: 'sl-cfg' }, [note, wrap, empty, foot]);
    modal.body.appendChild(rootEl);

    function changedRows() {
      return rows.filter(function (r) { return String(r.value) !== String(r.original); });
    }

    function refreshControls() {
      const changed = changedRows().length;
      readBtn.disabled = busy;
      writeBtn.disabled = busy || changed === 0;
      writeBtn.textContent = changed ? '写入修改 (' + changed + ')' : '写入修改';
      exportBtn.disabled = busy || rows.length === 0;
      importBtn.disabled = busy;
      wrap.classList.toggle('hidden', rows.length === 0);
      empty.classList.toggle('hidden', rows.length > 0);
    }

    function setBusy(v) {
      busy = !!v;
      refreshControls();
    }

    function renderRows() {
      tbody.textContent = '';
      for (const r of rows) {
        const input = el('input', {
          type: 'text', class: 'sl-cfg-input', value: r.value,
          spellcheck: 'false', autocomplete: 'off',
          'aria-label': keyLabel(r.key) + ' ' + (r.desc || '')
        });
        const tr = el('tr', { dataset: { key: r.key } });
        tr.append(
          el('td', { class: 'sl-cfg-key', text: keyLabel(r.key) }),
          el('td', { class: 'sl-cfg-desc', text: r.desc || '' }),
          el('td', { class: 'sl-cfg-value' }, [input])
        );
        input.addEventListener('input', function () {
          r.value = input.value;
          tr.classList.toggle('sl-cfg-row-changed', String(r.value) !== String(r.original));
          refreshControls();
        });
        r.tr = tr;
        r.input = input;
        tbody.appendChild(tr);
      }
      refreshControls();
    }

    function setRows(input) {
      rowsVersion++;
      rows = makeRows(input);
      if (closed) return;
      renderRows();
    }

    async function onRead() {
      if (busy) return;
      if (typeof opts.onReadAll !== 'function') { UI.toast('当前未提供读取接口', 'error'); return; }
      setBusy(true);
      try {
        const res = await opts.onReadAll();
        if (looksLikeSettings(res)) {
          setRows(res);
          UI.toast('已读取 ' + rows.length + ' 项配置', 'ok');
        } else {
          UI.toast('已发送读取请求，等待 GRBL 返回 $$ 配置');
        }
      } catch (e) {
        UI.toast('读取配置失败：' + errText(e), 'error');
      } finally {
        setBusy(false);
      }
    }

    async function onWriteChanged() {
      if (busy) return;
      const changed = changedRows();
      if (!changed.length) return;
      if (typeof opts.onWrite !== 'function') { UI.toast('当前未提供写入接口', 'error'); return; }
      setBusy(true);
      let done = 0;
      try {
        for (const r of changed) {
          const res = await opts.onWrite(r.key, String(r.value));
          if (res && res.ok === false) throw new Error(res.error || '写入被拒绝');
          r.original = String(r.value);
          done++;
          if (r.tr) r.tr.classList.remove('sl-cfg-row-changed');
          refreshControls();
        }
        UI.toast('已写入 ' + done + ' 项设置', 'ok');
      } catch (e) {
        refreshControls();
        UI.toast('写入失败' + (done ? '（已成功 ' + done + ' 项）' : '') + '：' + errText(e), 'error');
      } finally {
        setBusy(false);
      }
    }

    async function onExport() {
      if (busy || !rows.length) return;
      if (typeof opts.onExport !== 'function') { UI.toast('当前未提供导出接口', 'error'); return; }
      setBusy(true);
      try {
        const flat = {};
        for (const r of rows) flat[r.key] = String(r.value);
        const res = await opts.onExport(flat);
        if (res && typeof res === 'object' && res.path) UI.toast('已导出：' + res.path, 'ok');
        else if (typeof res === 'string' && res) UI.toast('已导出：' + res, 'ok');
      } catch (e) {
        UI.toast('导出失败：' + errText(e), 'error');
      } finally {
        setBusy(false);
      }
    }

    async function onFilePicked() {
      const file = fileInput.files && fileInput.files[0];
      try { fileInput.value = ''; } catch (e) { /* 允许再次选择同名文件 */ }
      if (!file || busy) return;
      setBusy(true);
      try {
        const text = await readFileText(file);
        let data;
        try { data = JSON.parse(text); } catch (e) { throw new Error('JSON 解析失败：' + errText(e)); }
        const normalized = normalizeRows(data);
        if (!normalized.length) throw new Error('没有有效的 GRBL 配置（应为 {"$0":"10", ...}）');
        const flat = {};
        for (const r of normalized) flat[r.key] = r.value;
        const versionBefore = rowsVersion;
        if (typeof opts.onImport === 'function') {
          const res = await opts.onImport(flat);
          if (res && res.ok === false) throw new Error(res.error || '导入被拒绝');
        }
        // onImport 内部若已通过 setRows 刷新（如 app.js 回写 app.grblSettings），不覆盖其结果
        if (rowsVersion === versionBefore) setRows(flat);
        UI.toast('已导入 ' + rows.length + ' 项配置', 'ok');
      } catch (e) {
        UI.toast('导入失败：' + errText(e), 'error');
      } finally {
        setBusy(false);
      }
    }

    function close() {
      if (closed) return;
      closed = true;
      modal.close();
    }

    setRows(opts.settings);
    if (typeof opts.onOpen === 'function') {
      try { opts.onOpen(setRows); } catch (e) { UI.toast('初始化回调失败：' + errText(e), 'error'); }
    }

    return { close: close, setRows: setRows };
  }

  return { GrblConfigDialog: { open: open } };
});
