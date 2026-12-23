# StarLaser Studio — 架构与接口契约 (frozen seam)

Electron 桌面应用（macOS），仿 LaserGRBL 界面与操作逻辑，面向 星光4N6.5 (GRBL 1.1) 蓝牙/串口激光雕刻机。

## 运行与目录
- `npm start` → Electron 主进程 `main.js`；渲染层 `renderer/index.html`（无构建步骤，classic scripts 按顺序加载）。
- 测试：`npm test` = `node --test tests/*.test.js`（Node 24：工作区 `.tools/node-v24.22.3-darwin-arm64/bin`）。
- 环境变量 `STARLASER_USER_DATA` 可覆盖 Electron userData 目录（沙箱/测试用）。
- 依赖（已装在 node_modules）：electron@45.8.2、serialport@13.0.0、fontkit@2。

## 约定
- 渲染层全局命名空间 `window.SL`。每个模块用如下 UMD 包装，浏览器挂到 `SL`，Node 测试 `require` 返回同一对象：
```js
(function (root, factory) {
  const mod = factory(root);
  if (typeof module === 'object' && module.exports) { module.exports = mod; }
  else { root.SL = root.SL || {}; Object.assign(root.SL, mod); }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) { 'use strict';
  // ...
  return { /* exports */ };
});
```
- 坐标：世界坐标 mm，原点左下 (0,0)，X 向右，Y 向上（GRBL 惯例）。元素本地坐标：原点为元素左上角，X 向右，Y 向下（本地 0..widthMm, 0..heightMm），由 Lead 的 `SL.Transform.applyOps` 做旋转/平移/翻转 Y。
- toolpath `ops` 统一格式：`{t:'move', x, y}`（G0 空走）或 `{t:'line', x, y, p, f?, pw?}`（G1 出光；p=0..1 相对强度；f=进给 mm/min 覆盖；pw=功率百分比覆盖 0..100）。
- 引擎返回 `{ops, bbox:{x0,y0,x1,y1}, stats}`。
- 功率映射：`S = round(sMin + (sMax - sMin) * (pw/100) * p)`，pw 缺省用全局 `powerPct`。

## 主进程 IPC（`preload.js` 暴露 `window.laserAPI`）
```js
window.laserAPI = {
  app: { info(): Promise<{name,version,platform,userData}> },
  serial: {
    list(): Promise<Array<{path, manufacturer?, serialNumber?, vendorId?, productId?}>>,
    open({path, baudRate}): Promise<{ok, error?}>,
    close(): Promise<{ok}>,
    write({text} | {bytes:number[]}): Promise<{ok, error?}>,
    onData(cb(chunk:string)): unsubscribe,   // latin1 解码，保留实时字节
    onClose(cb()): unsubscribe,
  },
  dialog: {
    openImage(): Promise<{name, dataUrl}|null>,      // png/jpg/bmp/gif/webp
    openGcode(): Promise<{name, text}|null>,
    openSvg(): Promise<{name, text}|null>,
    saveGcode({text, defaultName}): Promise<{path}|null>,
  },
  projects: {
    list(): Promise<Array<{id, name, updatedAt, createdAt, favorite, thumbnail, elementCount, size}>>,
    get({id}): Promise<project>,
    save({project}): Promise<{id, updatedAt}>,
    delete({id}): Promise<{ok}>,
    setFavorite({id, favorite}): Promise<{ok}>,
    export({id}): Promise<{path}|null>,
    import(): Promise<project|null>,
  },
  fonts: {
    list(): Promise<{families:[{family, path|null}], count}>,
    shape({text, fontPath}): Promise<Shaped>,  // 见下
  },
  settings: { get(): Promise<object>, save({settings}): Promise<{ok}> },
  gcode: { saveAs({text, defaultName}) }  // 同 dialog.saveGcode
};
```

### `fonts:shape` 结果（main font-service 用 fontkit 生成）
```js
{ ok:true, unitsPerEm, ascent, descent, lineGap,
  lines: [ { glyphs: [ { commands: Array<['M',x,y]|['L',x,y]|['Q',cx,cy,x,y]|['C',x1,y1,x2,y2,x,y]|['Z']>, advance:number } ] } ] }
// 故障：{ ok:false, error:string }
```
坐标是字体单位，y 向上；每个 glyph 的 commands 相对于 glyph 原点；按顺序累加 advance 排布。

## 渲染层模块与导出
### 串口客户端（Lead）`renderer/js/serial-client.js` → `SL.SerialClient`
- 实现 transport 接口：`connect(path, baudRate)`, `close()`, `write(text)`, `writeBytes(bytes)`, `onData(cb)`, `onClose(cb)`。
- path === `'MOCK'` 时使用 `new SL.MockGrblTransport()`（由 grbl 子代理提供）。

