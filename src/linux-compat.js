// linux-compat.js — 海马云电脑 2.7.x / 2.8.x 的 Linux 兼容层（本项目自建，官方无 Linux 版）
//
// 远端前端（pc-rel.haimawan.com 的 SPA）只认 windows / mac 两套身份：
//   - getClientType() 只认 WINDOWS / MAC / HARMONYOS_PC，其它回落 UA 判断
//   - 登录风控的 deviceUUID / 渠道号 / 管理员判定依赖 wmic、reg、powershell
//   - 播放器分两条路：hasNative=true 走 resources/native/海马云电脑.exe（Qt5，只有 Windows 版），
//     hasNative=false 才走浏览器 WebRTC（HmIm SDK）——Linux 上必须走后者
//
// 本层做的事：
//   1. 对外伪装 Windows 身份（UA 里 X11; Linux → Windows NT 10.0; Win64; x64）
//   2. 模拟前端会下发的 Windows 命令（wmic/reg/powershell/tasklist）
//   3. 关闭 hasNative / hasNativeWs / hasNativeSpeedTest，强制走 WebRTC + 网页测速
//   4. 日志写 ~/.haima-linux/client.log
//
// 环境变量：
//   HM_LINUX_COMPAT=0   关闭伪装（恢复真实 linux 身份，一般会登录异常）
//   HM_LOG=0            关闭日志

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const IS_LINUX = process.platform === 'linux';
const ENABLED = IS_LINUX && process.env.HM_LINUX_COMPAT !== '0';

const COMPAT_DIR = path.join(os.homedir(), '.haima-linux');
const LOG_FILE = path.join(COMPAT_DIR, 'client.log');
const CHANNEL_FILE = path.join(COMPAT_DIR, 'channel.txt');
const LOG_ENABLED = ENABLED && process.env.HM_LOG !== '0';

function log(tag, data) {
  if (!LOG_ENABLED) return;
  try {
    if (!fs.existsSync(COMPAT_DIR)) fs.mkdirSync(COMPAT_DIR, { recursive: true });
    const msg = typeof data === 'string' ? data : JSON.stringify(data);
    fs.appendFileSync(LOG_FILE, `[${new Date().toISOString()}] [${tag}] ${msg}\n`);
  } catch (e) {
    /* 日志失败不影响运行 */
  }
}

// ---------- 设备指纹 ----------

function machineUUID() {
  let mid = '';
  try {
    mid = fs.readFileSync('/etc/machine-id', 'utf8').trim().toLowerCase().replace(/[^0-9a-f]/g, '');
  } catch (e) {}
  if (mid.length < 32) {
    mid = (mid + crypto.createHash('md5').update(os.hostname() || 'haima').digest('hex')).slice(0, 32);
  }
  mid = mid.slice(0, 32);
  return [mid.slice(0, 8), mid.slice(8, 12), mid.slice(12, 16), mid.slice(16, 20), mid.slice(20, 32)]
    .join('-')
    .toUpperCase();
}

function getChannel() {
  try {
    const c = fs.readFileSync(CHANNEL_FILE, 'utf8').trim();
    if (c) return c;
  } catch (e) {}
  try {
    return require('./config.json').channel || 'haimayun';
  } catch (e) {
    return 'haimayun';
  }
}

function saveChannel(ch) {
  try {
    if (!fs.existsSync(COMPAT_DIR)) fs.mkdirSync(COMPAT_DIR, { recursive: true });
    fs.writeFileSync(CHANNEL_FILE, String(ch || '').trim());
  } catch (e) {}
}

// ---------- UA ----------

function winUserAgent(app) {
  let ua = (app && app.userAgentFallback) || process.userAgentFallback || '';
  if (!ua) {
    ua = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Electron/34.0.0 Safari/537.36';
  }
  return ua
    .replace(/\(X11; Linux [^)]*\)/i, '(Windows NT 10.0; Win64; x64)')
    .replace(/\(Linux [^)]*\)/i, '(Windows NT 10.0; Win64; x64)');
}

// ---------- Windows 命令模拟 ----------

