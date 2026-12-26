import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { motion } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { detectSandbagSuspects } from '../../shared/insights.ts';
import { ActivityPanel } from '../components/ActivityPanel.tsx';
import { AnalysisPanel } from '../components/AnalysisPanel.tsx';
import { BentoTelemetryDeck } from '../components/BentoTelemetryDeck.tsx';
import { CommandPalette } from '../components/CommandPalette.tsx';
import { DistributionPanel } from '../components/DistributionPanel.tsx';
import { FloatingNavIsland } from '../components/FloatingNavIsland.tsx';
import { Footer } from '../components/Footer.tsx';
import { ProblemBoardView } from '../components/ProblemBoardView.tsx';
import { RulesDialog } from '../components/RulesDialog.tsx';
import { TeamDialog } from '../components/TeamDialog.tsx';
import { TotalBoardTable } from '../components/TotalBoardTable.tsx';
import { EmptyState } from '../components/ui.tsx';
import { toggleWatchAlerts, unreadAlertStore } from '../lib/alerts.ts';
import { fetchPenalties, fetchRecentChanges, hit } from '../lib/api.ts';
import { useLive } from '../lib/live.tsx';
import {
  boardRoute,
  type ActivitySubParam,
  type ActivityWindowParam,
  type BoardSearch,
  type Tab,
  type TeamPanel,
  type TotalFilterParam,
} from '../router.tsx';

