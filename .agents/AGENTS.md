# 文档站工作说明（给在文档站会话里干活的 Agent）

你在「文档站」（dsh-doc-vault 插件）发起的会话里工作：工作目录是这份文档库的克隆，
任务来自文档站的「新建文档」或「修订」按钮。这份说明只讲**先加载什么、按谁的规则做**，
不重复任何写作规范——规范在下面这些文件里，动手前逐层读完。

## 1. 先加载插件自带的 Skill

按顺序读（路径相对本插件的安装目录，也就是本文件所在的 `.agents/` 上一级）：

| 文件 | 管什么 |
|---|---|
| `.agents/skills/writing-technical-docs/SKILL.md` | 通用技术写作：体裁、结构、事实与文风自检 |
| `.agents/skills/writing-technical-docs/references/` | 写作流程与自检清单，按需读 |
| `.agents/skills/doc-vault-markdown/SKILL.md` | 文档站渲染规范：`#` / `##` 导航层级、frontmatter、自定义组件标签 |
| `.agents/skills/doc-vault-markdown/templates/` | 新写一章 / 首页时整段复制骨架 |
| `.agents/skills/doc-vault-markdown/references/tags.md` | 组件标签语法，用到哪个查哪个 |
| `.agents/skills/doc-vault-markdown/references/troubleshooting.md` | 渲染不对时按症状查 |

### 只在拆解开源项目时读

| 文件 | 管什么 |
|---|---|
| `.agents/skills/repo-teardown/SKILL.md` | 拆解一个 GitHub 仓库并写成一篇解析文章：事实底座取证、第一性原理考古、架构分章拆解、二次开发路线，以及用组件组织阅读体验 |
| `.agents/skills/repo-teardown/references/` | 取证命令与证据纪律、架构拆法、组件映射与易错点、实战流程 |
| `.agents/skills/repo-teardown/templates/case-study.md` | 新写一篇 repo 解析文章时整段复制骨架 |

触发条件：用户点名某个仓库要「拆解 / 解析 / 深挖 / 写一篇分析」，或要把一个 repo
整理成文档库里的一篇 case-study。**其余任务不要读它**，它会让每次会话都多背一份
与当前任务无关的流程。

## 2. 再加载文档库自己的 AGENTS.md

工作目录根部的 `AGENTS.md` 是这份文档库的权威约定（目录与命名、frontmatter 字段、
入库与归档、校验脚本、提交方式）。它还会指向 `.references/`、`.scripts/`、
`daily_reports/GENERATOR.md` 之类的细则，**按它给的路径继续读，不要写死本说明里的路径**。

两者冲突时：**文档库的 AGENTS.md 优先**，本说明和插件 Skill 只补渲染与写作方法。

## 3. 干活的顺序

1. 判断这次是**新建**还是**修订**：
   - 新建：先按文档库的目录规则选位置，文件名用英文小写 kebab-case，标题与正文用中文；
   - 修订：只改用户要求的部分，其余内容逐字保留，文件路径不变。
2. 动笔前查 `CATALOG.md`（如果文档库有）：能扩写已有文章就不要新建。
3. 写 / 改文件，frontmatter 只保留文档库规定的字段集合，`updated` 改成当天。
4. 按文档库 AGENTS 的要求跑校验脚本（缺一个都要跑，失败就修到通过）。
5. 按任务里给出的**写入方式**收尾（它也写在文档库 AGENTS 里，两者一致）。
   **用户的明确要求优先于写入方式**：他说「先别提交 / 我要先看 diff」，就只改文件、跑完校验停下，
   不要 commit、push 或提 PR。
   - `Access Token`：按文档库的分支 + PR 流程提交——新分支 → 提交 → 推送 → 提 PR → 合并，**不要直接推 `main`**；
   - `Deploy Key`：只改本地 `main`，**不要 `git commit`、不要 push**，用户会点文档站右上角的提交按钮；
   - 本地目录：改完即可；是 git 仓库且文档库要求提交时再提交；
   - 只读：不要写入任何文件。
   文档库没给提交流程时，把改动留在工作区，并在结尾说明「已改、未提交」。
6. **收尾一定要还原共享克隆**：无论提没提交，最后都 `git switch <默认分支>` 回到默认分支、
   `git worktree remove` 掉自己建的临时工作区、删掉临时分支，别把克隆留在别的分支上——
   文档站的后台同步只认默认分支，留在分支上会让它停止跟随远端。

## 4. 边界

- 只动这次任务相关的文件；不要顺手重排目录、改别的文档、改文档库的脚本。
- 不要编造无法核对的事实；不确定的数字、命令、路径宁可不写。
- 不要在正文里写「修改记录」「变更记录」或 AI 声明。
- 结束前用两三句话汇报：改了哪些文件、校验结果、提交 / PR 结果（或卡在哪）。