function simulateCommand(command) {
  const c = String(command || '');

  if (/wmic\s+csproduct/i.test(c) && /uuid/i.test(c)) {
    const uuid = machineUUID();
    log('cmd', 'wmic csproduct get uuid -> ' + uuid);
    return '\nUUID\n' + uuid + '\n';
  }

  if (/reg(\.exe)?\s+query/i.test(c) && /HMCloud/i.test(c)) {
    const ch = getChannel();
    log('cmd', 'reg query HMCloud -> ' + ch);
    return '\n\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Haima\n    HMCloud    REG_SZ    ' + ch + '\n\n';
  }

  const mAdd = c.match(/reg(\.exe)?\s+add[\s\S]*?\/v\s+HMCloud[\s\S]*?\/d\s+(\S+)/i);
  if (mAdd) {
    saveChannel(mAdd[2].replace(/^["']+|["']+$/g, '').replace(/''/g, ''));
    log('cmd', 'reg add HMCloud <- ' + mAdd[2]);
    return 'The operation completed successfully.\n';
  }
  if (/reg(\.exe)?\s+(add|delete|save|export)/i.test(c)) return '';

  if (/powershell/i.test(c) && /IsInRole/i.test(c)) {
    log('cmd', 'powershell IsInRole -> True');
    return 'True\n';
  }

  if (/powershell/i.test(c) && /HMCloud_RL/i.test(c) && /Get-ItemProperty/i.test(c)) {
    return '\n';
  }

  if (/powershell/i.test(c) && /Win32_ComputerSystem/i.test(c) && /Manufacturer/i.test(c)) {
    return 'Default string\n';
  }

  if (/system_profiler/i.test(c)) return '';

  if (/tasklist/i.test(c)) {
    return 'INFO: No tasks are running which match the specified criteria.\n';
  }

  if (/powershell/i.test(c)) {
    log('cmd', 'generic powershell -> (empty): ' + c.slice(0, 120));
    return '';
  }

  return null; // 其它命令走真实执行
}

function commandExists(cmd) {
  if (!cmd) return false;
  try {
    if (cmd.includes('/')) return fs.existsSync(cmd);
    const dirs = (process.env.PATH || '').split(path.delimiter);
    for (const d of dirs) {
      if (!d) continue;
      if (fs.existsSync(path.join(d, cmd))) return true;
    }
  } catch (e) {}
  return false;
}



// ---------- 触摸适配 ----------
// Linux/Chromium 在 enable-touch-events 后只把 touch 事件交给页面，页面（串流 SDK）只监听 mouse，
// 所以这里把 touch 翻译成页面认识的 mouse/pointer 事件，并补上原版有的手势：
//   单指拖动 = 左键拖动；单指轻点 = 左键点击；长按 600ms = 右键（上下文菜单）；
//   双指上下滑 = 滚轮。比 Chromium 自带的"触摸合成鼠标"多了长按右键和双指滚动。
function installTouchAdapter() {
  if (!ENABLED) return;
  if (window.__hmTouchAdapter) return;
  window.__hmTouchAdapter = true;
  try {
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 10, configurable: true });
  } catch (e) {}

  let start = null;
  let longPressTimer = null;
  let lastTouch = null;
  let moved = false;
  let twoFingerY = null;

  function target(x, y) {
    return document.elementFromPoint(x, y) || document.body;
  }

  function fire(type, x, y, opts) {
    const o = Object.assign({
      bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y,
      screenX: x, screenY: y, view: window, button: 0, buttons: 0, detail: 1
    }, opts || {});
    const el = target(x, y);
    const P = window.PointerEvent;
    if (P && type.indexOf('mouse') === 0) {
      const ptype = type.replace('mouse', 'pointer');
      try {
        el.dispatchEvent(new P(ptype, Object.assign({}, o, {
          pointerId: 1, pointerType: 'touch', isPrimary: true, width: 1, height: 1, pressure: o.buttons ? 0.5 : 0
        })));
      } catch (e) {}
    }
    el.dispatchEvent(new MouseEvent(type, o));
  }

  function clearLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function onStart(e) {
    if (e.touches.length === 2) {
      twoFingerY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      return;
    }
    const t = e.touches[0];
    if (!t) return;
    start = { x: t.clientX, y: t.clientY };
    lastTouch = { x: t.clientX, y: t.clientY };
    moved = false;
    fire('mouseover', t.clientX, t.clientY, { buttons: 0 });
    fire('mousemove', t.clientX, t.clientY, { buttons: 0 });
    fire('mousedown', t.clientX, t.clientY, { buttons: 1 });
    clearLongPress();
    longPressTimer = setTimeout(() => {
      if (moved) return;
      // 长按：先抬左键再按右键，触发远端上下文菜单
      fire('mouseup', lastTouch.x, lastTouch.y, { buttons: 0 });
      fire('contextmenu', lastTouch.x, lastTouch.y, { button: 2, buttons: 2 });
      fire('mousedown', lastTouch.x, lastTouch.y, { button: 2, buttons: 2 });
      fire('mouseup', lastTouch.x, lastTouch.y, { button: 2, buttons: 0 });
      start = null;
    }, 600);
  }

  function onMove(e) {
    if (e.touches.length === 2 && twoFingerY !== null) {
      const y = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const dy = y - twoFingerY;
      twoFingerY = y;
      const t = e.touches[0];
      const el = target(t.clientX, t.clientY);
      el.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true, cancelable: true, composed: true, deltaY: dy, deltaMode: 0,
        clientX: t.clientX, clientY: t.clientY
      }));
      return;
    }
    const t = e.touches[0];
    if (!t || !start) return;
    if (Math.abs(t.clientX - start.x) > 4 || Math.abs(t.clientY - start.y) > 4) moved = true;
    lastTouch = { x: t.clientX, y: t.clientY };
    fire('mousemove', t.clientX, t.clientY, { buttons: 1 });
  }

  function onEnd(e) {
    if (e.touches.length === 0) twoFingerY = null;
    clearLongPress();
    if (!start) return;
    const t = (e.changedTouches && e.changedTouches[0]) || lastTouch;
    fire('mousemove', t.clientX, t.clientY, { buttons: 1 });
    fire('mouseup', t.clientX, t.clientY, { buttons: 0 });
    if (!moved) {
      fire('click', t.clientX, t.clientY, { buttons: 0 });
    }
    start = null;
  }

  document.addEventListener('touchstart', onStart, { capture: true, passive: false });
  document.addEventListener('touchmove', onMove, { capture: true, passive: false });
  document.addEventListener('touchend', onEnd, { capture: true, passive: false });
  document.addEventListener('touchcancel', onEnd, { capture: true, passive: false });
  log('preload', 'touch adapter installed');
}

