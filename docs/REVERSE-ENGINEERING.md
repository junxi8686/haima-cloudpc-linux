# 逆向记录

记录把官方 Windows 客户端搬上 Linux 的全过程，方便后续跟版本。

## 1. 下载器（`海马云电脑下载器-1.8.7.exe`，4.7MB）

不是客户端，是个原生 Win32 启动器：`ImGui 1.91.7` + `libcurl 7.87` + OpenSSL，
用 NSIS 之外的自己那套 UI。从 `.rdata` 里能直接抠出接口：

```
POST https://pc-rel.haimawan.com/cloud/app/version/latest
     {"channelCode":"haimayun","clientType":"WINDOWS","platform":"windows","version":"2.7.3"}
→    {"result":{"versionName":"2.7.6","pkgUrl":".../v2.7.6/windows/海马云电脑-v2.7.6-win32-x64.exe",
               "md5":"67ef365597c51822940eccf23846ac8b","appSize":"187450032"}}

GET  https://pc-cos.haimacloud.com/release/haimayun/v<ver>/{windows,mac_arm,mac_intel}/...
POST https://pc-rel.haimawan.com/rpt/json
```

`platform` 传 `linux` 时服务端返回 `success` 但没有 `result` —— 官方没有 Linux 包。
macOS 有 `darwin-arm64.dmg` / `darwin-x64.dmg`，说明本来就是一套 Electron 代码多平台发。

## 2. 客户端结构

`NSIS → $PLUGINSDIR/app-64.7z → resources/app.asar`，Electron 34.0.0（1.1.7 时代是 31.7.6）。

```
index.js            主进程入口，只负责窗口/更新/深链接/IPC 装配
utils/
  windowManager.js       普通窗口（首页、串流页都走它）
  nativeWindowManager.js 原生播放器窗口（透明窗 + 本地 WS 桥）
  nativeWebsocket.js     本地 WS server，给原生播放器当消息总线
  globalData.js          平台判定、GPU 信息
  utils.js               runShell / runShellAsync / checkProcessExists
  fileChecker.js         resources/native 完整性校验
  updater.js             electron-updater
  speedTestNative.js     spawn SpeedTest.exe
resources/native/        113MB：海马云电脑.exe(Qt5) + hmcloudgame.dll + Qt5*.dll + SDL 手柄库
resources/hmcpfcd.exe    剪贴板/文件守护（WebSocket + protobuf + cliprdr）
```

`config.json` 里这几个开关决定播放器路线：

```json
{"hasNative":"true","hasNativeWs":"true","hasNativeSpeedTest":"true","nativeAutoZoom":"true"}
```

前端 `index-*.js` 里的判定就是字符串比较：

```js
hasNative(){ return "true" === JSON.parse(utilsPlus.getAppInfo()).hasNative }
```

为 true 时前端 `new NativeCloudComputer().start()`：

```js
const p = path.join(utilsPlus.getAppPath(), "resources/native/海马云电脑.exe");
this.process = spawn(p, [b64(JSON.stringify({...initialArgs, websocketPort}))]);
```

Linux 上这个 exe 不存在 → `spawn ENOENT` → **点「开机」什么都不发生**（这就是最初的 bug）。
`hasNativeSpeedTest` 为 true 时测速也要 spawn `SpeedTest.exe`，失败后前端退回「检测网络」页。

## 3. 原生播放器的输入协议（多点触控的答案）

`hmcloudgame.dll` 里能直接读到 protobuf 消息名和 opcode 枚举：

```
com.haima.hmcp.proto.OneInputOPData
 ├─ TouchEvent
 └─ PointerProperties
com.haima.hmcp.proto.InputOPData
com.haima.hmcp.proto.ClipBoardData
com.haima.hmcp.proto.InputMethodChData
com.haima.hmcp.proto.GamepadState / GamepadMouse / XInputMSG
com.haima.hmcp.proto.FileUpload / FileDownload
com.haima.hmcp.proto.VideoDataPacket / StreamDataPacket
```

opcode 字符串（同一段 .rdata，连在一起）：

```
OP_MOUSE_MOV OP_MOUSE_WHEEL OP_MOUSE_BUTTON_LEFT/MIDDLE/RIGHT
OP_TOUCH_BEGIN OP_TOUCH_MOVE OP_TOUCH_END OP_TOUCH_CANCEL OP_TOUCH_POINT
OP_KEY_KEY_* / OP_KEY_VK_*（整张键表）
OP_XINPUT_*（手柄）
```

Win32 触摸 API 的引用：`RegisterTouchWindow`、`GetTouchInputInfo`、`CloseTouchInputHandle`；
坐标归一化函数的格式串：`[%s] internalSendTouchEvent src_w:%d src_h:%d %.2f, %.2f`。

链路：窗口注册 WM_TOUCH → 每个触点取 `TOUCHINPUT{dwID,x,y,dwFlags}` → 归一化 →
打包成 `OneInputOPData.TouchEvent`（多指就是同一批里多条）→ hmRTC 输入通道 → 云主机注入虚拟触摸。

**Web 版 SDK（`HmIm-*.js`，1.48MB）里 `touchstart`/`touches`/`OP_TOUCH` 命中 0**，
只有 mouse + keyboard，所以浏览器路径只能把触摸当鼠标。

## 4. 剪贴板

- 原生：`ClipBoardData` protobuf，走 hmRTC；另有 `hmcpfcd.exe` 走本地 WS + cliprdr 做文件/剪贴板。
- Web：页面里有 `getText()`（`navigator.clipboard.readText()` → `sendDataToClipBoard()`），
  但 `sendDataToClipBoard` 在 Web 路径下是空实现；`getText` 全仓库无调用点。
- Electron 默认还拒绝 `clipboard-read` 权限，`readText()` 直接 reject。

本项目的补法（`installPasteBridge`）：拦 Ctrl+V → 主进程 IPC 同步读剪贴板 → 拆成键盘事件注入页面。
Shift 必须真的按下（只带 `shiftKey` 标志不够，SDK 按按键序列推修饰键状态），否则大写和符号会丢。

## 5. Electron 在 KDE/Wayland 上的崩溃

`coredumpctl` 里 4 条同款记录：启动 30~40 秒后 `SIGTRAP (status=5/TRAP)`，
主线程栈 `int3 → Chromium CHECK → libglib g_main_context_iteration → MessagePumpGlib`。
新配置（首次登录页）必现，换 `--ozone-platform=x11` 后 100 秒以上不再复现。
启动器因此默认 X11，并带崩溃自启看门狗（退出码 ≥128 且活不到 120 秒就重拉，最多 3 次）。

## 6. 版本差异

| 版本 | Electron | 架构 |
|---|---|---|
| 1.1.7 | 31.7.6 | 纯 WebRTC，页面内播 |
| 2.7.3（社区移植 deb） | 39.2.7 | 已带 `linux-compat.js`，但 `hasNative` 仍为 true，开机无反应 |
| 2.7.6 | 34.0.0 | 模块化 utils + 原生 Qt5 播放器 |
| 2.8.0（本项目基线） | 34.0.0 | 同 2.7.6，新增 `resources/hmcpfcd.exe` 文件/图片剪贴板服务 |

## 7. 待办

- Wine 跑 `resources/native/海马云电脑.exe`，Electron 恢复 `hasNative=true`：
  Win32 的 WM_TOUCH 在 Wine 下能否拿到多触点，需要实测。
- 或者自己实现 hmRTC 的 `OneInputOPData.TouchEvent` 发送端（需要先逆 Web SDK 的 datachannel 封装）。
