import { Link } from '@tanstack/react-router';
import { useCallback, useEffect, useState } from 'react';
import { fmtInt, fmtPct, fmtTime, timeAgo } from '../../shared/format.ts';
import type { ChangeSignal, NamedCount, OpsHealthStats, StatsSummary } from '../../shared/types.ts';
import { SIGNAL_META } from '../components/ui.tsx';
import { fetchStats } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import { cycleThemeMode, useThemeMode } from '../lib/theme.ts';

const KEY_STORE = 'ict-ops:stats-key';

const DEV_LABELS: Record<string, string> = {
  desktop: '桌面端',
  mobile: '移动端',
  tablet: '平板',
  bot: '爬虫 / 脚本',
};

function fmtBytes(bytes: number | null): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/** 从 URL hash (#key=...) 或 query (?key=...) 提取直达密钥并立刻从地址栏抹除，避免泄露 */
function readInitialKey(): string {
  if (typeof window === 'undefined') return '';
  try {
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const searchParams = new URLSearchParams(window.location.search);
    const fromUrl = (hashParams.get('key') || searchParams.get('key') || '').trim();
    if (fromUrl) {
      sessionStorage.setItem(KEY_STORE, fromUrl);
      window.history.replaceState(null, '', window.location.pathname);
      return fromUrl;
    }
    return sessionStorage.getItem(KEY_STORE) || '';
  } catch {
    return '';
  }
}

