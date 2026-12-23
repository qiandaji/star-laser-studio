'use strict';
// Opt-in real-hardware check: drives the actual UI connect flow against the paired
// Bluetooth GRBL machine (read-only queries only; no motion, no laser).
const fs = require('fs');
const path = require('path');

async function run(win, outDir) {
  const results = { steps: [] };
  const exec = (code) => win.webContents.executeJavaScript(code, true);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const step = (name, ok, detail) => { results.steps.push({ name, ok: !!ok, detail }); console.log('[e2e-bt] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name, JSON.stringify(detail || {})); };
  async function waitFor(expr, ms, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      let v = false;
      try { v = await exec('(function(){ return !!(' + expr + '); })()'); } catch (e) { v = false; }
      if (v) return true;
      await sleep(150);
    }
    step('timeout-' + (label || expr), false, { expr });
    return false;
  }
  async function shot(name) {
    try {
      const img = await win.webContents.capturePage();
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    } catch (e) {}
  }

  await waitFor("window.SL && SL.App && SL.App.ports && document.querySelector('#port-select') && document.querySelector('#port-select').options.length > 0", 20000, 'boot');
  const ports = await exec("SL.App.ports.map(p => ({path:p.path, kind:p.kind}))");
  step('ports', Array.isArray(ports) && ports.length > 0, { ports: (ports || []).map(p => p.path) });

  const picked = await exec([
    "(function(){",
    "  var sel = document.querySelector('#port-select');",
    "  var opt = Array.prototype.slice.call(sel.options).filter(function(o){ return /doiot|SPP/i.test(o.value) && o.value !== 'MOCK'; })[0];",
    "  if (!opt) return null;",
    "  sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true }));",
    "  setTimeout(function(){ document.querySelector('#btn-connect').click(); }, 50);",
    "  return opt.value;",
    "})()"
  ].join('\n'));
  step('select-bt-port', !!picked, { path: picked });
  if (!picked) { finish(results, outDir); return; }

  const modal = await waitFor("document.querySelector('.sl-modal') && document.querySelector('.sl-modal').textContent.indexOf('连接蓝牙串口') >= 0", 5000, 'bt-confirm');
  if (modal) {
    const txt = await exec("document.querySelector('.sl-modal').textContent");
    await shot('00-bt-confirm');
    step('bt-confirm-shown', true, { text: txt.slice(0, 120) });
    await exec("document.querySelector('.sl-modal .sl-btn-primary').click()");
  }

  const ready = await waitFor('SL.App.grblReady === true', 20000, 'grbl-ready');
  const st = await exec("({connected: SL.App.connected, ready: SL.App.grblReady, handshaking: SL.App.handshaking, version: SL.App.grblVersion, msg: (document.querySelector('#st-msg')||{}).textContent, settings: Object.keys(SL.App.grblSettings||{}).length, status: SL.App.status && SL.App.status.state, wpos: SL.App.status && SL.App.status.mpos})");
  step('grbl-handshake', ready && st.connected && st.ready, st);
  await sleep(900);
  await shot('01-bt-connected');

  const real = await exec("({keys: Object.keys(SL.App.grblSettings||{}).length, s30: SL.App.grblSettings['$30'], s31: SL.App.grblSettings['$31'], s110: SL.App.grblSettings['$110'], s120: SL.App.grblSettings['$120'], version: SL.App.grblVersion, status: SL.App.status && SL.App.status.state})");
  step('grbl-settings-read', real.keys >= 20, real);

  // safe read-only query through the live serial transport
  const q = await exec("(function(){ SL.App.grbl.send('$G'); return true; })()");
  await sleep(700);
  const logTail = await exec("(function(){ var el = document.querySelector('#console-output') || document.querySelector('#console-log'); return el ? el.textContent.slice(-300) : ''; })()");
  step('query-gcode-settings', /GC:/.test(logTail), { tail: logTail });
  await shot('02-bt-queried');

  // Opt-in live motion check: low-power frame preview on the real machine (STARLASER_E2E_BT_MOTION=1).
  if (process.env.STARLASER_E2E_BT_MOTION === '1') {
    await exec("SL.App.addText()");
    await sleep(500);
    await exec("(() => { const ta = document.getElementById('prop-text'); if (!ta) return false; ta.value = 'I'; ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()");
    await sleep(1500);
    const beforeMotion = await exec("({streaming: SL.App.streaming, ready: SL.App.grblReady, focus: SL.App.focusOn})");
    const t0 = Date.now();
    await exec("SL.App.framePreview()");
    const modalText = await exec("(document.querySelector('.sl-modal') ? document.querySelector('.sl-modal').textContent : null)");
    const started = await waitFor('SL.App.streaming === true', 5000, 'frame-started');
    const finished = await waitFor('SL.App.streaming === false', 30000, 'frame-finished');
    const ms = Date.now() - t0;
    const tail = await exec("(function(){ var el = document.querySelector('#console-output') || document.querySelector('#console-log'); return el ? el.textContent.slice(-400) : ''; })()");
    const after = await exec("({streaming: SL.App.streaming, state: SL.App.status && SL.App.status.state, msg: (document.querySelector('#st-msg') || {}).textContent})");
    step('frame-preview-completes-on-real-machine', started && finished && modalText === null && /预览完成/.test(tail), { beforeMotion, modalText, started, finished, ms, after, tail: tail.slice(-180) });
    await shot('03-bt-frame');
    await exec("SL.State.getDoc().elements.slice().forEach(function(e){ SL.State.removeElement(e.id); })");
    await sleep(300);
  }

  await exec("document.querySelector('#btn-connect').click()");
  const off = await waitFor('SL.App.connected === false', 5000, 'disconnect');
  step('disconnect', off, {});
  await sleep(400);
  finish(results, outDir);
}

function finish(results, outDir) {
  try { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2)); } catch (e) {}
  const fails = results.steps.filter((s) => !s.ok).length;
  console.log('[e2e-bt] DONE pass=' + (results.steps.length - fails) + ' fail=' + fails);
}

module.exports = { run };