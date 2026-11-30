# 更新已发布仓库：分支、PR 与多会话并发

适用于在文档站发起的会话里，把改动写回 GitHub 仓库（知识库、文档站仓库都算）。
**这些步骤由会话自己执行**：文档站只负责开会话、把写入方式告诉你，不再代替你改文件或提交
（Deploy Key 模式的页面提交按钮是唯一的例外）。

**更新方式由认证方式决定，两种模式不能混着用：**

| 认证方式 | 写入方式 | 适用场景 |
|---|---|---|
| Access Token | 独立工作区 → 分支 → push → PR → 自动合并 | 多会话 / 多窗口、需要隔离冲突、需要 PR 记录 |
| Deploy Key | 改动先写入本地 `main`，不自动提交；点页面提交按钮后 commit + rebase + push 默认分支，不建分支、不提 PR | 私人仓库、单会话、单人；**不要并发写** |
| 不认证（只读） | 不写入 | 只读公开仓库 |

下面第 1 节讲为什么多会话不能用直推；第 2 节是 **Access Token 模式**的标准流程；第 3 节是 Deploy Key 模式的边界。

## 为什么 Access Token 模式下不要直接推 `main`

插件在 `~/.dsh-doc-vault/repos/<owner>--<repo>` 里只保留一份克隆，所有窗口、所有会话共用；后台每 30 秒会 `fetch --depth 1` + `reset --hard` 跟随远端。直接往 `main` 提交会遇到：

1. **工作区被清空或被切走**：另一个会话的修订、插件轮询、或手动 checkout 都会改这份工作区，未提交的改动可能直接丢。
2. **非快进被拒**：两个会话都基于旧 `main` 提交，先推的成功，后推的 `rejected (non-fast-forward)`。
3. **冲突暴露太晚**：冲突在 push 时才出现，工作区里往往已经有半成品。
4. **没有闸门**：索引、lint、构建失败会直接落主线，且很难定位是哪个会话引入的。

分支 + PR 的价值不在于 PR 本身，而在于：每个改动基于明确基线、冲突在合并阶段处理、主线始终可发布。

Deploy Key 模式把改动先落在本地 `main`，由页面上的提交按钮手动 rebase 后推送默认分支，**只适合私人仓库、单会话/单写入者**；一旦有多个窗口同时更新，请改用 Access Token 模式，不要用 Deploy Key 并发写。

## Access Token 模式：标准流程（顺序不能反）

```sh
# 0. 共享克隆只读；每次更新用一个独立 worktree
SHARED=~/.dsh-doc-vault/repos/nahyuw--knowledge-base
BASE=main                     # 以仓库 AGENTS.md 为准，knowledge-base 是 main
TOPIC=docs/example-20261129   # <type>/<slug>-<日期>，slug 用英文小写 kebab-case
WT=/tmp/kb-$RANDOM

# 1. 先取最新基线并建工作区/分支，再动文件
git -C "$SHARED" fetch --depth 1 origin "$BASE"
git -C "$SHARED" worktree add "$WT" -b "$TOPIC" FETCH_HEAD

# 2. 在独立工作区里改文档
cd "$WT"
#    ……编辑……
python3 scripts/build_index.py
python3 scripts/validate_assets.py
python3 .skills/writing-technical-docs/scripts/lint_docs.py

# 3. 只提交本次改动
git add <文件>
git commit -m "docs(resources): ..."

# 4. 推分支，再提 PR 并合并
git push -u origin HEAD
gh api --method POST repos/<owner>/<repo>/pulls \
  -f title="docs(resources): ..." -f head="$TOPIC" -f base="$BASE" -f body="..."
gh api --method PUT repos/<owner>/<repo>/pulls/<number>/merge -f merge_method=merge

# 5. 回到共享克隆的默认分支并清理（不清理会导致插件停止跟随远端）
git -C "$SHARED" worktree remove --force "$WT"
git -C "$SHARED" branch -D "$TOPIC"
git -C "$SHARED" fetch --depth 1 origin "$BASE"
git -C "$SHARED" reset --hard FETCH_HEAD
git -C "$SHARED" worktree remove "$WT"
git -C "$SHARED" branch -D "$TOPIC" 2>/dev/null || true
```

仓库若有 `scripts/pr_merge.py`，优先用它，参数以仓库 `AGENTS.md` 为准。

### 为什么不能「先改再切分支」