export function StatsPage() {
  const [key, setKey] = useState(readInitialKey);
  const [input, setInput] = useState(key);
  const [days, setDays] = useState(14);
  const [data, setData] = useState<StatsSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tick, setTick] = useState(0);
  const theme = useThemeMode();
  const now = useNow(5_000);

  const load = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!key) return;
    let alive = true;
    setLoading(true);
    setErr(null);
    fetchStats(key, days)
      .then((d) => alive && setData(d))
      .catch((e: Error) => alive && setErr(e.message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [key, days, tick]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = input.trim();
    try {
      sessionStorage.setItem(KEY_STORE, clean);
    } catch {
      /* ignore */
    }
    setKey(clean);
  };

  const logout = () => {
    try {
      sessionStorage.removeItem(KEY_STORE);
    } catch {
      /* ignore */
    }
    setKey('');
    setInput('');
    setData(null);
    setErr(null);
  };

  const copyDirectLink = async () => {
    if (!key) return;
    const url = `${window.location.origin}${window.location.pathname}#key=${encodeURIComponent(key)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* ignore */
    }
  };

  const maxPv = data ? Math.max(1, ...data.series.map((s) => s.pv)) : 1;

  return (
    <div className="min-h-dvh">
      <title>后台数据统计 - ICT 算子赛实时看板</title>
      <header className="sticky top-0 z-20 border-b border-[var(--rule)] bg-[var(--surface)]/92 backdrop-blur-md">
        <div className="mx-auto flex h-13 max-w-[1120px] items-center justify-between gap-2 px-4 sm:px-6">
          <Link to="/" search={{}} className="text-sm font-semibold text-[var(--ink)] hover:text-[var(--signal)]">
            ← 返回榜单
          </Link>
          <div className="flex items-center gap-1.5">
            {data && (
              <>
                <button type="button" onClick={load} disabled={loading} className="editorial-btn px-2.5 py-1 text-xs">
                  {loading ? '刷新中…' : '刷新'}
                </button>
                <button type="button" onClick={copyDirectLink} className="editorial-btn px-2.5 py-1 text-xs">
                  {copied ? '已复制直达链接' : '复制直达链接'}
                </button>
                <button type="button" onClick={logout} className="editorial-btn px-2.5 py-1 text-xs">
                  退出
                </button>
              </>
            )}
            <button type="button" onClick={cycleThemeMode} className="editorial-btn px-2.5 py-1 text-xs">
              {theme === 'system' ? '自动' : theme === 'light' ? '浅色' : '暗色'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1120px] space-y-5 px-4 py-8 sm:px-6">
        {!key || err ? (
          <form onSubmit={submit} className="editorial-panel mx-auto max-w-md space-y-3 p-5">
            <h1 className="text-base font-semibold text-[var(--ink)]">后台数据统计密钥</h1>
            <p className="text-xs text-[var(--ink-2)]">
              需配置服务端环境变量 <code className="num">STATS_KEY</code> 后可用；也支持使用 <code className="num">/stats#key=...</code> 直达链接自动登录。
            </p>
            {err && <div className="text-xs text-[var(--signal)]">鉴权或请求失败：{err}</div>}
            <input
              type="password"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="输入 STATS_KEY"
              className="editorial-input w-full"
            />
            <button type="submit" className="editorial-btn w-full" aria-pressed="true">
              查看统计
            </button>
          </form>
        ) : loading && !data ? (
          <div className="editorial-panel p-8 text-center text-sm text-[var(--ink-2)]">加载中…</div>
        ) : data ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="text-lg font-semibold text-[var(--ink)]">运维与访问统计后台（近 {data.days} 天）</h1>
                <p className="text-xs text-[var(--ink-3)]">匿名聚合统计，不存原始 IP 与 Cookie</p>
              </div>
              <div className="flex gap-1.5">
                {[7, 14, 30].map((d) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={days === d}
                    onClick={() => setDays(d)}
                    className="editorial-btn px-2.5 py-1 text-xs"
                  >
                    {d} 天
                  </button>
                ))}
              </div>
            </div>

            {/* Traffic & MCP KPIs */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">当前在线 WS</div>
                <div className="num mt-1 text-2xl font-light text-[var(--pass)]">{fmtInt(data.online)}</div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">实时连接终端</div>
              </div>
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">今日 PV / UV</div>
                <div className="num mt-1 text-2xl font-light">
                  {fmtInt(data.today.pv)} <span className="text-sm text-[var(--ink-3)]">/ {fmtInt(data.today.uv)}</span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">{data.today.day}</div>
              </div>
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">区间总 PV / 日 UV 峰</div>
                <div className="num mt-1 text-2xl font-light">
                  {fmtInt(data.totals.pv)} <span className="text-sm text-[var(--ink-3)]">/ {fmtInt(data.totals.uvPeak)}</span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">累计 UV·日 {fmtInt(data.totals.uvDaySum)}</div>
              </div>
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">MCP 调用（今日 / 区间）</div>
                <div className="num mt-1 text-2xl font-light text-[var(--signal)]">
                  {fmtInt(data.today.mcp)} <span className="text-sm text-[var(--ink-3)]">/ {fmtInt(data.totals.mcp)}</span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">{data.mcpTools.length} 个活跃工具</div>
              </div>
              <div className="editorial-panel p-4 max-sm:col-span-2">
                <div className="text-xs text-[var(--ink-2)]">诊断 / CSV / 外链</div>
                <div className="num mt-1 text-2xl font-light">
                  {fmtInt(data.totals.team)}{' '}
                  <span className="text-sm text-[var(--ink-3)]">
                    / {fmtInt(data.totals.csv)} / {fmtInt(data.totals.out)}
                  </span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">
                  今日 {fmtInt(data.today.team)} / {fmtInt(data.today.csv)} / {fmtInt(data.today.out)}
                </div>
              </div>
            </div>

            {/* 150s Polling & DO SQLite Ledger Health */}
            {data.ops && <OpsHealthSection ops={data.ops} now={now} />}

            {/* Daily PV / UV Series Chart */}
            {data.series.length > 0 && (
              <section className="editorial-panel p-4">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-xs font-semibold text-[var(--ink-2)]">每日 PV / UV 趋势</h2>
                  <div className="num flex items-center gap-3 text-[11px] text-[var(--ink-3)]">
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block size-2 rounded-xs bg-[var(--ink)]/30" />
                      PV
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block size-2 rounded-xs bg-[var(--signal)]" />
                      UV
                    </span>
                  </div>
                </div>
                <div className="flex h-40 items-end gap-1.5 border-b border-[var(--rule)] pb-2 pt-3">
                  {data.series.map((s) => {
                    const pvPct = (s.pv / maxPv) * 100;
                    const uvPct = (s.uv / maxPv) * 100;
                    return (
                      <div
                        key={s.day}
                        className="group relative flex h-full flex-1 items-end justify-center"
                        title={`${s.day}：PV ${fmtInt(s.pv)} · UV ${fmtInt(s.uv)} · MCP ${fmtInt(s.mcp)} · 诊断 ${fmtInt(s.team)} · CSV ${fmtInt(s.csv)}`}
                      >
                        <div
                          className="w-full rounded-t-[2px] bg-[var(--ink)]/25 transition-opacity group-hover:opacity-90"
                          style={{ height: `${Math.max(s.pv > 0 ? 3 : 0, pvPct)}%` }}
                        />
                        <div
                          className="absolute right-0.5 bottom-0 left-0.5 rounded-t-[2px] bg-[var(--signal)]"
                          style={{ height: `${Math.max(s.uv > 0 ? 2 : 0, uvPct)}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
                <div className="num mt-1.5 flex justify-between text-[10px] text-[var(--ink-3)]">
                  <span>{data.series[0]?.day}</span>
                  <span>{data.series[Math.floor(data.series.length / 2)]?.day}</span>
                  <span>{data.series[data.series.length - 1]?.day}</span>
                </div>
              </section>
            )}

            <div className="grid gap-4 md:grid-cols-2">
              <BreakdownCard title="MCP 工具调用排行" items={data.mcpTools} />
              <BreakdownCard title="热门榜单 / 视图" items={data.boards} />
              <BreakdownCard title="访问来源" items={data.refs} />
              <BreakdownCard title="访问地区（Cloudflare Geo）" items={data.geo} />
              <BreakdownCard
                title="设备分布"
                items={data.dev.map((d) => ({ name: DEV_LABELS[d.name] ?? d.name, count: d.count }))}
              />
              {data.ops && (
                <BreakdownCard
                  title="150s 行为信号分布（累计）"
                  items={data.ops.signalBreakdown.map((s) => ({
                    name: SIGNAL_META[s.name as ChangeSignal]?.label ?? s.name,
                    count: s.count,
                  }))}
                />
              )}
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
}

