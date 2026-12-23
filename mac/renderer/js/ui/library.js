(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  function getUIKit() {
    const SL = root.SL;
    if (!SL || !SL.UIKit) throw new Error('SL.UIKit 未加载');
    return SL.UIKit;
  }

  function projectsApi() {
    const api = root.laserAPI && root.laserAPI.projects;
    if (!api) throw new Error('项目服务不可用');
    return api;
  }

  function errText(e) {
    return e && e.message ? e.message : String(e);
  }

  function open(opts) {
    opts = opts || {};
    const UI = getUIKit();
    const el = UI.el;
    const state = { all: [], query: '', favOnly: false, busy: false, closed: false, seq: 0 };

    const modal = UI.modal({
      title: '项目库',
      width: 920,
      onClose: function () { state.closed = true; }
    });

    const searchInput = el('input', {
      type: 'search', class: 'sl-input sl-lib-search', placeholder: '搜索项目名称…',
      'aria-label': '搜索项目名称'
    });
    const favCheck = el('input', { type: 'checkbox' });
    const favFilter = el('label', { class: 'sl-lib-fav-filter' }, [favCheck, '仅收藏']);
    const countLabel = el('span', { class: 'sl-lib-status' });
    const importBtn = el('button', { type: 'button', class: 'sl-btn', text: '导入' });
    const refreshBtn = el('button', { type: 'button', class: 'sl-btn', text: '刷新' });
    importBtn.addEventListener('click', function () { onImport(); });
    refreshBtn.addEventListener('click', function () { load(); });
    const toolbar = el('div', { class: 'sl-lib-toolbar' }, [
      searchInput, favFilter,
      el('span', { class: 'sl-lib-spacer' }),
      countLabel, importBtn, refreshBtn
    ]);
    const grid = el('div', { class: 'sl-lib-grid' });
    const wrap = el('div', { class: 'sl-lib' }, [toolbar, grid]);
    modal.body.appendChild(wrap);

    searchInput.addEventListener('input', function () {
      state.query = String(searchInput.value || '').trim().toLowerCase();
      renderGrid();
    });
    favCheck.addEventListener('change', function () {
      state.favOnly = !!favCheck.checked;
      renderGrid();
    });

    function setBusy(v) {
      state.busy = !!v;
      importBtn.disabled = state.busy;
      refreshBtn.disabled = state.busy;
    }

    function showLoading() {
      grid.textContent = '';
      grid.appendChild(el('div', { class: 'sl-lib-empty', text: '正在加载…' }));
    }

    async function load() {
      if (state.closed) return;
      const seq = ++state.seq;
      setBusy(true);
      if (!state.all.length) showLoading();
      try {
        const list = await projectsApi().list();
        if (state.closed || seq !== state.seq) return;
        state.all = Array.isArray(list) ? list.slice() : [];
        renderGrid();
      } catch (e) {
        if (state.closed || seq !== state.seq) return;
        state.all = [];
        renderGrid();
        UI.toast('读取项目列表失败：' + errText(e), 'error');
      } finally {
        if (seq === state.seq && !state.closed) setBusy(false);
      }
    }

    function renderGrid() {
      if (state.closed) return;
      grid.textContent = '';
      const q = state.query;
      const items = state.all.filter(function (p) {
        if (!p) return false;
        if (state.favOnly && !p.favorite) return false;
        if (q && String(p.name || '').toLowerCase().indexOf(q) < 0) return false;
        return true;
      });
      if (state.all.length) {
        countLabel.textContent = '共 ' + state.all.length + ' 个项目' + (items.length !== state.all.length ? '，显示 ' + items.length : '');
      } else {
        countLabel.textContent = '';
      }
      if (!items.length) {
        const msg = state.all.length ? '没有匹配的项目' : '还没有保存的项目';
        grid.appendChild(el('div', { class: 'sl-lib-empty', text: msg }));
        return;
      }
      for (const p of items) grid.appendChild(renderCard(p));
    }

    function renderCard(p) {
      const card = el('div', { class: 'sl-lib-card', dataset: { id: p.id == null ? '' : String(p.id) } });

      const thumb = el('div', { class: 'sl-lib-thumb' });
      if (p.thumbnail && /^data:image\//.test(String(p.thumbnail))) {
        thumb.appendChild(el('img', { src: p.thumbnail, alt: p.name || '缩略图' }));
      } else {
        thumb.appendChild(el('div', { class: 'sl-lib-thumb-empty', text: '无预览' }));
      }

      const name = p.name || '未命名项目';
      const meta = el('div', { class: 'sl-lib-meta' });
      if (p.updatedAt) meta.appendChild(el('span', { text: '更新 ' + UI.formatDate(p.updatedAt) }));
      if (p.elementCount != null) meta.appendChild(el('span', { text: p.elementCount + ' 个元素' }));
      const info = el('div', { class: 'sl-lib-info' }, [
        el('div', { class: 'sl-lib-name', text: name, title: name }),
        meta
      ]);

      const fav = el('button', {
        type: 'button',
        class: 'sl-lib-fav' + (p.favorite ? ' on' : ''),
        title: p.favorite ? '取消收藏' : '收藏',
        'aria-label': p.favorite ? '取消收藏' : '收藏',
        'aria-pressed': p.favorite ? 'true' : 'false',
        text: p.favorite ? '★' : '☆'
      });
      const openBtn = el('button', { type: 'button', class: 'sl-btn sl-btn-primary sl-lib-open', text: '打开' });
      const exportBtn = el('button', { type: 'button', class: 'sl-btn sl-lib-export', text: '导出' });
      const delBtn = el('button', { type: 'button', class: 'sl-btn sl-lib-del', text: '删除' });
      fav.addEventListener('click', function () { toggleFavorite(p); });
      openBtn.addEventListener('click', function () { openProject(p); });
      exportBtn.addEventListener('click', function () { exportProject(p); });
      delBtn.addEventListener('click', function () { deleteProject(p); });
      const actions = el('div', { class: 'sl-lib-actions' }, [fav, openBtn, exportBtn, delBtn]);

      card.append(thumb, info, actions);
      return card;
    }

    async function toggleFavorite(p) {
      if (state.busy || state.closed) return;
      setBusy(true);
      try {
        await projectsApi().setFavorite({ id: p.id, favorite: !p.favorite });
        await load();
      } catch (e) {
        UI.toast('设置收藏失败：' + errText(e), 'error');
      } finally {
        if (!state.closed) setBusy(false);
      }
    }

    async function openProject(p) {
      if (state.busy || state.closed) return;
      setBusy(true);
      try {
        const project = await projectsApi().get({ id: p.id });
        if (!project) { UI.toast('未能读取项目', 'error'); return; }
        if (typeof opts.onLoad === 'function') opts.onLoad(project);
        close();
      } catch (e) {
        UI.toast('打开项目失败：' + errText(e), 'error');
      } finally {
        if (!state.closed) setBusy(false);
      }
    }

    async function exportProject(p) {
      if (state.busy || state.closed) return;
      setBusy(true);
      try {
        const res = await projectsApi().export({ id: p.id });
        if (res && res.path) UI.toast('已导出：' + res.path, 'ok');
      } catch (e) {
        UI.toast('导出失败：' + errText(e), 'error');
      } finally {
        if (!state.closed) setBusy(false);
      }
    }

    async function deleteProject(p) {
      if (state.busy || state.closed) return;
      let ok = false;
      try {
        ok = await UI.confirm('确定要删除项目“' + (p.name || '未命名项目') + '”吗？此操作不可恢复。', {
          title: '删除项目', okText: '删除', cancelText: '取消', danger: true
        });
      } catch (e) { ok = false; }
      if (!ok || state.closed) return;
      setBusy(true);
      try {
        await projectsApi().delete({ id: p.id });
        UI.toast('已删除项目', 'ok');
        await load();
      } catch (e) {
        UI.toast('删除失败：' + errText(e), 'error');
      } finally {
        if (!state.closed) setBusy(false);
      }
    }

    async function onImport() {
      if (state.busy || state.closed) return;
      setBusy(true);
      try {
        const imported = await projectsApi().import();
        if (imported) {
          UI.toast('已导入项目：' + (imported.name || '未命名项目'), 'ok');
          await load();
        }
      } catch (e) {
        UI.toast('导入失败：' + errText(e), 'error');
      } finally {
        if (!state.closed) setBusy(false);
      }
    }

    function close() {
      if (state.closed) return;
      state.closed = true;
      modal.close();
    }

    load();
    return { close: close, refresh: function () { return load(); } };
  }

  return { ProjectLibrary: { open: open } };
});
