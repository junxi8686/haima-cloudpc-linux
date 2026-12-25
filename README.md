# 海马云电脑 Linux 版（Haima Cloud PC for Linux）

把「海马云电脑」官方 **Windows 客户端（2.8.0，Electron 34）** 改造成能在 Debian / Ubuntu 上原生运行的版本。
不改服务端、不碰账号体系，串流走它自己的 WebRTC 通道。

> 本项目与安徽海马云科技无关，是非官方移植。客户端本体、云主机服务、账号均归海马云所有；
> 本仓库只包含「重打包 + 兼容层」的补丁代码，不分发官方二进制。

![云桌面串流截图](docs/images/stream.png)

---

## 它现在能做什么

| 功能 | 状态 | 说明 |
|---|---|---|
| 登录（微信扫码 / 手机号） | ✅ | 设备指纹用 `/etc/machine-id` 生成稳定 UUID |
| 首页 / 云电脑列表 / 商城 | ✅ | 与 Windows 版同一套远端页面 |
| 开机 / 关机 / 进入 | ✅ | 点「开机」后约 30 秒弹出独立串流窗 |
| 串流画面（H.264 / WebRTC） | ✅ | VA-API 硬解，实测 3000×2000、16ms、丢包 1~2% |
| 键盘、鼠标 | ✅ | |
| **Ctrl+V 粘贴** | ✅ | 见下方「粘贴是怎么实现的」 |
| 文件 / 图片粘贴 | ❌ | 2.8.0 安装包的 `resources/hmcpfcd.exe`（Windows 剪贴板服务）无法在 Linux 运行；纯文本粘贴仍可用 |
| 触摸 | ⚠️ 部分 | 单指点击/拖动/长按右键/双指滚动；真多点触控做不到（原因见下） |
| 剪贴板「云主机 → 本机」 | ❌ | Web 通道里没有这个方向 |
| 手柄 | ⚠️ | Chromium 走 evdev，需要 `/dev/input` 权限 |
| 自动更新 | ❌ | Linux 上禁用（非 AppImage 会抛 `APPIMAGE env is not defined`） |

## 安装

### Debian / Ubuntu（推荐）

```bash
sudo dpkg -i haima-cloudpc_2.8.0_amd64.deb
sudo apt -f install          # 补依赖
haima-cloudpc                # 或从应用菜单启动
```

deb 里已经处理了 `chrome-sandbox` 的 setuid（postinst），装完直接能开。

### 免安装

```bash
tar -xzf haima-cloudpc-2.8.0-linux-x64.tar.gz
./haima-cloudpc/haimacloud-launcher
```

### 首次启动可能遇到的坑

| 现象 | 原因 / 处理 |
|---|---|
| 双击图标没反应 | KDE/Wayland 下 Electron 34 会 SIGTRAP 崩。启动器默认走 `--ozone-platform=x11`，别手动去掉 |
| 提示「网络较差请检查网络或切换分辨率」 | 丢包 >2% 触发。本版已按用户 ID 写入「不再提醒」；想恢复：`HM_NET_TOAST=1 haima-cloudpc` |
| 画面卡顿 / 掉帧 | 分辨率按屏幕原生给的（3000×2000 很吃带宽）。在云电脑卡片上把「分辨率」改成 2K |
| 硬解没生效 | 确认 `vainfo` 正常；也可以用 `HAIMA_GPU=0` 关掉硬解对比 |
| Wayland 想试原生 | `HAIMA_OZONE=wayland haima-cloudpc`（大概率崩，仅用于排查） |

## 粘贴是怎么实现的

海马的原生播放器（`resources/native/海马云电脑.exe`，Qt5）通过 hmRTC 的 protobuf 通道同步剪贴板：

```
com.haima.hmcp.proto.ClipBoardData
```

而 **Web 版串流 SDK（`HmIm-*.js`）里没有剪贴板实现**（全文搜 `clipboard`/`ClipBoardData` 命中 0），
页面里那个 `sendDataToClipBoard()` 只有原生 WS 通道才有效。所以纯 Web 路径下 Ctrl+V 必然是死的。

本项目的做法（`src/linux-compat.js` → `installPasteBridge`）：

