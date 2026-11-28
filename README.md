# 知识力量 · Knowledge is Power

一个 DeepSeek Harness（DSH）插件：把一堆 Markdown 文档变成**可以像文档站一样浏览的知识库**。

关联一个本地目录或 GitHub 仓库，插件自动扫描其中的 `.md` 文件，提供左侧章节导航、教程风格组件渲染，以及 Site / Markdown / RAW 三种阅读方式。

```
┌─────────────┬──────────────────────────────────────────┐
│ 目录   27 章 │  Ch.1 Agent 的六层抽象                    │
│             │  ┌── Part 0 · 心智模型的锚点  阅读 12 分钟 ┐│
│ ▌Ch.0 为什么 │                                          │
│ ▌Ch.1 六层 ▸ │  1.1 六层总览                             │
│  ├ 1.1 总览  │  ┌ 架构图谱：点击节点展开展开说明 ┐         │
│  ├ 1.2 切分  │  │ L5 交互  ● 人类介入            │         │
│  └ 1.3 耦合  │  │ L4 上下文 ● token 预算 …        │         │
│  Ch.2 术语  │  └───────────────────────────────┘         │
│  Ch.3 …     │  ▸ 一条贯穿全教程的主线（提示框）           │
└─────────────┴──────────────────────────────────────────┘
```

## 特性

- **两种来源，随时切换**：本地目录 / GitHub 仓库（公开私有同一种，用 Deploy Key 认证）。切换时各自的配置互不覆盖。
- **三种阅读方式**，同一份源文件：
  - **Site** —— 按教程风格渲染，支持自定义标签（hero、统计行、目录卡片、提示框、架构图谱、自测题、卡片组）
  - **Markdown** —— 纯 Markdown 预览，自定义标签被剥离，正文一字不丢
  - **RAW** —— 原始文件内容
- **Markdown 原生语法全覆盖**（两种预览都支持）：ATX / Setext 标题、围栏与缩进代码块、嵌套引用与列表、任务列表、表格、分隔线、链接引用定义、行内 / 引用式 / 自动链接、图片、删除线、硬换行、反斜杠转义
- **原始 HTML 走白名单**：只放行 `kbd`、`details`、`br` 这类安全标签，事件属性与 `javascript:` 链接一律剥掉
- **章节导航只来自 Markdown 原生 `#` / `##`**：一级条目 = `#` 标题，二级条目 = `##` 标题并跟随当前章展开；`###` 及更深只作为正文小标题。不依赖任何自定义标签。
- **Finder 风格多级目录选择器**，只显示相对路径。
- **自动刷新可关**：默认每 30 秒问一次远端 head（可在设置里改 10/30/60/120 秒或关闭），发现新提交才拉取；手动刷新始终可用。
- **仓库同步**用浅克隆，认证用本机生成的 Deploy Key，私钥不离开本机，页面只显示指纹和复制按钮；本机 `gh` 已登录时自动回退到它的凭据通道。

## 安装

### 方式一：直接添加（推荐）

**插件 → 添加插件**，把下面任意一个地址粘进去：

```
https://github.com/Yuhan-Wg/dsh-knowledge-is-power
```

也可以写成 `git+https://github.com/Yuhan-Wg/dsh-knowledge-is-power.git` 或
`github:Yuhan-Wg/dsh-knowledge-is-power`，三种写法等价。

让 Agent 代为执行：

```
plugin_manager install_bundle target=https://github.com/Yuhan-Wg/dsh-knowledge-is-power
```

命令行等价：

```sh
dsh plugin --profile desktop add https://github.com/Yuhan-Wg/dsh-knowledge-is-power
```

> 想固定版本就带上提交号：`git+https://github.com/Yuhan-Wg/dsh-knowledge-is-power.git#<commit>`。
> 不带的写法跟随默认分支的最新提交。

### 方式二：从插件市场索引安装

DSH 的 **插件 → Discover**（实验性功能，需先在 **插件 → 实验性插件** 里打开
「自定义插件索引」）支持添加索引源。加上本仓库的索引地址：

```
https://raw.githubusercontent.com/Yuhan-Wg/dsh-knowledge-is-power/main/index.json
```

之后在 Discover 里搜索「知识力量 / Knowledge is Power」即可安装。

索引里钉的是**具体提交**，不是分支：列出的版本和装到的代码永远一致。新版本要先更新
`index.json` 才会出现在这里，步骤见 [docs/RELEASE.md](docs/RELEASE.md)。

### 方式三：本地目录

把仓库克隆到本地，在 **插件 → 添加插件** 里选这个目录：

```sh
git clone https://github.com/Yuhan-Wg/dsh-knowledge-is-power.git
dsh plugin --profile desktop add ./dsh-knowledge-is-power
```

改动代码后重新跑 `python3 build.py` 生成 `client.js`，再在插件页刷新即可生效。

## 配置

配置在**全局设置**里（左下角头像 →「设置」→「知识力量」），不在插件页面内。

| 配置项 | 说明 |
|---|---|
| 来源类型 | 本地目录 / GitHub 仓库，二选一 |
| 本地目录 | 用内置目录选择器挑选；也可在插件顶栏临时浏览别的目录，**不会改动默认目录** |
| GitHub 仓库 | 填仓库 URL（公开私有都行，`.../tree/main` 也认） |
| 仓库授权 | 自动生成 Deploy Key；私有仓库把公钥加到仓库的 Deploy keys，需要写入再勾 Allow write access |

## 文档

| 文档 | 内容 |
|---|---|
| [docs/TAGS.md](docs/TAGS.md) | **自定义标签完整语法参考**（每个标签的模板、属性、真实用例） |
| [docs/DETAIL.md](docs/DETAIL.md) | 插件功能细节与实现说明 |
| [docs/RELEASE.md](docs/RELEASE.md) | **发版流程**：改索引、两次提交、常见坑 |
| [.agents/skills/](.agents/skills/) | 写作 Skill：怎样写出符合本插件渲染要求的 Markdown，装进 DSH 后可直接让 Agent 按规范产出 |

## 装上写作 Skill

仓库里的 `.agents/skills/knowledge-is-power-markdown/` 是一个 DSH Skill，装好后 Agent 就能按本插件的规范产出文档。它放在仓库的 `.agents/skills/` 下 —— 这是 DSH 会扫描的项目技能目录。**在本仓库里开会话时自动就能看到**，不需要任何复制。

要在别的项目里用，把目录复制到那个项目的技能根：

```bash
cp -R .agents/skills/knowledge-is-power-markdown <你的项目>/.agents/skills/
# 或者放到全局：~/.dsh/skills/
```

## 发版

```sh
./release.sh 1.1.1 -m "feat: 这次改了什么" --push
```

一条命令完成：构建 → 改版本 → 提交代码 → 重写 `index.json` → 提交索引 → 推送。
细节和手动做法见 [docs/RELEASE.md](docs/RELEASE.md)。

## 开发

`client.js` 是**构建产物**，已提交，安装时直接使用。修改源码后需要重新构建：

```
src/client.src.js     手写逻辑
src/styles.css        插件自身样式
vendor/tutorial-template/   内联进产物的教程渲染器（md.js / app.js / style.css）
build.py              组装
client.js             产物（勿手改）
```

```bash
python3 build.py        # 生成 client.js
node --check client.js  # 语法检查
```

Client 模块不能 `require` 本地文件，所以渲染器与样式必须在构建时内联为单个文件。`src/styles.css` 里不能出现反引号或 `${`（它会被作为模板字符串内联，构建脚本会检查）。

## 许可

MIT
