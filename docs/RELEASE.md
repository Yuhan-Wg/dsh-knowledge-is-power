# 发版流程

## 发版必须由人发起

**改 `package.json` 的 `version`（或打 tag、跑 `./release.sh`）是一个需要明确指示的动作，不要顺手做。**

「提交代码」和「发版」是两件事：

| 动作 | 影响 |
| --- | --- |
| 提交并推送代码 | 仓库更新，**版本号不变**，装到的人还是跟着默认分支走 |
| 发版（改版本 + 打 tag） | 版本号变了，对别人可见，插件市场和 npm 都以它为准 |

所以平时改完功能，正常提交推送就行；想发版时再单独说一句。

## 一条命令

```sh
./release.sh 1.1.2 -m "feat: 这次改了什么" --push
```

`release.sh` 按顺序做：

1. `python3 build.py` 重新生成 `client.js`
2. **发布前扫描**：仓库里混进本机路径、邮箱、token、私钥，或 `cordis.patch.yml`
   里填了非空默认值，就中止
3. 把 `package.json` 的版本改成 `1.1.2`
4. 提交全部改动
5. 打注释 tag `v1.1.2`
6. 带 `--push` 时 `git push origin main --follow-tags`

publish 到 npm 另外单独执行，见下方「发布到 npm」。

不带 `--push` 就只提交和打 tag，推送由你手动确认。

## 为什么版本号和 tag 必须一起

插件市场（`awesome-dsh-plugin` 那套）按 `vX.Y.Z` / `X.Y.Z` 这类 tag 找版本，npm 按
`package.json` 的 `version`。两个数字不一致时，同一个提交会在两个地方显示成不同的版本。
`release.sh` 把两者绑在一起，就是为了避免这件事。

## 手动做同样的事

```sh
python3 build.py
# 改 package.json 的 version
git add -A && git commit -m "feat: ..."
git tag -a v1.1.2 -m "1.1.2"
git push origin main --follow-tags
```

## 发布到 npm

```sh
npm publish --registry=https://registry.npmjs.org --access public
```

注意三点：

- 默认 registry 可能是内网镜像，**必须带 `--registry`**
- 2FA 开了 `auth-and-writes` 时，`npm publish` 要么提示 6 位码（TOTP），要么需要
  「带 bypass 2FA 的 Granular Access Token」
- 包名已占用时不能覆盖同版本，改版本号再发

`package.json` 的 `files` 是**白名单**：只发 `index.js`、`client.js`、
`cordis.patch.yml`、`locale/`、`docs/`、`icon.svg`，加上 npm 自动包含的
`package.json` / `README.md` / `LICENSE`。`src/`、`vendor/`、`build.py`、
`release.sh` 都不会进包。

## 安装地址没有索引层

这个仓库**不维护自己的 index.json**。安装只有两种方式：

| 方式 | 地址 |
| --- | --- |
| 添加插件（跟随默认分支） | `https://github.com/nahyuw/dsh-doc-vault` |
| 添加插件（固定提交） | `git+https://github.com/nahyuw/dsh-doc-vault.git#<commit>` |
| 本地目录 | 克隆后在「添加插件」里选目录 |

等插件被收录进某个插件市场（例如 `awesome-dsh-plugin`），那个市场会自己生成索引，
从 `package.json` 和 tag 读版本，不需要本仓库提供任何文件。

## 发布后的生效

| 环节 | 延迟 |
| --- | --- |
| GitHub 仓库 | 立即 |
| npm（如果发了） | 立即，几分钟后可在 registry 查到 |
| 大市场索引 | 由对方每天重建，最多一天 |

## 发版前检查

```sh
python3 build.py                      # 产物与源码一致
node --check client.js && node --check index.js
```

测试套件在仓库之外（`/tmp/cdptest`），那儿有一个 `panel_harness.js` 用 jsdom 加载真实的
`client.js` 来跑组件测试。

## 想进大市场（可选）

`realguan/dsh-plugin-market`（12,000+ 插件）的数据源是
[`awesome-dsh-plugin`](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin)。

投稿就是**加一个文件** `data/plugins/<owner>__<repo>.yml`：

```yaml
url: https://github.com/nahyuw/dsh-doc-vault
name: nahyuw/dsh-doc-vault
category: docs
description:
  en: Turns a folder or GitHub repository of Markdown into a browsable documentation site with a chapter outline, tutorial tags, and Site / Markdown / RAW views.
  zh: 把本地目录或 GitHub 仓库里的 Markdown 变成可浏览的文档站：章节导航、教程风格组件，以及 Site / Markdown / RAW 三种视图。
icon: https://raw.githubusercontent.com/nahyuw/dsh-doc-vault/main/assets/icon-180.png
```

注意事项：

- 图标必须是**位图**（png/jpg/webp），SVG 不收 —— 仓库里的 `assets/icon-180.png` 就是为这个准备的
- 分类取值见对方的 `contributing.md`（`docs` 最贴切）
- 描述里出现 `: `（冒号加空格）必须加引号
- 合入后由对方每天重建索引，最多一天后出现在大市场里

## 常见问题

**用户装了却提示有新版本**
`package.json` 的版本和 tag 不一致，或者改了版本没打 tag。

**推送后立刻看不到**
先确认推的是 `main`，并且 `--follow-tags` 把 tag 一起推了（只推分支 tag 不会跟过去）。

**npm 发不上去**
`dsh plugin` 发布需要登录公共 registry：`npm login --registry=https://registry.npmjs.org`，
默认源可能是内网镜像，发布时要显式带 `--registry`。
