#!/usr/bin/env bash
# 从官方 Windows 包构建 Linux 版（deb + tar.gz）
# 依赖：curl、7z（p7zip-full）、python3、unzip、dpkg-deb
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${HERE}/.build"
OUT="${HERE}/out"
VERSION="${HAIMA_VERSION:-}"          # 留空 = 查最新
ELECTRON_VERSION="${ELECTRON_VERSION:-34.0.0}"
CHANNEL="haimayun"

mkdir -p "$WORK" "$OUT"

say() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }

# 1. 查最新版本（失败则回落到 2.8.0）
if [ -z "$VERSION" ]; then
  say "查询最新版本"
  RESP="$(curl -sS -m 20 -X POST -H 'Content-Type: application/json' \
    -d "{\"channelCode\":\"$CHANNEL\",\"clientType\":\"WINDOWS\",\"platform\":\"windows\",\"version\":\"0.0.0\"}" \
    https://pc-rel.haimawan.com/cloud/app/version/latest || true)"
  VERSION="$(printf '%s' "$RESP" | python3 -c 'import sys,json;d=json.load(sys.stdin);print((d.get("result") or {}).get("versionName",""))' 2>/dev/null || true)"
  PKG_URL="$(printf '%s' "$RESP" | python3 -c 'import sys,json;d=json.load(sys.stdin);print((d.get("result") or {}).get("pkgUrl",""))' 2>/dev/null || true)"
  MD5="$(printf '%s' "$RESP" | python3 -c 'import sys,json;d=json.load(sys.stdin);print((d.get("result") or {}).get("md5",""))' 2>/dev/null || true)"
fi
VERSION="${VERSION:-2.8.0}"
PKG_URL="${PKG_URL:-https://pc-cos.haimacloud.com/release/haimayun/v${VERSION}/windows/%E6%B5%B7%E9%A9%AC%E4%BA%91%E7%94%B5%E8%84%91-v${VERSION}-win32-x64.exe}"
say "目标版本：$VERSION"

# 2. 下载官方包
EXE="$WORK/haima-${VERSION}-win32-x64.exe"
if [ ! -f "$EXE" ]; then
  say "下载官方 Windows 包"
  curl -L --retry 3 -o "$EXE" "$PKG_URL"
fi
if [ -n "${MD5:-}" ]; then
  echo "$MD5  $EXE" | md5sum -c - || { echo "MD5 不匹配，删除后重试"; rm -f "$EXE"; exit 1; }
fi

# 3. 解 NSIS → app-64.7z → app.asar
say "解包安装器"
rm -rf "$WORK/nsis" "$WORK/app"
7z x -y -o"$WORK/nsis" "$EXE" >/dev/null
7z x -y -o"$WORK/app" "$WORK/nsis/\$PLUGINSDIR/app-64.7z" >/dev/null

ASAR="$WORK/app/resources/app.asar"
[ -f "$ASAR" ] || { echo "找不到 app.asar"; exit 1; }

say "解 asar"
rm -rf "$WORK/asar" "$WORK/asar-linux"
python3 "$HERE/src/asarext.py" "$ASAR" "$WORK/asar"

# 4. 打 Linux 补丁
say "打补丁"
python3 "$HERE/src/patch.py" "$WORK/asar" "$WORK/asar-linux"
python3 "$HERE/src/asar_pack.py" "$WORK/asar-linux" "$WORK/app-linux.asar"

# 5. Electron Linux 运行时
say "准备 Electron ${ELECTRON_VERSION}"
if [ ! -x "$WORK/electron/electron" ]; then
  rm -rf "$WORK/electron" "$WORK/electron.zip"
  curl -L --retry 3 -o "$WORK/electron.zip" \
    "https://npmmirror.com/mirrors/electron/${ELECTRON_VERSION}/electron-v${ELECTRON_VERSION}-linux-x64.zip"
  if command -v unzip >/dev/null 2>&1; then
    unzip -q -o "$WORK/electron.zip" -d "$WORK/electron"
  elif command -v bsdtar >/dev/null 2>&1; then
    mkdir -p "$WORK/electron"
    bsdtar -xf "$WORK/electron.zip" -C "$WORK/electron"
  else
    echo "需要 unzip 或 bsdtar 来解压 Electron" >&2
    exit 1
  fi
fi

# 6. 组装
say "组装发行目录"
APP="$OUT/haima-cloudpc"
rm -rf "$APP"; mkdir -p "$APP"
cp -r "$WORK/electron/." "$APP/"
mv "$APP/electron" "$APP/haimacloud"
rm -rf "$APP/resources"; mkdir -p "$APP/resources"
# 官方 resources 下的 hmcpfcd.exe / elevate.exe / HMMacOSPasteBoard.app.zip 是
# Windows/macOS 专用辅助程序，Linux 版不复制；2.8.0 的文件/图片剪贴板因此不可用。
cp "$WORK/app-linux.asar" "$APP/resources/app.asar"
cp "$WORK/asar-linux/assets/haimacloud.png" "$APP/resources/haimacloud.png" 2>/dev/null || \
  cp "$WORK/asar-linux/logo.png" "$APP/resources/haimacloud.png"
echo "$VERSION" > "$APP/version"
cp "$HERE/src/launch-haima.sh" "$APP/haimacloud-launcher"
chmod +x "$APP/haimacloud-launcher"

# 7. tar.gz
say "打 tar.gz"
tar -czf "$OUT/haima-cloudpc-${VERSION}-linux-x64.tar.gz" -C "$OUT" haima-cloudpc

# 8. deb
if command -v dpkg-deb >/dev/null 2>&1; then
  say "打 deb"
  PKG="$WORK/pkg"
  rm -rf "$PKG"
  mkdir -p "$PKG/opt/haima-cloudpc" "$PKG/usr/bin" \
           "$PKG/usr/share/applications" "$PKG/usr/share/icons/hicolor/256x256/apps" "$PKG/DEBIAN"
  cp -r "$APP/." "$PKG/opt/haima-cloudpc/"
  rm -f "$PKG/opt/haima-cloudpc/haimacloud-launcher"
  install -m 755 "$HERE/src/launch-haima.sh" "$PKG/usr/bin/haima-cloudpc"
  cp "$APP/resources/haimacloud.png" "$PKG/usr/share/icons/hicolor/256x256/apps/haima-cloudpc.png"
  cp "$HERE/packaging/haima-cloudpc.desktop" "$PKG/usr/share/applications/"
  cp "$HERE/packaging/control" "$PKG/DEBIAN/control"
  sed -i "s/^Version: .*/Version: ${VERSION}/" "$PKG/DEBIAN/control"
  cp "$HERE/packaging/postinst" "$PKG/DEBIAN/postinst"
  cp "$HERE/packaging/prerm" "$PKG/DEBIAN/prerm"
  chmod 755 "$PKG/DEBIAN/postinst" "$PKG/DEBIAN/prerm"
  dpkg-deb --build --root-owner-group "$PKG" "$OUT/haima-cloudpc_${VERSION}_amd64.deb" >/dev/null
else
  say "未找到 dpkg-deb，跳过 deb（tar.gz 已生成）"
fi

say "完成："
ls -lh "$OUT" | sed 's/^/    /'
