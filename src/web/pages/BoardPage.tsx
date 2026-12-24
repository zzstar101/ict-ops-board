import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { detectSandbagSuspects } from '../../shared/insights.ts';
import { ActivityPanel } from '../components/ActivityPanel.tsx';
import { AnalysisPanel } from '../components/AnalysisPanel.tsx';
import { DistributionPanel } from '../components/DistributionPanel.tsx';
import { Footer } from '../components/Footer.tsx';
import { Header } from '../components/Header.tsx';
import { HeroStrip } from '../components/HeroStrip.tsx';
import { ProblemBoardView } from '../components/ProblemBoardView.tsx';
import { RulesDialog } from '../components/RulesDialog.tsx';
import { SandbagWarningBanner } from '../components/SandbagWarningBanner.tsx';
import { StarBar } from '../components/StarBar.tsx';
import { TeamDialog } from '../components/TeamDialog.tsx';
import { TotalBoardTable } from '../components/TotalBoardTable.tsx';
import { EmptyState } from '../components/ui.tsx';
import { unreadAlertStore } from '../lib/alerts.ts';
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
  const { data, error } = useLive();
  const unread = unreadAlertStore.use();
  const [rulesOpen, setRulesOpen] = useState(false);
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

  useEffect(() => {
    hit({ k: 'pv', r: typeof document !== 'undefined' ? document.referrer : '' });
  }, []);

  useEffect(() => {
    hit({ k: 'board', t: tab === 'problem' ? activeProblemSlug || 'problem' : tab });
  }, [tab, activeProblemSlug]);

  // 全局快捷键：按 `/` 或 `⌘K` / `Ctrl+K` 聚焦当前搜索框
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
      const isSlash = e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!isCmdK && !isSlash) return;

      const active = document.activeElement;
      if (
        isSlash &&
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          (active as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('dialog[open]')) return;

      const input = document.querySelector<HTMLInputElement>('input[data-board-search="true"]');
      if (input) {
        e.preventDefault();
        input.focus();
        input.select();
      } else if (tab !== 'total' && tab !== 'problem') {
        e.preventDefault();
        setSearch({ tab: undefined }, false);
        setTimeout(() => {
          document.querySelector<HTMLInputElement>('input[data-board-search="true"]')?.focus();
        }, 50);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tab, setSearch]);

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

  const navTabs: { id: Tab; label: string; shortLabel: string }[] = [
    { id: 'total', label: '总榜总览', shortLabel: '总榜' },
    { id: 'problem', label: `单题算子榜 (${snap?.problems.length ?? 10})`, shortLabel: `单题(${snap?.problems.length ?? 10})` },
    { id: 'analysis', label: '榜首与提分分析', shortLabel: '榜首分析' },
    { id: 'dist', label: '分布与频率走势', shortLabel: '频率走势' },
    { id: 'activity', label: '近期动态', shortLabel: '动态' },
  ];

  return (
    <div className="flex min-h-dvh flex-col">
      <title>{pageTitle}</title>
      <Header
        onOpenActivity={() => setSearch({ tab: 'activity' }, false)}
        onOpenRules={() => setRulesOpen(true)}
      />

      {!snap ? (
        <main className="mx-auto w-full max-w-[1360px] flex-1 px-4 py-8 sm:px-6">
          <div className="editorial-panel p-6">
            {error ? (
              <EmptyState>
                <div className="font-medium text-[var(--signal)]">数据加载失败：{error.message}</div>
                <div className="mt-1 text-xs text-[var(--ink-3)]">稍后会自动重试，也可以点击右上角手动刷新</div>
              </EmptyState>
            ) : (
              <LoadingSkeleton />
            )}
          </div>
        </main>
      ) : (
        <>
          <HeroStrip
            snap={snap}
            onOpenTeam={openTeam}
            onOpenCadence={openCadence}
            onOpenRules={() => setRulesOpen(true)}
          />

          {/* Swiss Underline Navigation Bar (sticky below header on mobile/desktop) */}
          <div className="sticky top-13 z-20 border-b border-[var(--rule)] bg-[var(--surface)]/95 backdrop-blur-md">
            <nav
              className="no-scrollbar mx-auto flex max-w-[1360px] justify-between gap-2 overflow-x-auto px-3 sm:justify-start sm:gap-6 sm:px-6"
              role="tablist"
              aria-label="看板视图"
            >
              {navTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  className="editorial-tab"
                  onClick={() => setSearch({ tab: t.id === 'total' ? undefined : t.id, q: undefined }, false)}
                >
                  <span className="sm:hidden">{t.shortLabel}</span>
                  <span className="hidden sm:inline">{t.label}</span>
                </button>
              ))}
            </nav>
          </div>

          <main className="mx-auto w-full max-w-[1360px] flex-1 space-y-4 px-3 py-3.5 sm:space-y-5 sm:px-6 sm:py-5">
            {snap.total.error &&
              (!snap.total.stale || snap.total.rows.length === 0 || Date.now() - snap.total.fetchedAt >= 180_000) && (
                <div
                  className="rounded-lg border border-[var(--gold-border)] bg-[var(--gold-soft)] px-4 py-2.5 text-xs text-[var(--gold)]"
                  title={snap.total.error}
                >
                  {snap.total.stale && snap.total.rows.length > 0
                    ? `上游接口暂时限流波动，当前展示 ${Math.max(1, Math.round((Date.now() - snap.total.fetchedAt) / 60_000))} 分钟前完整缓存，稍后自动恢复同步`
                    : `总榜抓取失败：${snap.total.error}`}
                </div>
              )}

            <StarBar snap={snap} onOpenTeam={openTeam} onCompareTeams={openCompare} />

            {tab === 'total' && (
              <>
                <SandbagWarningBanner
                  suspects={sandbagSuspects}
                  onOpenTeamHistory={openTeamHistory}
                  onOpenActivity={() => setSearch({ tab: 'activity' }, false)}
                />
                <TotalBoardTable
                  snap={snap}
                  query={search.q || ''}
                  filter={totalFilter}
                  mode={totalMode}
                  sandbagSuspects={sandbagSuspects}
                  penaltiesCount={penaltiesQuery.data?.totalTeams ?? 0}
                  onQuery={(q) => setSearch({ q: q || undefined })}
                  onFilter={(f) => setSearch({ filter: f === 'all' ? undefined : f })}
                  onMode={(m) => setSearch({ view: m === 'matrix' ? 'matrix' : undefined })}
                  onOpenTeam={openTeam}
                  onOpenTeamHistory={openTeamHistory}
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
          </main>

          {search.team && (
            <TeamDialog
              snap={snap}
              teamKey={search.team}
              vsKey={search.vs}
              panel={teamPanel}
              onPanelChange={(p) => setSearch({ panel: p === 'diag' ? undefined : p })}
              onVsChange={(vs) => setSearch({ vs })}
              onOpenTeam={(k) => setSearch({ team: k })}
              onClose={() => setSearch({ team: undefined, vs: undefined, panel: undefined })}
              onPickProblem={pickProblem}
            />
          )}
          {rulesOpen && <RulesDialog onClose={() => setRulesOpen(false)} />}
        </>
      )}

      <Footer onOpenRules={() => setRulesOpen(true)} />
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="animate-pulse space-y-4 py-4" aria-busy="true" aria-label="正在加载">
      <div className="h-5 w-1/3 rounded bg-[var(--surface-muted)]" />
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-16 rounded bg-[var(--surface-muted)]" />
        ))}
      </div>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <div key={i} className="h-10 rounded bg-[var(--surface-muted)]" />
      ))}
      <p className="pt-2 text-center text-xs text-[var(--ink-3)]">
        正在从 CANNJudge 拉取总榜与全部算子单题榜（首次约需数秒）…
      </p>
    </div>
  );
}