// 剪贴板：远端页面用 navigator.clipboard.readText() 读本机剪贴板再发给云主机，
// Electron 默认没有 clipboard-read 权限会 reject（表现就是 Ctrl+V 没反应）。
// 主进程里 grantClipboardPermissions() 授过权，这里只做兜底封装。


// ---------- 主进程：剪贴板权限 ----------
// 远端串流页用 navigator.clipboard.readText() 取本机剪贴板（Ctrl+V 粘贴到云主机
// 就是靠它），Electron 默认权限处理器会拒绝 clipboard-read，表现为"粘贴没反应"。
function grantClipboardPermissions(session) {
  if (!session) return;
  try {
    session.setPermissionRequestHandler((wc, permission, callback) => {
      if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'
          || permission === 'clipboard-write' || permission === 'media'
          || permission === 'fullscreen' || permission === 'pointerLock') {
        return callback(true);
      }
      return callback(true);
    });
    session.setPermissionCheckHandler((wc, permission) => {
      if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write'
          || permission === 'media' || permission === 'fullscreen') {
        return true;
      }
      return true;
    });
    log('main', 'clipboard/media permissions granted');
  } catch (e) {
    log('main', 'grant permissions failed: ' + (e && e.message));
  }
}


// ---------- 隐藏误报的"网络较差"提示 ----------
// 该提示的触发条件（丢包率/码率抖动）在 Linux 软解/缩放场景下容易误报；
// 用户可在设置里改回：HM_NET_TOAST=1
function suppressNetworkToast() {
  if (!ENABLED || process.env.HM_NET_TOAST === '1') return;
  const tick = () => {
    try {
      const u = JSON.parse(localStorage.getItem('userInfo') || '{}');
      if (u && u.userId != null) {
        const k = `networkToastNeverShow_for_${u.userId}`;
        if (localStorage.getItem(k) !== 'true') {
          localStorage.setItem(k, 'true');
          log('preload', 'suppressed network toast for user ' + u.userId);
        }
      }
    } catch (e) {}
  };
  tick();
  setInterval(tick, 4000);
}