export function BoardPage() {
  const search = boardRoute.useSearch();
  const navigate = useNavigate({ from: '/' });
  const { data, error, refresh } = useLive();
  const unread = unreadAlertStore.use();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const lastTeamRef = useRef<{ teamKey: string; vsKey?: string; panel: TeamPanel } | null>(null);
  const snap = data?.snap;

  const changesSummaryQuery = useQuery({
    queryKey: ['ict-changes-summary'],
    queryFn: () => fetchRecentChanges({ limit: 40 }),
    staleTime: 30_000,
    enabled: Boolean(snap),
  });

  const penaltiesQuery = useQuery({
    queryKey: ['ict-penalties'],
    queryFn: () => fetchPenalties(),
    staleTime: 30_000,
    enabled: Boolean(snap),
  });

  const sandbagSuspects = useMemo(
    () => (snap ? detectSandbagSuspects(snap, changesSummaryQuery.data?.sandbagAlerts ?? []) : []),
    [snap, changesSummaryQuery.data?.sandbagAlerts],
  );

  const setSearch = useCallback(
    (patch: Partial<BoardSearch>, replace = true) => {
      void navigate({ search: (prev: BoardSearch) => ({ ...prev, ...patch }), replace });
    },
    [navigate],
  );

  const tab: Tab = search.tab ?? 'total';
  const activeProblemSlug = search.op || snap?.problems[0]?.meta.slug || '';
  const totalFilter: TotalFilterParam = search.filter ?? 'all';
  const totalMode = search.view === 'matrix' ? 'matrix' : 'spark';
  const teamPanel: TeamPanel = search.panel ?? 'diag';
  const activityWin: ActivityWindowParam = search.win ?? '24h';
  const activitySub: ActivitySubParam = search.asub === 'penalties' ? 'penalties' : 'feed';

  if (search.team) {
    lastTeamRef.current = { teamKey: search.team, vsKey: search.vs, panel: teamPanel };
  }
  const drawerTeamKey = search.team ?? lastTeamRef.current?.teamKey ?? '';
  const drawerVsKey = search.team ? search.vs : lastTeamRef.current?.vsKey;
  const drawerPanel = search.team ? teamPanel : (lastTeamRef.current?.panel ?? 'diag');

  useEffect(() => {
    hit({ k: 'pv', r: typeof document !== 'undefined' ? document.referrer : '' });
  }, []);

  useEffect(() => {
    hit({ k: 'board', t: tab === 'problem' ? activeProblemSlug || 'problem' : tab });
  }, [tab, activeProblemSlug]);

  // 全局快捷键：⌘K / Ctrl+K 打开命令面板；`/` 聚焦当前列表搜索框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
      if (isCmdK) {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }

      const isSlash = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!isSlash) return;

      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (cmdOpen || document.querySelector('[role="dialog"]')) return;

      const input = document.querySelector<HTMLInputElement>('input[data-board-search="true"]');
      if (input) {
        e.preventDefault();
        input.focus();
        input.select();
      } else {
        e.preventDefault();
        setCmdOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [cmdOpen]);

  const selectTab = useCallback(
    (next: Tab) => {
      setSearch({ tab: next === 'total' ? undefined : next, q: undefined }, false);
    },
    [setSearch],
  );

  const openTeam = useCallback(
    (key: string) => {
      hit({ k: 'team', t: key.slice(0, 24) });
      setSearch({ team: key, panel: undefined }, false);
    },
    [setSearch],
  );

  const openTeamHistory = useCallback(
    (key: string) => {
      hit({ k: 'team', t: key.slice(0, 24) });
      setSearch({ team: key, panel: 'hist' }, false);
    },
    [setSearch],
  );

  const openCompare = useCallback(
    (keyA: string, keyB: string) => {
      hit({ k: 'team', t: keyA.slice(0, 24) });
      setSearch({ team: keyA, vs: keyB, panel: 'pk' }, false);
    },
    [setSearch],
  );

  const pickProblem = useCallback(
    (slug: string) => {
      setSearch({ tab: 'problem', op: slug, q: undefined }, false);
    },
    [setSearch],
  );

  const openCadence = useCallback(() => {
    setSearch({ tab: 'dist' }, false);
    setTimeout(() => {
      document.getElementById('cadence')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }, [setSearch]);

  const baseTitle = snap
    ? tab === 'problem'
      ? `${snap.problems.find((p) => p.meta.slug === activeProblemSlug)?.meta.title || '单题榜'} - ICT 算子赛实时看板`
      : `${snap.contest.title} - ICT 算子赛实时看板`
    : 'ICT 算子赛实时看板';
  const pageTitle = unread > 0 ? `(${unread}) ${baseTitle}` : baseTitle;
  const penaltiesCount = penaltiesQuery.data?.totalTeams ?? 0;

  return (
    <div className="flex min-h-dvh flex-col">
      <title>{pageTitle}</title>
      <FloatingNavIsland
        activeTab={tab}
        onSelectTab={selectTab}
        onOpenCommand={() => setCmdOpen(true)}
        onOpenRules={() => setRulesOpen(true)}
        problemCount={snap?.problems.length ?? 10}
        alertCount={sandbagSuspects.length}
      />

      {!snap ? (
        <main className="mx-auto w-full max-w-[1560px] flex-1 px-3 py-6 sm:px-5">
          <div className="sb-surface p-6">
            {error ? (
              <EmptyState>
                <div className="font-semibold text-[var(--signal)]">数据加载失败：{error.message}</div>
                <div className="mt-1.5 text-[12.5px] text-[var(--ink-3)]">
                  稍后会自动重试，也可以点击右上角手动刷新
                </div>
              </EmptyState>
            ) : (
              <LoadingSkeleton />
            )}
          </div>
        </main>
      ) : (
        <>
          <main className="mx-auto w-full max-w-[1560px] flex-1 space-y-3.5 px-3 pt-2.5 pb-8 sm:space-y-4 sm:px-5 sm:pt-3">
            {snap.total.error &&
              (!snap.total.stale || snap.total.rows.length === 0 || Date.now() - snap.total.fetchedAt >= 180_000) && (
                <div
                  className="rounded-[12px] border border-[var(--gold-border)] bg-[var(--gold-soft)] px-4 py-2 text-[12px] text-[var(--gold)]"
                  title={snap.total.error}
                >
                  {snap.total.stale && snap.total.rows.length > 0
                    ? `上游接口暂时限流波动，当前展示 ${Math.max(1, Math.round((Date.now() - snap.total.fetchedAt) / 60_000))} 分钟前完整缓存，稍后自动恢复同步`
                    : `总榜抓取失败：${snap.total.error}`}
                </div>
              )}

            <motion.div
              key={tab}
              initial={{ opacity: 0, y: 7 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-3.5 sm:space-y-4"
            >
                {tab === 'total' && (
                  <>
                    <BentoTelemetryDeck
                      snap={snap}
                      sandbagSuspects={sandbagSuspects}
                      penaltiesCount={penaltiesCount}
                      onOpenTeam={openTeam}
                      onOpenTeamHistory={openTeamHistory}
                      onCompareTeams={openCompare}
                      onOpenCadence={openCadence}
                      onOpenActivity={() => selectTab('activity')}
                      onOpenPenalties={() => setSearch({ tab: 'activity', asub: 'penalties' }, false)}
                      onOpenRules={() => setRulesOpen(true)}
                    />

                    <TotalBoardTable
                      snap={snap}
                      query={search.q || ''}
                      filter={totalFilter}
                      mode={totalMode}
                      sandbagSuspects={sandbagSuspects}
                      penaltiesCount={penaltiesCount}
                      onQuery={(q) => setSearch({ q: q || undefined })}
                      onFilter={(f) => setSearch({ filter: f === 'all' ? undefined : f })}
                      onMode={(m) => setSearch({ view: m === 'matrix' ? 'matrix' : undefined })}
                      onOpenTeam={openTeam}
                      onOpenTeamHistory={openTeamHistory}
                      onCompareTeams={openCompare}
                      onOpenPenalties={() => setSearch({ tab: 'activity', asub: 'penalties' }, false)}
                      onPickProblem={pickProblem}
                    />
                  </>
                )}

                {tab === 'problem' && (
                  <ProblemBoardView
                    snap={snap}
                    slug={activeProblemSlug}
                    query={search.q || ''}
                    sandbagSuspects={sandbagSuspects}
                    onPickProblem={(slug) => setSearch({ op: slug, q: undefined }, false)}
                    onQuery={(q) => setSearch({ q: q || undefined })}
                    onOpenTeam={openTeam}
                    onOpenTeamHistory={openTeamHistory}
                    onCompareTeams={openCompare}
                  />
                )}

                {tab === 'analysis' && (
                  <AnalysisPanel snap={snap} onOpenTeam={openTeam} onPickProblem={pickProblem} />
                )}

                {tab === 'dist' && <DistributionPanel snap={snap} onOpenTeam={openTeam} />}

                {tab === 'activity' && (
                  <ActivityPanel
                    snap={snap}
                    sub={activitySub}
                    win={activityWin}
                    slug={search.aop || ''}
                    onlyStarred={search.starred === '1'}
                    sandbagSuspects={sandbagSuspects}
                    penalties={penaltiesQuery.data}
                    penaltiesLoading={penaltiesQuery.isLoading}
                    onSub={(s) => setSearch({ asub: s === 'penalties' ? 'penalties' : undefined })}
                    onWin={(w) => setSearch({ win: w === '24h' ? undefined : w })}
                    onSlug={(s) => setSearch({ aop: s || undefined })}
                    onOnlyStarred={(v) => setSearch({ starred: v ? '1' : undefined })}
                    onOpenTeam={openTeam}
                    onOpenTeamHistory={openTeamHistory}
                    onPickProblem={pickProblem}
                  />
                )}
            </motion.div>
          </main>

          <TeamDialog
            open={Boolean(search.team)}
            snap={snap}
            teamKey={drawerTeamKey}
            vsKey={drawerVsKey}
            panel={drawerPanel}
            onPanelChange={(p) => setSearch({ panel: p === 'diag' ? undefined : p })}
            onVsChange={(vs) => setSearch({ vs })}
            onOpenTeam={(k) => setSearch({ team: k })}
            onClose={() => setSearch({ team: undefined, vs: undefined, panel: undefined })}
            onPickProblem={pickProblem}
          />

          <RulesDialog open={rulesOpen} onClose={() => setRulesOpen(false)} />
        </>
      )}

      <CommandPalette
        open={cmdOpen}
        onOpenChange={setCmdOpen}
        snap={snap}
        onOpenTeam={openTeam}
        onPickProblem={pickProblem}
        onSelectTab={selectTab}
        onOpenMatrix={() => setSearch({ tab: undefined, view: 'matrix' }, false)}
        onOpenRules={() => setRulesOpen(true)}
        onOpenMcp={() => void navigate({ to: '/mcp' })}
        onToggleAlerts={() => void toggleWatchAlerts()}
        onRefresh={refresh}
      />

      <Footer onOpenRules={() => setRulesOpen(true)} />
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="animate-pulse space-y-4 py-4" aria-busy="true" aria-label="正在加载">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-24 rounded-[14px] bg-[var(--surface-muted)]" />
        ))}
      </div>
      {[0, 1, 2, 3, 4, 5, 6].map((i) => (
        <div key={i} className="h-11 rounded-[10px] bg-[var(--surface-muted)]" />
      ))}
      <p className="pt-2 text-center text-[12.5px] text-[var(--ink-3)]">
        正在同步实时榜单与全部算子成绩…
      </p>
    </div>
  );
}
