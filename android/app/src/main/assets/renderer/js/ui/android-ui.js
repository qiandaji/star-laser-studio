/* StarLaser Studio — Android WebView 触屏界面：顶部栏 + 底部操作坞 + 底部抽屉。
   只在 body.android.mobile（宽度 ≤ 1000px）生效；平板/宽屏沿用原桌面布局。 */
(function (root) {
  "use strict";

  var DOC = root.document;
  var state = {
    inited: false, built: false, movedForMobile: false, sheet: null, panelTab: "props", lastMainTab: "props",
    mqlObj: null, syncQueued: false, running: false, connected: false, maxH: 0
  };

  function $(id) { return DOC.getElementById(id); }
  function mk(tag, cls, text) {
    var n = DOC.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function bodyClass(name, on) { if (DOC.body) DOC.body.classList.toggle(name, !!on); }
  function isAndroid() { return !!(root.laserAPI && root.laserAPI.android); }
  function mql() {
    if (!state.mqlObj && typeof root.matchMedia === "function") state.mqlObj = root.matchMedia("(max-width: 1000px)");
    return state.mqlObj;
  }
  function isMobile() { var m = mql(); return m ? !!m.matches : ((root.innerWidth || 0) <= 900); }

  var ICONS = {
    menu: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
    add: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
    connect: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8zM12 16v5"/></svg>',
    panel: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h8M18 7h2M4 17h2M12 17h8"/><circle cx="15" cy="7" r="2.5"/><circle cx="9" cy="17" r="2.5"/></svg>',
    jog: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/></svg>',
    laser: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
    close: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };

  /* ------------------------------------------------------------ bookkeeping */
  function moveTo(node, parent) {
    if (!node || !parent) return;
    if (!node.__slHome) node.__slHome = { parent: node.parentNode, next: node.nextSibling };
    parent.appendChild(node);
  }
  function moveBack(node) {
    if (!node || !node.__slHome) return;
    var h = node.__slHome;
    if (h.parent) {
      if (h.next && h.next.parentNode === h.parent) h.parent.insertBefore(node, h.next);
      else h.parent.appendChild(node);
    }
    node.__slHome = null;
  }
  function moveTargets() {
    var send = $("btn-send");
    var port = $("port-select");
    var quick = $("quick-actions");
    return {
      sendGroup: send && send.parentNode ? send.parentNode : null,
      connGroup: port && port.parentNode ? port.parentNode : null,
      power: DOC.querySelector("#toolbar .tb-power"),
      quick: quick,
      projHead: quick && quick.previousElementSibling && quick.previousElementSibling.classList.contains("panel-head") ? quick.previousElementSibling : null,
      right: $("right-panel"),
      left: $("left-panel")
    };
  }
  function relocate(mobile) {
    if (state.movedForMobile === mobile) return;
    var t = moveTargets();
    if (mobile) {
      moveTo(t.sendGroup, $("sl-actions"));
      moveTo(t.connGroup, $("sl-conn-host"));
      moveTo(t.power, $("sl-power-host"));
      moveTo(t.quick, $("sl-add-project-host"));
      moveTo(t.right, $("sl-sheet-panel"));
      moveTo(t.left, $("sl-sheet-panel"));
      if (t.projHead) t.projHead.classList.add("sl-proj-head");
    } else {
      [t.sendGroup, t.connGroup, t.power, t.quick, t.right, t.left].forEach(moveBack);
      if (t.projHead) t.projHead.classList.remove("sl-proj-head");
      closeSheet();
    }
    state.movedForMobile = mobile;
  }

  /* ------------------------------------------------------------------ chrome */
  function buildChrome() {
    if (state.built) return;
    state.built = true;
    var app = $("app");
    if (!app) return;

    /* app bar */
    var bar = mk("header", "sl-appbar"); bar.id = "sl-appbar";
    var menuBtn = mk("button", "sl-icon-btn"); menuBtn.id = "sl-btn-menu"; menuBtn.type = "button";
    menuBtn.setAttribute("aria-label", "菜单"); menuBtn.innerHTML = ICONS.menu;
    menuBtn.addEventListener("click", function () { toggleSheet("menu"); });
    var tw = mk("div", "sl-app-title-wrap");
    var title = mk("div", "sl-app-title", "星光激光雕刻"); title.id = "sl-title";
    var sub = mk("div", "sl-app-sub", ""); sub.id = "sl-sub";
    tw.appendChild(title); tw.appendChild(sub);
    var chip = mk("button", "sl-conn-chip"); chip.id = "sl-conn-chip"; chip.type = "button";
    chip.title = "连接设备";
    chip.innerHTML = '<span class="sl-chip-dot"></span><span id="sl-conn-text">未连接</span>';
    chip.addEventListener("click", function () { toggleSheet("connect"); });
    bar.appendChild(menuBtn); bar.appendChild(tw); bar.appendChild(chip);
    app.insertBefore(bar, app.firstChild);

    /* dock */
    var dock = mk("div", "sl-dock"); dock.id = "sl-dock";
    var line = mk("div", "sl-statusline"); line.id = "sl-statusline";
    line.appendChild(mk("span", "sl-prog", "")).id = "sl-prog";
    line.appendChild(mk("span", "sl-pos", "")).id = "sl-pos";
    var actions = mk("div", "sl-actions"); actions.id = "sl-actions";
    var nav = mk("nav", "sl-nav"); nav.id = "sl-nav";
    /* 底部导航：Jog / 添加 / 激光 / 面板。（菜单在顶栏 ☰，连接在顶栏状态胶囊） */
    [
      { key: "jog", label: "Jog", icon: "jog", act: function () { togglePanelTab("jog"); } },
      { key: "add", label: "添加", icon: "add", act: function () { toggleSheet("add"); } },
      { key: "laser", label: "激光", icon: "laser", act: function () { togglePanelTab("laser"); } },
      { key: "panel", label: "面板", icon: "panel", act: function () { toggleMainPanel(); } }
    ].forEach(function (d) {
      var b = mk("button", "sl-nav-btn"); b.type = "button"; b.id = "sl-nav-" + d.key; b.setAttribute("data-nav", d.key);
      b.innerHTML = '<span class="sl-nav-ico">' + ICONS[d.icon] + '</span><span class="sl-nav-label">' + d.label + '</span>';
      b.addEventListener("click", d.act);
      nav.appendChild(b);
    });
    dock.appendChild(line); dock.appendChild(actions); dock.appendChild(nav);
    app.appendChild(dock);

    /* sheet root */
    var sheetRoot = mk("div", "sl-sheet-root"); sheetRoot.id = "sl-sheet-root";
    var backdrop = mk("div", "sl-sheet-backdrop"); backdrop.id = "sl-sheet-backdrop";
    backdrop.addEventListener("click", closeSheet);
    var sheet = mk("section", "sl-sheet"); sheet.id = "sl-sheet"; sheet.setAttribute("role", "dialog");
    sheet.appendChild(mk("div", "sl-sheet-grip"));
    var head = mk("div", "sl-sheet-head");
    var stitle = mk("div", "sl-sheet-title", ""); stitle.id = "sl-sheet-title";
    var sclose = mk("button", "sl-icon-btn sl-sheet-close"); sclose.id = "sl-sheet-close"; sclose.type = "button";
    sclose.setAttribute("aria-label", "关闭"); sclose.innerHTML = ICONS.close;
    sclose.addEventListener("click", closeSheet);
    head.appendChild(stitle); head.appendChild(sclose);
    sheet.appendChild(head);

    var tabs = mk("div", "sl-sheet-tabs"); tabs.id = "sl-sheet-tabs";
    [["props", "属性"], ["elements", "元素"], ["laser", "激光"], ["jog", "Jog"], ["console", "控制台"]].forEach(function (t) {
      var b = mk("button", "sl-panel-tab", t[1]); b.type = "button"; b.setAttribute("data-tab", t[0]);
      b.addEventListener("click", function () { selectPanelTab(t[0]); });
      tabs.appendChild(b);
    });
    sheet.appendChild(tabs);

    var body = mk("div", "sl-sheet-body"); body.id = "sl-sheet-body";
    ["menu", "add", "connect", "panel"].forEach(function (n) {
      var h = mk("div", "sl-sheet-host"); h.id = "sl-sheet-" + n; body.appendChild(h);
    });
    sheet.appendChild(body);
    sheetRoot.appendChild(backdrop); sheetRoot.appendChild(sheet);
    DOC.body.appendChild(sheetRoot);

    /* connect sheet hosts */
    var connHost = mk("div", "sl-conn-host"); connHost.id = "sl-conn-host";
    var conn = $("sl-sheet-connect"); conn.appendChild(connHost);
    var refresh = mk("button", "sl-sheet-btn", "刷新设备列表"); refresh.type = "button"; refresh.id = "sl-btn-refresh-ports";
    refresh.addEventListener("click", function () {
      try { if (root.SL && root.SL.App && root.SL.App.refreshPortsAndKeep) root.SL.App.refreshPortsAndKeep(); } catch (e) { console.error(e); }
    });
    conn.appendChild(refresh);
    conn.appendChild(mk("div", "sl-sheet-hint", "先在系统蓝牙设置里配对雕刻机（HC-05 / HC-06 / 星光 4N6.5），回到这里选择设备并连接。没有硬件时选择「模拟 GRBL」即可体验全部功能。"));

    /* add sheet */
    var add = $("sl-sheet-add");
    var tiles = mk("div", "sl-tiles");
    [
      { badge: "T", title: "添加文字", sub: "可编辑文字、字体与排版", menu: "tools", re: /添加文字/ },
      { badge: "图", title: "导入图片", sub: "PNG / JPG / 位图", menu: "file", re: /导入图片/ },
      { badge: "S", title: "导入 SVG", sub: "矢量图转刀路", menu: "file", re: /导入 SVG/ },
      { badge: "G", title: "加载 G-code", sub: ".gcode / .nc / .txt", menu: "file", re: /加载 G-code/ },
      { badge: "字", title: "导入字体", sub: "TTF / OTF / TTC", menu: "file", re: /导入字体/ }
    ].forEach(function (d) {
      var b = mk("button", "sl-tile"); b.type = "button";
      b.appendChild(mk("span", "sl-tile-badge", d.badge));
      var tx = mk("span", "sl-tile-text");
      tx.appendChild(mk("span", "sl-tile-title", d.title));
      tx.appendChild(mk("span", "sl-tile-sub", d.sub));
      b.appendChild(tx);
      b.addEventListener("click", function () {
        var act = menuAction(d.menu, d.re);
        closeSheet();
        if (!act) return;
        setTimeout(function () { try { act(); } catch (e) { console.error(e); } }, 40);
      });
      tiles.appendChild(b);
    });
    add.appendChild(tiles);
    add.appendChild(mk("div", "sl-sheet-section", "项目与输出"));
    var projHost = mk("div", "sl-add-project-host"); projHost.id = "sl-add-project-host";
    add.appendChild(projHost);

    /* power slider host: first row of the panel sheet, shown only on the 激光 tab */
    var panelHost = $("sl-sheet-panel");
    if (panelHost) {
      var ph = mk("div", "sl-power-host sl-panel-off"); ph.id = "sl-power-host";
      panelHost.appendChild(ph);
    }
  }

  function menuAction(which, re) {
    var app = root.SL && root.SL.App;
    if (!app || !app.menus || !app.menus[which]) return null;
    var items = app.menus[which]() || [];
    for (var i = 0; i < items.length; i++) {
      if (items[i] && !items[i].sep && items[i].label && re.test(items[i].label)) return items[i].action;
    }
    return null;
  }

  var MENU_SECTIONS = [["file", "文件与项目"], ["grbl", "Grbl"], ["tools", "工具"], ["scheme", "外观配色"], ["help", "帮助"]];
  function refreshMenuSheet() {
    var host = $("sl-sheet-menu"); if (!host) return;
    host.innerHTML = "";
    var app = root.SL && root.SL.App;
    if (!app || !app.menus) { host.appendChild(mk("div", "sl-sheet-hint", "菜单不可用")); return; }
    MENU_SECTIONS.forEach(function (sec) {
      var items = [];
      try { items = app.menus[sec[0]]() || []; } catch (e) { items = []; }
      var rows = items.filter(function (it) { return it && !it.sep; });
      if (!rows.length) return;
      host.appendChild(mk("div", "sl-sheet-section", sec[1]));
      rows.forEach(function (it) {
        var b = mk("button", "sl-menu-row" + (it.checked ? " checked" : "")); b.type = "button";
        b.appendChild(mk("span", "sl-menu-check", it.checked ? "✓" : ""));
        b.appendChild(mk("span", "sl-menu-text", it.label));
        b.addEventListener("click", function () {
          closeSheet();
          try { if (it.action) it.action(); } catch (e) { console.error(e); }
        });
        host.appendChild(b);
      });
    });
  }

  /* ------------------------------------------------------------------ sheets */
  var SHEET_TITLES = { menu: "菜单", add: "添加", connect: "连接设备", panel: "面板" };
  function openSheet(name) {
    if (["menu", "add", "connect", "panel"].indexOf(name) < 0) return;
    state.sheet = name;
    bodyClass("sl-sheet-open", true);
    bodyClass("sl-sheet-panel", name === "panel");
    ["menu", "add", "connect", "panel"].forEach(function (n) {
      var h = $("sl-sheet-" + n); if (h) h.classList.toggle("active", n === name);
    });
    var t = $("sl-sheet-title"); if (t) t.textContent = SHEET_TITLES[name] || "";
    if (name === "menu") refreshMenuSheet();
    if (name === "panel") selectPanelTab(state.panelTab);
    updateNavActive();
  }
  function closeSheet() {
    state.sheet = null;
    bodyClass("sl-sheet-open", false);
    bodyClass("sl-sheet-panel", false);
    ["menu", "add", "connect", "panel"].forEach(function (n) {
      var h = $("sl-sheet-" + n); if (h) h.classList.remove("active");
    });
    updateNavActive();
  }
  function toggleSheet(name) {
    if (state.sheet === name) closeSheet(); else openSheet(name);
  }
  /* Jog / 激光 是「面板」抽屉的直达入口：再点一次同一项则收起。 */
  function togglePanelTab(tab) {
    if (state.sheet === "panel" && state.panelTab === tab) { closeSheet(); return; }
    openSheet("panel");
    selectPanelTab(tab);
  }
  /* 「面板」回到上次停留的 属性/元素/控制台 页签；已在该抽屉里则收起。 */
  function toggleMainPanel() {
    if (state.sheet === "panel" && state.panelTab !== "jog" && state.panelTab !== "laser") { closeSheet(); return; }
    openSheet("panel");
    selectPanelTab(state.lastMainTab || "props");
  }
  function updateNavActive() {
    var btns = DOC.querySelectorAll("#sl-nav .sl-nav-btn");
    for (var i = 0; i < btns.length; i++) {
      var k = btns[i].getAttribute("data-nav"), on = false;
      if (state.sheet === "panel") {
        if (k === "jog") on = state.panelTab === "jog";
        else if (k === "laser") on = state.panelTab === "laser";
        else if (k === "panel") on = state.panelTab !== "jog" && state.panelTab !== "laser";
      } else if (state.sheet === "add") on = k === "add";
      btns[i].classList.toggle("active", on);
    }
  }

  function selectPanelTab(name) {
    if (["props", "laser", "jog", "console", "elements"].indexOf(name) < 0) name = "props";
    state.panelTab = name;
    if (name !== "jog" && name !== "laser") state.lastMainTab = name;
    var rp = $("right-panel"), lp = $("left-panel");
    var layers = name === "elements";
    if (lp) lp.classList.toggle("sl-panel-off", !layers);
    if (rp) rp.classList.toggle("sl-panel-off", layers);
    var ph = $("sl-power-host");
    if (ph) ph.classList.toggle("sl-panel-off", layers || name !== "laser");
    if (!layers) {
      var tb = DOC.querySelector('#right-tabs .tab[data-tab="' + name + '"]');
      if (tb && !tb.classList.contains("active")) tb.click();
    }
    var btns = DOC.querySelectorAll("#sl-sheet-tabs .sl-panel-tab");
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle("active", btns[i].getAttribute("data-tab") === name);
    updateNavActive();
  }

  /* app.js 的 switchTab(name) 会回调这里（桌面端不经过本文件）。 */
  function setTab(name) {
    if (!DOC.body || !DOC.body.classList.contains("mobile")) return;
    if (name === "canvas") { closeSheet(); return; }
    if (name === "elements") { openSheet("panel"); selectPanelTab("elements"); return; }
    if (name === "props" || name === "laser" || name === "jog" || name === "console") {
      openSheet("panel"); selectPanelTab(name); return;
    }
    openSheet("panel"); selectPanelTab("props");
  }

  /* -------------------------------------------------------------------- sync */
  function sync() {
    state.syncQueued = false;
    var hud = $("hud-info");
    if (hud) {
      var raw = String(hud.textContent || "");
      var title = $("sl-title"), sub = $("sl-sub");
      if (raw.indexOf("个元素") >= 0) {
        var parts = raw.split(" · ");
        var name = parts.shift() || "未命名项目";
        var meta = parts.filter(function (p) { return p && !/单指|拖拽|滚轮|双指|双击/.test(p); });
        if (title) title.textContent = name;
        if (sub) sub.textContent = meta.join(" · ");
      } else {
        var docTitle = String(DOC.title || "").split(" — ")[0] || "未命名项目";
        if (docTitle.indexOf("Studio") >= 0) docTitle = "未命名项目";
        var sl = $("st-lines"), stt = $("st-time");
        if (title) title.textContent = docTitle;
        if (sub) sub.textContent = [sl ? sl.textContent : "", stt ? stt.textContent : ""].filter(Boolean).join(" · ");
      }
    }
    var send = $("btn-send");
    var running = !!send && /发送中/.test(send.textContent || "");
    bodyClass("sl-streaming", running);
    bodyClass("sl-paused", running && !!$("btn-pause") && $("btn-pause").classList.contains("active"));
    var connectBtn = $("btn-connect");
    var conn = !!connectBtn && connectBtn.classList.contains("connected");
    var stStatus = $("st-status");
    var chip = $("sl-conn-chip"), chipText = $("sl-conn-text");
    if (chip) chip.classList.toggle("connected", conn);
    if (chipText) chipText.textContent = stStatus ? (stStatus.textContent || "未连接") : (conn ? "已连接" : "未连接");
    var prog = $("sl-prog"), pos = $("sl-pos");
    var sp = $("st-progress"), spo = $("st-position"), sl = $("st-lines");
    if (prog) prog.textContent = [sl ? sl.textContent : "", sp ? sp.textContent : ""].filter(Boolean).join(" · ");
    if (pos) pos.textContent = conn && spo ? spo.textContent : "";
    var wasRunning = state.running, wasConn = state.connected;
    state.running = running; state.connected = conn;
    if (running && !wasRunning && state.sheet) closeSheet();
    if (conn && !wasConn && state.sheet === "connect") closeSheet();
  }
  function scheduleSync() {
    if (state.syncQueued) return;
    state.syncQueued = true;
    (root.requestAnimationFrame || function (f) { return setTimeout(f, 16); })(sync);
  }
  function observe() {
    if (typeof root.MutationObserver !== "function") return;
    var send = $("btn-send"), conn = $("btn-connect");
    var targets = [$("statusbar"), $("hud-info"), send ? send.parentNode : null, conn];
    var obs = new root.MutationObserver(scheduleSync);
    targets.forEach(function (t) {
      if (t && t.nodeType === 1) obs.observe(t, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
    });
  }

  /* --------------------------------------------------------------- lifecycle */
  function updateIme() {
    var h = root.innerHeight || 0;
    if (h > state.maxH) state.maxH = h;
    var open = state.maxH > 0 && h > 0 && h < state.maxH * 0.8;
    bodyClass("sl-ime-open", open);
  }
  function applyMobileClass() {
    if (!DOC.body) return;
    var mobile = isMobile();
    DOC.body.classList.toggle("mobile", mobile);
    relocate(mobile);
    updateIme();
  }

  function init() {
    if (state.inited || !DOC.body) return;
    state.inited = true;
    if (!isAndroid()) {
      root.SLAndroidUI = { isMobile: isMobile, setTab: function () {}, currentTab: function () { return "canvas"; } };
      return;
    }
    DOC.body.classList.add("android");
    state.maxH = root.innerHeight || 0;
    buildChrome();
    applyMobileClass();
    observe();
    scheduleSync();
    setTimeout(scheduleSync, 400);
    setTimeout(scheduleSync, 1500);
    var m = mql();
    if (m) { if (m.addEventListener) m.addEventListener("change", applyMobileClass); else if (m.addListener) m.addListener(applyMobileClass); }
    root.addEventListener("resize", function () { applyMobileClass(); scheduleSync(); });
    root.addEventListener("orientationchange", function () {
      setTimeout(function () { state.maxH = root.innerHeight || 0; applyMobileClass(); scheduleSync(); }, 450);
    });
    DOC.addEventListener("contextmenu", function (e) {
      var t = e.target;
      if (t && t.closest && t.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
    });
  }

  root.SLAndroidUI = {
    isMobile: isMobile,
    setTab: setTab,
    currentTab: function () { return state.panelTab; },
    currentSheet: function () { return state.sheet; },
    openSheet: openSheet,
    closeSheet: closeSheet,
    sync: sync
  };

  if (DOC.readyState === "loading") DOC.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
