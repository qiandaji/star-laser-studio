# 星光激光雕刻 · Android 版（StarLaser Studio for Android）

将桌面项目 **星光 4N6.5 激光雕刻控制软件（StarLaser Studio，Electron）** 的全部功能移植到 Android：
复用桌面版纯 JS 渲染器与 G-code 生成管线（原样内嵌在 WebView，无构建步骤），用 Kotlin 原生桥替换 Electron IPC，
提供蓝牙 SPP 串口、字体整形/字体导入、项目与设置本地存储、系统文件选择器（SAF）以及触屏交互。

- 安装包：`dist/star-laser-android-1.0.0.apk`（约 759 KB，minSdk 26 / Android 8.0+，已签名可直接侧载），也可在 [GitHub Releases](https://github.com/qiandaji/star-laser-studio/releases) 下载
- 应用名：星光激光雕刻（包名 `com.starlaser.studio`，版本 1.0.0）
- 截图：`docs/screenshots/`

## 安装

```bash
adb install dist/star-laser-android-1.0.0.apk
# 或把 APK 拷到手机，用文件管理器点击安装（需允许「安装未知应用」）
```

首次启动会弹出「附近设备」权限请求（Android 12+ 的 `BLUETOOTH_CONNECT`/`BLUETOOTH_SCAN`；Android 11 及以下为位置权限），
用于列出已配对的蓝牙模块。拒绝后仍可使用「模拟 GRBL」与全部编辑/导出功能。

## 连接真实激光雕刻机（蓝牙 SPP）

1. 在手机系统蓝牙中与雕刻机的蓝牙模块配对（常见为 HC-05 / HC-06 / CH340-BT 等 SPP 模块）。
2. 打开本应用，点顶栏右侧的「未连接」状态胶囊打开连接抽屉；抽屉里点「蓝牙设置」跳到系统已连接设备页面完成配对后返回，再点「刷新设备列表」。
3. 在「设备」下拉中选择 `BT:XX:XX:… 设备名`，波特率一般选 `115200`（与 GRBL 固件一致）。
4. 点「连接」。连接成功后抽屉会自动关闭，顶栏状态变为「空闲」，底部操作栏即可用「开始雕刻 / 预览区域 / 对焦」（开始后变为「暂停 / 继续 / 停止」）。
5. 无需硬件时，设备选「模拟 GRBL（无需硬件）」即可在手机上体验完整流程（含 G-code 流式发送与暂停/继续/停止）。

## Android 触屏界面

手机竖屏（宽度 ≤ 1000px）不照搬桌面三栏，而是重新排成单手可操作的布局：

- **顶栏**：左侧 ☰ 打开菜单抽屉；中间是项目名和「元素数 · G-code 行数 · 预计时间」；右侧连接状态胶囊（点它打开连接抽屉）。
- **底部操作栏**：一行进度/坐标 + 主操作大按钮（开始雕刻 / 区域预览 / 对焦；雕刻中切换为 暂停 / 继续 / 停止，当前可用的操作高亮）。
- **底部导航**：**Jog**（直达面板抽屉的 Jog 页）、**添加**（添加文字、导入图片/SVG/G-code/字体，以及保存项目/项目库/导出 G-code/显示刀路/模拟 GRBL）、**激光**（直达面板抽屉的激光页，顶部带功率滑块）、**面板**（属性 / 元素 / 激光 / Jog / 控制台，记住上次页签）。菜单在顶栏 ☰，连接在顶栏状态胶囊，底部不再重复放这两个入口。
- 所有面板都是底部抽屉：拖动式滚动，点遮罩或 × 关闭；抽屉停在底部导航之上，切换 Jog / 添加 / 激光 / 面板 无需先关闭抽屉；键盘弹出时抽屉自动上移并隐藏顶栏/底栏，不会遮挡输入框。
- 画布保持全宽：单指拖动元素/手柄缩放，双指捏合缩放，双击文字进入编辑（自动打开属性抽屉并选中文本）。
- 横屏（高度 ≤ 520px）自动压缩顶栏与底部栏以获得更大的画布；宽度 > 1000px 的平板/外接屏沿用桌面三栏布局。
- 5 套配色、状态栏图标明暗同步、菜单项、对话框与桌面版一致。

> 说明：按当前需求仅实现 **蓝牙 SPP**，没有 USB 串口传输（桌面版支持 USB 串口）。

## 功能对照

| 桌面版功能 | Android 版 |
| --- | --- |
| 图片导入、灰度/二值/轮廓等栅格参数、实时烧灼模拟 | 通过系统文件选择器导入 PNG/JPG/WebP/GIF/BMP，参数面板与渲染完全一致 |
| SVG 导入（矢量转刀路） | 通过系统文件选择器导入 `.svg`，走同一条矢量解析管线 |
| G-code / .nc 加载与变换 | 通过系统文件选择器加载，元素可拖动/旋转/缩放后重算位置 |
| 可编辑文字 + 字体列表 | 系统字体（中文字体可用，8 个精选字族）+ **新增字体导入**（TTF/OTF/TTC），见下文 |
| 项目保存 / 项目库 / 收藏 / 搜索 / 导出 / 导入 | 原生 `ProjectStore`（`files/projects/*.slaser.json`，原子写），导入导出走 SAF |
| G-code 导出 | 系统「保存到…」文件选择器（默认 \.gcode 文件名，保存到用户选择的位置） |
| GRBL 1.1 控制：连接、`?` 状态、`$$` 配置读写、`$I`、`$X`、`$H`、软复位、流式发送（字符计数流控）、暂停/继续/停止 | 同左；传输层为蓝牙 SPP（RFCOMM） |
| 区域预览、对焦（低功率常亮）、测试出光 | 同左（对焦时保持屏幕常亮） |
| 功率滑块、全局/元素功率覆盖、进给/空走速度、S 最小/最大、M3/M4 模式、画布尺寸 | 同左（「面板 → 激光」，顶部带功率滑块） |
| 手动 Jog 控制、电气面板、控制台日志 | 同左（「面板」抽屉内切换「属性 / 元素 / 激光 / Jog / 控制台」） |
| 自定义按钮（保存指令、一键发送） | 同左，随应用设置持久化 |
| 5 套配色方案 | 同左；Android 额外同步状态栏/导航栏底色与图标明暗 |
| 快捷键、菜单栏 | 触屏化：菜单收进 ☰ 抽屉，去掉快捷键提示；画布支持单指拖动、双指缩放、双击文字编辑，触摸热区加大 |
| 窗口布局（左元素列表 / 中画布 / 右面板） | 手机竖屏/横屏：顶栏 + 全宽画布 + 底部操作栏/导航（Jog / 添加 / 激光 / 面板）+ 底部抽屉（☰ 菜单 / 添加 / 状态胶囊连接 / 面板）；宽度 >1000px 沿用桌面三栏 |

## 新增：字体导入

- 入口：底部导航「添加 → 导入字体」；或 ☰ 菜单「文件与项目 → 导入字体（TTF/OTF/TTC）…」；或选中文字元素后，在「面板 → 属性 → 字体」下方点「导入字体…」。
- 选取文件走系统文件选择器：支持 `.ttf` / `.otf` / `.ttc`（TTC 取第一个字族）。导入的字体存放在应用私有目录 `files/fonts/`，
  列表中显示为「导入 · 文件名」，选择该字体后立即用原生 `Paint.getTextPath`（含中文）重塑轮廓并重新生成 G-code。
- 选中使用导入字体的文字元素会出现「删除当前字体」按钮；删除后，使用该字体的文字自动回退到系统默认字体。
- 字体轮廓整形在 Kotlin 侧完成（`FontService`），导出坐标：`unitsPerEm = 1000`，y 轴向上，与桌面 `fontkit` 结果结构一致；
  结果按 (字体, 文本) LRU 缓存 32 项。

## 架构

```
star-laser-android/
├─ app/src/main/
│  ├─ AndroidManifest.xml             蓝牙权限、单 Activity（configChanges 保持 WebView 不重载）
│  ├─ java/com/starlaser/studio/
│  │  ├─ MainActivity.kt              WebView 容器、沉浸式 insets、SAF 选文件/保存、权限、JS alert/confirm/prompt、蓝牙设置跳转
│  │  ├─ JsBridge.kt                  @JavascriptInterface 调度：方法表、线程池、主线程回调、串口事件推送、锁屏常亮
│  │  ├─ BluetoothSppService.kt       经典蓝牙 SPP（RFCOMM UUID 00001101-…）：已配对设备列表、连接看门狗、读写、断开前发 M5↵
│  │  ├─ FontService.kt               系统字体 + 导入字体列表、字形轮廓整形（Path.approximate）、导入/删除
│  │  ├─ ProjectStore.kt              与桌面 project-store.js 等价的 JSON 存储（原子写、收藏、导入校验）
│  │  └─ SettingsStore.kt             应用设置原子读写
│  └─ assets/renderer/                桌面版渲染器（纯 JS，无构建）+ Android 适配
│     ├─ index.html / css/app.css / css/dialogs.css   桌面版原样（少量钩子）
│     ├─ css/android.css              触屏尺寸、顶栏/底栏/抽屉样式、安全区、横屏压缩、HUD 等适配
│     ├─ js/android-bridge.js         window.laserAPI（Promise 化，对应 preload.js 的接口形状）→ window.AndroidNative
│     ├─ js/ui/android-ui.js          移动端外壳：顶栏、底部操作栏/导航、底部抽屉（菜单/添加/连接/面板）、状态同步、IME 与横竖屏切换
│     ├─ js/preview.js                由鼠标事件改为 Pointer Events：单指拖动/缩放元素、双指捏合画布、双击编辑文字
│     ├─ js/port-utils.js             BT: 前缀识别为蓝牙设备
│     └─ js/app.js / js/**.js         桌面版业务逻辑（状态、G-code 生成、GRBL 协议、模拟 GRBL、UI 面板…）
├─ dist/star-laser-android-1.0.0.apk  发布包
└─ docs/screenshots/                  模拟器实机截图
```

**JS ⇄ 原生桥**：JS 侧 `window.laserAPI` 对所有调用返回 Promise；每次调用通过 `AndroidNative.invoke(id, method, argsJson)` 发请求，
原生在后台线程执行后用 `evaluateJavascript('window.__lnResolve(id, json)')` 回传（失败走 `__lnReject`）。
串口数据/断开/错误通过 `window.__lnEvent('serial:data'|'serial:close'|'serial:error', payload)` 推送（数据按 latin1 字符透传，与桌面一致）。
方法集合与桌面 `preload.js` 同构：`app.info`、`serial.{list,open,close,write}`、`dialog.{openImage,openGcode,openSvg,saveGcode}`、
`projects.{list,get,save,delete,setFavorite,export,import}`、`fonts.{list,shape,importFont,removeFont}`、`settings.{get,save}`、
外加 `android.openBluetoothSettings`、`android.setChrome`（状态栏配色同步）。

## 构建

前置：JDK 17、Android SDK（platform 35、build-tools 35.0.0），Gradle 使用仓库自带 wrapper（8.11.1，首次需联网下载发行包与依赖）。

```bash
cd star-laser-android
export ANDROID_HOME="$HOME/Library/Android/sdk"     # 或你的 SDK 路径；local.properties 里已有 sdk.dir
export GRADLE_USER_HOME="$PWD/../.gradle-home"       # 本机缓存（可选）
export ANDROID_USER_HOME="$PWD/../.android-home"    # 当 $HOME 不可写时用来放 debug keystore（可选）

./gradlew assembleDebug      # app/build/outputs/apk/debug/app-debug.apk（可 CDP 调试 WebView）
./gradlew assembleRelease    # app/build/outputs/apk/release/app-release.apk（沿用 Android 调试签名，便于侧载）
```

无第三方依赖（仅 Android SDK + Kotlin 标准库）。修改 `assets/renderer/` 下的 JS/CSS 后重新 `assemble*` 即可；
`local.properties` 中的 `sdk.dir` 请按本机环境修改。

## 已在 Android 14（API 34）模拟器上验证的项目

- 启动/权限流程、深色/CAD 配色与状态栏同步、配色持久化（杀进程重启后保持）、输入法（键盘）弹出不遮挡输入框。
- **新触屏布局**：顶栏同步项目名/统计/连接状态；添加抽屉 → 添加文字 → 自动弹出属性抽屉并聚焦文本框（改文本后实时重建 G-code）；连接抽屉选模拟 GRBL → 连接后抽屉自动关闭、状态胶囊变「空闲」；面板抽屉 5 个页签（属性/元素/激光带功率滑块/Jog/控制台）；菜单抽屉按分组执行命令（如打开 GRBL 配置弹窗）；开始雕刻 → 底栏切换为 暂停/继续/停止，暂停时「继续」高亮、运行中「暂停」高亮；画布拖动 (40,120)→(57.4,108.1)、双击文字进入编辑；竖屏 ↔ 横屏切换后布局与画布正确重排（横屏压缩底栏）。
- **字体整形**：新增文字（默认中文无衬线）→ 画布正确显示「星光雕刻」轮廓，生成 4879 行 G-code；
  **导入字体**（Alibaba PuHuiTi，8.5 MB TTF）→ 列表变 9 个字族、轮廓刷新为 4771 行；**删除字体** → 回退系统字体并删除文件。
- **图片**导入（SAF）→ 图片元素 + 栅格参数面板 + 实时灰阶预览 + 358628 行 G-code；**SVG** 导入（73 行矢量元素）；
  **G-code** 文件载入（4880 行）。
- **项目**：保存（输入名称弹窗 → `files/projects/<id>.slaser.json` 落盘 + Toast）、项目库（2→3 个项目、缩略图、收藏/搜索/打开/删除按钮）、
  导出（SAF 写入 `下载/<id>.slaser.json`）、导入（SAF 读回、新 UUID 入库）。
- **G-code 导出**（SAF）：写入 `下载/我的雕刻.gcode`，54962 字节 / 4879 行，内容为 `G21 G90 G54 M4/G1…`。
- **模拟 GRBL 全流程**：连接 → 空闲 → 开始雕刻确认框 → 流式发送进度 2023 → 4087 → 4879/4879「完成」，
  模拟坐标推进到 X 85.518 Y 107.957；暂停（Feed Hold）/继续/停止（软复位）状态正确。
- 菜单：GRBL 配置（$$）弹窗（未连接提示、读取/写入/导入导出）、工具菜单、帮助/关于（Android 文案）、颜色方案切换、蓝牙设置跳转。
- 原生桥契约：`serial.list/open/write/close`（蓝牙错误路径返回中文错误而不崩溃）、`fonts.list/shape`、`projects.list`、`settings.get`、`app.info`。

## 已知限制与说明

- **真实蓝牙连接 / 实机雕刻尚未在物理设备上验证**（本机模拟器没有可用的配对雕刻机）：`BluetoothSppService` 的配对设备枚举与 SPP 收发在模拟器上只走了
  错误路径；请用真机 + 4N6.5 雕刻机做一次实际连接与试刻（建议先用低功率、画小方块测试，佩戴护目镜）。
- 仅蓝牙 SPP（不支持 USB OTG 串口）；系统文件选择由 SAF 提供，应用不申请存储权限。
- 首次启动的「附近设备」权限提示来自串口列表刷新（列出已配对蓝牙设备必需）；拒绝后 `BT:` 设备不会列出，可用「模拟 GRBL」/ 编辑/导出。
- 退到后台不会断开雕刻（返回键把任务移到后台而不是销毁 Activity）；从最近任务里划掉应用或系统杀进程会断开蓝牙并停发。
- 导入的 TTC 字体只取第一个字族；导入时会校验 sfnt 文件头并尝试用系统加载，失败返回中文错误信息。
- `dist/` 与 `assembleRelease` 产物沿用 Android 调试签名（本机侧载用）；若要上架/分发，请在 `app/build.gradle.kts` 替换为你自己的正式签名。

## 截图

| 主界面（顶栏 + 全宽画布 + 底部操作栏/导航） | 添加抽屉 | 属性抽屉（文字/字体导入） |
| --- | --- | --- |
| ![](docs/screenshots/01-mobile-home.png) | ![](docs/screenshots/02-mobile-add-sheet.png) | ![](docs/screenshots/03-mobile-text-props.png) |

| 连接抽屉 | 激光面板（功率滑块） | 雕刻中 · 已暂停 |
| --- | --- | --- |
| ![](docs/screenshots/04-mobile-connect-sheet.png) | ![](docs/screenshots/05-mobile-laser-panel.png) | ![](docs/screenshots/06-mobile-streaming-paused.png) |

| 菜单抽屉 | 横屏紧凑布局 | GRBL 配置弹窗 |
| --- | --- | --- |
| ![](docs/screenshots/07-mobile-menu-sheet.png) | ![](docs/screenshots/08-landscape-compact.png) | ![](docs/screenshots/09-mobile-grbl-config.png) |
