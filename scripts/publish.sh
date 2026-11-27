#!/usr/bin/env bash
# 一键发布到 GitHub：建仓库（若不存在）→ push → 建 release → 传 deb/tar.gz
#
# 用法：
#   GH_TOKEN=ghp_xxx ./scripts/publish.sh <github用户名> [仓库名]
# 或者先把 token 写进  ~/.config/haima-gh-token
set -euo pipefail

OWNER="${1:-}"
REPO="${2:-haima-cloudpc-linux}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

TOKEN="${GH_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -f "$HOME/.config/haima-gh-token" ]; then
  TOKEN="$(tr -d '\r\n' < "$HOME/.config/haima-gh-token")"
fi
[ -n "$OWNER" ] || { echo "用法: GH_TOKEN=xxx $0 <github用户名> [仓库名]"; exit 1; }
[ -n "$TOKEN" ] || { echo "缺少 token：export GH_TOKEN=... 或写到 ~/.config/haima-gh-token"; exit 1; }

API="https://api.github.com"
AUTH=(-H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")

echo "==> 检查仓库 $OWNER/$REPO"
if curl -sf "${AUTH[@]}" "$API/repos/$OWNER/$REPO" >/dev/null; then
  echo "    已存在"
else
  echo "    创建"
  curl -sf "${AUTH[@]}" -X POST "$API/user/repos" \
    -d "{\"name\":\"$REPO\",\"description\":\"海马云电脑 Linux 版（非官方移植，基于官方 2.7.6 重打包）\",\"private\":false,\"has_issues\":true}" >/dev/null
fi

cd "$HERE"
git remote remove origin 2>/dev/null || true
git remote add origin "https://x-access-token:$TOKEN@github.com/$OWNER/$REPO.git"
git branch -M main 2>/dev/null || true
echo "==> push"
git -c commit.gpgsign=false push -u origin main

VERSION="$(grep -m1 '^## ' CHANGELOG.md | sed 's/^## //;s/ .*//')"
TAG="v$VERSION"
echo "==> release $TAG"
BODY="$(python3 - <<'PY'
import json
print(json.dumps(open('CHANGELOG.md', encoding='utf-8').read()[:60000]))
PY
)"
RELEASE_ID="$(curl -sf "${AUTH[@]}" -X POST "$API/repos/$OWNER/$REPO/releases" \
  -d "{\"tag_name\":\"$TAG\",\"name\":\"海马云电脑 Linux 版 $VERSION\",\"body\":$BODY}" \
  | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))')"

if [ -n "$RELEASE_ID" ]; then
  for f in release/*.deb release/*.tar.gz; do
    [ -f "$f" ] || continue
    echo "    上传 $(basename "$f")"
    curl -sf "${AUTH[@]}" -H "Content-Type: application/octet-stream" \
      --data-binary @"$f" \
      "https://uploads.github.com/repos/$OWNER/$REPO/releases/$RELEASE_ID/assets?name=$(basename "$f")" >/dev/null
  done
  echo "完成：https://github.com/$OWNER/$REPO/releases/tag/$TAG"
else
  echo "release 创建失败（可能已存在同 tag），仓库已 push：https://github.com/$OWNER/$REPO"
fi
