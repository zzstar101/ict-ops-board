import { API_BASE, MODE } from './config.ts';

export const MCP_FALLBACK_ENDPOINT = 'https://ict-ops-board.zzstarwork.workers.dev/api/mcp';

export function mcpEndpointUrl(): string {
  if (API_BASE) return `${API_BASE}/api/mcp`;
  if (typeof location !== 'undefined' && MODE !== 'pages') return `${location.origin}/api/mcp`;
  return 'http://127.0.0.1:8792/api/mcp';
}

export const MCP_TOOLS = [
  {
    name: 'ict_list_boards',
    title: '发现全部榜单与算子权重',
    desc: '列出赛事总榜与全部算子单题榜的 slug、难度系数（×1/×2/×3）、榜首奖励（+10×难度）、当前榜首与抓取时效。',
  },
  {
    name: 'ict_query_leaderboard',
    title: '筛选与分页查榜',
    desc: '按关键词搜索总榜或单题榜（如 concatd），支持按全通 / 手握榜首筛选并分页。',
  },
  {
    name: 'ict_get_team',
    title: '队伍全题画像与提分诊断',
    desc: '输入队名或队伍 ID，返回该队在全部算子上的排名、加权分、距榜首分差及反超榜首可获总分增量。',
  },
  {
    name: 'ict_compare_teams',
    title: '两支队伍全题横向 PK 对比',
    desc: '对比两支队伍的总分、基础加权分、榜首奖励及每道算子的分差与优势/追分突破口。',
  },
  {
    name: 'ict_analyze_cutoff',
    title: '分数线与冲刺全通分析',
    desc: '计算指定名次（如前 10 / 前 50 / 前 100）的分数线、指定队伍差距及冲刺全通人数。',
  },
  {
    name: 'ict_analyze_problem',
    title: '算子榜首战局与公开用例 tbest / est_hid',
    desc: '总览全部算子的榜首归属、冠亚军分差与离群 tbest；指定算子时返回公开用例 tbest 持有者与前 10 名表现（第二批多用例支持按 caseBatch=1..5 分批查看）。',
  },
  {
    name: 'ict_recent_activity',
    title: '近期刷分动态、藏分与放点信号',
    desc: '查询近 N 小时各题有效刷新与 150s 全量行为追踪流水（支持按 sandbag/probe/restore/hidden_gain/case_drop/case_adapt 等信号筛选），并附带藏分回撤雷达。',
  },
  {
    name: 'ict_team_history',
    title: '单支队伍逐题变动历史与观测峰值',
    desc: '查询任意队伍（含已离榜队伍）的每题历次提交、分数与 est_hid 变动、异常状态切换（RE/TLE/WA/CE）、历史最高峰值及总分排名轨迹。',
  },
  {
    name: 'ict_list_penalties',
    title: '成绩撤销 / 离榜观察榜',
    desc: '列出基于 150s 公开榜单差分观测到的整队离榜、提交数净回退、单题记录移除、提交时间倒流与存量离榜队伍，附变动前总分与历史最高分。',
  },
] as const;
