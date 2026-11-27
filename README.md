# 知识力量 · Knowledge is Power

一个 DeepSeek Harness（DSH）插件：把一堆 Markdown 文档变成**可以像文档站一样浏览的知识库**。

关联一个本地目录或 GitHub 仓库，插件自动扫描其中的 `.md` 文件，提供左侧章节导航、教程风格组件渲染，以及 HTML / Markdown / RAW 三种阅读方式。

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

- **三种来源，随时切换**：本地目录 / 公开 GitHub 仓库 / 私有 GitHub 仓库（Personal Access Token）。切换时各自的配置互不覆盖。
- **三种阅读方式**，同一份源文件：
  - **HTML** —— 按教程风格渲染，支持自定义标签（hero、统计行、目录卡片、提示框、架构图谱、自测题、卡片组）
  - **Markdown** —— 标准 Markdown 预览，自定义标签被剥离，正文一字不丢
  - **RAW** —— 原始文件内容
- **章节导航只来自 Markdown 原生 `#` / `##`**：一级条目 = `#` 标题，二级条目 = `##` 标题并跟随当前章展开；`###` 及更深只作为正文小标题。不依赖任何自定义标签。
- **Finder 风格多级目录选择器**，只显示相对路径。
- **全部手动刷新**：没有任何定时器。想更新时自己点刷新。
- **仓库同步**用浅克隆，Token 只出现在进程环境里，不写进 `.git/config`。

## 安装

### 方式一：从插件市场索引安装（可检索）

DSH 的 **插件 → Discover** 支持添加插件索引。添加本仓库的索引地址：

```
https://raw.githubusercontent.com/Yuhan-Wg/dsh-knowledge-is-power/main/index.json
```

或直接用 Git 形式（索引文件在仓库根目录）：

```
git+https://github.com/Yuhan-Wg/dsh-knowledge-is-power.git
```

添加后即可在 Discover 里搜索「知识力量 / Knowledge」，点安装。

### 方式二：直接安装

让 Agent 执行：

```
plugin_manager install_bundle target=git+https://github.com/Yuhan-Wg/dsh-knowledge-is-power.git
```

或在 **插件 → 添加插件** 里填入上面的安装地址。

### 方式三：本地目录安装

把仓库克隆到本地，然后在 **插件 → 添加插件** 里选择这个目录。

## 配置

配置在**全局设置**里（左下角头像 →「设置」→「知识力量」），不在插件页面内。

| 配置项 | 说明 |
|---|---|
| 来源类型 | 本地目录 / 公开仓库 / 私有仓库，三选一 |
| 本地目录 | 用内置目录选择器挑选；也可在插件顶栏临时浏览别的目录，**不会改动默认目录** |
| 公开仓库 | 填仓库 URL，如 `https://github.com/user/repo` |
| 私有仓库 | 仓库 URL + GitHub Personal Access Token（需 `repo` 读权限） |

## 文档

| 文档 | 内容 |
|---|---|
| [docs/TAGS.md](docs/TAGS.md) | **自定义标签完整语法参考**（每个标签的模板、属性、真实用例） |
| [docs/MARKDOWN.md](docs/MARKDOWN.md) | 怎样写出符合本插件渲染要求的 Markdown 文档 |
| [docs/DETAIL.md](docs/DETAIL.md) | 插件功能细节与实现说明 |
| [skill/](skill/) | 给 Agent 用的写作 Skill：装进 DSH 后可直接让它按规范产出文档 |

## 装上写作 Skill

仓库里的 `skill/knowledge-is-power-markdown/` 是一个 DSH Skill，装好后 Agent 就能按本插件的规范产出文档。把整个目录复制到技能根目录之一：

```bash
cp -R skill/knowledge-is-power-markdown ~/.dsh/skills/
```

（也可放到项目的 `.dsh/skills/`、`.agents/skills/`，或 `~/.agents/skills/`。）复制后在会话里就能看到 `knowledge-is-power-markdown`。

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
