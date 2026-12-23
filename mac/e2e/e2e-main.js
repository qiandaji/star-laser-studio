'use strict';
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(win, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const results = { steps: [], consoleErrors: [] };
  const exec = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    const file = path.join(outDir, name + '.png');
    fs.writeFileSync(file, img.toPNG());
    return file;
  };
  const step = (name, ok, detail) => {
    results.steps.push({ name, ok: !!ok, detail });
    console.log('[e2e]', ok ? 'PASS' : 'FAIL', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 600));
  };
  const waitFor = async (expr, timeoutMs, label) => {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      let v = false;
      try { v = await exec('Boolean(' + expr + ')'); } catch (e) { v = false; }
      if (v) return true;
      await sleep(150);
    }
    console.log('[e2e] timeout waiting for', label || expr);
    return false;
  };

  try {
    // 0. wait for boot
    const booted = await waitFor("document.readyState === 'complete' && window.SL && SL.App && SL.App.serial && document.getElementById('port-select').options.length > 0", 30000, 'boot');
    step('boot', booted, await exec("({scheme: document.body.dataset.scheme, ports: document.getElementById('port-select').options.length, fontsLoaded: SL.App.fontListLoaded, fontCount: SL.App.fonts.length})"));
    await sleep(600);
    await shot('00-initial');

    // 1. connect mock
    await exec("document.getElementById('port-select').value='MOCK'; document.getElementById('chk-mock').checked=true; document.getElementById('btn-connect').click();");
    const connected = await waitFor("SL.App.connected && SL.App.status && SL.App.grblReady", 6000, 'connected');
    step('connect-mock', connected, await exec("({status: document.getElementById('st-status').textContent, conn: SL.App.connected, version: SL.App.grblVersion, settingsKeys: Object.keys(SL.App.grblSettings).length, time: document.getElementById('st-time').textContent})"));

    // 1b. port diagnostics dialog
    await exec("(() => { SL.App.openPortDiagnostics(); return true; })()");
    await sleep(300);
    const diagText = await exec("(() => { const m = document.querySelector('.sl-modal'); return m ? m.textContent : ''; })()");
    step('port-diagnostics', /端口诊断/.test(diagText) && /连接状态/.test(diagText), { text: diagText.slice(0, 180) });
    await exec("(document.querySelector('.sl-modal .sl-btn-primary') || {click(){}}).click()");
    await sleep(200);

    // 2. add text + edit
    await exec("SL.App.addText()");
    await sleep(700);
    await exec("(() => { const ta = document.getElementById('prop-text'); if (!ta) return false; ta.value = '星光 Laser 4N6.5'; ta.dispatchEvent(new Event('input', {bubbles:true})); return true; })()");
    await sleep(2600);
    const textInfo = await exec("(() => { const doc = SL.State.getDoc(); const t = doc.elements.find(e => e.type === 'text'); const job = SL.App.getJob(); return { count: doc.elements.length, text: t && t.text, font: t && t.fontFamily, path: t && t.fontPath, w: t && t.widthMm, h: t && t.heightMm, jobLines: job && job.lineCount, timeMs: job && job.timeMs, errors: SL.App.jobErrors }; })()");
    step('add-text', textInfo.count === 1 && textInfo.text === '星光 Laser 4N6.5' && textInfo.jobLines > 0, textInfo);
    await shot('01-text-dark');

    // 3. add image (synthetic data URL)
    const imgRes = await exec(`(async () => {
      const c = document.createElement('canvas'); c.width = 120; c.height = 80;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0,0,120,80);
      ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(60,40,30,0,Math.PI*2); ctx.fill();
      ctx.fillStyle = '#333'; ctx.fillRect(8,8,40,14);
      const el = await SL.App.addImageFromDataURL('circle.png', c.toDataURL('image/png'));
      return true;
    })()`);
    await sleep(2500);
    const imgInfo = await exec("(() => { const doc = SL.State.getDoc(); const img = doc.elements.find(e => e.type === 'image'); const job = SL.App.getJob(); return { count: doc.elements.length, imgW: img && img.widthMm, imgH: img && img.heightMm, jobLines: job && job.lineCount, timeMs: job && job.timeMs, errors: SL.App.jobErrors }; })()");
    step('add-image', imgInfo.count === 2 && imgInfo.jobLines > 0, imgInfo);
    await shot('02-image+text-dark');

    // 3b. drag & drop an image file straight onto the canvas
    const dropStart = await exec(`(async () => {
      const c = document.createElement('canvas'); c.width = 80; c.height = 60;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 80, 60);
      ctx.fillStyle = '#000'; ctx.beginPath(); ctx.arc(40, 30, 18, 0, Math.PI*2); ctx.fill();
      const blob = await new Promise(r => c.toBlob(r, 'image/png'));
      const file = new File([blob], 'dropped.png', { type: 'image/png' });
      window.__dt = new DataTransfer(); window.__dt.items.add(file);
      const canvas = document.getElementById('preview-canvas');
      const r = canvas.getBoundingClientRect();
      window.__dropAt = [r.left + r.width * 0.62, r.top + r.height * 0.42];
      const [wx, wy] = SL.Preview.screenToWorld(window.__dropAt[0] - r.left, window.__dropAt[1] - r.top);
      const before = SL.State.getDoc().elements.length;
      window.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
      const active = document.getElementById('preview-wrap').classList.contains('drop-active');
      window.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
      window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__dt, clientX: window.__dropAt[0], clientY: window.__dropAt[1] }));
      return { before, active, wx, wy };
    })()`);
    const dropOk = await waitFor("SL.State.getDoc().elements.length === " + (dropStart.before + 1), 8000, 'drop-added');
    await sleep(1200);
    const dropInfo = await exec("(() => { const els = SL.State.getDoc().elements; const el = els[els.length - 1]; return { count: els.length, name: el.name, type: el.type, cx: el.x + el.widthMm / 2, cy: el.y - el.heightMm / 2, w: el.widthMm, h: el.heightMm, active: document.getElementById('preview-wrap').classList.contains('drop-active') }; })()");
    const dropNear = Math.abs(dropInfo.cx - dropStart.wx) < 2 && Math.abs(dropInfo.cy - dropStart.wy) < 2;
    step('drag-drop-image', !!dropOk && dropStart.active && dropInfo.type === 'image' && dropInfo.name === 'dropped' && dropNear && dropInfo.active === false, { dropStart, dropInfo, near: dropNear });
    await shot('02b-drop-image');
    // keep the dropped image light for the demo job (vector tracing)
    await exec("(() => { const els = SL.State.getDoc().elements; const d = els[els.length - 1]; SL.State.updateElement(d.id, { params: Object.assign({}, d.params, { mode: 'vector', simplifyMm: 0.3 }) }, { noHistory: true }); return true; })()");

    // 4. change parameters: choose vector mode via state and verify rebuild
    const vecInfo = await exec("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); SL.State.updateElement(img.id, { params: Object.assign({}, img.params, { mode: 'vector', simplifyMm: 0.3 }) }, { noHistory: true }); return true; })()");
    await sleep(2200);
    const vecJob = await exec("({ lines: SL.App.getJob().lineCount, errors: SL.App.jobErrors })");
    step('image-vector-mode', vecJob.lines > 0, vecJob);
    await shot('03-vector-mode-dark');

    // 5. power slider change
    await exec("(() => { const s = document.getElementById('power-slider'); s.value = '35'; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); })()");
    const pwOk = await waitFor("SL.State.getDoc().settings.powerPct === 35 && /S350\\b/.test(SL.App.getJob().gcode || '')", 15000, 'power-rebuild');
    const pwInfo = await exec("({ power: SL.State.getDoc().settings.powerPct, label: document.getElementById('power-value').textContent, hasS: /S350\\b/.test(SL.App.getJob().gcode || ''), sSamples: Array.from(new Set((SL.App.getJob().gcode || '').match(/S\\d+/g) || [])).slice(0,6), sig: SL.App.jobSettingsSig() })");
    step('power-slider', pwInfo.power === 35 && pwInfo.label === '35%' && pwInfo.hasS, pwInfo);

    // 5b. canvas shows a true simulation of the active mode/params (and reacts to changes)
    const simWait = (cond) => waitFor("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); const s = img && SL.Preview.simState(img.id); return !!(s && " + cond + "); })()", 20000, 'sim-' + cond.slice(0, 24));
    await simWait("s.state === 'ready'");
    const sim1 = await exec("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); return SL.Preview.simState(img.id); })()");
    step('sim-vector-ready', sim1 && sim1.state === 'ready' && sim1.mode === 'vector' && sim1.width > 0, sim1);
    await shot('03b-sim-vector');
    await exec("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); SL.State.updateElement(img.id, { params: Object.assign({}, img.params, { mode: 'dither', dither: 'threshold', threshold: 100, linesPerMm: 12 }) }, { noHistory: true }); return true; })()");
    await simWait("s.state === 'ready' && s.mode === 'dither'");
    const sim2 = await exec("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); return SL.Preview.simState(img.id); })()");
    step('sim-dither-threshold', sim2 && sim2.state === 'ready' && sim2.mode === 'dither' && sim2.hash !== sim1.hash, { before: { hash: sim1.hash, mode: sim1.mode, size: [sim1.width, sim1.height] }, after: { hash: sim2.hash, mode: sim2.mode, size: [sim2.width, sim2.height] } });
    await shot('03c-sim-dither');
    await exec("(() => { const s = document.getElementById('power-slider'); s.value = '15'; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); })()");
    await waitFor("SL.State.getDoc().settings.powerPct === 15", 5000, 'power-15');
    await simWait("s.state === 'ready' && s.hash !== '" + sim2.hash + "' && s.key !== '" + sim2.key.replace(/'/g, "\\'") + "'");
    const sim3 = await exec("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); return SL.Preview.simState(img.id); })()");
    step('sim-power-change', sim3 && sim3.state === 'ready' && sim3.hash !== sim2.hash && sim3.hash !== sim1.hash, { at15: sim3.hash, at35: sim2.hash, vector: sim1.hash });
    // restore vector mode + 35% power for the remaining steps
    await exec("(() => { const img = SL.State.getDoc().elements.find(e => e.type === 'image'); SL.State.updateElement(img.id, { params: Object.assign({}, img.params, { mode: 'vector', dither: 'floyd-steinberg', threshold: 128, linesPerMm: 10, simplifyMm: 0.3 }) }, { noHistory: true }); const s = document.getElementById('power-slider'); s.value = '35'; s.dispatchEvent(new Event('input', {bubbles:true})); s.dispatchEvent(new Event('change', {bubbles:true})); return true; })()");
    await waitFor("SL.State.getDoc().settings.powerPct === 35 && /S350\\b/.test(SL.App.getJob().gcode || '')", 15000, 'restore-power');
    await simWait("s.state === 'ready' && s.mode === 'vector'");
    await sleep(300);

    // 6. light scheme screenshot
    await exec("SL.App.setScheme('default')");
    await sleep(500);
    await shot('04-light');
    await exec("SL.App.setScheme('dark')");
    await sleep(300);

    // 7. save project + library
    const saved = await exec(`(async () => {
      const p = SL.State.toProject(SL.Preview.makeThumbnail(320));
      p.name = 'E2E 测试项目'; p.id = undefined;
      const res = await laserAPI.projects.save({ project: p });
      SL.State.setProjectId(res.id); SL.State.setDocName('E2E 测试项目'); SL.State.markSaved();
      return res;
    })()`);
    step('save-project', !!(saved && saved.id), saved);
    const listRes = await exec("(async () => (await laserAPI.projects.list()).map(p => ({id:p.id,name:p.name,th:!!p.thumbnail,count:p.elementCount})))()");
    step('project-list', Array.isArray(listRes) && listRes.length > 0, listRes);
    await exec("(() => { SL.ProjectLibrary.open({ onLoad: (p) => { window.__e2eLoaded = p && p.name; } }); return true; })()");
    await sleep(700);
    await shot('05-library');
    const libInfo = await exec("({ cards: document.querySelectorAll('.sl-lib-card').length, modal: !!document.querySelector('.sl-modal') })");
    step('library-open', libInfo.modal, libInfo);
    await exec("(document.querySelector('.sl-modal-close') || {click(){}}).click()");
    await sleep(300);

    // 8. send job to mock
    await exec("document.getElementById('btn-send').click()");
    await sleep(400);
    const confirmVisible = await exec("!!(document.querySelector('.sl-modal .sl-btn-primary'))");
    await shot('06-send-confirm');
    if (confirmVisible) await exec("document.querySelector('.sl-modal .sl-btn-primary').click()");
    const done = await waitFor("SL.App.streaming === false && /完成|失败|停止/.test(document.getElementById('st-msg').textContent)", 30000, 'send-finish');
    const sendInfo = await exec("({ streaming: SL.App.streaming, msg: document.getElementById('st-msg').textContent, progress: document.getElementById('st-progress').textContent, lines: document.getElementById('st-lines').textContent, status: document.getElementById('st-status').textContent })");
    step('send-mock-job', done && /完成/.test(sendInfo.msg), sendInfo);
    await shot('07-after-send');

    // 9. jog
    await exec("document.querySelector('.tab[data-tab=jog]').click()");
    await sleep(200);
    await exec("(() => { const b = [...document.querySelectorAll('.jog-pad button')].find(x => /X →/.test(x.textContent)); if (b) b.click(); })()");
    await sleep(600);
    await shot('08-jog');
    const jogLog = await exec("document.getElementById('console-log').textContent.slice(-300)");
    step('jog-command', /\$J=G91/.test(jogLog), jogLog);

    // 9b. low-power area framing preview
    const bboxInfo = await exec("SL.App.getJobBBox()");
    await exec("(() => { window.__frameSent = []; const g = SL.App.grbl; const orig = g.send.bind(g); g.send = (t) => { window.__frameSent.push(t); return orig(t); }; document.getElementById('btn-frame').click(); return true; })()");
    await sleep(60);
    const frameModal = await exec("(() => { const m = document.querySelector('.sl-modal'); return m ? m.textContent.slice(0, 200) : null; })()");
    await shot('08-frame-running');
    const frameDone = await waitFor("SL.App.streaming === false && /预览完成|失败|停止/.test(document.getElementById('st-msg').textContent)", 15000, 'frame-finish');
    const frameSent = await exec("window.__frameSent || []");
    const frameLog = await exec("document.getElementById('console-log').textContent.slice(-300)");
    const frameOk = !!bboxInfo && frameModal === null && frameSent.some(t => /^M3 S\d+/.test(t)) && frameSent.filter(t => /^G1 /.test(t)).length === 4 && frameSent.includes('M5');
    step('frame-preview', frameOk && frameDone, { bbox: bboxInfo, sent: frameSent, modal: frameModal, tail: frameLog.slice(-120) });

    // 9c. canvas size (work area) edit + restore default
    await exec("document.querySelector('.tab[data-tab=laser]').click()");
    await sleep(150);
    await exec("(() => { const r = SL.App.laserRefs; r.waW.value = '300'; r.waW.dispatchEvent(new Event('change')); r.waH.value = '150'; r.waH.dispatchEvent(new Event('change')); return true; })()");
    await sleep(250);
    const waEdited = await exec("({ wa: SL.State.getDoc().settings.workArea, workW: SL.Preview.workW, workH: SL.Preview.workH })");
    await shot('09-canvas-300x150');
    await exec("(() => { const b = [...document.querySelectorAll('#tab-laser button')].find(x => /恢复默认画布/.test(x.textContent)); if (b) b.click(); return true; })()");
    await sleep(250);
    const waReset = await exec("({ wa: SL.State.getDoc().settings.workArea, workW: SL.Preview.workW, workH: SL.Preview.workH, inputW: SL.App.laserRefs.waW.value, inputH: SL.App.laserRefs.waH.value })");
    const waOk = waEdited.wa.w === 300 && waEdited.wa.h === 150 && waEdited.workW === 300 && waEdited.workH === 150 && waReset.wa.w === 200 && waReset.wa.h === 200 && waReset.workW === 200 && waReset.workH === 200 && waReset.inputW === '200' && waReset.inputH === '200';
    step('canvas-size-edit-reset', waOk, { edited: waEdited, reset: waReset });
    await exec("document.querySelector('.tab[data-tab=props]').click()");

    // 10. GRBL config dialog
    await exec("(() => { SL.App.openGrblConfig(); return true; })()");
    await sleep(600);
    await shot('09-grbl-config');
    const cfgInfo = await exec("({ modal: !!document.querySelector('.sl-modal'), rows: document.querySelectorAll('.sl-modal tbody tr').length || document.querySelectorAll('.sl-modal .sl-cfg-row').length || document.querySelectorAll('.sl-modal input').length })");
    step('grbl-config-open', cfgInfo.modal, cfgInfo);
    await exec("(document.querySelector('.sl-modal-close') || {click(){}}).click()");
    await sleep(300);

    // 11. console tab
    await exec("document.querySelector('.tab[data-tab=console]').click()");
    await sleep(300);
    await shot('10-console');

    // 12. click canvas text selection & drag smoke via state
    const undoOk = await exec(`(() => {
      const img = SL.State.getDoc().elements.find(e => e.type === 'image');
      const x0 = img.x;
      SL.State.updateElement(img.id, { x: x0 + 7 });
      const x1 = SL.State.getElement(img.id).x;
      SL.State.undo();
      const x2 = SL.State.getElement(img.id).x;
      SL.State.redo();
      const x3 = SL.State.getElement(img.id).x;
      SL.State.undo();
      return { x0, x1, x2, x3 };
    })()`);
    step('undo-redo', undoOk.x1 === undoOk.x0 + 7 && undoOk.x2 === undoOk.x0 && undoOk.x3 === undoOk.x0 + 7, undoOk);
    await sleep(600);

    // 13. focus (laser always-on) toggle + safety lock on other actions
    await exec("(() => { window.__focusSent = []; const g = SL.App.grbl; if (!g.__focusWrapped) { const orig = g.send.bind(g); g.send = (t) => { window.__focusSent.push(t); return orig(t); }; g.__focusWrapped = true; } document.getElementById('btn-focus').click(); return true; })()");
    await sleep(350);
    await shot('11-focus-confirm');
    const focusModal = await exec("(() => { const m = document.querySelector('.sl-modal'); return m ? m.textContent.slice(0, 300) : null; })()");
    await exec("(document.querySelector('.sl-modal .sl-btn-danger') || {click(){}}).click()");
    await waitFor("SL.App.focusOn === true", 4000, 'focus-on');
    const focusOnInfo = await exec("({ focusOn: SL.App.focusOn, btn: document.getElementById('btn-focus').textContent, sendDisabled: document.getElementById('btn-send').disabled, hint: document.getElementById('focus-state-hint').textContent.slice(0, 80) })");
    await shot('11-focus-on');
    await exec("document.getElementById('btn-focus').click()");
    await waitFor("SL.App.focusOn === false", 4000, 'focus-off');
    await sleep(200);
    const focusSent = await exec("window.__focusSent || []");
    const focusInfo = { modal: focusModal, on: focusOnInfo, sent: focusSent, focusOnAfter: await exec('SL.App.focusOn') };
    step('focus-toggle', /对焦常亮/.test(focusModal || '') && focusOnInfo.focusOn === true && focusOnInfo.sendDisabled === true && focusSent.some(t => /^M3 S\d+/.test(t)) && focusSent.includes('M5') && focusInfo.focusOnAfter === false, focusInfo);

    // 14. work origin set (G54 persisted) + return to work origin
    await exec("document.querySelector('.tab[data-tab=jog]').click()");
    await sleep(250);
    await exec("(() => { window.__originSent = []; window.__focusSent = []; const b = [...document.querySelectorAll('.jog-panel button, #tab-jog button, .tab-panel button')].find(x => /设当前位置为工作原点/.test(x.textContent)); if (b) b.click(); return !!b; })()");
    await sleep(350);
    const originModal = await exec("(() => { const m = document.querySelector('.sl-modal'); return m ? m.textContent.slice(0, 300) : null; })()");
    await shot('12-origin-confirm');
    await exec("(document.querySelector('.sl-modal .sl-btn-primary') || {click(){}}).click()");
    await waitFor("/已设置工作原点|已设工作原点/.test(document.getElementById('console-log').textContent)", 8000, 'origin-set');
    const originSent = await exec("window.__focusSent || []");
    const originModalOk = /设置工作原点/.test(originModal || '') && /G10 P1 L20 X0 Y0/.test(originModal || '');
    const seq = ['G21', 'G90', 'G92.1', 'G10 P1 L20 X0 Y0', 'G54'];
    const seqOk = seq.every(c => originSent.includes(c));
    const wpCheck = await exec("SL.Grbl.workPosition({ mpos: [15.309, 11.306, 0] }, [15.313, 11.31, 0]).map(v => Math.round(v * 1000) / 1000)");
    const originInfo = { modal: originModal, sent: originSent, seqOk, wpCheck, msg: await exec("document.getElementById('st-msg').textContent") };
    step('set-work-origin', originModalOk && seqOk && Math.abs(wpCheck[0]) < 0.01 && Math.abs(wpCheck[1]) < 0.01, originInfo);

    await exec("document.querySelector('.tab[data-tab=jog]').click()");
    await sleep(200);
    await exec("(() => { window.__focusSent = []; const b = [...document.querySelectorAll('button')].find(x => /回到工作原点/.test(x.textContent)); if (b) b.click(); return !!b; })()");
    await waitFor("window.__focusSent.some(t => /^G0 X0 Y0/.test(t))", 5000, 'go-origin');
    const goSent = await exec("window.__focusSent || []");
    step('go-work-origin', goSent.includes('G90') && goSent.some(t => /^G0 X0 Y0/.test(t)), { sent: goSent });
    await sleep(400);

    // final state dump
    results.final = await exec("({ elements: SL.State.getDoc().elements.map(e => ({type:e.type,name:e.name,w:e.widthMm,h:e.heightMm,x:e.x,y:e.y})), jobLines: SL.App.getJob().lineCount, time: document.getElementById('st-time').textContent, msg: document.getElementById('st-msg').textContent })");
  } catch (e) {
    results.error = e && e.stack || String(e);
    console.error('[e2e] fatal', e);
  }
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  return results;
}

module.exports = { run };