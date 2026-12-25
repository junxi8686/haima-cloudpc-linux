# Changelog

## 2.8.0-1 (2026-12-25)

基线切到官方 Windows 客户端 2.8.0（Electron 34，与 2.7.6 相同）。

### 已核实

- 2.7.6 的 Linux 补丁在 2.8.0 上全部锚点命中，无需改写页面。
- 登录态、首页、云电脑列表正常；`70 标配版` 开机后 WebRTC 串流成功，
  画面 2560×1600，实测 13~16ms。
- 键盘、鼠标可用（Win+R、输入、Ctrl+S、记事本；鼠标点击开始菜单）。
- 纯文本 Ctrl+V 粘贴可用：本机剪贴板 `HAIMA280TEST` 完整进入云主机。

### 修复

- 粘贴桥现在自己跟踪 Control/Meta 状态：部分 XWayland / 自动化输入只发 Control
  keydown，后续 `v` 的 `ctrlKey` 为 false，原实现会漏掉 Ctrl+V。
- 粘贴桥会等 Control/Meta 释放后再开始键入，避免首个字符被远端当成
  `Ctrl+首字母` 而丢失（此前实测少了一个开头的 `H`）。
- 启动器优先使用自身所在目录，避免解压后的 tar.gz 误用 `~/.local/opt` 里的旧版本。

### 已知限制

- 2.8.0 安装包的 `resources/hmcpfcd.exe`（ClipboardServiceClient，文件/图片剪贴板，
  asar 的 `assets/` 里也有一份）只有 Windows 版，Linux 上无法运行；
  日志里会出现 `spawn .../hmcpfcd.exe ENOENT`。
  这不影响串流、键鼠和纯文本 Ctrl+V，但文件/图片粘贴暂不可用。
- 2.8.0 页面还会尝试 `taskkill`，Linux 上会记录 `spawn taskkill ENOENT`，不影响使用。

## 2.7.6-1 (2026-11-27)

首个可日常使用的版本，基线为官方 Windows 客户端 2.7.6（Electron 34）。

### 修好

- **点「开机」没反应**：`config.json` 的 `hasNative` 置 `false`，前端不再尝试 spawn 只有 Windows 才有的
  `resources/native/海马云电脑.exe`，改走浏览器 WebRTC（HmIm SDK）。实测点开机 33 秒后弹出串流窗，
  3000×2000 画面正常播放。
- **每次启动先跳「检测网络」页**：`hasNativeSpeedTest` 置 `false`，改走网页测速。
- **每次提示更新**：基线从 2.7.3 换到服务端最新的 2.7.6。
- **窗口不出现 / 二次点击无反应**：主进程加 `ready-to-show` + `did-finish-load` + 4 秒兜底显示；
  二次启动走 `restore → show → moveTop → 临时置顶 → focus`。
- **KDE/Wayland 下启动 30~40 秒后 SIGTRAP 崩溃**：启动器默认 `--ozone-platform=x11`，另加崩溃自启看门狗。

### 新增

- **Ctrl+V 粘贴**：拦 Ctrl+V → 主进程 IPC 读系统剪贴板 → 拆成键盘事件注入 → 云主机收到文本。
  实测 Notepad++ 里粘贴出 `HAIMA_TEST_123`（含大写与下划线，Shift 状态正确）。
- **剪贴板权限**：主进程 `setPermissionRequestHandler`/`setPermissionCheckHandler` 放行 `clipboard-read`。
- **触摸手势**：`--touch-events=enabled` + 兼容层适配器，单指点击/拖动、长按右键、双指滚动。
- **网络提示抑制**：按用户 ID 写 `networkToastNeverShow_for_<uid>`，`HM_NET_TOAST=1` 可恢复。
- **VA-API 硬解**：启动器带 `VaapiVideoDecoder` 等开关，`video_decode: enabled`。

### 已知限制

- 真多点触控（捏合/旋转）做不到：Web 版 SDK 没有 `OP_TOUCH_*`，只有鼠标键盘协议。
- 粘贴只支持 ASCII，且只支持「本机 → 云主机」；中文需要 IME 通道（Web SDK 没有）。
- 自动更新在 Linux 上禁用。
- 手柄需要 `/dev/input` 权限。
