# 采集手册：渠道、命令、限流与兜底

**这份手册里的可达性是 2026-12-01 在本机实测的结果，不是文档承诺。**站点会改、网商会变、
沙箱与本机的网络策略也不同——**每次用之前先用一行 `curl` 探一下**，别照抄。

## 0 三个必须记住的坑

1. **托管搜索工具（`web_search`）可能整体失效**。它走 provider 的余额，失败是 402 而不是
   网络错误。**不要把它写成唯一入口**。
2. **GitHub 搜索接口限流是 10 次/分钟**，不是 60/小时（60/h 是 core 接口）。扫多个关键词
   必须串行或 `sleep 7`。
3. **公布日 ≠ 提交日**。arXiv 的 API `published` 是首版提交时间，比公布日早 3–5 天；
   拿它当「今天的新论文」会漏掉一整批。

## 1 渠道实测表

| 渠道 | 状态（2026-12-01 实测） | 怎么用 | 坑 |
|---|---|---|---|
| **publisher 直连 RSS** | ✅ 最稳 | `curl -sL "<feed>"` | TechCrunch AI 需浏览器 UA，否则 403；The Verge 是 **Atom** 不是 RSS；Google News RSS 的**链接是死链**（302 自跳转、base64 新格式不含原链），只能当标题+日期信号源 |
| **arXiv** | ✅ | 公布日取 `https://rss.arxiv.org/rss/cs.AI` 的 `<pubDate>`；原文取 `arxiv.org/list/cs.AI/recent` | API 的 `published` 落后公布日 3–5 天；**延迟真因是周末 + 14:00 ET 截稿**，凌晨跑 API 只能看到上一批 |
| **GitHub API** | ✅ | `api.github.com` | search 限流 10/min；`topic:agent` 在新仓库窗口常为 0；release 字段是 `tag_name` / `published_at`，**不是** `tag` / `published` |
| **GitHub trending** | ✅ 只能 curl | `curl -sL "https://github.com/trending?since=daily"`，按 `<article` 切块 | `web_fetch` 能返 200 但正文全是导航栏、仓库列表前就截断；`<article>` 里第一个 `href` 是 `/sponsors/xxx` **假阳性**，要取 `<h2>` 里的 |
| **GitHub 搜索 API** | ✅ | `api.github.com/search/repositories?q=...` | `created:>` 边界上 `total_count` 会从 16 跳到 72（索引滞后），**别只跑一次就下结论** |
| **官方模型库 API** | ✅ | `huggingface.co/api/models?sort=trendingScore&limit=10` | 字段：`likes` / `downloads` / `createdAt` / `trendingScore` |
| **x.com** | ⚠️ 可达但只有空壳 | 正文走 FxTwitter | 直连返回 SPA 空壳（无推文正文） |
| **FxTwitter** | ✅ | `api.fxtwitter.com/status/<id>` | **`HEAD` 恒 200**，用 `-I` 探测会误判可用，要用 GET；`created_at` 是 Twitter 老格式（非 ISO），窗口过滤用 `created_timestamp`（epoch） |
| **Nitter 公共实例** | ❌ 全灭 | — | 12 个公共实例全部超时；`cdn.syndication.twimg.com` 也超时。**X 的「搜索」环节无解**，只能从别的渠道拿到链接（如 GitHub issue 正文里扫 `x.com/*/status/\d+`） |
| **Reddit / Bluesky 公共 API** | ❌ 超时 | — | — |
| **`web_fetch`** | ⚠️ 质量按站点分化 | 博客类最好 | 同一 URL 拿到的正文可能被截断；**publisher 站点改用 `curl` + `grep '"datePublished"'`** 更稳 |
| **`web_search`** | ❌ 402（余额） | 作为「省事」路径，不是依赖路径 | 失败是 provider 余额问题，重试无用 |

## 2 采集纪律

### 2.1 一手优先

优先级：**官方文档 / 原始公告 / 源码 / 原始论文 / 作者本人说明** > 一手报道 > 二手转述。
二手转述只在回不到一手时用，并标成【自述】。

### 2.2 时间字段先确认再过滤

不同来源的时间字段名与格式都不一样，**过滤前先确认用哪个**：

| 来源 | 字段 | 注意 |
|---|---|---|
| GitHub release | `published_at` | ISO 8601 |
| arXiv API | `published` | **首版提交日，不是公布日**；公布日走 RSS |
| arXiv RSS | `pubDate` | RFC 822（`Mon, 30 Nov 2026 00:00:00 -0500`） |
| FxTwitter | `created_timestamp` | epoch 整数；`created_at` 是老格式 |
| 网页 | JSON-LD 的 `datePublished` | `curl -sL <url> \| grep '"datePublished"'` |

### 2.3 当场记元数据

每条素材立刻记：**标题 / URL 或 ID / 来源方 / 时间 / 一手还是转述 / 可信度初判 / 支撑哪个问题**。
事后补是补不回来的。

### 2.4 关键词搜索的两个坑

- `site:` 语法在部分工具里无效（实测），改用裸域名词：`"x.com" Anthropic OR OpenAI`；
- 搜索默认混入旧内容，**必须按时间字段二次过滤**。

## 3 采集脚本骨架

```bash
# GitHub：注意限流，多关键词要串行
curl -sL "https://api.github.com/search/repositories?q=created:>$(date -v-1d +%Y-%m-%d)+stars:>30+topic:ai&sort=stars&order=desc&per_page=20" \
  -D - -o /tmp/gh.json | grep -i "^x-ratelimit"
sleep 7   # search 是 10/min

# GitHub trending：只能 curl，按 <article> 切块，注意 sponsors 假阳性
curl -sL "https://github.com/trending?since=daily" -o /tmp/trending.html
grep -o 'href="/[^"]*/[^"]*"' /tmp/trending.html | sort -u | grep -v sponsors | head -40

# arXiv：公布日走 RSS
curl -sL "https://rss.arxiv.org/rss/cs.AI" | grep -oE "<title>[^<]*|<pubDate>[^<]*|<link>https://arxiv.org/abs/[^<]*" | head -60

# publisher RSS：拿真实原文链接，再抓正文与发布日期
curl -sL -A "Mozilla/5.0" "https://techcrunch.com/category/artificial-intelligence/feed/" \
  | grep -oE "<title>[^<]*|<link>[^<]*|<pubDate>[^<]*" | head -40
curl -sL "<真实 link>" | grep -o '"datePublished":"[^"]*"' | head -1

# 模型库 trending
curl -sL "https://huggingface.co/api/models?sort=trendingScore&limit=10" | head -c 2000
```

**macOS 与 GNU 的日期写法不同**（`date -d` 是 GNU 专有）：

```bash
date -v-1d +%Y-%m-%d          # macOS / BSD
date -d '1 day ago' +%F       # GNU / Linux
```

## 4 失效时的降级顺序

1. 托管搜索工具（`web_search`）——省事，但可能整体 402；
2. **publisher 直连 RSS** ——最稳的兜底，TechCrunch / HF blog / The Verge / MIT Tech Review /
   ArsTechnica / arXiv RSS；
3. 官方 API（GitHub、模型库）——需要关键词与限流意识；
4. 站内搜索页 / 论坛 / issue 正文 —— 捞链接用。

**任何一条路都不通时，如实说明「这一渠道不可用」，不要用记忆里的内容冒充今天的事实。**
