#!/bin/sh
# 海马云电脑 Linux 版启动器（用户级安装）
#
# 为什么需要这一层：
#   1. 该客户端在 KDE/Wayland 下（Electron 39 + ozone wayland + i915）首次启动
#      约 30~40 秒后主进程会触发 Chromium 内部的 SIGTRAP（coredump 里 code=dumped
#      status=5/TRAP），窗口随之消失，表现为"点了启动不起来"。改用 XWayland
#      （--ozone-platform=x11）后端可以稳定运行，所以默认走 X11。
#      想试 Wayland 原生：HAIMA_OZONE=wayland haimacloud
#   2. GTK_USE_PORTAL=0：绕开 xdg-desktop-portal 的 D-Bus 回调（同一崩溃栈里
#      出现 glib 主循环派发），减少触发面。
#   3. 看门狗：真崩了（退出码 >=128，即被信号杀掉）且运行不足 120 秒，自动重拉，
#      最多 3 次，避免"双击图标没反应"。
#
# 日志：~/.local/state/haima-cloudpc/launch.log

# 安装位置：环境变量 > 启动器同目录 > 用户级安装 > 系统级安装（deb）
# 启动器同目录优先，保证 tar.gz 解压后直接运行不会误用已安装的旧版本。
SCRIPT_DIR="$(CDPATH= cd "$(dirname "$0")" && pwd)"
if [ -n "$HAIMA_APP_DIR" ]; then
  APP_DIR="$HAIMA_APP_DIR"
elif [ -x "$SCRIPT_DIR/haimacloud" ]; then
  APP_DIR="$SCRIPT_DIR"
elif [ -x "$HOME/.local/opt/haima-cloudpc/haimacloud" ]; then
  APP_DIR="$HOME/.local/opt/haima-cloudpc"
else
  APP_DIR="/opt/haima-cloudpc"
fi
APP_BIN="$APP_DIR/haimacloud"
OZONE="${HAIMA_OZONE:-x11}"

STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/haima-cloudpc"
LOG="$STATE_DIR/launch.log"
mkdir -p "$STATE_DIR" 2>/dev/null

if [ ! -x "$APP_BIN" ]; then
  echo "找不到 $APP_BIN，请先运行 haima-linux/src/install_user.sh 安装" >&2
  exit 1
fi

tries=0
while [ "$tries" -lt 3 ]; do
  tries=$((tries + 1))
  started=$(date +%s)
  echo "[$(date '+%F %T')] 启动 #$tries  ozone=$OZONE" >>"$LOG"
  # VA-API 硬解（Intel/AMD 核显走 i965/iHD，N 卡走 nvidia-vaapi-driver）；HAIMA_GPU=0 可关
  GPU_FLAGS=""
  if [ "${HAIMA_GPU:-1}" != "0" ]; then
    GPU_FLAGS="--enable-features=VaapiVideoDecoder,VaapiVideoDecodeLinuxGL,AcceleratedVideoDecodeLinuxGL,VaapiIgnoreDriverChecks --enable-zero-copy"
  fi
  # --touch-events=enabled：让 Chromium 把触摸事件交给页面（否则只会合成鼠标），
  # 再由 linux-compat 的触摸适配翻成页面认识的 mouse/pointer + 长按右键、双指滚动
  GTK_USE_PORTAL=0 "$APP_BIN" --ozone-platform="$OZONE" --touch-events=enabled $GPU_FLAGS "$@" >>"$LOG" 2>&1
  code=$?
  elapsed=$(( $(date +%s) - started ))
  echo "[$(date '+%F %T')] 退出 code=$code 运行 ${elapsed}s" >>"$LOG"

  # 正常退出（用户关窗/退出登录）就不再拉起
  if [ "$code" -lt 128 ] || [ "$elapsed" -ge 120 ]; then
    break
  fi
  echo "[$(date '+%F %T')] 检测到异常退出（信号 $((code - 128))），2 秒后重启" >>"$LOG"
  sleep 2
done

exit 0
