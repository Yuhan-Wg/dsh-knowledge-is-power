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

# ---------------------------------------------------------------------------
# 发布前扫描：仓库里混进个人路径、邮箱、token、私钥就中止。
# 这些检查针对「会被发出去的内容」——npm 包由 files 白名单决定，但仓库本身
# 也是公开的，所以两处一起扫。
# ---------------------------------------------------------------------------
scan_guard() {
  local failed=0
  local patterns=(
    "$HOME"                              # 本机真实路径，示例里的 /Users/me 不受影响
    "@gmail[.]com"
    "BEGIN [A-Z ]*PRIVATE KEY"
    "ssh-ed25519 AAAAC3"
    "npm_[A-Za-z0-9]{30,}"
    "gh[pousr]_[A-Za-z0-9]{20,}"
  )

  # 这个脚本自己就写着这些模式串，扫它必然误报。
  local files
  files=$(git ls-files | grep -v '^release\.sh$')
  for pattern in "${patterns[@]}"; do
    local hits
    hits=$(printf '%s\n' "$files" | while IFS= read -r f; do
      [ -f "$f" ] || continue
      if grep -aEq -- "$pattern" "$f" 2>/dev/null; then echo "$f"; fi
    done | head -5)
    if [ -n "$hits" ]; then
      echo "  ✗ 命中敏感内容 /$pattern/:" >&2
      printf '      %s\n' $hits >&2
      failed=1
    fi
  done

  # 插件默认配置必须是空的：填了自己的仓库地址就会随包发给所有人。
  if [ -f cordis.patch.yml ]; then
    local filled
    filled=$(python3 - <<'GUARD_YAML'
import io, re
bad = []
for line in io.open("cordis.patch.yml", encoding="utf-8"):
    m = re.match(r"\s+(url|path):\s*(.*)$", line)
    if not m:
        continue
    value = m.group(2).strip().strip("'\"")
    if value:
        bad.append("      %s = %s" % (m.group(1), value))
print("\n".join(bad))
GUARD_YAML
)
    if [ -n "$filled" ]; then
      echo "  ✗ cordis.patch.yml 里有非空默认值，会把自己的配置发给所有人：" >&2
      printf '%s\n' "$filled" >&2
      failed=1
    fi
  fi

  if [ "$failed" = "0" ]; then
    echo "  ✓ 未发现个人路径、邮箱、token 或私钥"
  fi
  return "$failed"
}

echo "→ 发布前扫描"
if ! scan_guard; then
  echo "扫描未通过，已中止（未提交、未打 tag）。" >&2
  exit 1
fi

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
