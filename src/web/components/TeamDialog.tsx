import { Dialog } from '@base-ui/react/dialog';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Crown } from 'kubai-icons-react/duotone';
import { Check, X } from 'kubai-icons-react/line';
import { motion } from 'motion/react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { fmtInt, fmtRatio, fmtScore, fmtTime, fmtUs, timeAgo } from '../../shared/format.ts';
import {
  compareTeams,
  diagnoseTeam,
  isPassTestcase,
  searchTotalRows,
  simulateTeamWhatIf,
} from '../../shared/insights.ts';
import { BATCH1_END_MS, dailyTeamQuotaForTime } from '../../shared/schedule.ts';
import type { ChangeSignal, Snapshot, TestcaseMetric, TotalChangeRecord, VisibleTestcase } from '../../shared/types.ts';
import { fetchProblemBoard, fetchTeamHistory } from '../lib/api.ts';
import { cn } from '../lib/cn.ts';
import { useStars } from '../lib/stars.ts';
import { toast } from '../lib/toast.ts';
import type { TeamPanel } from '../router.tsx';
import { BklitAreaLineChart } from './charts/index.ts';
import { Button } from './primitives/button.tsx';
import { NumberTicker } from './primitives/number-ticker.tsx';
import { SegmentedControl, type SegmentedOption } from './primitives/segmented-control.tsx';
import { shortStatusLabel } from './ProblemBoardView.tsx';
import { BatchBadge, CaseHeatmapStrip, CrownPill, cx, DifficultyBadge, PenaltyTriggerBadge, RankMark, SignalBadge, StarButton } from './ui.tsx';