- 改动先落在默认分支工作区，插件轮询或别的会话一次 `reset --hard` 就没了。
- `git switch -c` 会把未提交改动带到新分支，基线可能已经落后于远端。
- 之后 PR 合并时再处理冲突，成本更高。

## Deploy Key 模式：本地 main + 手动提交

Deploy Key 没有 API 凭据，插件不会（也无法）用它建 PR，而且**修订不会自动提交**。选择 Deploy Key 时：

```
修订 → 文件写进本地 main（含索引）→ 不提交
页面右上角「提交」按钮 → build_index → add -A → commit → fetch → rebase → push main
```

- 本地 `main` 有未提交改动或未推送提交时，按钮右上角出现红点；后台轮询会跳过同步，不覆盖本地工作。
- 提交说明由插件按改动文件自动生成，没有单独的说明输入框。
- rebase 冲突时插件中止 rebase、保留本地提交并报错；需要在本机
  `~/.dsh-doc-vault/repos/<owner>--<repo>` 里手动处理后再点提交。
- 这条路**没有 PR、没有合并冲突的缓冲**，也没有评审和 CI 闸门；主分支受保护时推送会被拒绝。
- 只适合「就我一个在更新」的场景。出现第二个窗口/会话开始写同一个仓库时，立刻改用 Access Token 模式。
- 不要为了用 Deploy Key 而在多个会话里各自 clone 后同时 push 默认分支：仍然会互相 non-fast-forward。

## 多会话并发规则（Access Token 模式）

- 本节的规则只适用于 Access Token 模式；Deploy Key 模式不支持多会话并发写。
- **共享克隆只读**：面板阅读、同步可以，但不要在其中 edit / add / commit / checkout / reset。写入一律在独立 `git worktree`（或临时 `git clone --depth 1`）里做。
- 每个会话用**唯一分支名**：`<type>/<topic>-<yyyymmdd>-<短id>`，避免撞名。
- 同一批文件被多个 PR 修改时，GitHub 会让后合并的那个变成不可合并；这是正常的，不要抢着 force push。
- 合并失败（405 / 409 / “not mergeable”）：
  ```sh
  git fetch origin "$BASE"
  git rebase "origin/$BASE"
  # 重跑校验
  git push            # 不要 --force
  # 再调 merge API
  ```
- **永远不要 force push 默认分支**，也不要 rebase 别人的 PR 分支。
- 多个 PR 尽量改不同文件；同一篇文档需要多人同时改时，先合并一个再让另一个 rebase。

## Access Token 模式下的并发

- 一个 token 代表一个账号：所有会话的提交作者相同。需要在历史里区分会话时，在 commit body 里写 `Session: <id>`，不要靠作者名。
- 建 PR 可以并发（分支名唯一）；合并由 GitHub 串行处理，同文件冲突会拒绝，按上一节 rebase 重试。
- 同一个 token 高频调用 API 会触发 secondary rate limit；不要轮询 `/check`，插件本身有 15 秒结果缓存。
- token 存在 `~/.dsh-doc-vault/token`（0600），多会话共享同一份是预期行为；不需要每个会话各存一个。

## 插件「修订」按钮与手动 git 的关系

- Host 里的修订是**串行**的：第二个并发修订会返回 409「另一个修订正在提交，请稍候」。
- 修订进行中，后台轮询会跳过同步，避免 `reset --hard` 打断写文件。
- 但这把锁**不覆盖外部 agent 的手动 git 操作**：修订进行时不要在共享克隆里 checkout / reset / commit。
- 插件修订的固定顺序：`fetch base → checkout docs/revise-* → 写文件 → build_index → commit → push → PR+merge → 回 base 并删分支`。
- Deploy Key 模式的修订只写本地 `main`，点提交按钮才 commit + rebase + push；没有 PR。多会话场景不要用它写入，保留为只读或备用凭据。

## 提交前自查

- [ ] 分支基于最新默认分支（`FETCH_HEAD`），不是旧基线
- [ ] 改动发生在独立 worktree / 临时 clone，共享克隆没有被写
- [ ] 分支名唯一且含主题与日期
- [ ] 仓库要求的索引、校验、lint 全部通过
- [ ] 只提交本次相关文件，没有夹带其他会话的改动
- [ ] PR 的 `base` 是仓库真实默认分支，正文写清改动范围
- [ ] 合并后清理 worktree 与本地分支
- [ ] 冲突用 rebase 解决，没有 force push
