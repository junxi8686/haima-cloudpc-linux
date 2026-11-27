# Changelog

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