function OpsHealthSection({ ops, now }: { ops: OpsHealthStats; now: number }) {
  const nextSec = ops.nextAlarmAt != null ? Math.max(0, Math.round((ops.nextAlarmAt - now) / 1000)) : null;
  return (
    <section className="editorial-panel p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-[var(--pass)] pulse-live" />
          <h2 className="text-sm font-semibold text-[var(--ink)]">150s 巡检与行为账本健康度</h2>
        </div>
        <span className="num text-[11px] text-[var(--ink-3)]">
          在线 {ops.pushIntervalSec}s 推流 / 无人 {ops.pollIntervalSec}s 巡检 · 5min Cron 保活
          {ops.trackedSince ? ` · 始于 ${fmtTime(ops.trackedSince)}` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">最近巡检</div>
          <div className="num mt-0.5 text-base font-semibold text-[var(--ink)]">
            {ops.lastCheckedAt ? timeAgo(ops.lastCheckedAt, now) : '—'}
          </div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">
            {ops.lastRefreshMs != null ? `抓榜耗时 ${fmtInt(ops.lastRefreshMs)} ms` : '待采集'}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">下次 DO Alarm</div>
          <div className="num mt-0.5 text-base font-semibold text-[var(--pass)]">
            {nextSec != null ? `${nextSec}s 后` : '未挂起'}
          </div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">
            {ops.nextAlarmAt ? fmtTime(ops.nextAlarmAt, true) : 'Cron 将自动唤醒'}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">单题变动流水</div>
          <div className="num mt-0.5 text-base font-semibold text-[var(--ink)]">{fmtInt(ops.problemChangeCount)}</div>
          <div className="num text-[10.5px] text-[var(--pass)]">近 24h +{fmtInt(ops.changes24h)}</div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">总榜轨迹行数</div>
          <div className="num mt-0.5 text-base font-semibold text-[var(--ink)]">{fmtInt(ops.totalChangeCount)}</div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">趋势点 {fmtInt(ops.historyPointCount)} 个</div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">追踪峰值条数</div>
          <div className="num mt-0.5 text-base font-semibold text-[var(--ink)]">{fmtInt(ops.peakCount)}</div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">队 × 算子历史最高</div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">DO SQLite 体积</div>
          <div className="num mt-0.5 text-base font-semibold text-[var(--ink)]">{fmtBytes(ops.dbSizeBytes)}</div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">上限 10 GB</div>
        </div>
      </div>
    </section>
  );
}

function BreakdownCard({ title, items }: { title: string; items: NamedCount[] }) {
  const total = items.reduce((s, i) => s + i.count, 0);
  return (
    <div className="editorial-panel p-4">
      <h2 className="mb-2.5 text-xs font-semibold text-[var(--ink-2)]">{title}</h2>
      {items.length === 0 ? (
        <div className="py-4 text-center text-xs text-[var(--ink-3)]">暂无记录</div>
      ) : (
        <div className="space-y-2 text-xs">
          {items.map((item) => (
            <div key={item.name} className="space-y-0.5">
              <div className="flex justify-between gap-2">
                <span className="truncate text-[var(--ink)]">{item.name}</span>
                <span className="num shrink-0 text-[var(--ink-2)]">
                  {fmtInt(item.count)} <span className="text-[var(--ink-3)]">({fmtPct(item.count, total, 0)})</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                <div
                  className="h-full bg-[var(--ink)]/55"
                  style={{ width: `${total ? Math.max(2, (item.count / total) * 100) : 0}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
