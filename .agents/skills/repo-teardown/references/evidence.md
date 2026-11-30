# 取证：命令、画像卡与证据纪律

## 1 命令清单（15 分钟，不读代码）

```bash
# 体量与语言分布
tokei .
cloc --exclude-dir=vendor --exclude-dir=node_modules .

# 活跃度：一年提交数、贡献者结构、发版节奏
git log --oneline --since="1 year ago" | wc -l
git shortlog -sne --since="1 year ago"
git tag --sort=-creatordate | head -20

# 真正的核心：两年内被改得最多的文件
git log --format= --name-only --since="2 years ago" \
  | sort | uniq -c | sort -rn | head -40

# 复杂度热点：最大的源文件
find . -name '*.go' -o -name '*.ts' -o -name '*.py' \
  | xargs wc -l 2>/dev/null | sort -n | tail -30

# 依赖面与循环依赖
cat go.mod package.json Cargo.toml pyproject.toml 2>/dev/null
madge --circular --extensions ts,js src/ 2>/dev/null

# 社区信号
gh repo view owner/name --json stargazerCount,forkCount,licenseInfo,createdAt
gh search issues --repo owner/name --state closed --sort comments --limit 30
gh pr list --repo owner/name --state merged --limit 100
```

两条经验：

- **修改频次比文件大小更能指出核心。** 一个 200 行但每周都被改的文件是项目的心跳；
  一个 3000 行但两年没动过的文件多半是历史包袱。
- **贡献者分布比 star 数更能预测风险。** star 10000 但只有一位维护者的项目，和
  star 800 有 20 位维护者的项目，风险完全不同。

**演化史**用 `git log --diff-filter=R --summary`、`git log --stat`、必要时
`git show <sha>` 定位结构性变化（目录重组、新增子系统、砍掉旧接口）。

## 2 项目画像卡

把命令结果压成一张一页纸的卡片，正文反复引用它，不要每次重新描述项目。

| 字段 | 填什么 | 怎么取 |
|---|---|---|
| 一句话定位 | 动词 + 对象 + 约束 | 结论 |
| 许可证 | SPDX 名 + 商用/闭源分发限制 | `LICENSE` |
| 首次 / 最近发布 | 日期 + 版本号 | `git tag` |
| 维护者人数 | 近一年有提交的人数 | `git shortlog -sne` |
| 核心语言与规模 | 语言 + 有效行数（去掉 vendor/生成物） | `tokei` + `cloc` |
| 最大的三个目录 | 路径 + 各自行数 | `cloc --by-dir` |
| 依赖数量 | 直接依赖数 + 最重的三个 | 依赖清单文件 |
| 风险信号 | 见下 | 人工判断 |

**规模要对账**：用代码里的参数公式回算参数量/中间层大小，和 README 的数字逐条比对。
对不上不是「算错了」，往往是**代码已经变了、历史表格没跟上**——这时要在文章里点出来。

## 3 风险信号（前置写，不要藏文末）

- **Bus factor 极低**：前两位贡献者占了绝大多数提交，要点名到具体数字；
- **发版靠 tag 不靠版本号**：没有可复现的版本基线，只有 commit；
- **依赖钉死**：主版本锁死后，升级要动一片；
- **README 与代码默认值有出入**：社区 issue 里常有这类对照，值得搜一遍；
- **训练/推理脚本对平台有隐式前提**（如某行 import 的顺序、某端口被三方占用）。

这些不是负面评价，是读者需要的**前置事实**：读者在第 2 章就该知道，后面所有
「推荐」都要打上这个折扣。

## 4 证据分级：全文统一

| 标注 | 含义 | 写法 |
|---|---|---|
| `【代码】` | 在给定行号可直接核对 | `path/to/file.py:120` |
| `【作者】` | README / issue / PR 里的原话 | 直接引用，注明出处链接 |
| `【推断】` | 你的解读 | 明写「我的判断是……因为……」，附推导依据 |

**混在一起是解析文章最常见的信任杀手**：读者分不清哪句是作者说的、哪句是你编的，
于是整篇都不敢信。

## 5 交叉验证规则

1. **关键结论至少两路来源**：源码 + 文档，或源码 + issue 讨论。单一来源的结论要么
   标成推断，要么不写。
2. **数字按字节核对**：代码点、参数公式、版本号、特殊字符，都用脚本逐字节验，
   不要相信肉眼。
3. **两条来源冲突时**：以**可复现的核对**为准，并把冲突本身写进文章
   （「README 说 X，代码里是 Y」本身就是有价值的信息）。
4. **「原话」要逐字引**：不要转述成自己的句子再当作者观点。
5. **不确定的宁可不写**：一个没核实的具体数字，比一句留白更伤可信度。

## 6 识别静默降级（最贵的 bug 都在这里）

大模型/工程类项目里，「不报错但结果不对」比崩溃更值得写进文章。常见形态：

| 形态 | 怎么找 |
|---|---|
| 加载权重/配置用宽松模式（`strict=False` 一类） | grep `strict=` / `ignore_errors` / `try/except` 包裹的加载路径 |
| 精度/后端自动降级 | grep `is_available` / `supported` / `fallback`，看降级时有没有提示 |
| 缓存对象被静默丢弃 | grep `hasattr(` 后的 `= None` |
| 数值/长度补零对齐 | grep `pad` / `append(0` 附近的计数校验 |
| 解析失败被 `continue` 吞掉 | grep `except:` / `except Exception: continue` |
| 文档默认值与代码默认值 | 直接 diff README 里的命令参数与 argparse 默认值 |

**写法**：给出「位置 → 现象 → 影响 → 什么时候会咬你」，不要只说「这里有 bug」。
