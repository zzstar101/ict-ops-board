import { RotateCw } from 'kubai-icons-react/line';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { fmtInt, fmtPct, fmtTime, timeAgo } from '../../shared/format.ts';
import type { ChangeSignal, NamedCount, OpsHealthStats, StatsSummary } from '../../shared/types.ts';
import { BklitBarChart, type BklitBarDatum } from '../components/charts/index.ts';
import { FloatingNavIsland } from '../components/FloatingNavIsland.tsx';
import { Button } from '../components/primitives/button.tsx';
import { NumberTicker } from '../components/primitives/number-ticker.tsx';
import { SegmentedControl, type SegmentedOption } from '../components/primitives/segmented-control.tsx';
import { SIGNAL_META } from '../components/ui.tsx';
import { fetchStats } from '../lib/api.ts';
import { cn } from '../lib/cn.ts';
import { useNow } from '../lib/hooks.ts';
import { toast } from '../lib/toast.ts';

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

const DAY_OPTIONS: SegmentedOption<string>[] = [
  { value: '7', label: '7 天' },
  { value: '14', label: '14 天' },
  { value: '30', label: '30 天' },
];

export function StatsPage() {
  const [key, setKey] = useState(readInitialKey);
  const [input, setInput] = useState(key);
  const [days, setDays] = useState(14);
  const [data, setData] = useState<StatsSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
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
      toast.success('已复制直达链接', '包含密钥哈希，请勿公开分享');
    } catch {
      toast.error('复制失败');
    }
  };

  const seriesBars = useMemo<BklitBarDatum[]>(() => {
    if (!data?.series.length) return [];
    const mid = Math.floor(data.series.length / 2);
    return data.series.map((s, idx) => ({
      id: s.day,
      label: s.day,
      axisLabel: idx === 0 || idx === mid || idx === data.series.length - 1 ? s.day.slice(5) : '',
      value: s.pv,
      secondaryValue: s.uv,
      color: 'var(--ink-3)',
      secondaryColor: 'var(--primary)',
      tooltipTitle: s.day,
      tooltipDetail: `PV ${fmtInt(s.pv)} · UV ${fmtInt(s.uv)} · MCP ${fmtInt(s.mcp)}`,
    }));
  }, [data?.series]);

  return (
    <div className="min-h-dvh">
      <title>运维与访问统计 - ICT 算子赛实时看板</title>
      <FloatingNavIsland standalone standaloneTitle="运维统计后台" />

      <main className="mx-auto max-w-[1200px] space-y-5 px-3 py-6 sm:px-5 sm:py-8">
        {!key || err ? (
          <form onSubmit={submit} className="sb-surface mx-auto max-w-md space-y-3.5 p-6">
            <h1 className="text-[17px] font-semibold text-[var(--ink)]">后台数据统计密钥</h1>
            <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
              需配置服务端环境变量 <code className="num text-[var(--ink)]">STATS_KEY</code> 后可用；也支持使用{' '}
              <code className="num text-[var(--ink)]">/stats#key=...</code> 直达链接自动登录。
            </p>
            {err && <div className="text-[12px] text-[var(--signal)]">鉴权或请求失败：{err}</div>}
            <input
              type="password"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="输入 STATS_KEY"
              className="editorial-input w-full"
            />
            <Button type="submit" variant="primary" size="md" className="w-full">
              查看统计
            </Button>
          </form>
        ) : loading && !data ? (
          <div className="sb-surface p-10 text-center text-[13px] text-[var(--ink-2)]">加载中…</div>
        ) : data ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-[19px] font-semibold text-[var(--ink)]">运维与访问统计后台（近 {data.days} 天）</h1>
                <p className="text-[12px] text-[var(--ink-3)]">匿名聚合统计，不存原始 IP 与 Cookie</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  layoutId="stats-days-pill"
                  size="xs"
                  value={String(days)}
                  onValueChange={(v) => setDays(Number(v))}
                  options={DAY_OPTIONS}
                  ariaLabel="统计天数"
                />
                <Button variant="default" size="xs" onClick={load} disabled={loading}>
                  <RotateCw size={13} strokeWidth={1.9} trigger={loading ? 'none' : 'auto'} className={cn(loading && 'animate-spin')} />
                  <span>{loading ? '刷新中' : '刷新'}</span>
                </Button>
                <Button variant="default" size="xs" onClick={copyDirectLink}>
                  复制直达链接
                </Button>
                <Button variant="ghost" size="xs" onClick={logout}>
                  退出
                </Button>
              </div>
            </div>

            {/* Traffic & MCP KPIs */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
              <div className="bento-tile p-4">
                <div className="text-[12px] text-[var(--ink-2)]">当前在线 WS</div>
                <div className="mt-1 text-[26px] font-semibold text-[var(--pass)]">
                  <NumberTicker value={data.online} />
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">实时连接终端</div>
              </div>
              <div className="bento-tile p-4">
                <div className="text-[12px] text-[var(--ink-2)]">今日 PV / UV</div>
                <div className="mt-1 flex items-baseline gap-1.5 text-[24px] font-semibold text-[var(--ink)]">
                  <NumberTicker value={data.today.pv} />
                  <span className="num text-[13px] font-normal text-[var(--ink-3)]">/ {fmtInt(data.today.uv)}</span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">{data.today.day}</div>
              </div>
              <div className="bento-tile p-4">
                <div className="text-[12px] text-[var(--ink-2)]">区间总 PV / 日 UV 峰</div>
                <div className="mt-1 flex items-baseline gap-1.5 text-[24px] font-semibold text-[var(--ink)]">
                  <NumberTicker value={data.totals.pv} />
                  <span className="num text-[13px] font-normal text-[var(--ink-3)]">/ {fmtInt(data.totals.uvPeak)}</span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">累计 UV·日 {fmtInt(data.totals.uvDaySum)}</div>
              </div>
              <div className="bento-tile p-4">
                <div className="text-[12px] text-[var(--ink-2)]">MCP 调用（今日 / 区间）</div>
                <div className="mt-1 flex items-baseline gap-1.5 text-[24px] font-semibold text-[var(--primary)]">
                  <NumberTicker value={data.today.mcp} />
                  <span className="num text-[13px] font-normal text-[var(--ink-3)]">/ {fmtInt(data.totals.mcp)}</span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">{data.mcpTools.length} 个活跃工具</div>
              </div>
              <div className="bento-tile p-4 max-sm:col-span-2">
                <div className="text-[12px] text-[var(--ink-2)]">诊断 / CSV / 外链</div>
                <div className="num mt-1 text-[22px] font-semibold text-[var(--ink)]">
                  {fmtInt(data.totals.team)}{' '}
                  <span className="text-[13px] font-normal text-[var(--ink-3)]">
                    / {fmtInt(data.totals.csv)} / {fmtInt(data.totals.out)}
                  </span>
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">
                  今日 {fmtInt(data.today.team)} / {fmtInt(data.today.csv)} / {fmtInt(data.today.out)}
                </div>
              </div>
            </div>

            {data.ops && <OpsHealthSection ops={data.ops} now={now} />}

            {seriesBars.length > 0 && (
              <section className="sb-surface p-4 sm:p-5">
                <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="text-[14px] font-semibold text-[var(--ink)]">每日 PV / UV 趋势</h2>
                  <div className="num flex items-center gap-3 text-[11px] text-[var(--ink-3)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block size-2 rounded-xs bg-[var(--ink-3)]" />
                      PV
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block size-2 rounded-xs bg-[var(--primary)]" />
                      UV
                    </span>
                  </div>
                </div>
                <BklitBarChart data={seriesBars} height={180} />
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
    <section className="sb-surface p-4 sm:p-5">
      <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="size-2 rounded-full bg-[var(--pass)] pulse-live" />
          <h2 className="text-[14px] font-semibold text-[var(--ink)]">150s 巡检与行为账本健康度</h2>
        </div>
        <span className="num text-[11px] text-[var(--ink-3)]">
          在线 {ops.pushIntervalSec}s 推流 / 无人 {ops.pollIntervalSec}s 巡检 · 5min Cron 保活
          {ops.trackedSince ? ` · 始于 ${fmtTime(ops.trackedSince)}` : ''}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">最近巡检</div>
          <div className="num mt-0.5 text-[16px] font-semibold text-[var(--ink)]">
            {ops.lastCheckedAt ? timeAgo(ops.lastCheckedAt, now) : '—'}
          </div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">
            {ops.lastRefreshMs != null ? `抓榜 ${fmtInt(ops.lastRefreshMs)} ms` : '待采集'}
          </div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">下次 DO Alarm</div>
          <div className="num mt-0.5 text-[16px] font-semibold text-[var(--pass)]">
            {nextSec != null ? `${nextSec}s 后` : '未挂起'}
          </div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">
            {ops.nextAlarmAt ? fmtTime(ops.nextAlarmAt, true) : 'Cron 保活'}
          </div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">单题变动流水</div>
          <div className="num mt-0.5 text-[16px] font-semibold text-[var(--ink)]">{fmtInt(ops.problemChangeCount)}</div>
          <div className="num text-[10.5px] text-[var(--pass)]">近 24h +{fmtInt(ops.changes24h)}</div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">总榜轨迹行数</div>
          <div className="num mt-0.5 text-[16px] font-semibold text-[var(--ink)]">{fmtInt(ops.totalChangeCount)}</div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">趋势点 {fmtInt(ops.historyPointCount)} 个</div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">追踪峰值条数</div>
          <div className="num mt-0.5 text-[16px] font-semibold text-[var(--ink)]">{fmtInt(ops.peakCount)}</div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">队 × 算子最高</div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">DO SQLite 体积</div>
          <div className="num mt-0.5 text-[16px] font-semibold text-[var(--ink)]">{fmtBytes(ops.dbSizeBytes)}</div>
          <div className="num text-[10.5px] text-[var(--ink-3)]">上限 10 GB</div>
        </div>
      </div>
    </section>
  );
}

function BreakdownCard({ title, items }: { title: string; items: NamedCount[] }) {
  const total = items.reduce((s, i) => s + i.count, 0);
  return (
    <div className="sb-surface p-4 sm:p-5">
      <h2 className="mb-3 text-[13.5px] font-semibold text-[var(--ink)]">{title}</h2>
      {items.length === 0 ? (
        <div className="py-4 text-center text-[12px] text-[var(--ink-3)]">暂无记录</div>
      ) : (
        <div className="space-y-2.5 text-[12px]">
          {items.map((item) => (
            <div key={item.name} className="space-y-1">
              <div className="flex justify-between gap-2">
                <span className="truncate text-[var(--ink)]">{item.name}</span>
                <span className="num shrink-0 text-[var(--ink-2)]">
                  {fmtInt(item.count)} <span className="text-[var(--ink-3)]">({fmtPct(item.count, total, 0)})</span>
                </span>
              </div>
              <div className="material-well h-1.5 w-full overflow-hidden rounded-full">
                <div
                  className="h-full rounded-full bg-[var(--primary)]/80"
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