### A. `renderer/js/grbl.js` → `SL.Grbl`；`renderer/js/mock-grbl.js` → `SL.MockGrblTransport`
```js
SL.Grbl = {
  parseStatus(line) -> {state, mpos, wpos, fs:{feed,spindle}, ov:{feed,rapid,spindle}, pins?, wco?} | null,
  parseLine(line) -> {type:'ok'|'error'|'alarm'|'message'|'help'|'status'|'banner'|'config'|'other', ...},
  parseConfigLine(line) -> {key:number, value:string, raw} | null,   // '$30=1000'
  errorText(code) -> string /*中文*/, alarmText(code) -> string /*中文*/,
  OVERRIDES: {feedReset:0x90, feedMinus:0x91, feedPlus:0x92, rapidReset:0x93, rapidMinus:0x94, rapidPlus:0x95, spindleReset:0x96, spindleMinus:0x97, spindlePlus:0x98},
  GrblClient: class {
    constructor(transport, handlers = {})  // handlers: onLine, onStatus, onOk, onError, onAlarm, onMessage, onBanner, onConfig, onGcode?, onClose
    feed(chunk)          // 分帧 \r\n，逐行解析并更新 this.settings (Map/obj $N->value), this.state{status, version, connected}
    send(text)           // transport.write（补 \n）
    sendRealtime(byte)   // transport.writeBytes([byte])；也可传名称 'status'|'feedHold'|'resume'|'reset'
    requestStatus(), requestConfig(), unlock(), home(), softReset(), feedHold(), resume(), override(name)
    isBannerLine(line), parseStatus...
  },
  StreamSender: class {
    constructor(client, opts={})  // opts: onProgress({sent,total,line,state}), onFinish({ok,cancelled?,error?})
    start(lines: string[] | string) -> Promise<{ok:boolean, sent, cancelled?, error?}>
    pause()  // 发送 '!' (feed hold) 并停止发送后续行
    resume() // 发送 '~' 并恢复发送
    cancel() // 软复位 0x18，清空队列；start promise 返回 {ok:false, cancelled:true}
    running:boolean, sent, total
  }
};
class SL.MockGrblTransport { // 接口同 SerialClient transport： connect(), close(), write(), writeBytes(), onData(cb), onClose(cb)
  constructor(opts={}) // opts: {latencyMs=2, banner='Grbl 1.1f [\'$\' for help]'}
}
```
流控：GRBL 1.1 字符计数，最多 127 字节 in-flight（默认窗口 120），收到 `ok`/`error` 释放对应行；`error:N`/`ALARM:N` 中止并 resolve `{ok:false,error}`。所有响应文本以 `\r\n` 结尾；解析器需容忍分片。

### B. G-code 管线 `renderer/js/gcode/*.js`
```js
SL.Raster.generate(imageData, params) -> {ops, bbox, stats}   // imageData:{width,height,data:RGBA}; params:{widthMm,heightMm,mode:'line'|'dither'|'vector',direction:'horizontal'|'vertical'|'diagonal',linesPerMm=10,dither='floyd-steinberg'|'atkinson'|'threshold'|'ordered',threshold=128,invert=false,brightness=0,contrast=0,gamma=1,bidirectional=true,simplifyMm=0.2}
SL.TextEngine.generate(shaped, params) -> {ops, bbox, stats, widthMm, heightMm}  // params:{sizeMm=10,mode:'fill'|'outline',fillSpacingMm=0.1,letterSpacingMm=0,lineHeight=1.2,align:'left'|'center'|'right'}
SL.SvgImport.parse(svgText, {widthMm?, heightMm?} = {}) -> {ops, bbox, widthMm, heightMm, stats, warnings}
SL.GcodeEmitter.emit(ops, settings) -> {gcode, lines, lineCount, timeMs, stats}  // settings:{sMin=0,sMax=1000,powerPct=80,feed=1000,travelFeed=3000,laserOn='M4',laserOff='M5',returnToOrigin=false}
SL.GcodeParser.parse(text) -> {ops, bbox, lines, timeMs, warnings},  SL.GcodeParser.estimateTime(text)
```
- `Raster`：line 模式逐行灰度（p=亮度反相），dither 模式 1-bit 抖动后实心 span，vector 模式对二值图做轮廓追踪 + 简化。透明像素按白底。
- `TextEngine`：消费 `fonts:shape` 结果；Q/C 展平(容差约 0.02mm)；fill 扫描线奇偶规则填充（横线间距 fillSpacingMm），outline 沿字形轮廓走线。输出本地坐标原点为文本块左上角，宽度=最大行 advance，高度=行数*lineHeight*sizeMm（基线定位 ascent）。
- `SvgImport`：支持 path(M/L/H/V/C/S/Q/T/A/Z, 相对命令)、rect/circle/ellipse/line/polyline/polygon、transform(translate/scale/matrix/rotate)，输出 p=1 描边线。
- `GcodeEmitter`：输出 `G21`,`G90`，首段加 `M4`/`M3`，G0 空走 `G0 X.. Y..`，G1 出光 `G1 X.. Y.. S.. F..`（F/S 变化时才写，或每行写，两者皆可；数值 X/Y 3 位小数），结尾 `M5`，`returnToOrigin` 时 `G0 X0 Y0`。`timeMs` 按距离/进给计算（G1 用 F 或 feed，G0 用 travelFeed）。
- `GcodeParser`：解析 G0/G1/G90/G91/G20/G21/G92/F/S/M3/M4/M5；无法解析的（弧线）记 warning 并跳过；ops 中 p = S/sMax（max S 归一）。