// ---------- 粘贴桥（Ctrl+V -> 逐字符键入远端）----------
// 这套 Web 版串流 SDK 里没有"本机剪贴板 -> 云主机"的通道（原生版走 hmRTC 的
// ClipBoardData protobuf，Web 版没实现）。这里退一步：拦下 Ctrl+V，读本机剪贴板，
// 把内容按字符拆成键盘事件投给页面，页面再经 SDK 的键盘通道发到云主机。
// 局限：ASCII/常用标点没问题；中文等需要 IME 的字符发不过去（Web SDK 没有 IME 通道）。
const KEYMAP = {
  ' ': [' ', 'Space', 32], '\n': ['Enter', 'Enter', 13], '\t': ['Tab', 'Tab', 9],
  '-': ['-', 'Minus', 189], '_': ['_', 'Minus', 189], '=': ['=', 'Equal', 187], '+': ['+', 'Equal', 187],
  '[': ['[', 'BracketLeft', 219], ']': [']', 'BracketRight', 221], '\\': ['\\', 'Backslash', 220],
  ';': [';', 'Semicolon', 186], "'": ["'", 'Quote', 222], ',': [',', 'Comma', 188],
  '.': ['.', 'Period', 190], '/': ['/', 'Slash', 191], '`': ['`', 'Backquote', 192],
  '!': ['!', 'Digit1', 49], '@': ['@', 'Digit2', 50], '#': ['#', 'Digit3', 51], '$': ['$', 'Digit4', 52],
  '%': ['%', 'Digit5', 53], '^': ['^', 'Digit6', 54], '&': ['&', 'Digit7', 55], '*': ['*', 'Digit8', 56],
  '(': ['(', 'Digit9', 57], ')': [')', 'Digit0', 48],
  ':': [':', 'Semicolon', 186], '"': ['"', 'Quote', 222], '<': ['<', 'Comma', 188],
  '>': ['>', 'Period', 190], '?': ['?', 'Slash', 191], '{': ['{', 'BracketLeft', 219],
  '}': ['}', 'BracketRight', 221], '|': ['|', 'Backslash', 220], '~': ['~', 'Backquote', 192]
};

function charToKey(ch) {
  if (/[a-zA-Z]/.test(ch)) {
    return { key: ch, code: 'Key' + ch.toUpperCase(), keyCode: ch.toUpperCase().charCodeAt(0),
             shift: ch === ch.toUpperCase() };
  }
  if (/[0-9]/.test(ch)) {
    return { key: ch, code: 'Digit' + ch, keyCode: ch.charCodeAt(0), shift: false };
  }
  const m = KEYMAP[ch];
  if (!m) return null;
  const shift = !/[a-z0-9 \n\t]/.test(ch);
  return { key: m[0], code: m[1], keyCode: m[2], shift };
}

function fireKey(type, info) {
  const ev = new KeyboardEvent(type, {
    key: info.key, code: info.code, keyCode: info.keyCode, which: info.keyCode,
    shiftKey: !!info.shift, ctrlKey: false, altKey: false, metaKey: false,
    bubbles: true, cancelable: true, composed: true, view: window
  });
  const el = document.activeElement || document.body;
  el.dispatchEvent(ev);
}

function fireShift(type) {
  const ev = new KeyboardEvent(type, {
    key: 'Shift', code: 'ShiftLeft', keyCode: 16, which: 16,
    shiftKey: type === 'keydown', bubbles: true, cancelable: true, composed: true, view: window
  });
  (document.activeElement || document.body).dispatchEvent(ev);
}

function typeText(text) {
  const chars = Array.from(text);
  let i = 0;
  const step = () => {
    if (i >= chars.length) return;
    const info = charToKey(chars[i++]);
    if (info) {
      // 远端是靠 shift 的按下状态决定字符大小写/符号的：必须真的发 Shift 键，
      // 只带 shiftKey 标志位不够（SDK 是根据按键序列推修饰键状态的）
      if (info.shift) fireShift('keydown');
      fireKey('keydown', info);
      fireKey('keyup', info);
      if (info.shift) fireShift('keyup');
    }
    setTimeout(step, 12);
  };
  log('preload', 'paste bridge typing ' + chars.length + ' chars');
  step();
}

