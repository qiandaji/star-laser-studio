# 星光 4N6.5 激光雕刻控制软件 · StarLaser Studio

面向 **星光 4N6.5 蓝牙激光雕刻机（GRBL 1.1）** 的本机控制软件（操作逻辑参考 LaserGRBL），
同一仓库同时提供 **macOS 版**（Electron 桌面应用）与 **Android 版**（原生 Kotlin + WebView）。

## 下载安装（GitHub Releases）

进入 **[Releases](https://github.com/qiandaji/star-laser-studio/releases/latest)** 下载：

| 平台 | 文件 | 要求 |
| --- | --- | --- |
| macOS（Apple Silicon） | [StarLaser-Studio-1.0.0-mac-arm64.zip](https://github.com/qiandaji/star-laser-studio/releases/download/v1.0.0/StarLaser-Studio-1.0.0-mac-arm64.zip)（约 119 MB） | macOS 13+，M 系列芯片（Intel 不支持） |
| Android | [star-laser-android-1.0.0.apk](https://github.com/qiandaji/star-laser-studio/releases/download/v1.0.0/star-laser-android-1.0.0.apk)（约 0.76 MB） | Android 8.0+（minSdk 26），支持蓝牙 SPP |

校验值见 [SHA256SUMS.txt](https://github.com/qiandaji/star-laser-studio/releases/download/v1.0.0/SHA256SUMS.txt)。

### macOS 安装

1. 解压 zip，把 `StarLaser Studio.app` 拖进「应用程序」。
2. 该构建为 **ad-hoc 签名、未经过 Apple 公证**。首次打开请右键点图标 →「打开」→ 再点「打开」；
   仍被拦下时在终端执行：
   ```bash
   xattr -dr com.apple.quarantine "/Applications/StarLaser Studio.app"
   ```
3. 蓝牙连接走系统已配对的 SPP 模块（HF 蓝牙串口），USB 连接走串口。

### Android 安装

1. 把 APK 拷到手机点击安装（需允许「安装未知应用」），或 `adb install star-laser-android-1.0.0.apk`。
2. 首次启动会请求「附近设备」权限（Android 12+），用于列出已配对的蓝牙模块；拒绝后仍可用「模拟 GRBL」与全部编辑/导出功能。
3. 更多说明见 [android/README.md](android/README.md)。

> 无硬件体验：两端都内置 **模拟 GRBL**，可选择它体验完整流程（含 G-code 流式发送、暂停/继续/停止）。

## 功能

- **图片雕刻**：导入 PNG/JPG/WebP/GIF/BMP，灰度/二值/轮廓等模式，阈值/亮度/对比度/Gamma/抖动算法，实时烧灼预览。
- **SVG 矢量**：导入 `.svg` 矢量转刀路。
- **G-code / .nc**：加载后可作为元素拖动/旋转/缩放并重算位置，支持导出 G-code。
- **可编辑文字**：系统字族 + **字体导入**（TTF/OTF/TTC）；Android 版由原生 `Paint.getTextPath` 整形（支持中文），macOS 版用 fontkit。
- **项目库**：保存 / 打开 / 搜索 / 收藏 / 删除 / 导入导出项目（`.slaser.json`）。
- **GRBL 1.1 控制**：连接、`?` 状态、`$$` 配置读写、`$I`、`$G`、`$X`、`$H`、软复位、字符计数流式发送（暂停/继续/停止）。
- **激光控制**：区域预览、对焦（低功率常亮）、测试出光、功率滑块、S 最小/最大、M3/M4 模式、进给/空走速度、画布尺寸。
- **手动 Jog**、控制台日志、自定义按钮、5 套配色方案。
- 画布支持拖动/缩放/旋转元素；Android 版触屏优化（单指拖动、双指缩放、双击编辑文字，底部 Jog / 添加 / 激光 / 面板 导航与底部抽屉）。

| Android 主界面 | 添加抽屉 | 属性抽屉 | 激光面板 |
| --- | --- | --- | --- |
| ![](android/docs/screenshots/01-mobile-home.png) | ![](android/docs/screenshots/02-mobile-add-sheet.png) | ![](android/docs/screenshots/03-mobile-text-props.png) | ![](android/docs/screenshots/05-mobile-laser-panel.png) |

更多截图见 [android/docs/screenshots](android/docs/screenshots)。

## 仓库结构

```
.
├─ mac/       macOS 桌面版（Electron，本机控制软件；含 USB 串口 + 蓝牙 SPP 桥）
└─ android/   Android 版（Kotlin 原生桥 + 复用的桌面渲染器 WebView）
```

- [mac/README.md](mac/README.md) · [mac/docs/ARCHITECTURE.md](mac/docs/ARCHITECTURE.md)
- [android/README.md](android/README.md) · 架构与 JS ⇄ 原生桥说明

两端共用同一套渲染器（状态、G-code 生成、GRBL 协议、模拟 GRBL、面板与对话框），差异在传输层与文件/字体能力。

## 从源码构建

### macOS 版

```bash
cd mac
npm ci
npm start            # 开发运行
npm test             # 单元测试
npm run build:mac    # 生成 dist/StarLaser Studio.app（当前机器架构，ad-hoc 签名）
```

需要 Node.js ≥ 22.12 与 Xcode 命令行工具（`swiftc`，用于编译 `native/bt-spp-bridge.swift`）。

### Android 版

```bash
cd android
export ANDROID_HOME="$HOME/Library/Android/sdk"   # 修改 local.properties 或设置环境变量
./gradlew assembleDebug        # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease      # app/build/outputs/apk/release/app-release.apk
```

需要 JDK 17、Android SDK platform 35 与 build-tools 35.0.0；无第三方依赖。
发布包沿用 Android 调试签名（便于侧载），如需正式分发请替换签名。

## 已知限制与安全提示

- **实机出光 / 雕刻运动尚未在物理 4N6.5 上验证**：macOS 版已在真机上验证蓝牙 RFCOMM 连接、握手与读取 `$` 设置；Android 版的真实蓝牙 SPP 只在模拟器上走过错误路径。
  首次实机请用低功率、小图形测试并佩戴护目镜。
- Android 版仅支持蓝牙 SPP（不含 USB OTG 串口）；macOS 版支持 USB 串口与蓝牙 SPP。
- macOS 安装包为 Apple Silicon 专用、ad-hoc 签名，首次启动需手动放行（见上）。
- Android 导入的 TTC 字体只取第一个字族。
- 本项目未附带开源许可证；若需转载/二次分发请先联系仓库作者。

## 致谢

界面与交互参考 [LaserGRBL](https://github.com/arkypita/LaserGRBL)。