export function TeamDialog({
  open = true,
  snap,
  teamKey,
  vsKey,
  panel,
  onPanelChange,
  onVsChange,
  onOpenTeam,
  onClose,
  onPickProblem,
}: {
  open?: boolean;
  snap: Snapshot;
  teamKey: string;
  vsKey?: string;
  panel: TeamPanel;
  onPanelChange: (panel: TeamPanel) => void;
  onVsChange: (vsKey: string | undefined) => void;
  onOpenTeam: (teamKey: string) => void;
  onClose: () => void;
  onPickProblem: (slug: string) => void;
}) {
  const [sortBy, setSortBy] = useState<'roi' | 'name'>('roi');
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, number>>({});
  const [unlockBatch1Sim, setUnlockBatch1Sim] = useState(false);
  const [pkQuery, setPkQuery] = useState('');
  const [pkSort, setPkSort] = useState<'diff' | 'name'>('diff');
  const [pkExpanded, setPkExpanded] = useState<string | null>(null);
  const [histSlug, setHistSlug] = useState('');
  const [histSig, setHistSig] = useState<'' | ChangeSignal>('');

  const { keys: starKeys, isStarred, toggle } = useStars();
  const diag = useMemo(() => (teamKey ? diagnoseTeam(snap, teamKey) : { total: null, items: [], nextTier: null, syncDelta: 0 }), [snap, teamKey]);
  const quota = dailyTeamQuotaForTime();
  const batch1LockedByTime = Date.now() > BATCH1_END_MS;
  const hasBatch1InSnap = useMemo(() => diag.items.some((x) => x.batch === 'first'), [diag.items]);
  const isBatch1SimLocked = batch1LockedByTime && hasBatch1InSnap && !unlockBatch1Sim;

  // 若展开的是多用例延迟加载题（casesDeferred），按需拉取完整逐用例明细
  const activeDeferredSlug = useMemo(() => {
    const target = panel === 'pk' ? pkExpanded : expandedSlug;
    if (!target) return null;
    const pb = snap.problems.find((p) => p.meta.slug === target);
    return pb?.casesDeferred ? target : null;
  }, [panel, pkExpanded, expandedSlug, snap.problems]);

  const expandedBoardQuery = useQuery({
    queryKey: ['ict-problem-board', activeDeferredSlug],
    queryFn: () => fetchProblemBoard(activeDeferredSlug!),
    enabled: open && Boolean(activeDeferredSlug),
    staleTime: 25_000,
  });

  const historyQuery = useInfiniteQuery({
    queryKey: ['ict-team-history', teamKey, histSlug],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      fetchTeamHistory(teamKey, { slug: histSlug, limit: 120, beforeId: pageParam }),
    getNextPageParam: (lastPage) => (lastPage.hasMore && lastPage.nextBeforeId ? lastPage.nextBeforeId : undefined),
    staleTime: 25_000,
    enabled: open && Boolean(teamKey),
  });

  const mergedTeamHistory = useMemo(() => {
    const pages = historyQuery.data?.pages;
    if (!pages || !pages.length) return undefined;
    const first = pages[0]!;
    const seen = new Set<number>();
    const problemChanges = [];
    for (const p of pages) {
      for (const c of p.problemChanges) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        problemChanges.push(c);
      }
    }
    const last = pages[pages.length - 1]!;
    return {
      ...first,
      problemChanges,
      hasMore: last.hasMore,
      nextBeforeId: last.nextBeforeId,
    };
  }, [historyQuery.data?.pages]);

  // 切换主队时重置沙盘模拟与筛选
  useEffect(() => {
    setOverrides({});
    setExpandedSlug(null);
    setPkExpanded(null);
    setHistSlug('');
    setHistSig('');
  }, [teamKey]);

  const { total, nextTier, syncDelta } = diag;
  const probCount = snap.problems.length;
  const todaySubs = total?.todaySubs ?? mergedTeamHistory?.todaySubs ?? null;
  const hasBothBatches = useMemo(
    () => diag.items.some((x) => x.batch === 'first') && diag.items.some((x) => x.batch === 'second'),
    [diag.items],
  );

  // 统计队内成员分工（按有效提交题数倒序）
  const contributors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of diag.items) {
      const sub = item.submitter?.trim();
      if (!sub || sub === '—') continue;
      counts.set(sub, (counts.get(sub) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [diag.items]);

  const rows = useMemo(() => {
    const list = [...diag.items];
    if (sortBy === 'roi') {
      list.sort((a, b) => b.maxTotalGain - a.maxTotalGain || b.difficulty - a.difficulty);
    }
    return list;
  }, [diag.items, sortBy]);

  const totalBonusPotential = rows.reduce((s, r) => s + r.maxTotalGain, 0);

  // What-if 提分沙盘结果（仅在打开沙盘页签时计算，避免打开抽屉阻塞首帧）
  const sim = useMemo(
    () => (open && teamKey && panel === 'sim' ? simulateTeamWhatIf(snap, teamKey, overrides) : null),
    [open, snap, teamKey, panel, overrides],
  );
  const hasSimChanges = Object.keys(overrides).length > 0;

  // PK 默认对手推荐：优先 URL 指定的 vsKey → 另一支已关注队 → 上一名 → #1 榜首
  const effectiveVsKey = useMemo(() => {
    if (!open || panel !== 'pk' || !teamKey) return undefined;
    if (vsKey && vsKey !== teamKey && snap.total.rows.some((r) => r.teamKey === vsKey)) return vsKey;
    const otherStar = starKeys.find((k) => k !== teamKey && snap.total.rows.some((r) => r.teamKey === k));
    if (otherStar) return otherStar;
    if (total) {
      const idx = snap.total.rows.findIndex((r) => r.teamKey === total.teamKey);
      if (idx > 0) return snap.total.rows[idx - 1]!.teamKey;
      if (snap.total.rows[1]) return snap.total.rows[1]!.teamKey;
    }
    return snap.total.rows.find((r) => r.teamKey !== teamKey)?.teamKey;
  }, [open, panel, vsKey, teamKey, starKeys, total, snap.total.rows]);

  const comparison = useMemo(
    () => (open && panel === 'pk' && effectiveVsKey ? compareTeams(snap, teamKey, effectiveVsKey) : null),
    [open, panel, snap, teamKey, effectiveVsKey],
  );

  const pkItems = useMemo(() => {
    if (!comparison) return [];
    const list = [...comparison.items];
    if (pkSort === 'diff') {
      list.sort((a, b) => Math.abs(b.netDiff) - Math.abs(a.netDiff) || b.difficulty - a.difficulty);
    }
    return list;
  }, [comparison, pkSort]);

  const pkCandidates = useMemo(() => {
    const q = pkQuery.trim();
    if (!q) return [];
    return searchTotalRows(snap.total.rows, q)
      .filter((r) => r.teamKey !== teamKey)
      .slice(0, 6);
  }, [snap.total.rows, pkQuery, teamKey]);

  const quickRivals = useMemo(() => {
    if (!total) return [];
    const list: { label: string; teamKey: string; name: string; rank: number }[] = [];
    const seen = new Set<string>([total.teamKey]);
    const push = (label: string, r: (typeof snap.total.rows)[number] | undefined) => {
      if (!r || seen.has(r.teamKey)) return;
      seen.add(r.teamKey);
      list.push({ label, teamKey: r.teamKey, name: r.name, rank: r.rank });
    };
    const idx = snap.total.rows.findIndex((r) => r.teamKey === total.teamKey);
    if (idx > 0) push(`上一名 #${snap.total.rows[idx - 1]!.rank}`, snap.total.rows[idx - 1]);
    if (nextTier) push(`下一档 #${nextTier.targetRank}`, snap.total.rows[nextTier.targetRank - 1]);
    push('榜首 #1', snap.total.rows[0]);
    for (const k of starKeys) {
      if (list.length >= 6) break;
      const r = snap.total.rows.find((x) => x.teamKey === k);
      if (r) push(`★ #${r.rank}`, r);
    }
    return list;
  }, [total, snap.total.rows, nextTier, starKeys]);

  const copyShareUrl = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      toast.success('已复制队伍诊断链接', '可直接发给队友查看当前视图');
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      toast.error('复制失败');
    }
  };

  const setSimScore = (slug: string, rawVal: number, oldScore: number) => {
    const val = Math.max(0, Math.min(100, Math.round(rawVal * 100) / 100));
    setOverrides((prev) => {
      const next = { ...prev };
      if (Math.abs(val - oldScore) < 0.005) delete next[slug];
      else next[slug] = val;
      return next;
    });
  };

  const applyPresetFillMissing = () => {
    const next: Record<string, number> = {};
    for (const item of diag.items) {
      if (isBatch1SimLocked && item.batch === 'first') continue;
      if ((item.teamScore ?? 0) <= 0) next[item.slug] = 70;
    }
    setOverrides(next);
  };

  const applyPresetTop10 = () => {
    const next: Record<string, number> = {};
    for (const pb of snap.problems) {
      const diagItem = diag.items.find((x) => x.slug === pb.meta.slug);
      if (isBatch1SimLocked && diagItem?.batch === 'first') continue;
      const top10 = pb.rows[9]?.score;
      const cur = diagItem?.teamScore ?? 0;
      if (top10 != null && top10 > cur) next[pb.meta.slug] = Math.round(top10 * 100) / 100;
    }
    setOverrides(next);
  };

  const pbMap = useMemo(() => new Map(snap.problems.map((p) => [p.meta.slug, p])), [snap.problems]);

  const panelTabs: SegmentedOption<TeamPanel>[] = [
    { value: 'diag', label: `${probCount} 题诊断` },
    {
      value: 'hist',
      label: '历史轨迹',
      count: mergedTeamHistory?.totalProblemChanges ?? mergedTeamHistory?.problemChanges.length ?? 0,
    },
    { value: 'sim', label: '提分沙盘', count: hasSimChanges ? Object.keys(overrides).length : 0 },
    { value: 'pk', label: '双队 PK' },
  ];

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/72 transition-opacity duration-[200ms] ease-[var(--ease-out-quart)] data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 data-[ending-style]:duration-[150ms]" />
        <Dialog.Popup
          data-material="raised"
          initialFocus={false}
          aria-label={total ? `${total.name} 全题诊断` : mergedTeamHistory?.teamName ? `${mergedTeamHistory.teamName} 历史档案` : '队伍详情'}
          className={cn(
            'material-panel fixed inset-x-0 bottom-0 z-50 flex h-[92dvh] flex-col overflow-hidden rounded-t-[20px] text-[var(--ink)] outline-none will-change-transform',
            'sm:inset-y-2.5 sm:right-2.5 sm:bottom-2.5 sm:left-auto sm:h-auto sm:w-[min(860px,92vw)] sm:rounded-[20px]',
            'transition-[transform,opacity] duration-[240ms] ease-[var(--ease-out-quart)]',
            'data-[starting-style]:translate-y-12 data-[starting-style]:opacity-0 sm:data-[starting-style]:translate-x-14 sm:data-[starting-style]:translate-y-0',
            'data-[ending-style]:translate-y-12 data-[ending-style]:opacity-0 sm:data-[ending-style]:translate-x-14 sm:data-[ending-style]:translate-y-0 data-[ending-style]:duration-[160ms]',
          )}
        >
      {!total ? (
        historyQuery.isLoading ? (
          <div className="p-8 text-center text-sm text-[var(--ink-2)]">
            正在从历史账本检索该队伍记录…
            <div className="mt-4">
              <Button variant="default" size="sm" onClick={onClose}>
                关闭
              </Button>
            </div>
          </div>
        ) : mergedTeamHistory &&
          (mergedTeamHistory.penalty ||
            mergedTeamHistory.peaks.length > 0 ||
            mergedTeamHistory.problemChanges.length > 0 ||
            mergedTeamHistory.totalChanges.length > 0) ? (
          <div className="flex h-full max-h-[inherit] flex-col">
            <header className="shrink-0 border-b border-[var(--border)] px-4 pt-3 pb-3 sm:px-5 sm:pt-4">
              <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-[var(--rule-strong)] sm:hidden" aria-hidden="true" />
              <div className="flex items-start justify-between gap-2.5 sm:gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-[6px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--signal)]">
                      已离榜
                    </span>
                    <Dialog.Title className="truncate text-[17px] font-semibold tracking-tight text-[var(--ink)]">
                      {mergedTeamHistory.teamName || mergedTeamHistory.penalty?.teamName || teamKey}
                    </Dialog.Title>
                    {mergedTeamHistory.penalty?.triggers.map((tr) => (
                      <PenaltyTriggerBadge key={tr} trigger={tr} />
                    ))}
                  </div>
                  <div className="num mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[var(--ink-3)]">
                    <span>
                      {mergedTeamHistory.penalty?.displayId != null
                        ? `Team ID ${mergedTeamHistory.penalty.displayId}`
                        : teamKey}
                    </span>
                    {mergedTeamHistory.penalty?.beforeSubs != null && (
                      <span>· 离榜前累计提交 {fmtInt(mergedTeamHistory.penalty.beforeSubs)} 次</span>
                    )}
                    <span>· 历史账本只读档案（当前已不在公开总榜）</span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button variant="default" size="xs" onClick={copyShareUrl}>
                    {copiedLink && <Check size={13} strokeWidth={2.2} trigger="none" />}
                    <span>{copiedLink ? '已复制' : '分享'}</span>
                  </Button>
                  <Dialog.Close
                    aria-label="关闭"
                    className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[10px] text-[var(--ink-2)] hover:bg-[var(--flat-face-hover)] hover:text-[var(--ink)]"
                  >
                    <X size={16} strokeWidth={2} trigger="auto" />
                  </Dialog.Close>
                </div>
              </div>
            </header>
            <div className="safe-pb flex-1 overflow-y-auto px-4 py-4 sm:px-5">
              <TeamHistoryTab
                snap={snap}
                total={null}
                data={mergedTeamHistory}
                loading={false}
                hasMore={Boolean(historyQuery.hasNextPage)}
                loadingMore={historyQuery.isFetchingNextPage}
                onLoadMore={() => void historyQuery.fetchNextPage()}
                histSlug={histSlug}
                histSig={histSig}
                onHistSlug={setHistSlug}
                onHistSig={setHistSig}
                onPickProblem={(slug) => {
                  onClose();
                  onPickProblem(slug);
                }}
              />
            </div>
          </div>
        ) : (
          <div className="p-8 text-center text-sm text-[var(--ink-2)]">
            当前快照与历史账本中均找不到该队伍
            <div className="mt-4">
              <Button variant="default" size="sm" onClick={onClose}>
                关闭
              </Button>
            </div>
          </div>
        )
      ) : (
        <div className="flex h-full max-h-[inherit] flex-col">
          {/* Sticky Drawer Header */}
          <header className="shrink-0 border-b border-[var(--border)] px-4 pt-3 pb-3 sm:px-5 sm:pt-4">
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-[var(--rule-strong)] sm:hidden" aria-hidden="true" />
            <div className="flex items-start justify-between gap-2.5 sm:gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <RankMark rank={total.rank} />
                  <Dialog.Title className="truncate text-[18px] font-semibold tracking-tight text-[var(--ink)]">
                    {total.name}
                  </Dialog.Title>
                  <StarButton on={isStarred(total.teamKey)} onClick={() => toggle(total.teamKey)} label={total.name} />
                  <CrownPill bonus={total.leaderBonus} count={total.leaderCount} />
                  {mergedTeamHistory?.penalty && (
                    <button
                      type="button"
                      onClick={() => onPanelChange('hist')}
                      title={mergedTeamHistory.penalty.note}
                      className="cursor-pointer rounded-[6px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--signal)] hover:underline"
                    >
                      有撤分记录
                    </button>
                  )}
                </div>
                <div className="num mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-[var(--ink-3)]">
                  <span>{total.displayId != null ? `ID ${total.displayId}` : total.teamId}</span>
                  <span>· 提交 {fmtInt(total.submissionCount)}</span>
                  {todaySubs != null && (
                    <span
                      className={cx(
                        quota.sharedTeamCap && todaySubs >= 90
                          ? 'font-semibold text-[var(--signal)]'
                          : quota.sharedTeamCap && todaySubs >= 75
                            ? 'font-medium text-[var(--gold)]'
                            : 'text-[var(--ink-2)]',
                      )}
                      title={`北京时间今日已提交 ${todaySubs} 次（${quota.label}）`}
                    >
                      · 今日 {todaySubs}
                      {quota.sharedTeamCap ? `/${quota.quota}` : ''}
                    </span>
                  )}
                  <span>
                    · 通过 {total.passCount}/{probCount}
                    {total.attemptCount > total.passCount ? ` (尝 ${total.attemptCount})` : ''}
                  </span>
                </div>
                {contributors.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-[var(--ink-3)]">成员分工：</span>
                    {contributors.map(([name, cnt]) => (
                      <span
                        key={name}
                        className="num rounded-[6px] border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[var(--ink-2)]"
                      >
                        {name} ({cnt}题)
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  variant="default"
                  size="xs"
                  onClick={copyShareUrl}
                  title="复制当前队伍视图链接，方便直接发给队友"
                >
                  {copiedLink && <Check size={13} strokeWidth={2.2} trigger="none" />}
                  <span>{copiedLink ? '已复制' : '分享'}</span>
                </Button>
                <Dialog.Close
                  aria-label="关闭"
                  className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[10px] text-[var(--ink-2)] hover:bg-[var(--flat-face-hover)] hover:text-[var(--ink)]"
                >
                  <X size={16} strokeWidth={2} trigger="auto" />
                </Dialog.Close>
              </div>
            </div>

            {/* Motion Sub-tabs */}
            <div className="no-scrollbar mt-3 overflow-x-auto pb-0.5">
              <SegmentedControl
                layoutId="team-drawer-tabs"
                value={panel}
                onValueChange={onPanelChange}
                options={panelTabs}
                ariaLabel="队伍诊断子视图"
              />
            </div>
          </header>

          {/* Body */}
          <div className="safe-pb flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            <motion.div
              key={panel}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
            {/* ==================== TAB 1: DIAGNOSIS ==================== */}
            {panel === 'diag' && (
              <>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/55 p-3">
                    <div className="text-[11px] text-[var(--ink-3)]">官方总分</div>
                    <div className="mt-0.5 text-[21px] font-semibold text-[var(--ink)]">
                      <NumberTicker value={total.score} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />
                    </div>
                    <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">
                      加权 {fmtScore(total.weightedScore)} + 榜首 {total.leaderBonus}
                      {Math.abs(syncDelta) >= 0.05 && (
                        <span className="ml-1 text-[var(--gold)]" title="抓取总榜与单题期间恰逢 tbest 动态重算产生的瞬时差">
                          (同步差 {syncDelta > 0 ? '+' : ''}
                          {fmtScore(syncDelta)})
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/55 p-3">
                    <div className="text-[11px] text-[var(--ink-3)]">下一档差距</div>
                    <div className="num mt-0.5 text-[20px] font-semibold text-[var(--signal)]">
                      {nextTier ? `差 ${fmtScore(nextTier.gap)}` : total.rank === 1 ? '当前第 1' : '—'}
                    </div>
                    <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">
                      {nextTier ? `追平 #${nextTier.targetRank} (${fmtScore(nextTier.targetScore)})` : '已居榜首'}
                    </div>
                  </div>
                  <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/55 p-3">
                    <div className="text-[11px] text-[var(--ink-3)]">单题榜首数</div>
                    <div className="num mt-0.5 text-[20px] font-semibold text-[var(--ink)]">
                      {total.leaderCount} <span className="text-xs font-normal text-[var(--ink-3)]">/ {probCount}</span>
                    </div>
                    <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">榜首加分 +{total.leaderBonus}</div>
                  </div>
                  <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/55 p-3">
                    <div className="text-[11px] text-[var(--ink-3)]">全题追平榜首空间</div>
                    <div className="num mt-0.5 text-[20px] font-semibold text-[var(--pass)]">+{fmtScore(totalBonusPotential)}</div>
                    <div className="mt-0.5 text-[10.5px] text-[var(--ink-3)]">含反超榜首奖励</div>
                  </div>
                </div>

                <div className="mt-4 mb-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[13px] font-semibold text-[var(--ink)]">
                      {probCount} 道算子逐题提分诊断
                    </h3>
                    <span className="text-[11px] text-[var(--ink-3)]">· 点击行展开公开用例耗时</span>
                  </div>
                  <SegmentedControl
                    layoutId="team-diag-sort"
                    size="xs"
                    value={sortBy}
                    onValueChange={setSortBy}
                    options={[
                      { value: 'roi', label: '按提分空间' },
                      { value: 'name', label: '按题名顺序' },
                    ]}
                    ariaLabel="逐题诊断排序"
                  />
                </div>

                {/* Mobile expandable diagnosis cards */}
                <div className="divide-y divide-[var(--rule)] rounded-lg border border-[var(--rule)] md:hidden">
                  {rows.map((item) => {
                    const expanded = expandedSlug === item.slug;
                    const canExpand = item.visibleTestcases.length > 0 && (item.testcases.length > 0 || item.casesDeferred);
                    const estGap =
                      item.estHid != null && item.visibleEffPct != null ? item.estHid - item.visibleEffPct : null;
                    const hydratedRow =
                      expanded && item.casesDeferred && expandedBoardQuery.data?.meta.slug === item.slug
                        ? expandedBoardQuery.data.rows.find((r) => r.teamKey === total.teamKey)
                        : null;
                    const detailCases = hydratedRow?.testcases ?? item.testcases;
                    return (
                      <div key={item.slug} className={cx(expanded && 'bg-[var(--surface-hover)]/60')}>
                        <div
                          onClick={() => canExpand && setExpandedSlug((cur) => (cur === item.slug ? null : item.slug))}
                          className={cx('px-3 py-2.5', canExpand && 'cursor-pointer')}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {canExpand && (
                                  <span className="num text-[10px] text-[var(--ink-3)]">{expanded ? '▾' : '▸'}</span>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onClose();
                                    onPickProblem(item.slug);
                                  }}
                                  className="cursor-pointer truncate text-[13px] font-semibold text-[var(--ink)] hover:text-[var(--signal)]"
                                >
                                  {item.title}
                                </button>
                                <DifficultyBadge difficulty={item.difficulty} compact />
                                {item.teamRank != null ? (
                                  <span
                                    className={cx(
                                      'num text-[11px]',
                                      item.isLeader ? 'font-bold text-[var(--signal)]' : 'text-[var(--ink-2)]',
                                    )}
                                  >
                                    #{item.teamRank}
                                    {item.isLeader ? '👑' : ''}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-[var(--ink-3)]">未上榜</span>
                                )}
                                {item.status && (
                                  <span className="num rounded border border-[var(--rule-strong)] bg-[var(--surface-muted)] px-1 text-[10px] text-[var(--ink-2)]">
                                    {shortStatusLabel(item.status)}
                                  </span>
                                )}
                              </div>
                              <div className="num mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--ink-3)]">
                                <span>
                                  分 <strong className="text-[var(--ink)]">{fmtScore(item.teamScore)}</strong> / #1 {fmtScore(item.leaderScore)}
                                </span>
                                {item.estHid != null && (
                                  <span>
                                    估隐 <strong className="text-[var(--ink)]">{fmtScore(item.estHid)}</strong>
                                    {estGap != null && (
                                      <span
                                        className={cx(
                                          'ml-0.5',
                                          estGap >= -8 ? 'text-[var(--pass)]' : estGap <= -18 ? 'text-[var(--signal)]' : '',
                                        )}
                                      >
                                        ({estGap > 0 ? `+${estGap.toFixed(1)}` : estGap.toFixed(1)})
                                      </span>
                                    )}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="num shrink-0 text-right">
                              {item.isLeader ? (
                                <span className="text-[11px] font-semibold text-[var(--pass)]">已是榜首</span>
                              ) : (
                                <div className="text-xs font-semibold text-[var(--signal)]">+{fmtScore(item.maxTotalGain)}</div>
                              )}
                              <div className="mt-0.5 text-[10px] text-[var(--ink-3)]">
                                加权 {fmtScore(item.weightedScore)}
                              </div>
                            </div>
                          </div>
                        </div>

                        {expanded && canExpand && (
                          <div className="border-t border-[var(--rule)] bg-[var(--paper)] px-3 py-2">
                            {item.casesDeferred && detailCases.length === 0 ? (
                              <div className="py-2 text-center text-[11px] text-[var(--ink-3)]">
                                {expandedBoardQuery.isLoading ? '正在加载全部公开用例耗时…' : '暂无逐用例明细'}
                              </div>
                            ) : (
                              <TeamCaseGrid visibleTestcases={item.visibleTestcases} testcases={detailCases} compact />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full min-w-[740px] border-collapse text-left text-[12.5px]">
                    <thead>
                      <tr className="border-b border-[var(--rule)] text-[11px] font-medium text-[var(--ink-3)]">
                        <th className="py-2 pr-2">算子题 / 提交者</th>
                        <th className="py-2 px-2">权重</th>
                        <th className="py-2 px-2">单题名次</th>
                        <th className="py-2 px-2 text-right">单题分 / 榜首分</th>
                        <th className="py-2 px-2 text-right">加权贡献</th>
                        <th className="py-2 px-2 text-right">追平榜首增量</th>
                        <th className="py-2 px-2 text-right" title="est_hid = 由总分与公开用例耗时反推的隐藏测试集估算分；下方对比公开用例均分">
                          隐藏估算 / 公开均分
                        </th>
                        <th className="py-2 pl-2 text-right">更新时间</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((item) => {
                        const expanded = expandedSlug === item.slug;
                        const canExpand = item.visibleTestcases.length > 0 && (item.testcases.length > 0 || item.casesDeferred);
                        const hydratedRow =
                          expanded && item.casesDeferred && expandedBoardQuery.data?.meta.slug === item.slug
                            ? expandedBoardQuery.data.rows.find((r) => r.teamKey === total.teamKey)
                            : null;
                        const detailCases = hydratedRow?.testcases ?? item.testcases;
                        return (
                          <Fragment key={item.slug}>
                            <tr
                              onClick={() => canExpand && setExpandedSlug((cur) => (cur === item.slug ? null : item.slug))}
                              className={cx(
                                'border-b border-[var(--rule)] last:border-b-0 hover:bg-[var(--surface-hover)]',
                                canExpand && 'cursor-pointer',
                                expanded && 'bg-[var(--surface-hover)]',
                              )}
                            >
                              <td className="py-2 pr-2">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={cx(
                                      'num inline-block w-3 text-[10px] text-[var(--ink-3)] transition-transform duration-150',
                                      expanded && 'rotate-90 text-[var(--ink)]',
                                    )}
                                  >
                                    {canExpand ? '▸' : ''}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onClose();
                                      onPickProblem(item.slug);
                                    }}
                                    className="cursor-pointer font-medium text-[var(--ink)] hover:text-[var(--signal)] hover:underline"
                                  >
                                    {item.title}
                                  </button>
                                  {hasBothBatches && <BatchBadge batch={item.batch} />}
                                  {item.status && (
                                    <span className="num rounded border border-[var(--rule-strong)] bg-[var(--surface-muted)] px-1 text-[10px] text-[var(--ink-2)]">
                                      {shortStatusLabel(item.status)}
                                    </span>
                                  )}
                                </div>
                                {item.submitter && item.submitter !== '—' && (
                                  <div className="pl-4.5 text-[10.5px] text-[var(--ink-3)]">by {item.submitter}</div>
                                )}
                              </td>
                              <td className="py-2 px-2">
                                <DifficultyBadge difficulty={item.difficulty} compact />
                              </td>
                              <td className="py-2 px-2">
                                {item.teamRank != null ? (
                                  <span
                                    className={cx(
                                      'num inline-flex items-center gap-1 text-xs',
                                      item.isLeader ? 'font-bold text-[var(--gold)]' : 'text-[var(--ink-2)]',
                                    )}
                                  >
                                    <span>#{item.teamRank}</span>
                                    {item.isLeader && <Crown size={12} trigger="none" />}
                                  </span>
                                ) : (
                                  <span className="text-xs text-[var(--ink-3)]">未上榜</span>
                                )}
                              </td>
                              <td className="num py-2 px-2 text-right">
                                <span
                                  className={
                                    item.teamScore != null && item.teamScore > 0
                                      ? 'font-semibold text-[var(--ink)]'
                                      : 'text-[var(--ink-3)]'
                                  }
                                >
                                  {fmtScore(item.teamScore)}
                                </span>
                                <span className="text-[11px] text-[var(--ink-3)]"> / {fmtScore(item.leaderScore)}</span>
                              </td>
                              <td className="num py-2 px-2 text-right text-[var(--ink-2)]">
                                {fmtScore(item.weightedScore)}
                                {item.isLeader && <span className="ml-1 text-[10.5px] text-[var(--gold)]">+{item.crownBonus}</span>}
                              </td>
                              <td className="num py-2 px-2 text-right">
                                {item.isLeader ? (
                                  <span className="text-[11px] font-medium text-[var(--pass)]">已是榜首</span>
                                ) : (
                                  <span className="font-semibold text-[var(--signal)]">+{fmtScore(item.maxTotalGain)}</span>
                                )}
                              </td>
                              <td className="num py-2 px-2 text-right text-xs">
                                {item.scoringScope === 'visible_only' ? (
                                  <div className="inline-flex flex-col items-end gap-0.5">
                                    <div className="text-[11px]">
                                      <span className="font-semibold text-[var(--pass)]">{item.summary.nearBestCount}</span>
                                      <span className="text-[var(--ink-3)]">/{item.visibleTestcases.length}近优</span>
                                      {item.summary.worstRatio != null && (
                                        <span className="ml-1.5 text-[var(--ink-3)]">
                                          最慢 {fmtRatio(item.summary.worstRatio)}
                                        </span>
                                      )}
                                    </div>
                                    <CaseHeatmapStrip heat={item.summary.heat} total={item.visibleTestcases.length} />
                                  </div>
                                ) : item.estHid != null || item.visibleEffPct != null ? (
                                  <div>
                                    <div className="font-semibold text-[var(--ink)]">
                                      {item.estHid != null ? fmtScore(item.estHid) : '—'}
                                    </div>
                                    <div className="text-[10.5px] text-[var(--ink-3)]">
                                      公开 {item.visibleEffPct != null ? item.visibleEffPct.toFixed(1) : '—'}
                                      {item.estHid != null && item.visibleEffPct != null && (
                                        <span
                                          className={cx(
                                            'ml-1',
                                            item.estHid - item.visibleEffPct >= -8
                                              ? 'text-[var(--pass)]'
                                              : item.estHid - item.visibleEffPct <= -18
                                                ? 'text-[var(--signal)]/85'
                                                : 'text-[var(--ink-3)]',
                                          )}
                                        >
                                          ({item.estHid - item.visibleEffPct > 0 ? '+' : ''}
                                          {(item.estHid - item.visibleEffPct).toFixed(1)})
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-[var(--ink-3)]">—</span>
                                )}
                              </td>
                              <td className="num py-2 pl-2 text-right text-[11.5px] text-[var(--ink-3)]">
                                {fmtTime(item.submittedAt)}
                              </td>
                            </tr>
                            {expanded && canExpand && (
                              <tr className="border-b border-[var(--rule)] bg-[var(--paper)]">
                                <td colSpan={8} className="px-4 py-2.5">
                                  <motion.div
                                    initial={{ opacity: 0, y: -4 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                                  >
                                    {item.casesDeferred && detailCases.length === 0 ? (
                                      <div className="py-2 text-center text-xs text-[var(--ink-3)]">
                                        {expandedBoardQuery.isLoading ? '正在按需加载全部公开用例耗时…' : '暂无逐用例明细'}
                                      </div>
                                    ) : (
                                      <TeamCaseGrid visibleTestcases={item.visibleTestcases} testcases={detailCases} />
                                    )}
                                  </motion.div>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <p className="mt-3 text-[11px] leading-relaxed text-[var(--ink-3)]">
                  「追平榜首增量」= (该题榜首分 − 本队当前分) × 难度系数 + 榜首奖励(10 × 难度)。每道题按各计分用例的全场最优{' '}
                  <span className="num">tbest</span> 动态重算（第一批全 50 点实时判分；第二批仅已公开点实时判分），刷新{' '}
                  <span className="num">tbest</span> 具备「本队涨分 + 压低对手分」的双向收益。
                </p>
              </>
            )}

            {/* ==================== TAB 2: WHAT-IF SIMULATOR ==================== */}
            {panel === 'sim' && sim && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--rule)] bg-[var(--paper)] p-3.5 sm:grid-cols-4">
                  <div>
                    <div className="text-[11px] text-[var(--ink-3)]">模拟总分</div>
                    <div className="num mt-0.5 flex items-baseline gap-1.5 text-xl font-semibold text-[var(--ink)]">
                      <span>{fmtScore(sim.newScore)}</span>
                      {Math.abs(sim.totalDelta) >= 0.01 && (
                        <span className={cx('text-xs font-semibold', sim.totalDelta > 0 ? 'text-[var(--pass)]' : 'text-[var(--signal)]')}>
                          {sim.totalDelta > 0 ? `+${fmtScore(sim.totalDelta)}` : fmtScore(sim.totalDelta)}
                        </span>
                      )}
                    </div>
                    <div className="num text-[11px] text-[var(--ink-3)]">原总分 {fmtScore(sim.oldScore)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--ink-3)]">预计总榜名次</div>
                    <div className="num mt-0.5 flex items-baseline gap-1.5 text-xl font-semibold text-[var(--signal)]">
                      <span>#{sim.newRank}</span>
                      {sim.rankGain !== 0 && (
                        <span className={cx('text-xs font-semibold', sim.rankGain > 0 ? 'text-[var(--pass)]' : 'text-[var(--signal)]')}>
                          {sim.rankGain > 0 ? `↑${sim.rankGain}` : `↓${Math.abs(sim.rankGain)}`}
                        </span>
                      )}
                    </div>
                    <div className="num text-[11px] text-[var(--ink-3)]">当前第 #{sim.oldRank} 名</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--ink-3)]">加权基础增量</div>
                    <div className="num mt-0.5 text-xl font-semibold text-[var(--ink)]">
                      {sim.weightedDelta >= 0 ? `+${fmtScore(sim.weightedDelta)}` : fmtScore(sim.weightedDelta)}
                    </div>
                    <div className="num text-[11px] text-[var(--ink-3)]">纯算子得分贡献</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[var(--ink-3)]">榜首奖励变动</div>
                    <div className="num mt-0.5 text-xl font-semibold text-[var(--gold)]">
                      {sim.bonusDelta >= 0 ? `+${sim.bonusDelta}` : sim.bonusDelta}
                    </div>
                    <div className="text-[11px] text-[var(--ink-3)]">
                      {sim.stolenCrowns.length > 0 ? `抢下 ${sim.stolenCrowns.length} 题榜首` : '反超 #1 时自动触发'}
                    </div>
                  </div>
                </div>

                {sim.stolenCrowns.length > 0 && (
                  <div className="rounded-lg border border-[var(--gold-border)] bg-[var(--gold-soft)] px-3.5 py-2 text-xs text-[var(--gold)]">
                    双向收益生效：模拟反超后已从{' '}
                    {sim.stolenCrowns.map((c, i) => (
                      <span key={c.slug} className="num font-semibold">
                        {i > 0 ? '、' : ''}
                        {c.fromTeamName}（{c.title} −{c.bonus}）
                      </span>
                    ))}{' '}
                    夺走榜首奖励，对手总分同步扣减。
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button type="button" onClick={applyPresetFillMissing} className="editorial-btn px-2.5 py-1 text-xs">
                      补齐未过题至 70 分
                    </button>
                    <button type="button" onClick={applyPresetTop10} className="editorial-btn px-2.5 py-1 text-xs">
                      弱项追平 Top 10
                    </button>
                    {batch1LockedByTime && hasBatch1InSnap && (
                      <button
                        type="button"
                        aria-pressed={!isBatch1SimLocked}
                        onClick={() => setUnlockBatch1Sim((v) => !v)}
                        className="editorial-btn px-2.5 py-1 text-xs"
                        title="第一批已于 2026-12-28 23:59 封榜，默认锁定为只读底分；点击可临时解锁模拟"
                      >
                        {isBatch1SimLocked ? '🔒 一批已封榜锁定（点击解锁）' : '🔓 已解锁第一批'}
                      </button>
                    )}
                  </div>
                  {hasSimChanges && (
                    <button
                      type="button"
                      onClick={() => setOverrides({})}
                      className="cursor-pointer text-xs text-[var(--signal)] hover:underline"
                    >
                      重置全部模拟值
                    </button>
                  )}
                </div>

                <div className="divide-y divide-[var(--rule)] rounded-lg border border-[var(--rule)]">
                  {diag.items.map((item) => {
                    const simRow = sim.perProblem.find((p) => p.slug === item.slug)!;
                    const pb = pbMap.get(item.slug);
                    const top10Score = pb?.rows[9]?.score ?? null;
                    const beatFirstScore = item.leaderScore != null ? Math.min(100, Math.round((item.leaderScore + 0.05) * 100) / 100) : 100;
                    const changed = Math.abs(simRow.newScore - simRow.oldScore) >= 0.01;
                    const rowLocked = isBatch1SimLocked && item.batch === 'first';
                    return (
                      <div
                        key={item.slug}
                        className={cx(
                          'flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between',
                          changed && 'bg-[var(--signal-surface)]/70',
                          rowLocked && 'opacity-65',
                        )}
                      >
                        <div className="min-w-0 sm:w-52">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-[var(--ink)]">{item.title}</span>
                            <DifficultyBadge difficulty={item.difficulty} compact />
                            {rowLocked && <span className="text-[10px] text-[var(--ink-3)]">🔒</span>}
                            {simRow.gainsCrown && (
                              <span className="num rounded bg-[var(--gold-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--gold)]">
                                👑 +{item.crownBonus}
                              </span>
                            )}
                          </div>
                          <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">
                            当前 {fmtScore(simRow.oldScore)} · #1 {fmtScore(item.leaderScore)}
                            {top10Score != null ? ` · T10 ${fmtScore(top10Score)}` : ''}
                          </div>
                        </div>

                        <div className="flex flex-1 items-center gap-2.5">
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={0.5}
                            disabled={rowLocked}
                            value={simRow.newScore}
                            onChange={(e) => setSimScore(item.slug, Number(e.target.value), simRow.oldScore)}
                            aria-label={`${item.title} 模拟得分`}
                            className="h-1.5 flex-1 cursor-pointer accent-[var(--signal)] disabled:cursor-not-allowed"
                          />
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.5}
                            disabled={rowLocked}
                            value={simRow.newScore}
                            onChange={(e) => setSimScore(item.slug, Number(e.target.value) || 0, simRow.oldScore)}
                            className="editorial-input num w-18 px-2 py-1 text-right text-xs disabled:cursor-not-allowed"
                          />
                        </div>

                        <div className="flex items-center justify-between gap-2 sm:w-52 sm:justify-end">
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={rowLocked}
                              onClick={() => setSimScore(item.slug, Math.min(100, simRow.newScore + 5), simRow.oldScore)}
                              className="editorial-btn num px-1.5 py-0.5 text-[10.5px] disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              +5
                            </button>
                            {top10Score != null && simRow.oldScore < top10Score && (
                              <button
                                type="button"
                                disabled={rowLocked}
                                onClick={() => setSimScore(item.slug, top10Score, simRow.oldScore)}
                                className="editorial-btn num px-1.5 py-0.5 text-[10.5px] disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                T10
                              </button>
                            )}
                            {!item.isLeader && item.leaderScore != null && (
                              <button
                                type="button"
                                disabled={rowLocked}
                                onClick={() => setSimScore(item.slug, beatFirstScore, simRow.oldScore)}
                                className="editorial-btn num px-1.5 py-0.5 text-[10.5px] disabled:cursor-not-allowed disabled:opacity-40"
                                title={`模拟得分 ${beatFirstScore} 反超当前第 1`}
                              >
                                夺#1
                              </button>
                            )}
                          </div>
                          <span
                            className={cx(
                              'num w-16 text-right text-xs font-semibold',
                              simRow.totalDelta > 0
                                ? 'text-[var(--pass)]'
                                : simRow.totalDelta < 0
                                  ? 'text-[var(--signal)]'
                                  : 'text-[var(--ink-3)]',
                            )}
                          >
                            {simRow.totalDelta > 0
                              ? `+${fmtScore(simRow.totalDelta)}`
                              : simRow.totalDelta < 0
                                ? fmtScore(simRow.totalDelta)
                                : '—'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* ==================== TAB 3: HEAD-TO-HEAD PK ==================== */}
            {panel === 'pk' && (
              <div className="space-y-4">
                {/* Rival Selector */}
                <div className="space-y-2 rounded-lg border border-[var(--rule)] bg-[var(--paper)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-[var(--ink-2)]">选择对比对手：</span>
                    <div className="relative flex-1 min-w-[200px]">
                      <input
                        type="text"
                        value={pkQuery}
                        onChange={(e) => setPkQuery(e.target.value)}
                        placeholder="输入对手队名或 ID 搜索切换…"
                        className="editorial-input w-full py-1 text-xs"
                      />
                      {pkCandidates.length > 0 && (
                        <div className="absolute top-full right-0 left-0 z-20 mt-1 divide-y divide-[var(--rule)] rounded-lg border border-[var(--rule-strong)] bg-[var(--surface)] shadow-lg">
                          {pkCandidates.map((cand) => (
                            <button
                              key={cand.teamKey}
                              type="button"
                              onClick={() => {
                                onVsChange(cand.teamKey);
                                setPkQuery('');
                              }}
                              className="flex w-full cursor-pointer items-center justify-between px-3 py-2 text-left text-xs hover:bg-[var(--surface-hover)]"
                            >
                              <span>
                                <span className="num mr-1.5 font-semibold text-[var(--signal)]">#{cand.rank}</span>
                                <span className="font-medium text-[var(--ink)]">{cand.name}</span>
                              </span>
                              <span className="num text-[var(--ink-2)]">{fmtScore(cand.score)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    {comparison && (
                      <button
                        type="button"
                        onClick={() => {
                          onOpenTeam(comparison.teamB.teamKey);
                          onVsChange(comparison.teamA.teamKey);
                        }}
                        className="editorial-btn px-2.5 py-1 text-xs"
                        title="互换主队与对手视角"
                      >
                        ⇄ 互换
                      </button>
                    )}
                  </div>
                  {quickRivals.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[var(--ink-3)]">快捷选择：</span>
                      {quickRivals.map((r) => (
                        <button
                          key={r.teamKey}
                          type="button"
                          aria-pressed={effectiveVsKey === r.teamKey}
                          onClick={() => onVsChange(r.teamKey)}
                          className="editorial-btn px-2 py-0.5 text-[11px]"
                        >
                          <span className="num opacity-80">{r.label}</span>
                          <span className="max-w-[110px] truncate">{r.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {comparison ? (
                  <>
                    {/* PK Summary Banner */}
                    <div className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--rule)] bg-[var(--surface)] p-3.5 sm:grid-cols-3">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <RankMark rank={comparison.teamA.rank} />
                          <span className="truncate text-sm font-semibold text-[var(--ink)]">{comparison.teamA.name}</span>
                        </div>
                        <div className="num mt-1 text-xl font-semibold text-[var(--ink)]">{fmtScore(comparison.teamA.score)}</div>
                        <div className="num text-[11px] text-[var(--ink-3)]">
                          基础 {fmtScore(comparison.teamA.weightedScore)} + 榜首 {comparison.teamA.leaderBonus} · 通 {comparison.teamA.passCount}/{probCount}
                        </div>
                      </div>

                      <div className="flex flex-col items-center justify-center border-y border-[var(--rule)] py-2 sm:border-x sm:border-y-0 sm:px-3">
                        <div className="text-[11px] text-[var(--ink-3)]">总分净差（左 − 右）</div>
                        <div
                          className={cx(
                            'num mt-0.5 text-2xl font-semibold',
                            comparison.totalDiff > 0
                              ? 'text-[var(--pass)]'
                              : comparison.totalDiff < 0
                                ? 'text-[var(--signal)]'
                                : 'text-[var(--ink-2)]',
                          )}
                        >
                          {comparison.totalDiff > 0 ? `+${fmtScore(comparison.totalDiff)}` : fmtScore(comparison.totalDiff)}
                        </div>
                        <div className="num mt-0.5 text-[11px] text-[var(--ink-2)]">
                          单题胜负 {comparison.winsA} 胜 · {comparison.ties} 平 · {comparison.winsB} 负
                        </div>
                        {comparison.batchDiffs && (
                          <div className="num mt-1 flex flex-wrap justify-center gap-2 text-[10.5px] text-[var(--ink-3)]">
                            <span>
                              一批{' '}
                              <strong className={comparison.batchDiffs.first >= 0 ? 'text-[var(--pass)]' : 'text-[var(--signal)]'}>
                                {comparison.batchDiffs.first > 0 ? `+${fmtScore(comparison.batchDiffs.first)}` : fmtScore(comparison.batchDiffs.first)}
                              </strong>
                            </span>
                            <span>
                              二批{' '}
                              <strong className={comparison.batchDiffs.second >= 0 ? 'text-[var(--pass)]' : 'text-[var(--signal)]'}>
                                {comparison.batchDiffs.second > 0 ? `+${fmtScore(comparison.batchDiffs.second)}` : fmtScore(comparison.batchDiffs.second)}
                              </strong>
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="sm:text-right">
                        <div className="flex items-center gap-1.5 sm:justify-end">
                          <button
                            type="button"
                            onClick={() => onOpenTeam(comparison.teamB.teamKey)}
                            className="cursor-pointer truncate text-sm font-semibold text-[var(--ink)] hover:text-[var(--signal)] hover:underline"
                          >
                            {comparison.teamB.name}
                          </button>
                          <RankMark rank={comparison.teamB.rank} />
                        </div>
                        <div className="num mt-1 text-xl font-semibold text-[var(--ink)]">{fmtScore(comparison.teamB.score)}</div>
                        <div className="num text-[11px] text-[var(--ink-3)]">
                          基础 {fmtScore(comparison.teamB.weightedScore)} + 榜首 {comparison.teamB.leaderBonus} · 通 {comparison.teamB.passCount}/{probCount}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[var(--ink-3)]">点击任意算子行可展开双方公开用例实测耗时并排对比</span>
                      <div className="inline-flex rounded-md border border-[var(--rule)] bg-[var(--surface-muted)] p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setPkSort('diff')}
                          className={cx(
                            'cursor-pointer rounded px-2 py-0.5 font-medium',
                            pkSort === 'diff' ? 'bg-[var(--surface)] text-[var(--ink)]' : 'text-[var(--ink-2)]',
                          )}
                        >
                          按分差绝对值
                        </button>
                        <button
                          type="button"
                          onClick={() => setPkSort('name')}
                          className={cx(
                            'cursor-pointer rounded px-2 py-0.5 font-medium',
                            pkSort === 'name' ? 'bg-[var(--surface)] text-[var(--ink)]' : 'text-[var(--ink-2)]',
                          )}
                        >
                          按题名顺序
                        </button>
                      </div>
                    </div>

                    {/* Mobile expandable PK cards */}
                    <div className="divide-y divide-[var(--rule)] rounded-lg border border-[var(--rule)] md:hidden">
                      {pkItems.map((it) => {
                        const expanded = pkExpanded === it.slug;
                        return (
                          <div key={it.slug} className={cx(expanded && 'bg-[var(--surface-hover)]/60')}>
                            <div
                              onClick={() => setPkExpanded((cur) => (cur === it.slug ? null : it.slug))}
                              className="cursor-pointer px-3 py-2.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="num text-[10px] text-[var(--ink-3)]">{expanded ? '▾' : '▸'}</span>
                                  <span className="truncate text-[13px] font-semibold text-[var(--ink)]">{it.title}</span>
                                  <DifficultyBadge difficulty={it.difficulty} compact />
                                </div>
                                <div className="num shrink-0 text-right">
                                  <span
                                    className={cx(
                                      'text-xs font-semibold',
                                      it.netDiff > 0.005
                                        ? 'text-[var(--pass)]'
                                        : it.netDiff < -0.005
                                          ? 'text-[var(--signal)]'
                                          : 'text-[var(--ink-3)]',
                                    )}
                                  >
                                    {it.netDiff > 0.005
                                      ? `+${fmtScore(it.netDiff)}`
                                      : it.netDiff < -0.005
                                        ? fmtScore(it.netDiff)
                                        : '0.00'}
                                  </span>
                                  {it.bonusDiff !== 0 && (
                                    <span className="ml-1 text-[10px] text-[var(--gold)]">
                                      (榜{it.bonusDiff > 0 ? `+${it.bonusDiff}` : it.bonusDiff})
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="num mt-1.5 grid grid-cols-2 gap-2 text-[11px]">
                                <div className="rounded bg-[var(--paper)] px-2 py-1">
                                  <div className="truncate text-[10px] text-[var(--ink-3)]">{comparison.teamA.name}</div>
                                  <div className="mt-0.5 flex items-baseline justify-between">
                                    <strong className={it.scoreDiff > 0 ? 'text-[var(--ink)]' : 'text-[var(--ink-2)]'}>
                                      {fmtScore(it.scoreA)}
                                    </strong>
                                    <span className="text-[10px] text-[var(--ink-3)]">
                                      {it.rankA != null ? `#${it.rankA}${it.isLeaderA ? '👑' : ''}` : '未过'}
                                    </span>
                                  </div>
                                  {it.estHidA != null && (
                                    <div className="text-[10px] text-[var(--ink-3)]">估隐 {fmtScore(it.estHidA)}</div>
                                  )}
                                </div>
                                <div className="rounded bg-[var(--paper)] px-2 py-1">
                                  <div className="truncate text-[10px] text-[var(--ink-3)]">{comparison.teamB.name}</div>
                                  <div className="mt-0.5 flex items-baseline justify-between">
                                    <strong className={it.scoreDiff < 0 ? 'text-[var(--ink)]' : 'text-[var(--ink-2)]'}>
                                      {fmtScore(it.scoreB)}
                                    </strong>
                                    <span className="text-[10px] text-[var(--ink-3)]">
                                      {it.rankB != null ? `#${it.rankB}${it.isLeaderB ? '👑' : ''}` : '未过'}
                                    </span>
                                  </div>
                                  {it.estHidB != null && (
                                    <div className="text-[10px] text-[var(--ink-3)]">估隐 {fmtScore(it.estHidB)}</div>
                                  )}
                                </div>
                              </div>
                            </div>

                            {expanded && it.visibleTestcases.length > 0 && (
                              <div className="border-t border-[var(--rule)] bg-[var(--paper)] px-3 py-2">
                                {(() => {
                                  const hydratedBoard =
                                    it.casesDeferred && expandedBoardQuery.data?.meta.slug === it.slug
                                      ? expandedBoardQuery.data
                                      : null;
                                  const casesA = hydratedBoard
                                    ? (hydratedBoard.rows.find((r) => r.teamKey === comparison.teamA.teamKey)?.testcases ?? [])
                                    : it.testcasesA;
                                  const casesB = hydratedBoard
                                    ? (hydratedBoard.rows.find((r) => r.teamKey === comparison.teamB.teamKey)?.testcases ?? [])
                                    : it.testcasesB;
                                  if (it.casesDeferred && casesA.length === 0 && casesB.length === 0) {
                                    return (
                                      <div className="py-2 text-center text-[11px] text-[var(--ink-3)]">
                                        {expandedBoardQuery.isLoading ? '正在加载双方全部公开用例耗时…' : '暂无逐用例明细'}
                                      </div>
                                    );
                                  }
                                  return (
                                    <PkCaseGrid
                                      visibleTestcases={it.visibleTestcases}
                                      casesA={casesA}
                                      casesB={casesB}
                                      compact
                                    />
                                  );
                                })()}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="hidden overflow-x-auto md:block">
                      <table className="w-full min-w-[680px] border-collapse text-left text-[12.5px]">
                        <thead>
                          <tr className="border-b border-[var(--rule)] text-[11px] font-medium text-[var(--ink-3)]">
                            <th className="py-2 pr-2">算子题</th>
                            <th className="py-2 px-2">权重</th>
                            <th className="py-2 px-2 text-right">{comparison.teamA.name}</th>
                            <th className="py-2 px-2 text-right">单题分差</th>
                            <th className="py-2 px-2 text-right">{comparison.teamB.name}</th>
                            <th className="py-2 pl-2 text-right">含榜首净贡献差</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pkItems.map((it) => {
                            const expanded = pkExpanded === it.slug;
                            return (
                              <Fragment key={it.slug}>
                                <tr
                                  onClick={() => setPkExpanded((cur) => (cur === it.slug ? null : it.slug))}
                                  className={cx(
                                    'cursor-pointer border-b border-[var(--rule)] last:border-b-0 hover:bg-[var(--surface-hover)]',
                                    expanded && 'bg-[var(--surface-hover)]',
                                  )}
                                >
                                  <td className="py-2 pr-2">
                                    <span className="num mr-1.5 text-[10px] text-[var(--ink-3)]">{expanded ? '▾' : '▸'}</span>
                                    <span className="font-medium text-[var(--ink)]">{it.title}</span>
                                  </td>
                                  <td className="py-2 px-2">
                                    <DifficultyBadge difficulty={it.difficulty} compact />
                                  </td>
                                  <td className="num py-2 px-2 text-right">
                                    <div>
                                      <span className={it.scoreDiff > 0 ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-2)]'}>
                                        {fmtScore(it.scoreA)}
                                      </span>
                                      {it.rankA != null && (
                                        <span className="ml-1 text-[10.5px] text-[var(--ink-3)]">
                                          #{it.rankA}
                                          {it.isLeaderA ? '👑' : ''}
                                        </span>
                                      )}
                                    </div>
                                    {it.estHidA != null && (
                                      <div className="text-[10px] text-[var(--ink-3)]">估隐 {fmtScore(it.estHidA)}</div>
                                    )}
                                  </td>
                                  <td className="num py-2 px-2 text-right text-xs">
                                    <div
                                      className={
                                        it.scoreDiff > 0.005
                                          ? 'font-medium text-[var(--pass)]'
                                          : it.scoreDiff < -0.005
                                            ? 'font-medium text-[var(--signal)]'
                                            : 'text-[var(--ink-3)]'
                                      }
                                    >
                                      {it.scoreDiff > 0.005
                                        ? `+${fmtScore(it.scoreDiff)}`
                                        : it.scoreDiff < -0.005
                                          ? fmtScore(it.scoreDiff)
                                          : '0.00'}
                                    </div>
                                    {it.estHidDiff != null && (
                                      <div className="text-[10px] text-[var(--ink-3)]">
                                        估隐 {it.estHidDiff > 0 ? `+${fmtScore(it.estHidDiff)}` : fmtScore(it.estHidDiff)}
                                      </div>
                                    )}
                                  </td>
                                  <td className="num py-2 px-2 text-right">
                                    <div>
                                      <span className={it.scoreDiff < 0 ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-2)]'}>
                                        {fmtScore(it.scoreB)}
                                      </span>
                                      {it.rankB != null && (
                                        <span className="ml-1 text-[10.5px] text-[var(--ink-3)]">
                                          #{it.rankB}
                                          {it.isLeaderB ? '👑' : ''}
                                        </span>
                                      )}
                                    </div>
                                    {it.estHidB != null && (
                                      <div className="text-[10px] text-[var(--ink-3)]">估隐 {fmtScore(it.estHidB)}</div>
                                    )}
                                  </td>
                                  <td className="num py-2 pl-2 text-right font-semibold">
                                    <span
                                      className={
                                        it.netDiff > 0.005
                                          ? 'text-[var(--pass)]'
                                          : it.netDiff < -0.005
                                            ? 'text-[var(--signal)]'
                                            : 'text-[var(--ink-3)]'
                                      }
                                    >
                                      {it.netDiff > 0.005
                                        ? `+${fmtScore(it.netDiff)}`
                                        : it.netDiff < -0.005
                                          ? fmtScore(it.netDiff)
                                          : '0.00'}
                                    </span>
                                    {it.bonusDiff !== 0 && (
                                      <span className="ml-1 text-[10px] font-normal text-[var(--gold)]">
                                        (含榜首 {it.bonusDiff > 0 ? `+${it.bonusDiff}` : it.bonusDiff})
                                      </span>
                                    )}
                                  </td>
                                </tr>
                                {expanded && it.visibleTestcases.length > 0 && (
                                  <tr className="border-b border-[var(--rule)] bg-[var(--paper)]">
                                    <td colSpan={6} className="px-4 py-2.5">
                                      <motion.div
                                        initial={{ opacity: 0, y: -4 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                                      >
                                        {(() => {
                                          const hydratedBoard =
                                            it.casesDeferred && expandedBoardQuery.data?.meta.slug === it.slug
                                              ? expandedBoardQuery.data
                                              : null;
                                          const casesA = hydratedBoard
                                            ? (hydratedBoard.rows.find((r) => r.teamKey === comparison.teamA.teamKey)?.testcases ?? [])
                                            : it.testcasesA;
                                          const casesB = hydratedBoard
                                            ? (hydratedBoard.rows.find((r) => r.teamKey === comparison.teamB.teamKey)?.testcases ?? [])
                                            : it.testcasesB;
                                          if (it.casesDeferred && casesA.length === 0 && casesB.length === 0) {
                                            return (
                                              <div className="py-2 text-center text-xs text-[var(--ink-3)]">
                                                {expandedBoardQuery.isLoading ? '正在按需加载双方全部公开用例耗时…' : '暂无逐用例明细'}
                                              </div>
                                            );
                                          }
                                          return (
                                            <PkCaseGrid
                                              visibleTestcases={it.visibleTestcases}
                                              casesA={casesA}
                                              casesB={casesB}
                                            />
                                          );
                                        })()}
                                      </motion.div>
                                    </td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : (
                  <div className="py-10 text-center text-xs text-[var(--ink-3)]">暂无可对比的对手队伍</div>
                )}
              </div>
            )}
            {/* ==================== TAB 4: HISTORY & TACTICAL INTENT ==================== */}
            {panel === 'hist' && (
              <TeamHistoryTab
                snap={snap}
                total={total}
                data={mergedTeamHistory}
                loading={historyQuery.isLoading}
                hasMore={Boolean(historyQuery.hasNextPage)}
                loadingMore={historyQuery.isFetchingNextPage}
                onLoadMore={() => void historyQuery.fetchNextPage()}
                histSlug={histSlug}
                histSig={histSig}
                onHistSlug={setHistSlug}
                onHistSig={setHistSig}
                onPickProblem={(slug) => {
                  onClose();
                  onPickProblem(slug);
                }}
              />
            )}
            </motion.div>
          </div>
        </div>
      )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TeamHistoryTab({
  snap,
  total,
  data,
  loading,
  hasMore,
  loadingMore,
  onLoadMore,
  histSlug,
  histSig,
  onHistSlug,
  onHistSig,
  onPickProblem,
}: {
  snap: Snapshot;
  total: ReturnType<typeof diagnoseTeam>['total'];
  data: Awaited<ReturnType<typeof fetchTeamHistory>> | undefined;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  histSlug: string;
  histSig: '' | ChangeSignal;
  onHistSlug: (s: string) => void;
  onHistSig: (s: '' | ChangeSignal) => void;
  onPickProblem: (slug: string) => void;
}) {
  const peaks = data?.peaks ?? [];
  const totalChanges = data?.totalChanges ?? [];
  const rawChanges = data?.problemChanges ?? [];
  const penalty = data?.penalty ?? null;

  const filteredChanges = useMemo(() => {
    return rawChanges.filter((c) => {
      if (histSlug && c.slug !== histSlug) return false;
      if (histSig && c.signal !== histSig) return false;
      return true;
    });
  }, [rawChanges, histSlug, histSig]);

  // 合并历史峰值与当前成绩，估算该队“亮牌”组合基础分，并识别当前藏分/回撤的算子
  const peakSummary = useMemo(() => {
    const peakBySlug = new Map(peaks.map((p) => [p.slug, p]));
    let estPeakWeighted = 0;
    const pullbacks: { title: string; slug: string; difficulty: number; currentScore: number; status: string; peakScore: number | null }[] = [];

    for (const pb of snap.problems) {
      const cell = total?.problems[pb.meta.slug];
      const curScore = cell?.score ?? 0;
      const curStatus = cell?.status ?? (curScore > 0 ? 'Pass' : '未提交');
      const pk = peakBySlug.get(pb.meta.slug);
      const bestScore = Math.max(curScore, pk?.peakScore ?? 0);
      estPeakWeighted += bestScore * pb.meta.difficulty;

      // 仅对有效 Pass 却明显低于观测峰值的题目提示藏分回撤，排除 CE/WA/RE/TLE 报错提交
      if (total && pk && curScore > 0 && curStatus === 'Pass' && pk.peakScore - curScore >= 10) {
        pullbacks.push({
          title: pb.meta.title,
          slug: pb.meta.slug,
          difficulty: pb.meta.difficulty,
          currentScore: curScore,
          status: curStatus,
          peakScore: pk.peakScore,
        });
      }
    }

    // 若账本里存在当前快照以外的历史题峰值（如跨批次），一并计入加权峰值
    const snapSlugs = new Set(snap.problems.map((p) => p.meta.slug));
    for (const pk of peaks) {
      if (!snapSlugs.has(pk.slug) && pk.peakScore > 0) {
        estPeakWeighted += pk.peakScore * pk.difficulty;
      }
    }

    return {
      estPeakWeighted: Math.round(estPeakWeighted * 100) / 100,
      hiddenGap: total ? Math.max(0, Math.round((estPeakWeighted - total.weightedScore) * 100) / 100) : 0,
      pullbacks,
    };
  }, [peaks, snap.problems, total]);

  return (
    <div className="space-y-4">
      {/* Penalty / Off-board Objective Notice */}
      {penalty && (
        <div className="rounded-lg border border-[var(--signal-border)] bg-[var(--signal-surface)] px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-[var(--signal)]">观测到撤分 / 离榜记录</span>
              {penalty.triggers.map((tr) => (
                <PenaltyTriggerBadge key={tr} trigger={tr} />
              ))}
              {penalty.subsDropped > 0 && (
                <span className="num rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--signal)]">
                  提交 −{fmtInt(penalty.subsDropped)}
                </span>
              )}
            </div>
            <span className="num text-[11px] text-[var(--ink-3)]" title={fmtTime(penalty.lastDetectedAt, true)}>
              最近观测：{fmtTime(penalty.lastDetectedAt)} ({timeAgo(penalty.lastDetectedAt)})
            </span>
          </div>
          <div className="num mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-[var(--ink-2)]">
            <span>
              变动前总分：
              <strong className="text-[var(--ink)]">
                {penalty.beforeScore != null ? fmtScore(penalty.beforeScore) : '—（上线前离榜）'}
              </strong>
              {penalty.beforeRank != null && <span className="ml-1 text-[var(--ink-3)]">(#{penalty.beforeRank})</span>}
            </span>
            <span>
              历史最高分：
              <strong className="text-[var(--signal)]">
                {fmtScore(penalty.peakTotalScore ?? penalty.peakWeightedScore)}
              </strong>
              {penalty.peakRank != null ? (
                <span className="ml-1 text-[var(--ink-3)]">(曾 #{penalty.peakRank})</span>
              ) : penalty.peakTotalScore == null && penalty.peakWeightedScore != null ? (
                <span className="ml-1 text-[var(--ink-3)]">(逐题峰值加权)</span>
              ) : null}
            </span>
          </div>
          {penalty.note && <div className="mt-1 text-[11px] text-[var(--ink-3)]">{penalty.note}</div>}
        </div>
      )}

      {/* Tracking Banner & Peak vs Current Comparison */}
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-[var(--rule)] bg-[var(--paper)] p-3.5 sm:grid-cols-3">
        <div>
          <div className="text-[11px] text-[var(--ink-3)]">
            {total ? '观测峰值基础加权分' : '观测历史最高分'}
          </div>
          <div className="num mt-0.5 flex items-baseline gap-1.5 text-xl font-semibold text-[var(--ink)]">
            <span>
              {total
                ? fmtScore(peakSummary.estPeakWeighted)
                : fmtScore(penalty?.peakTotalScore ?? penalty?.peakWeightedScore ?? peakSummary.estPeakWeighted)}
            </span>
            {total && peakSummary.hiddenGap >= 1 && (
              <span className="text-xs font-semibold text-[var(--signal)]">+{fmtScore(peakSummary.hiddenGap)} 未亮牌</span>
            )}
          </div>
          <div className="num text-[11px] text-[var(--ink-3)]">
            {total
              ? `当前基础分 ${fmtScore(total.weightedScore)}`
              : `逐题峰值加权 ${fmtScore(peakSummary.estPeakWeighted)}${penalty?.beforeScore != null ? ` · 离榜前 ${fmtScore(penalty.beforeScore)}` : ''}`}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[var(--ink-3)]">已捕捉真实变动</div>
          <div className="num mt-0.5 text-xl font-semibold text-[var(--ink)]">
            {fmtInt(data?.totalProblemChanges ?? rawChanges.length)} 条
          </div>
          <div className="num text-[11px] text-[var(--ink-3)]">
            每 {data?.pollIntervalSec ?? 150}s 全量巡检
            {data?.trackedSince ? ` · 始于 ${fmtTime(data.trackedSince)}` : ''}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-[var(--ink-3)]">
            {total ? '异常回撤 / 疑似藏分题' : '账本留存峰值题数'}
          </div>
          <div className="num mt-0.5 text-xl font-semibold text-[var(--signal)]">
            {total ? `${peakSummary.pullbacks.length} 题` : `${peaks.length} 题`}
          </div>
          <div className="text-[11px] text-[var(--ink-3)]">
            {total
              ? peakSummary.pullbacks.length > 0
                ? peakSummary.pullbacks.map((p) => p.title).join('、')
                : '当前各题均接近历史峰值'
              : '点击下方算子卡片可筛选对应变动流水'}
          </div>
        </div>
      </div>

      {peakSummary.pullbacks.length > 0 && (
        <div className="rounded-lg border border-[var(--signal-border)] bg-[var(--signal-soft)] px-3.5 py-2 text-xs text-[var(--signal)]">
          检测到回撤/探测状态：
          {peakSummary.pullbacks.map((p, i) => (
            <span key={p.slug} className="num font-semibold">
              {i > 0 ? '；' : ' '}
              {p.title}（当前 {p.currentScore > 0 ? fmtScore(p.currentScore) : shortStatusLabel(p.status)}
              {p.peakScore != null ? ` / 曾观测峰值 ${fmtScore(p.peakScore)}` : ' / 官方记录曾过题'}）
            </span>
          ))}
        </div>
      )}

      {/* Per-Problem Observed Peaks Strip */}
      {peaks.length > 0 && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {peaks.map((pk) => {
            const cur = total?.problems[pk.slug]?.score ?? 0;
            const dropped = Boolean(total && pk.peakScore - cur >= 8);
            const beforeCell = penalty?.beforeProblems[pk.slug];
            return (
              <button
                key={pk.slug}
                type="button"
                onClick={() => onHistSlug(histSlug === pk.slug ? '' : pk.slug)}
                className={cx(
                  'cursor-pointer rounded-md border px-2.5 py-1.5 text-left text-[11px] transition-colors',
                  histSlug === pk.slug
                    ? 'border-[var(--signal)] bg-[var(--signal-surface)]'
                    : dropped
                      ? 'border-[var(--signal-border)] bg-[var(--paper)]'
                      : 'border-[var(--rule)] bg-[var(--paper)] hover:border-[var(--rule-strong)]',
                )}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-medium text-[var(--ink)]">{pk.problemTitle}</span>
                  <span className="num text-[10px] text-[var(--ink-3)]">×{pk.difficulty}</span>
                </div>
                <div className="num mt-0.5 flex items-baseline justify-between">
                  <span className={dropped || !total ? 'font-semibold text-[var(--signal)]' : 'font-semibold text-[var(--ink)]'}>
                    峰 {fmtScore(pk.peakScore)}
                  </span>
                  <span className="text-[10px] text-[var(--ink-3)]">
                    {!total && beforeCell
                      ? `前 ${beforeCell.score.toFixed(1)}`
                      : pk.peakEstHid != null
                        ? `隐 ${pk.peakEstHid.toFixed(1)}`
                        : total
                          ? `现 ${cur.toFixed(1)}`
                          : pk.peakRank != null
                            ? `#${pk.peakRank}`
                            : '—'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Total Score Trajectory Mini SVG */}
      {totalChanges.length >= 2 && <TeamTotalSparkline changes={totalChanges} />}

      {/* Filter Bar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
          {(
            [
              ['', '全部'],
              ['revoked', '撤分回滚'],
              ['sandbag', '藏分回撤'],
              ['probe', '疑似 Probe'],
              ['restore', '亮牌恢复'],
              ['hidden_gain', '隐藏突破'],
              ['visible_spike', '公开冲刺'],
              ['case_drop', '新点承压'],
              ['case_adapt', '新点适配'],
              ['pb', '刷新峰值'],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id || 'all'}
              type="button"
              aria-pressed={histSig === id}
              onClick={() => onHistSig(id)}
              className="editorial-btn shrink-0 px-2 py-1 text-[11px] whitespace-nowrap sm:py-0.5"
            >
              {lbl}
            </button>
          ))}
        </div>
        <select
          value={histSlug}
          onChange={(e) => onHistSlug(e.target.value)}
          className="editorial-input w-full py-1 text-xs sm:w-auto"
          aria-label="按算子筛选队伍历史"
        >
          <option value="">全部算子</option>
          {snap.problems.map((p) => (
            <option key={p.meta.slug} value={p.meta.slug}>
              {p.meta.title} (×{p.meta.difficulty})
            </option>
          ))}
        </select>
      </div>

      {/* Problem Change Timeline */}
      <div className="divide-y divide-[var(--rule)] rounded-lg border border-[var(--rule)]">
        {loading ? (
          <div className="p-8 text-center text-xs text-[var(--ink-3)]">正在加载历史变动记录…</div>
        ) : filteredChanges.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--ink-3)]">
            {rawChanges.length === 0
              ? '暂未捕捉到该队的新提交变动（服务端每 150 秒自动巡检，一旦该队提交、藏分或 Probe 会立刻落库显示）'
              : '当前筛选条件下没有匹配记录'}
          </div>
        ) : (
          filteredChanges.map((c) => {
            const scoreDelta = c.prevScore != null ? c.score - c.prevScore : null;
            const estDelta = c.estHid != null && c.prevEstHid != null ? c.estHid - c.prevEstHid : null;
            const validCases = c.casesUs.filter((x): x is number => x != null && x > 0);
            return (
              <div key={c.id} className="space-y-1 px-3.5 py-2.5 text-xs hover:bg-[var(--surface-hover)]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SignalBadge signal={c.signal} />
                    <button
                      type="button"
                      onClick={() => onPickProblem(c.slug)}
                      className="cursor-pointer font-semibold text-[var(--ink)] hover:text-[var(--signal)] hover:underline"
                    >
                      {c.problemTitle}
                    </button>
                    <DifficultyBadge difficulty={c.difficulty} compact />
                    {c.submitter && <span className="text-[11px] text-[var(--ink-3)]">by {c.submitter}</span>}
                    {c.subsDelta > 0 && (
                      <span className="num rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]">
                        +{c.subsDelta} 提交
                      </span>
                    )}
                  </div>
                  <div className="num flex items-center gap-2 text-[11px]">
                    <span className="text-[var(--ink-3)]">
                      {c.prevRank != null && c.prevRank !== c.rank ? `#${c.prevRank}→#${c.rank}` : `#${c.rank}`}
                    </span>
                    <span className="font-semibold text-[var(--ink)]">
                      {c.score > 0 ? fmtScore(c.score) : shortStatusLabel(c.status)}
                    </span>
                    {scoreDelta != null && Math.abs(scoreDelta) >= 0.01 && (
                      <span className={scoreDelta > 0 ? 'font-semibold text-[var(--pass)]' : 'font-semibold text-[var(--signal)]'}>
                        {scoreDelta > 0 ? `+${fmtScore(scoreDelta)}` : fmtScore(scoreDelta)}
                      </span>
                    )}
                    <span className="text-[var(--ink-3)]" title={fmtTime(c.detectedAt, true)}>
                      {fmtTime(c.detectedAt)} ({timeAgo(c.detectedAt)})
                    </span>
                  </div>
                </div>
                <div className="num flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-2)]">
                  <span>{c.signalNote}</span>
                  <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--ink-3)]">
                    {c.estHid != null && (
                      <span>
                        est_hid <strong className="text-[var(--ink)]">{fmtScore(c.estHid)}</strong>
                        {estDelta != null && Math.abs(estDelta) >= 0.05 && (
                          <span className={estDelta > 0 ? 'ml-0.5 text-[var(--pass)]' : 'ml-0.5 text-[var(--signal)]'}>
                            ({estDelta > 0 ? `+${fmtScore(estDelta)}` : fmtScore(estDelta)})
                          </span>
                        )}
                      </span>
                    )}
                    {validCases.length > 0 && (
                      <span>
                        公开:{' '}
                        {c.casesUs.length <= 6
                          ? `${c.casesUs.map((t) => (t != null ? fmtUs(t).replace(' μs', '') : '—')).join(' / ')} μs`
                          : `${validCases.length}/${c.casesUs.length} 过 · 均 ${fmtUs(validCases.reduce((s, x) => s + x, 0) / validCases.length)}`}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
        {rawChanges.length > 0 && (hasMore || (data?.totalProblemChanges ?? 0) > rawChanges.length) && (
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
            <span className="num text-[11px] text-[var(--ink-3)]">
              已加载 {fmtInt(rawChanges.length)} / {fmtInt(data?.totalProblemChanges ?? rawChanges.length)} 条
            </span>
            <button
              type="button"
              disabled={loadingMore}
              onClick={onLoadMore}
              className="editorial-btn px-3 py-1 text-xs"
            >
              {loadingMore ? '加载中…' : '加载更早记录 ↓'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function TeamTotalSparkline({ changes }: { changes: TotalChangeRecord[] }) {
  const ordered = useMemo(() => [...changes].reverse(), [changes]);
  const timestamps = useMemo(() => ordered.map((c) => c.detectedAt), [ordered]);
  const scores = useMemo(() => ordered.map((c) => c.score), [ordered]);
  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  const diff = last.score - first.score;

  return (
    <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 p-3.5">
      <div className="num mb-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--ink-2)]">
        <span>总分变动轨迹（{ordered.length} 个变动点）</span>
        <span>
          #{first.rank} ({fmtScore(first.score)}) →{' '}
          <strong className="text-[var(--ink)]">
            #{last.rank} ({fmtScore(last.score)})
          </strong>
          {Math.abs(diff) >= 0.05 && (
            <span className={diff > 0 ? 'ml-1.5 font-semibold text-[var(--pass)]' : 'ml-1.5 font-semibold text-[var(--signal)]'}>
              {diff > 0 ? `+${fmtScore(diff)}` : fmtScore(diff)}
            </span>
          )}
        </span>
      </div>
      <BklitAreaLineChart
        timestamps={timestamps}
        series={[
          {
            id: 'score',
            label: '官方总分',
            color: 'var(--primary)',
            values: scores,
            format: (v) => fmtScore(v),
            fillArea: true,
          },
        ]}
        height={130}
        formatX={(ts) => fmtTime(ts)}
      />
    </div>
  );
}

/** 队伍诊断展开用例网格：≤5 用例直出；>5 用例自动提供分批筛选（每 10 点一波）与按最慢倍率找短板排序 */
function TeamCaseGrid({
  visibleTestcases,
  testcases,
  compact = false,
}: {
  visibleTestcases: VisibleTestcase[];
  testcases: TestcaseMetric[];
  compact?: boolean;
}) {
  const [wave, setWave] = useState<'all' | number>('all');
  const [sortWorst, setSortWorst] = useState(false);
  const multi = visibleTestcases.length > 5;
  const totalWaves = Math.ceil(visibleTestcases.length / 10);

  const pairs = useMemo(() => {
    const start = typeof wave === 'number' ? (wave - 1) * 10 : 0;
    const end = typeof wave === 'number' ? Math.min(visibleTestcases.length, wave * 10) : visibleTestcases.length;
    const list = [];
    for (let i = start; i < end; i++) {
      list.push({ tc: visibleTestcases[i]!, m: testcases[i] });
    }
    if (sortWorst) {
      list.sort((a, b) => {
        const ra = isPassTestcase(a.m) ? (a.m!.ratio ?? 0) : Number.POSITIVE_INFINITY;
        const rb = isPassTestcase(b.m) ? (b.m!.ratio ?? 0) : Number.POSITIVE_INFINITY;
        return rb - ra || a.tc.index - b.tc.index;
      });
    }
    return list;
  }, [visibleTestcases, testcases, wave, sortWorst]);

  return (
    <div className="space-y-2">
      {multi && (
        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]">
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5">
            <button
              type="button"
              aria-pressed={wave === 'all'}
              onClick={() => setWave('all')}
              className="editorial-btn num shrink-0 px-2 py-0.5 text-[10.5px]"
            >
              全部 ({visibleTestcases.length})
            </button>
            {Array.from({ length: totalWaves }, (_, i) => {
              const w = i + 1;
              return (
                <button
                  key={w}
                  type="button"
                  aria-pressed={wave === w}
                  onClick={() => setWave(w)}
                  className="editorial-btn num shrink-0 px-2 py-0.5 text-[10.5px]"
                >
                  C{i * 10 + 1}–{Math.min(visibleTestcases.length, w * 10)}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-pressed={sortWorst}
            onClick={() => setSortWorst((v) => !v)}
            className="editorial-btn shrink-0 px-2 py-0.5 text-[10.5px]"
          >
            {sortWorst ? '✓ 按最慢短板排序' : '按最慢短板找弱项'}
          </button>
        </div>
      )}
      <div className={cx('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-2 gap-2 sm:grid-cols-5')}>
        {pairs.map(({ tc, m }) => {
          const pass = isPassTestcase(m);
          const nearBest = pass && m?.ratio != null && m.ratio <= 1.05;
          return (
            <div
              key={tc.id}
              className={cx(
                'num rounded border border-[var(--rule)] bg-[var(--surface)]',
                compact ? 'px-2 py-1 text-[10.5px]' : 'px-2.5 py-1.5 text-[11px]',
              )}
            >
              <div className="flex items-center justify-between text-[var(--ink-3)]">
                <span>{compact ? `C${tc.index}` : `Case ${tc.index}`}</span>
                <span>best {fmtUs(tc.tbest)}</span>
              </div>
              <div className="mt-0.5 flex items-baseline justify-between">
                <span className="font-semibold text-[var(--ink)]">
                  {pass ? fmtUs(m?.time) : shortStatusLabel(m?.status)}
                </span>
                <span
                  className={
                    nearBest
                      ? 'font-semibold text-[var(--pass)]'
                      : pass && m?.ratio != null && m.ratio >= 2
                        ? 'text-[var(--signal)]'
                        : 'text-[var(--ink-3)]'
                  }
                >
                  {pass ? fmtRatio(m?.ratio) : '—'}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 队伍 PK 展开用例对比网格（自适应 5..50 用例分批切换） */
function PkCaseGrid({
  visibleTestcases,
  casesA,
  casesB,
  compact = false,
}: {
  visibleTestcases: VisibleTestcase[];
  casesA: TestcaseMetric[];
  casesB: TestcaseMetric[];
  compact?: boolean;
}) {
  const [wave, setWave] = useState<'all' | number>(visibleTestcases.length > 10 ? 1 : 'all');
  const multi = visibleTestcases.length > 5;
  const totalWaves = Math.ceil(visibleTestcases.length / 10);
  const start = typeof wave === 'number' ? (wave - 1) * 10 : 0;
  const end = typeof wave === 'number' ? Math.min(visibleTestcases.length, wave * 10) : visibleTestcases.length;
  const slice = visibleTestcases.slice(start, end);

  return (
    <div className="space-y-2">
      {multi && (
        <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5 text-[10.5px]">
          <button
            type="button"
            aria-pressed={wave === 'all'}
            onClick={() => setWave('all')}
            className="editorial-btn num shrink-0 px-2 py-0.5 text-[10.5px]"
          >
            全部 ({visibleTestcases.length})
          </button>
          {Array.from({ length: totalWaves }, (_, i) => {
            const w = i + 1;
            return (
              <button
                key={w}
                type="button"
                aria-pressed={wave === w}
                onClick={() => setWave(w)}
                className="editorial-btn num shrink-0 px-2 py-0.5 text-[10.5px]"
              >
                C{i * 10 + 1}–{Math.min(visibleTestcases.length, w * 10)}
              </button>
            );
          })}
        </div>
      )}
      <div className={cx('grid gap-1.5', compact ? 'grid-cols-2' : 'grid-cols-1 gap-2 sm:grid-cols-5')}>
        {slice.map((tc, offset) => {
          const i = start + offset;
          const ma = casesA[i];
          const mb = casesB[i];
          const passA = isPassTestcase(ma);
          const passB = isPassTestcase(mb);
          const aFaster = passA && passB && ma!.time! < mb!.time! - 0.005;
          const bFaster = passA && passB && mb!.time! < ma!.time! - 0.005;
          return (
            <div
              key={tc.id}
              className={cx(
                'num rounded border border-[var(--rule)] bg-[var(--surface)]',
                compact ? 'px-2 py-1 text-[10.5px]' : 'px-2.5 py-1.5 text-[11px]',
              )}
            >
              <div className="flex justify-between text-[var(--ink-3)]">
                <span>{compact ? `C${tc.index}` : `Case ${tc.index}`}</span>
                <span>best {fmtUs(tc.tbest)}</span>
              </div>
              <div className="mt-0.5 flex justify-between">
                <span className="truncate text-[var(--ink-3)]">左</span>
                <span className={aFaster ? 'font-semibold text-[var(--pass)]' : 'text-[var(--ink)]'}>
                  {passA
                    ? compact
                      ? fmtUs(ma?.time)
                      : `${fmtUs(ma?.time)} (${fmtRatio(ma?.ratio)})`
                    : shortStatusLabel(ma?.status)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="truncate text-[var(--ink-3)]">右</span>
                <span className={bFaster ? 'font-semibold text-[var(--pass)]' : 'text-[var(--ink)]'}>
                  {passB
                    ? compact
                      ? fmtUs(mb?.time)
                      : `${fmtUs(mb?.time)} (${fmtRatio(mb?.ratio)})`
                    : shortStatusLabel(mb?.status)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
