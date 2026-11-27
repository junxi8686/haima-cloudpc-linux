#!/usr/bin/env python3
"""把海马云电脑 2.7.6（Windows/Electron 34）改造成 Linux 可运行版。

用法：
    patch_276.py <源 asar 目录> <输出目录>

做的事：
  1. 配置：hasNative / hasNativeWs / hasNativeSpeedTest 置 "false"
     —— 前端据此放弃 Qt5 原生播放器（只有 Windows 版），改走浏览器 WebRTC（HmIm SDK）
  2. 注入 linux-compat.js（平台伪装 + Windows 命令模拟），并挂到 index.js / preload.js
  3. utils/globalData.js：Linux 上伪装 Windows 身份（远端只认 windows/mac）
  4. utils/utils.js：runShell / runShellAsync 拦截 wmic/reg/powershell/tasklist；checkProcessExists 走 pgrep
  5. utils/fileChecker.js：Linux 上跳过原生文件完整性校验
  6. utils/updater.js：Linux 上禁用自动更新（非 AppImage 会抛 APPIMAGE env is not defined）
  7. windowManager / appLifecycle / deeplink：窗口显示兜底 + 二次启动置顶
  8. 删掉 Windows 专用 resources/native（Qt5 播放器，113MB，Linux 用不到）

全部改动带 [linux-port] 标记，脚本可重复执行（已打过就跳过）。
"""
import json
import os
import shutil
import sys

MARK = "[linux-port]"
SKIP_DIRS = {os.path.join("resources", "native")}


def log(msg):
    print(msg, flush=True)


def copy_tree(src, dst):
    if os.path.exists(dst):
        shutil.rmtree(dst)

    def ignore(dirpath, names):
        rel = os.path.relpath(dirpath, src)
        skip = []
        for n in names:
            if os.path.normpath(os.path.join(rel, n)) in SKIP_DIRS:
                skip.append(n)
        return skip

    shutil.copytree(src, dst, ignore=ignore, symlinks=True)
    log(f"复制 asar 目录（跳过 resources/native）→ {dst}")


