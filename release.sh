#!/usr/bin/env bash
#
# 发版：一条命令完成「改版本 → 提交代码 → 生成 index.json → 提交索引」。
#
#   ./release.sh 1.1.1 -m "feat: 同步判重与自动刷新"
#   ./release.sh 1.1.1 -m "..." --push      # 顺带推送
#
# 为什么版本号在提交代码之前改：index.json 要写的 commit 是代码提交本身，
# 而 package.json 也在那个提交里。两边版本必须一致，否则市场会一直提示
# 「有新版本」——用户装完还是旧版本号。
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

if [ -z "$MESSAGE" ]; then
  MESSAGE="release: $VERSION"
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

echo "注意：这次运行会改写 index.json，对已经在用的用户是可见的发版动作。"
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

echo "→ 提交代码"
git add -A
git commit -q -m "$MESSAGE"
CODE_SHA=$(git rev-parse HEAD)
echo "  $CODE_SHA"

echo "→ 生成 index.json"
python3 - "$VERSION" "$CODE_SHA" <<'PY'
import io, json, sys, time
version, sha = sys.argv[1], sys.argv[2]
p = "index.json"
d = json.load(io.open(p, encoding="utf-8"))
plugin = d["plugins"][0]
versions = plugin.setdefault("versions", [])
# 只保留当前版本：索引描述的是「能装的最新版」，历史版本没有 release 可以回退。
versions[:] = [{
    "version": version,
    "publishTimestamp": int(time.time()),
    "source": {
        "type": "git",
        "url": plugin["repository"]["url"],
        "commit": sha,
    },
    "engines": {"dsh": versions[0]["engines"]["dsh"]} if versions and versions[0].get("engines") else {},
}]
if not versions[0]["engines"]:
    del versions[0]["engines"]
io.open(p, "w", encoding="utf-8").write(json.dumps(d, ensure_ascii=False, indent=2) + "\n")
print("  %s → %s" % (version, sha[:7]))
PY

echo "→ 校验索引"
export DSH_DIR IDX="$PWD/index.json" MARK_INDEX_URL="$URL"
if ELECTRON_RUN_AS_NODE=1 "${DSH_NODE_EXECUTABLE:-/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness}" -e '
const path = require("node:path");
const fs = require("node:fs");
let dir;
try {
  const base = process.env.DSH_DIR;
  dir = path.dirname(require.resolve("@deepseek-ai/dsh-plugin-market-index/package.json", { paths: [base] }));
} catch (e) {
  console.log("  跳过（这台机器上找不到 DSH 校验器）");
  process.exit(0);
}
const { parseMarketIndex, marketInstallTarget } = require(dir);
const idx = parseMarketIndex(JSON.parse(fs.readFileSync(process.env.IDX, "utf8")), process.env.MARK_INDEX_URL);
const p = idx.plugins[0];
console.log("  OK " + p.versions[0].version + " → " + marketInstallTarget(p, p.versions[0]).spec);
'; then
  :
else
  echo "  索引校验失败，已中止（未提交索引）" >&2
  git checkout -- index.json 2>/dev/null || true
  exit 1
fi

echo "→ 提交索引"
git add index.json
git commit -q -m "chore: release $VERSION"
INDEX_SHA=$(git rev-parse HEAD)
echo "  $INDEX_SHA"

if [ "$PUSH" = "1" ]; then
  echo "→ 推送"
  git push origin main
else
  echo
  echo "还没推送。确认无误后：git push origin main"
fi

echo
echo "完成：$VERSION"
echo "  代码提交 $CODE_SHA"
echo "  索引提交 $INDEX_SHA"
