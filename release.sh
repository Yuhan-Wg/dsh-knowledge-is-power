#!/usr/bin/env bash
#
# 发版：一条命令完成「构建 → 改版本 → 提交 → 打 tag → 推送」。
#
#   ./release.sh 1.1.2 -m "feat: 这次改了什么"
#   ./release.sh 1.1.2 -m "..." --push      # 顺带推送
#
# 版本号同时写进 package.json 和 git tag（vX.Y.Z）：插件市场与 npm 都按这两个
# 取版本，写成两个数会各说各话。
#
set -euo pipefail

cd "$(dirname "$0")"

VERSION=""
MESSAGE=""
PUSH=0

while [ $# -gt 0 ]; do
  case "$1" in
    -m|--message) MESSAGE="${2:-}"; shift 2 ;;
    --push) PUSH=1; shift ;;
    -h|--help)
      sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      if [ -z "$VERSION" ]; then VERSION="$1"; else
        echo "多余的参数：$1" >&2; exit 1
      fi
      shift ;;
  esac
done

if [ -z "$VERSION" ]; then
  echo "用法：./release.sh <版本号> -m \"<提交说明>\" [--push]" >&2
  exit 1
fi

if ! printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$'; then
  echo "版本号要写成 x.y.z：$VERSION" >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "工作区有未提交的改动，先处理干净再发版：" >&2
  git status --short >&2
  exit 1
fi

CURRENT=$(python3 -c "import json;print(json.load(open('package.json'))['version'])")
if [ "$CURRENT" = "$VERSION" ]; then
  echo "package.json 已经是 $VERSION，版本号要先往上加。" >&2
  exit 1
fi

TAG="v$VERSION"
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  echo "tag $TAG 已存在，换一个版本号。" >&2
  exit 1
fi

echo "注意：这次运行会把版本号写进 package.json 并打 tag，是对外的发版动作。"
echo

echo "→ 构建 client.js"
python3 build.py >/dev/null
if [ -n "$(git status --porcelain)" ]; then
  echo "  build.py 改动了文件，这些改动会一起进提交"
fi

echo "→ 版本 $CURRENT → $VERSION"
python3 - "$VERSION" <<'PY'
import io, json, sys
version = sys.argv[1]
p = "package.json"
d = json.load(io.open(p, encoding="utf-8"))
d["version"] = version
io.open(p, "w", encoding="utf-8").write(json.dumps(d, ensure_ascii=False, indent=2) + "\n")
print("  package.json 已更新")
PY

if [ -z "$MESSAGE" ]; then
  MESSAGE="release: $VERSION"
fi

echo "→ 提交"
git add -A
git commit -q -m "$MESSAGE"
SHA=$(git rev-parse HEAD)
echo "  $SHA"

echo "→ 打 tag $TAG"
git tag -a "$TAG" -m "$VERSION"
echo "  $TAG → ${SHA:0:7}"

if [ "$PUSH" = "1" ]; then
  echo "→ 推送（含 tag）"
  git push origin main --follow-tags
else
  echo
  echo "还没推送。确认无误后：git push origin main --follow-tags"
fi

echo
echo "完成：$VERSION（$TAG）"