def read(path):
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def write(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def patch_config(root):
    p = os.path.join(root, "config.json")
    cfg = json.loads(read(p))
    before = dict(cfg)
    cfg["hasNative"] = "false"
    cfg["hasNativeWs"] = "false"
    cfg["hasNativeSpeedTest"] = "false"
    cfg["nativeAutoZoom"] = "false"
    cfg["platform"] = "windows"
    cfg["clientType"] = "WINDOWS"
    write(p, json.dumps(cfg, ensure_ascii=False, indent=2))
    changed = {k: v for k, v in cfg.items() if before.get(k) != v}
    log(f"config.json 修改: {changed}")


def patch_index(root):
    p = os.path.join(root, "index.js")
    s = read(p)
    if MARK + " linuxCompat" in s:
        log("index.js: already")
        return
    anchor = "const { app } = require('electron');"
    assert anchor in s, "index.js 找不到 electron require 锚点"
    inject = anchor + """

// [linux-port] Linux 兼容层：Windows 身份伪装 + Windows 命令模拟 + 关闭原生播放器
const linuxCompat = require('./linux-compat');
linuxCompat.init(app);
app.whenReady().then(() => {
  // [linux-port] 串流页要读本机剪贴板做 Ctrl+V，必须显式授 clipboard-read
  try {
    const { session, clipboard, ipcMain } = require('electron');
    linuxCompat.grantClipboardPermissions(session.defaultSession);
    // 渲染进程（preload）同步取剪贴板：navigator.clipboard 在非聚焦文档里会挂起/返回空
    ipcMain.on('hm-read-clipboard', (event) => {
      try {
        event.returnValue = clipboard.readText() || '';
      } catch (e) {
        event.returnValue = '';
      }
    });
    ipcMain.on('hm-write-clipboard', (event, text) => {
      try {
        clipboard.writeText(String(text == null ? '' : text));
        event.returnValue = true;
      } catch (e) {
        event.returnValue = false;
      }
    });
  } catch (e) {
    console.error('[linux-port] clipboard permission init failed:', e && e.message);
  }
});
"""
    write(p, s.replace(anchor, inject, 1))
    log("index.js: patched")


def patch_preload(root):
    p = os.path.join(root, "preload.js")
    s = read(p)
    if MARK + " navigator.platform" in s:
        log("preload.js: already")
        return
    inject = """// [linux-port] 平台伪装 + 触摸适配 + 网络提示抑制，都必须在页面脚本执行前完成
try {
  const linuxCompat = require('./linux-compat');
  linuxCompat.spoofNavigatorPlatform();
  linuxCompat.installTouchAdapter();
  linuxCompat.installPasteBridge();
  linuxCompat.suppressNetworkToast();
} catch (e) {
  console.error('[linux-port] preload compat failed:', e && e.message);
}

"""
    write(p, inject + s)
    log("preload.js: patched")


def patch_global_data(root):
    p = os.path.join(root, "utils", "globalData.js")
    s = read(p)
    if MARK + " 伪装 Windows 身份" in s:
        log("utils/globalData.js: already")
        return
    old = """    case 'linux':
      config.platform = 'linux';
      break;"""
    new = """    case 'linux':
      // [linux-port] 远端前端只有 win/mac 两套身份，上报 linux 会走错分支（登录/播放器判定异常）
      config.platform = 'windows';
      config.clientType = 'WINDOWS';
      break;"""
    assert old in s, "globalData.js 找不到 linux 分支"
    write(p, s.replace(old, new, 1))
    log("utils/globalData.js: patched")


def patch_utils(root):
    p = os.path.join(root, "utils", "utils.js")
    s = read(p)
    if MARK + " 模拟 Windows 命令" in s:
        log("utils/utils.js: already")
        return

    old_async = """async function runShellAsync(command) {
  try {
    const output = execSync(command).toString();"""
    new_async = """async function runShellAsync(command) {
  // [linux-port] 模拟 Windows 命令（wmic / reg / powershell / tasklist）
  try {
    const linuxCompat = require('../linux-compat');
    const simulated = linuxCompat.simulateCommand(command);
    if (simulated !== null) {
      linuxCompat.log('cmd', 'runShellAsync -> simulated: ' + String(command).slice(0, 120));
      return simulated;
    }
  } catch (e) {}
  try {
    const output = execSync(command).toString();"""
    assert old_async in s, "utils.js 找不到 runShellAsync 锚点"
    s = s.replace(old_async, new_async, 1)

    old_l = """function runShell_l(event, args) {
  exec(args.d.d.command, {"""
    new_l = """function runShell_l(event, args) {
  // [linux-port] 同上：Windows 命令直接给出模拟结果
  try {
    const linuxCompat = require('../linux-compat');
    const simulated = linuxCompat.simulateCommand(args && args.d && args.d.d && args.d.d.command);
    if (simulated !== null) {
      const payload = args.d.d;
      event.reply('frommain', {
        t: 2000,
        d: { error: null, stdout: simulated, stderr: null },
        msg: payload.msg ? payload.msg : '',
        code: payload.code
      });
      return;
    }
  } catch (e) {}
  exec(args.d.d.command, {"""
    if old_l in s:
        s = s.replace(old_l, new_l, 1)
    else:
        log("utils/utils.js: 未找到 runShell_l 锚点（继续）")

    old_cpe = """    } else {
      reject(new Error('Unsupported platform'));
      return;
    }"""
    new_cpe = """    } else if (process.platform === 'linux') {
      // [linux-port] Linux 用 pgrep
      command = `pgrep -af ${processName}`;
    } else {
      reject(new Error('Unsupported platform'));
      return;
    }"""
    assert old_cpe in s, "utils.js 找不到 checkProcessExists 锚点"
    s = s.replace(old_cpe, new_cpe, 1)
    write(p, s)
    log("utils/utils.js: patched")


def patch_file_checker(root):
    p = os.path.join(root, "utils", "fileChecker.js")
    s = read(p)
    if MARK + " 跳过原生文件校验" in s:
        log("utils/fileChecker.js: already")
        return
    anchor = "function getInconsistentFilesInfo() {\n  try {"
    assert anchor in s, "fileChecker.js 找不到锚点"
    new = """function getInconsistentFilesInfo() {
  // [linux-port] Linux 没有 resources/native（Windows Qt 播放器），跳过完整性校验
  if (process.platform === 'linux') {
    return [];
  }
  try {"""
    write(p, s.replace(anchor, new, 1))
    log("utils/fileChecker.js: patched")


def patch_updater(root):
    p = os.path.join(root, "utils", "updater.js")
    s = read(p)
    if MARK + " 禁用自动更新" in s:
        log("utils/updater.js: already")
        return
    anchor = """function Updater(itw, arg) {
  if (!config) {"""
    new = """function Updater(itw, arg) {
  // [linux-port] 非 AppImage 环境下 electron-updater 会抛 APPIMAGE env is not defined
  if (process.platform === 'linux') {
    console.log('[linux-port] updater disabled on linux');
    return;
  }
  if (!config) {"""
    assert anchor in s, "updater.js 找不到 Updater 锚点"
    write(p, s.replace(anchor, new, 1))
    log("utils/updater.js: patched")


SHOW_BLOCK = """  // {mark} 二次启动：把已有窗口恢复/显示并强行置顶（KDE 会拦抢焦点）
  try {{
    const __w = {var};
    if (__w && !__w.isDestroyed()) {{
      if (__w.isMinimized()) __w.restore();
      if (!__w.isVisible()) __w.show();
      try {{
        __w.moveTop();
        __w.setAlwaysOnTop(true);
        setTimeout(function () {{
          try {{ __w.setAlwaysOnTop(false); }} catch (e2) {{}}
        }}, 300);
      }} catch (e2) {{}}
      __w.focus();
    }}
  }} catch (e) {{
    console.error('{mark} second-instance show failed:', e && e.message);
  }}
"""


def patch_window_manager(root):
    p = os.path.join(root, "utils", "windowManager.js")
    s = read(p)
    if MARK + " 窗口显示兜底" in s:
        log("utils/windowManager.js: already")
        return
    anchor = "  WindowsManage.push({"
    assert anchor in s, "windowManager.js 找不到 WindowsManage.push 锚点"
    inject = """  // [linux-port] 窗口显示兜底：远端页面若没调 utilsPlus.show()，窗口会一直停在 show:false
  const __hmEnsureVisible = () => {
    try {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (!mainWindow.isVisible()) mainWindow.show();
    } catch (e) {
      console.error('[linux-port] ensureVisible failed:', e && e.message);
    }
  };
  mainWindow.once('ready-to-show', __hmEnsureVisible);
  mainWindow.webContents.on('did-finish-load', () => setTimeout(__hmEnsureVisible, 1200));
  setTimeout(__hmEnsureVisible, 4000);

"""
    write(p, s.replace(anchor, inject + anchor, 1))
    log("utils/windowManager.js: patched")


def patch_second_instance(root):
    # appLifecycle
    p = os.path.join(root, "utils", "appLifecycle.js")
    s = read(p)
    if MARK + " 二次启动" not in s:
        old = """        if (WindowsManage[0] && WindowsManage[0].window) {
          if (WindowsManage[0].window.isMinimized()) {
            WindowsManage[0].window.restore();
          }
          WindowsManage[0].window.focus();
        }"""
        block = SHOW_BLOCK.format(mark=MARK, var="WindowsManage[0].window")
        block = "\n".join(("  " + line if line.strip() else line) for line in block.rstrip("\n").split("\n")) + "\n"
        assert old in s, "appLifecycle.js 找不到二次启动锚点"
        write(p, s.replace(old, block, 1))
        log("utils/appLifecycle.js: patched")
    else:
        log("utils/appLifecycle.js: already")

    # deeplink
    p = os.path.join(root, "utils", "deeplink.js")
    s = read(p)
    if MARK + " 二次启动" not in s:
        old = """  if (WindowsManage[0] && WindowsManage[0].window) {
    WindowsManage[0].window.webContents.send('frommain', {"""
        block = SHOW_BLOCK.format(mark=MARK, var="WindowsManage[0].window")
        assert old in s, "deeplink.js 找不到二次启动锚点"
        write(p, s.replace(old, block + old, 1))
        log("utils/deeplink.js: patched")
    else:
        log("utils/deeplink.js: already")


def main(src, dst):
    copy_tree(src, dst)
    # 兼容层本体
    compat_src = os.path.join(os.path.dirname(os.path.abspath(__file__)), "linux-compat-276.js")
    shutil.copyfile(compat_src, os.path.join(dst, "linux-compat.js"))
    log("写入 linux-compat.js")
    patch_config(dst)
    patch_index(dst)
    patch_preload(dst)
    patch_global_data(dst)
    patch_utils(dst)
    patch_file_checker(dst)
    patch_updater(dst)
    patch_window_manager(dst)
    patch_second_instance(dst)
    log("完成")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: patch_276.py <源 asar 目录> <输出目录>")
    main(sys.argv[1], sys.argv[2])