1. 在串流窗口 `capture` 阶段拦下 `Ctrl+V`；
2. 通过主进程 IPC（`hm-read-clipboard`）同步读系统剪贴板 —— 用 `navigator.clipboard` 在非聚焦文档里会返回空/挂起；
3. 把文本拆成键盘事件逐个投给页面（该发的 Shift 也真的发，否则大小写和符号会丢）；
4. 页面原本的键盘通道把按键送进云主机。

实测：Linux 侧剪贴板放 `HAIMA_TEST_123`，云主机 Notepad++ 里按 Ctrl+V 出来一模一样（长度 14）。

**局限**：本质是「逐字符键入」，所以

- 只支持 ASCII（中文等需要 IME 的字符发不过去，Web SDK 没有 IME 通道）；
- 长文本会比较慢（每字符 12ms）；
- 方向只有「本机 → 云主机」。

> 2.8.0 的 Windows 安装包在顶层 `resources/` 新增了 `hmcpfcd.exe`（ClipboardServiceClient，
> 走 FileSDK 的 Cliprdr 协议，asar 的 `assets/` 里也有一份），用于文件/图片剪贴板。
> Linux 版不复制这个 Windows 程序，远端页面启动时会记录一条
> `spawn .../hmcpfcd.exe ENOENT`；它不影响串流、键鼠和上面的纯文本 Ctrl+V。

## 触摸为什么只能做到「像鼠标」

反汇编 `hmcloudgame.dll` 可以看到原版是真多点触控：

- Win32：`RegisterTouchWindow` / `GetTouchInputInfo` / `CloseTouchInputHandle`
- 协议：`OneInputOPData.TouchEvent` + `OneInputOPData.PointerProperties`，
  opcode 里有 `OP_TOUCH_BEGIN / MOVE / END / CANCEL / POINT`
- 坐标归一化：`internalSendTouchEvent src_w:%d src_h:%d %.2f, %.2f`

而 Web SDK 里 `touchstart` / `touches` / `OP_TOUCH` 全是 0 命中 —— 浏览器这条路只有 mouse + keyboard。
所以本项目的触摸层只能把触摸翻成鼠标，并补上原版有、Chromium 合成鼠标没有的手势：

- 单指拖动 = 左键拖动；单指轻点 = 左键点击
- 长按 600ms = 右键
- 双指上下滑 = 滚轮

想真正对齐原版，需要走「Wine 跑原生 Qt 播放器 + `hasNativeWs`」这条路（见 `docs/REVERSE-ENGINEERING.md`）。

## 它是怎么改出来的（一句话版）

官方 Windows 包里 `config.json` 的 `hasNative: "true"` 会让前端去 spawn
`resources/native/海马云电脑.exe`（只有 Windows 版）；置为 `"false"` 后前端改走浏览器 WebRTC。
剩下就是补兼容层：Windows 身份伪装、Windows 命令模拟（`wmic`/`reg`/`powershell`/`tasklist`）、
窗口显示兜底、剪贴板权限等。完整过程见 [docs/REVERSE-ENGINEERING.md](docs/REVERSE-ENGINEERING.md)。

## 自己构建

```bash
./build.sh          # 需要：curl、7z、python3、unzip 或 bsdtar
```

脚本会：拉官方 2.8.0 安装包 → 解 NSIS → 解 asar → 打补丁 → 下载 Electron 34 Linux 运行时 →
组装 → 出 deb + tar.gz。没有 `dpkg-deb` 时自动跳过 deb，只生成 tar.gz。

## 目录

```
src/linux-compat.js       注入的兼容层（身份伪装 / 命令模拟 / 触摸 / 粘贴 / 提示抑制）
src/patch.py              对官方 asar 打补丁（幂等）
src/launch-haima.sh       启动器（X11 后端、VA-API、崩溃自启看门狗）
src/asar_pack.py          asar 打包（Python，无需 node）
src/asarext.py            asar 解包
packaging/                deb 控制文件、桌面项、图标
docs/                     逆向记录与截图
```

## 许可

本仓库的补丁代码：MIT。
不包含、也不分发海马云的任何二进制文件；`build.sh` 从官方 CDN 下载，仅供个人在自己拥有的账号上使用。
