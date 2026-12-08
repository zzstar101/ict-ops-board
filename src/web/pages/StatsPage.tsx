import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { fmtInt, fmtPct } from '../../shared/format.ts';
import type { NamedCount, StatsSummary } from '../../shared/types.ts';
import { fetchStats } from '../lib/api.ts';

const KEY_STORE = 'ict-ops:stats-key';

const DEV_LABELS: Record<string, string> = {
  desktop: '桌面端',
  mobile: '移动端',
  tablet: '平板',
  bot: '爬虫 / 脚本',
};

export function StatsPage() {
  const [key, setKey] = useState(() => (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(KEY_STORE) || '' : ''));
  const [input, setInput] = useState(key);
  const [days, setDays] = useState(14);
  const [data, setData] = useState<StatsSummary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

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
  }, [key, days]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = input.trim();
    sessionStorage.setItem(KEY_STORE, clean);
    setKey(clean);
  };

  const maxPv = data ? Math.max(1, ...data.series.map((s) => s.pv)) : 1;

  return (
    <div className="min-h-dvh">
      <title>访问统计 - ICT 算子赛实时看板</title>
      <header className="border-b border-[var(--rule)] bg-[var(--surface)]">
        <div className="mx-auto flex h-13 max-w-[1040px] items-center justify-between px-4 sm:px-6">
          <Link to="/" search={{}} className="text-sm font-semibold text-[var(--ink)] hover:text-[var(--signal)]">
            ← 返回榜单
          </Link>
          <span className="num text-xs text-[var(--ink-3)]">匿名聚合统计</span>
        </div>
      </header>

      <main className="mx-auto max-w-[1040px] space-y-5 px-4 py-8 sm:px-6">
        {!key || err ? (
          <form onSubmit={submit} className="editorial-panel mx-auto max-w-md space-y-3 p-5">
            <h1 className="text-base font-semibold text-[var(--ink)]">访问统计密钥</h1>
            <p className="text-xs text-[var(--ink-2)]">需配置服务端环境变量 <code className="num">STATS_KEY</code> 后可用。</p>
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
            <div className="flex items-center justify-between">
              <h1 className="text-lg font-semibold text-[var(--ink)]">近 {data.days} 天访问概况</h1>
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

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">当前在线 WS</div>
                <div className="num mt-1 text-2xl font-light">{fmtInt(data.online)}</div>
              </div>
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">今日 PV / UV</div>
                <div className="num mt-1 text-2xl font-light">
                  {fmtInt(data.today.pv)} / {fmtInt(data.today.uv)}
                </div>
              </div>
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">区间总 PV / 日 UV 峰值</div>
                <div className="num mt-1 text-2xl font-light">
                  {fmtInt(data.totals.pv)} <span className="text-sm text-[var(--ink-3)]">/ {fmtInt(data.totals.uvPeak)}</span>
                </div>
              </div>
              <div className="editorial-panel p-4">
                <div className="text-xs text-[var(--ink-2)]">队伍诊断 / CSV / 外链</div>
                <div className="num mt-1 text-2xl font-light">
                  {fmtInt(data.totals.team)} <span className="text-sm text-[var(--ink-3)]">/ {fmtInt(data.totals.csv)} / {fmtInt(data.totals.out)}</span>
                </div>
              </div>
            </div>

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
                        title={`${s.day}：PV ${fmtInt(s.pv)} · UV ${fmtInt(s.uv)} · 诊断 ${fmtInt(s.team)} · CSV ${fmtInt(s.csv)}`}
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
              <BreakdownCard title="热门榜单 / 视图" items={data.boards} />
              <BreakdownCard title="访问来源" items={data.refs} />
              <BreakdownCard title="访问地区（Cloudflare Geo）" items={data.geo} />
              <BreakdownCard
                title="设备分布"
                items={data.dev.map((d) => ({ name: DEV_LABELS[d.name] ?? d.name, count: d.count }))}
              />
            </div>
          </>
        ) : null}
      </main>
    </div>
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
