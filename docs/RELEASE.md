# 发版流程

这个仓库同时是**插件源码**和**它自己的插件索引**，所以每次发版要做两件事：把代码推上去，
再把 `index.json` 指到那个提交。

## 发版必须由人发起

**改 `index.json` 是一个需要明确指示的动作，不要顺手做。** 包括：改 `version` /
`source.commit` / `publishTimestamp`、运行 `./release.sh`、改 `package.json` 的 `version`
（它必须与索引一致）。

「提交代码」和「发版」是两件事：

| 动作 | 影响 |
| --- | --- |
| 提交并推送代码 | 仓库更新，**已发布版本不变**，装到的人还是旧提交 |
| 发版（改索引） | 市场里的版本号 + 安装目标一起变，对所有人生效 |

所以平时改完功能，正常提交推送就行；想发版时再单独说一句。

一条命令能做完发版，但先看清楚它在做什么。

## 一条命令

```sh
./release.sh 1.1.1 -m "feat: 这次改了什么" --push
```

`release.sh` 按顺序做：

1. `python3 build.py` 重新生成 `client.js`
2. 把 `package.json` 的版本改成 `1.1.1`
3. 提交全部改动 → 得到**代码提交**
4. 重写 `index.json`：版本、时间戳、`commit` = 代码提交
5. 用 DSH 自带的校验器验证索引（找不到就跳过）
6. 提交 `index.json` → 得到**索引提交**
7. 带 `--push` 时推送到 `origin main`

不带 `--push` 就只提交，推送由你手动确认。

## 为什么是两次提交

`index.json` 里要写 `commit`，而那个提交号**在提交之前不存在**。所以只能先提交代码、拿到
SHA、再改索引。写自己是矛盾的。

```
提交 A（代码）        ← index.json 的 commit 指向它
提交 B（只改索引）    ← 这一步不能并进 A
```

## 为什么版本号必须在提交代码之前改

`package.json` 也在代码提交里。如果索引写 `1.1.1` 而 `package.json` 还是 `1.1.0`，
用户装完看到插件版本 `1.1.0`、市场说最新是 `1.1.1`，于是**永远提示「有新版本」**。

`release.sh` 的顺序就是为了避开这个坑：先改版本，再提交。

## 手动做同样的事

临时发一次、或者脚本跑不了的时候：

```sh
# 1. 构建
python3 build.py

# 2. 改 package.json 的 version，然后提交代码
git add -A
git commit -m "feat: ..."
git push origin main
CODE=$(git rev-parse HEAD)

# 3. 改 index.json：version、publishTimestamp、source.commit = $CODE
python3 - "$CODE" <<'PY'
import io, json, sys, time
sha = sys.argv[1]
d = json.load(io.open("index.json", encoding="utf-8"))
v = d["plugins"][0]["versions"][0]
v["version"] = "1.1.1"
v["publishTimestamp"] = int(time.time())
v["source"]["commit"] = sha
io.open("index.json", "w", encoding="utf-8").write(json.dumps(d, ensure_ascii=False, indent=2) + "\n")
PY

# 4. 提交索引
git add index.json
git commit -m "chore: release 1.1.1"
git push origin main
```

## 推到哪里

都在**本仓库的 `main` 分支**，没有别的地方：

```
github.com/Yuhan-Wg/dsh-doc-vault
├── index.json      ← 市场索引，和代码放一起
├── package.json    ← 版本号必须与索引一致
├── client.js       ← build.py 产物，要一起提交
└── index.js / src/ / vendor/
```

索引地址（别人加的、DSH 读的都是这个）：

```
https://raw.githubusercontent.com/Yuhan-Wg/dsh-doc-vault/main/index.json
```

## 没有自动化的部分

这个仓库**没有 GitHub Actions**，没有任何东西会定时读取它。

「每天重建」是**别人的**市场（`realguan/dsh-plugin-market`），它的数据来自人工维护的
`awesome-dsh-plugin` 清单，与本仓库无关。我们推新版本，那个市场不会知道——除非插件被
`awesome-dsh-plugin` 收录。投稿方式见下方「想进大市场」。

## 发布后的生效时间

| 环节 | 延迟 |
| --- | --- |
| `raw.githubusercontent.com` 缓存 | 约 5 分钟（`max-age=300`） |
| 用户刷新「发现」页 | 立刻看到新版本 |
| 已安装旧版的用户 | 插件页出现「有新版本」，由他们自己点升级 |

## 发版前检查

```sh
python3 build.py                      # 产物与源码一致
node --check client.js && node --check index.js
```

测试套件在仓库之外（`/tmp/cdptest`），那儿有一个 `panel_harness.js` 用 jsdom 加载真实的
`client.js` 来跑组件测试。

## 想进大市场（可选）

`realguan/dsh-plugin-market`（12,000+ 插件，能被别人搜到）的数据源是
[`awesome-dsh-plugin`](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)。

投稿就是**加一个文件** `data/plugins/<owner>__<repo>.yml`：

```yaml
url: https://github.com/Yuhan-Wg/dsh-doc-vault
name: Yuhan-Wg/dsh-doc-vault
category: docs
description:
  en: Browses a local folder or GitHub repository as a knowledge base, with a chapter outline and per-file HTML / Markdown / RAW views.
  zh: 把本地目录或 GitHub 仓库当作知识库浏览，提供章节导航，每个 Markdown 文件可切换 HTML / Markdown / RAW 视图。
icon: https://raw.githubusercontent.com/Yuhan-Wg/dsh-doc-vault/main/assets/icon-180.png
```

注意事项：

- 图标必须是**位图**（png/jpg/webp），SVG 不收 —— 仓库里的 `assets/icon-180.png` 就是为这个准备的
- 分类取值见对方的 `contributing.md`（`docs` 最贴切）
- 描述里出现 `: ` 必须加引号
- 合入后由对方每天重建索引，最多一天后出现在大市场里

## 常见问题

**改了代码但市场里还是旧版**
索引没更新。市场读的是 `index.json` 里的 `commit`，不是分支。

**用户装了却提示有新版本**
`package.json` 的 `version` 和 `index.json` 的不一致，见上文。

**索引校验失败**
多半是 `engines.dsh` 的范围问题：预发布版（如 `0.2.3-alpha.2`）不满足 `>=0.2.0`
这类普通范围，需要写成 `>=0.2.3-alpha.2`。

**推送后立刻刷新看不到**
raw 的 5 分钟缓存，等一下。
