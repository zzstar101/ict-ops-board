<div align="center">

<img src="src/web/icon.svg" width="72" height="72" alt="ICT-Ops-Board logo" />

# ICT 算子赛实时看板

**第十一届华为 ICT 大赛｜昇腾 AI 算子开发赛道（决赛）—— 双批次总榜轮廓与矩阵、多用例 `tbest` 耗时与热力对比、放点与配额监控、动态榜首分析与 MCP 查榜**

[![在线看板](https://img.shields.io/badge/在线看板-GitHub_Pages-c83226?style=flat-square&logo=github)](https://zzstar101.github.io/ict-ops-board/)
[![实时直连](https://img.shields.io/badge/实时直连-ict.nerv--base.com-f38020?style=flat-square&logo=cloudflare&logoColor=white)](https://ict.nerv-base.com/)
[![Pages](https://img.shields.io/github/actions/workflow/status/zzstar101/ict-ops-board/pages.yml?style=flat-square&label=快照构建)](https://github.com/zzstar101/ict-ops-board/actions/workflows/pages.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-15803d?style=flat-square)](LICENSE)

</div>

数据来自 [cannjudge.cn/public/ictcompetition](https://cannjudge.cn/public/ictcompetition) 公开接口，免登录直查全量 800+ 上榜队伍与全部 Ascend C 算子单题榜。决赛算子题分两批合计计入决赛总分：第一批截至 2026-12-28 23:59（固定公开 5/50 点、全 50 点判分、每人每日 50 次）；第二批为 2027-01-05 至 2027-03-04 18:00（分 5 批逐步公开 10→50 点、仅已公开点判分、全队 3 人共享每日 100 次）。

- **在线看板（GitHub Pages）**：<https://zzstar101.github.io/ict-ops-board/> —— 公开首页，优先接收实时推送；实时服务不可达时自动降级到每 10 分钟构建的静态快照
- **实时直连（Cloudflare Worker）**：<https://ict.nerv-base.com/> —— 边缘缓存 + Durable Object 全局共享热缓存 + WebSocket 实时推送

## 怎么用

| 想看什么 | 怎么做 |
| --- | --- |
| **一眼扫视各题强弱与多维排序** | 默认「总榜总览 · 轮廓视图」每行附带全题柱状轮廓（红=单题第 1），支持按总分 / 基础加权分 / 通过题数 / 提交数 / 最近活跃排序；切到「矩阵视图」可按单题得分排序 |
| **查单题公开用例耗时、反推 `est_hid` 与多用例热力条** | 切到「单题算子榜」，点击任意算子：第一批展示 5 公开用例 `tbest` 持有者与 45 隐藏用例反推均分 `est_hid`；第二批自动切换为 10→50 用例紧凑热力条、分批均分、近最优数与最慢短板定位，并标注极端离群 `tbest` |
| **盯住自己的队 / 对手、今日配额与规则红线** | 点行首 ☆ 收藏置顶到对比条（实时展示今日已交次/配额，满 2 队可一键 **PK**）；顶部可开启「盯盘提醒」及打开「规则与放点日程」速查两批机制、5 批放点表与 13 条合规红线 |
| **提分诊断 · What-if 沙盘 · 队伍 PK** | 点击任意队名打开抽屉：可展开每题 5 用例实测耗时与队内成员分工，切到「提分沙盘」模拟调分后的新总分、榜首抢夺与预计名次，或切到「队伍横向 PK」与任意对手逐题对比 |
| **看榜首争夺、区分度与历史走势** | 「榜首与提分分析」列出各题 `#1` / `#2` 分差、算子分位区分度与人均踩坑提交次数；「分数分布与走势」追踪分数线与 `tbest` 收敛曲线 |
| **看刚刚谁刷分 / 藏后手 / 做 Probe / 撤分离榜** | 「近期动态」内置 150s 全量行为追踪、「藏后手/异常回撤雷达」与「撤分 / 离榜观察榜」，自动标注 `撤分回滚 / 藏分回撤 / 疑似 Probe / 亮牌恢复 / 隐藏突破 / 公开冲刺 / 夺冠`，并保留每队每题历史峰值及撤分/离榜队伍的变动前总分与历史最高分 |
| **导出表格 / 快捷键 / 分享视图** | 按 `/` 或 `⌘K` 速搜；「CSV」支持纯前端导出（含当前筛选结果与离线降级模式）；地址栏同步视图与弹窗状态，可直接复制分享 |

## 计分规则与动态 `tbest` 说明

- **总分公式**：
  $$\text{总分} = \sum_{i=1}^{10} (\text{难度系数}_i \times \text{单题得分}_i) + \sum_{i:\,\text{rank}_i = 1} (\text{难度系数}_i \times 10)$$
  当前 10 题难度分布：`×1`（1 题）、`×2`（5 题）、`×3`（4 题），总权重 `23` + 榜首奖励池 `230`。
- **动态 `tbest` 重算**：每道算子的 50 个用例（5 公开 + 45 隐藏）按各自全场最优耗时 `tbest` 动态计分——只要有队伍刷新任一用例的 `tbest`，同题所有队伍分数都会随之重算；因此优化出更快的 `tbest` 具备「自己涨分 + 压低对手分」的双向收益。

## 用 AI 读榜（MCP）

提供公开只读、免 API Key 的 **Streamable HTTP MCP** 接口（接入文档位于 `/mcp`）：

- 端点：`https://ict.nerv-base.com/api/mcp`（若遇自定义域 WAF 拦截非浏览器 UA，可使用直连端点 `https://ict-ops-board.zzstarwork.workers.dev/api/mcp`）
- Claude Code 一行接入：
  ```bash
  claude mcp add --transport http ict-ops-board https://ict-ops-board.zzstarwork.workers.dev/api/mcp
  ```
- 提供 9 个只读工具：`ict_list_boards`、`ict_query_leaderboard`、`ict_get_team`、`ict_compare_teams`、`ict_analyze_cutoff`、`ict_analyze_problem`、`ict_recent_activity`、`ict_team_history`、`ict_list_penalties`。

## 架构与缓存设计

```mermaid
flowchart LR
  U[浏览器 / AI MCP] -- HTTP / WS --> W[Cloudflare Worker<br/>边缘 Cache API]
  U -. Worker 不可达 .-> P[GitHub Pages<br/>data/snapshot.json]
  W --> H[(BoardHub DO<br/>全局热快照 · Single-Flight · WS 推送)]
  W --> S[(BoardStats DO<br/>可选匿名统计)]
  H --> O[CANNJudge 公开接口]
  A[GitHub Actions<br/>每 10 分钟] --> O
  A --> P
```

- **四层缓存**：Isolate 内存 TTL + 并发合并 + `stale-while-error` → Cloudflare 边缘 `caches.default`（30s 新鲜 / 300s SWR）→ 全局 Durable Object `BoardHub` 持久化 gzip 快照 + Single-Flight 防击穿 → GitHub Pages 每 10 分钟静态快照兜底。

## 本地运行与自部署

```bash
bun install
bun run dev            # 本地开发 → http://127.0.0.1:8792
bun test               # 单元测试 + API/MCP 集成测试
bun run typecheck      # TypeScript 严格检查（含 Worker 类型）
bun run build          # 打包前端静态资源 → dist/client
bun run build:pages    # 打包 Pages + 抓取最新线上快照 → dist/pages
bun run worker:deploy  # 部署到 Cloudflare Worker
```

### 自动部署

推送到 `main` 会同时触发两个工作流：

- `.github/workflows/pages.yml`：构建 GitHub Pages 静态快照（每 10 分钟也会定时刷新）。
- `.github/workflows/deploy-worker.yml`：执行 `wrangler deploy`，同时更新 `*.workers.dev` 地址和 `ict.nerv-base.com` 自定义域（自定义域声明在 `wrangler.jsonc` 的 `routes` 中，部署时自动保持绑定）。

Worker 自动部署需要在仓库 Settings → Secrets and variables → Actions 中配置：

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | Cloudflare API Token，至少包含 Workers Scripts:Edit、Workers Routes:Edit、Account Settings:Read、Zone:Read |
| `CLOUDFLARE_ACCOUNT_ID` | Variable | Cloudflare 账户 ID（`wrangler whoami` 可查） |

配置后也可在 Actions 页面手动运行 **Deploy Cloudflare Worker**。

### 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `PORT` / `HOST` | 本地服务端口与地址 | `8792` / `127.0.0.1` |
| `CONTEST_SLUG` | CANNJudge 公开赛事 slug | `ictcompetition` |
| `CONTEST_ID` | CANNJudge 赛事 ObjectId | `6a9e2d04bf41025d60f21804` |
| `CACHE_TTL_MS` | 上游缓存 TTL（毫秒） | `25000` |
| `PUSH_INTERVAL_MS` | WebSocket 推送间隔（毫秒） | `30000` |
| `LIVE_ORIGIN` | GitHub Pages 优先连接的 Worker 地址 | `https://ict.nerv-base.com` |
| `STATS_KEY` | 可选：开启 `/stats` 匿名统计后台的密钥 | 未开启 |

---

<div align="center"><sub>以 <a href="LICENSE">MIT</a> 协议开源 · 数据来自 <a href="https://cannjudge.cn/public/ictcompetition">CANNJudge</a> 公开榜单接口。</sub></div>