### C. 主进程服务（由 `main.js` 引用）
```js
// font-service.js
module.exports = { listFonts({force=false}={}) -> {ok, families:[{family, path:null|string}], count}, shapeText({text, fontPath}) -> Shaped, invalidate() }
// project-store.js
module.exports = class ProjectStore { constructor(dir); list(); get(id); save(project) -> {id, updatedAt}; delete(id); setFavorite(id, favorite); export(id, destPath); import(filePath) }
// settings-store.js
module.exports = class SettingsStore { constructor(filePath); get(); save(obj); patch(obj) }
```
- 字体目录：`/System/Library/Fonts`(递归)、`/System/Library/Fonts/Supplemental`、`/Library/Fonts`、`~/Library/Fonts`、AssetsV2 字体目录(若存在)；fontkit openSync 读 familyName；再合并 macOS AppKit 字体家族列表（`osascript -l JavaScript`，无 path 的 family 给 path:null）；过滤 `.` 开头内部家族；缓存到 userData/fonts-cache.json。
- ProjectStore 文件：`<dir>/<id>.slaser.json`，保存原子写；list 不含内嵌大字段（thumbnail 可含 dataURL 缩略图）。

### D. 对话框/面板 UI（`renderer/js/ui/*.js` + `renderer/css/dialogs.css`）
```js
SL.ProjectLibrary.open({ onLoad(project) })   // 模态：项目库（搜索/收藏筛选/打开/删除/导出/导入）
SL.GrblConfigDialog.open({ settings, connected, onWrite(key,value), onReadAll(), onImport(settingsObj), onExport(settingsObj) })  // 模态：GRBL $$ 配置
SL.CustomButtonsPanel.render(container, { getButtons(), setButtons(list), send(text) })  // 右栏自定义按钮面板
```
- 复用 `SL.UIKit.modal({title,width})` → `{overlay, dialog, body, close()}`；`SL.UIKit.toast(msg)`；`SL.UIKit.confirm(msg)`；样式变量见 app.css（--bg,--panel,--panel-2,--border,--text,--muted,--accent,--danger,--ok）。

## 文档模型（Lead `state.js`）
```js
project = { id?, name, version:1, thumbnail?, updatedAt?, elements:[Element], settings:{...}, view? }
Element(image) = { id, type:'image', name, dataUrl, widthPx, heightPx, x, y, widthMm, heightMm, rotation:0, flipH:false, flipV:false, visible:true,
  params:{mode:'line', direction:'horizontal', linesPerMm:10, dither:'floyd-steinberg', threshold:128, invert:false, brightness:0, contrast:0, gamma:1, bidirectional:true, simplifyMm:0.2},
  power:null|number, feed:null|number }
Element(text) = { id, type:'text', name, text, fontFamily, fontPath, sizeMm:10, x, y, rotation:0, letterSpacingMm:0, lineHeight:1.2, align:'left', mode:'fill', fillSpacingMm:0.1, power:null, feed:null, visible:true, color? }
Element(gcode) = { id, type:'gcode', name, gcode, x, y, rotation:0, widthMm?, heightMm?, power:null, feed:null, visible:true }
global settings = { powerPct:80, sMin:0, sMax:1000, feed:1000, travelFeed:3000, laserOn:'M4', laserOff:'M5', origin:'bottom-left', workArea:{w:200,h:200}, returnToOrigin:false }
```
- 本地→世界变换（Lead）：本地 (lx,ly) → 世界未旋转：(x + (flipH? w-lx : lx), y - (flipV? h-ly : ly))；再绕元素中心 (x+w/2, y-h/2) 旋转 -rotation°（rotation 为屏幕顺时针角度）。

## 子代理边界（互不重叠）
- A：`renderer/js/grbl.js`, `renderer/js/mock-grbl.js`, `tests/grbl.test.js`
- B：`renderer/js/gcode/*`, `tests/gcode.test.js`
- C：`font-service.js`, `project-store.js`, `settings-store.js`, `tests/services.test.js`
- D：`renderer/js/ui/library.js`, `renderer/js/ui/grbl-config.js`, `renderer/js/ui/custom-buttons.js`, `renderer/css/dialogs.css`, `tests/ui-dialogs.test.js`（可选 DOM 静态检查）
- Lead：`main.js`, `preload.js`, `renderer/index.html`, `renderer/css/app.css`, `renderer/js/{state,serial-client,ui-kit,preview,app}.js`, `docs/`, `package.json`