function installPasteBridge() {
  if (!ENABLED) return;
  if (!/cloud_computer/.test(location.pathname)) return;
  if (window.__hmPasteBridge) return;
  window.__hmPasteBridge = true;
  // 有些输入路径（XWayland 下的自动化注入、部分输入法）只发 Control 的 keydown，
  // 但后续 v 的 ctrlKey 为 false。这里自己跟踪修饰键，避免粘贴桥漏掉 Ctrl+V。
  let ctrlDown = false;
  let metaDown = false;
  let pendingText = null;
  let pendingTimer = null;
  function flushPendingText(delay) {
    if (!pendingText) return;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    if (ctrlDown || metaDown) return;
    const text = pendingText;
    pendingText = null;
    // 给远端留时间收到本机 Control/Meta 的 keyup，避免首字符变成 Ctrl+首字母。
    if (delay) {
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        if (ctrlDown || metaDown) {
          pendingText = text;
          return;
        }
        if (text) typeText(text);
      }, delay);
    } else {
      typeText(text);
    }
  }
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Control') ctrlDown = false;
    if (e.key === 'Meta') metaDown = false;
    if (!ctrlDown && !metaDown) flushPendingText(50);
  }, true);
  window.addEventListener('blur', () => {
    ctrlDown = false;
    metaDown = false;
    pendingText = null;
    if (pendingTimer) {
      clearTimeout(pendingTimer);
      pendingTimer = null;
    }
  }, true);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Control') ctrlDown = true;
    if (e.key === 'Meta') metaDown = true;
    if (!(e.ctrlKey || e.metaKey || ctrlDown || metaDown) || e.altKey) return;
    if (String(e.key).toLowerCase() !== 'v') return;
    if (e.repeat) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    log('preload', 'paste bridge caught Ctrl+V');
    // 优先用 Electron 的 clipboard（同步、不依赖 document 焦点/权限）；
    // navigator.clipboard.readText() 在非聚焦文档里会一直挂起，不能作为主路径
    let readClip = () => navigator.clipboard.readText();
    try {
      const { ipcRenderer } = require('electron');
      readClip = () => Promise.resolve(ipcRenderer.sendSync('hm-read-clipboard') || '');
    } catch (err) {
      log('preload', 'ipc clipboard unavailable: ' + (err && err.message));
    }
    Promise.resolve()
      .then(() => readClip())
      .then((t) => {
        log('preload', 'paste bridge got ' + (t ? t.length : 0) + ' chars');
        if (!t) return;
        if (ctrlDown || metaDown) {
          pendingText = t;
          log('preload', 'paste bridge deferred until modifiers release');
          return;
        }
        typeText(t);
      })
      .catch((err) => log('preload', 'paste read failed: ' + (err && err.message)));
  }, true);
  log('preload', 'paste bridge installed');
}

// ---------- 初始化 ----------

function init(app) {
  if (!ENABLED) return;
  try {
    if (!fs.existsSync(COMPAT_DIR)) fs.mkdirSync(COMPAT_DIR, { recursive: true });
  } catch (e) {}

  log('main', '===== app start =====', {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    electron: process.versions.electron,
    argv: process.argv.slice(1)
  });

  const UA = winUserAgent(app);
  if (app) {
    try {
      app.userAgentFallback = UA;
    } catch (e) {}
    app.on('web-contents-created', (e, wc) => {
      try {
        wc.setUserAgent(UA);
      } catch (err) {}
    });
  }
}

// preload 里把 navigator.platform 顶成 Win32：远端前端靠它选皮肤 / 判断能否用原生件
function spoofNavigatorPlatform() {
  if (!ENABLED) return;
  try {
    Object.defineProperty(navigator, 'platform', { get: () => 'Win32', configurable: true });
    Object.defineProperty(navigator, 'userAgentData', {
      get: () => ({ platform: 'Windows', brands: [{ brand: 'Chromium', version: '132' }], mobile: false }),
      configurable: true
    });
  } catch (e) {
    log('preload', 'spoof navigator failed: ' + (e && e.message));
  }
}

module.exports = {
  IS_LINUX,
  ENABLED,
  machineUUID,
  getChannel,
  saveChannel,
  winUserAgent,
  simulateCommand,
  commandExists,
  spoofNavigatorPlatform,
  installTouchAdapter,
  installPasteBridge,
  suppressNetworkToast,
  grantClipboardPermissions,
  log,
  init
};
