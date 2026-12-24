import { createRootRoute, createRoute, createRouter, Outlet, useRouterState } from '@tanstack/react-router';
import { searchQueryParam } from '../shared/search-query.ts';
import { BASEPATH } from './lib/config.ts';
import { LiveProvider } from './lib/live.tsx';
import { BoardPage } from './pages/BoardPage.tsx';
import { McpPage } from './pages/McpPage.tsx';
import { StatsPage } from './pages/StatsPage.tsx';

export const TABS = ['total', 'problem', 'analysis', 'dist', 'activity'] as const;
export type Tab = (typeof TABS)[number];

export const TOTAL_FILTERS = ['all', 'full', 'leaders', 'sandbag', 'starred'] as const;
export type TotalFilterParam = (typeof TOTAL_FILTERS)[number];

export const TEAM_PANELS = ['diag', 'sim', 'pk', 'hist'] as const;
export type TeamPanel = (typeof TEAM_PANELS)[number];

export const ACTIVITY_WINDOWS = ['1h', '6h', '24h', '7d'] as const;
export type ActivityWindowParam = (typeof ACTIVITY_WINDOWS)[number];

export const ACTIVITY_SUBS = ['feed', 'penalties'] as const;
export type ActivitySubParam = (typeof ACTIVITY_SUBS)[number];

export interface BoardSearch {
  tab?: Tab;
  /** 单题算子 slug，例如 concatd */
  op?: string;
  /** 搜索关键词 */
  q?: string;
  /** 打开诊断弹窗的队伍 teamKey */
  team?: string;
  /** PK 对比对手 teamKey */
  vs?: string;
  /** 队伍抽屉子视图：diag（默认省略）/ sim（提分沙盘）/ pk（队伍对比） */
  panel?: TeamPanel;
  /** 总榜视图模式：默认 spark 省略，matrix 时写入 */
  view?: 'matrix';
  /** 总榜筛选：默认 all 省略 */
  filter?: Exclude<TotalFilterParam, 'all'>;
  /** 近期动态时间窗：默认 24h 省略 */
  win?: ActivityWindowParam;
  /** 近期动态子视图：默认 feed 省略，penalties 时展示撤分/离榜榜 */
  asub?: 'penalties';
  /** 近期动态算子筛选 */
  aop?: string;
  /** 近期动态仅看关注 */
  starred?: '1';
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : undefined);

function AppLayout() {
  const standalone = useRouterState({
    select: (s) => s.matches.some((m) => m.routeId === '/mcp' || m.routeId === '/stats'),
  });
  return standalone ? (
    <Outlet />
  ) : (
    <LiveProvider>
      <Outlet />
    </LiveProvider>
  );
}

const rootRoute = createRootRoute({ component: AppLayout });

export const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: (s: Record<string, unknown>): BoardSearch => {
    const tab = TABS.includes(s.tab as Tab) ? (s.tab as Tab) : undefined;
    const panel = TEAM_PANELS.includes(s.panel as TeamPanel) && s.panel !== 'diag' ? (s.panel as TeamPanel) : undefined;
    const filter =
      s.filter === 'full' || s.filter === 'leaders' || s.filter === 'sandbag' || s.filter === 'starred'
        ? s.filter
        : undefined;
    const win =
      ACTIVITY_WINDOWS.includes(s.win as ActivityWindowParam) && s.win !== '24h'
        ? (s.win as ActivityWindowParam)
        : undefined;
    return {
      tab: tab && tab !== 'total' ? tab : undefined,
      op: str(s.op),
      q: searchQueryParam(s.q),
      team: str(s.team),
      vs: str(s.vs),
      panel,
      view: s.view === 'matrix' ? 'matrix' : undefined,
      filter,
      win,
      asub: s.asub === 'penalties' ? 'penalties' : undefined,
      aop: str(s.aop),
      starred: s.starred === '1' ? '1' : undefined,
    };
  },
  component: BoardPage,
});

export const mcpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/mcp',
  component: McpPage,
});

export const statsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/stats',
  component: StatsPage,
});

export const router = createRouter({
  routeTree: rootRoute.addChildren([boardRoute, mcpRoute, statsRoute]),
  basepath: BASEPATH,
  defaultPreload: false,
  scrollRestoration: true,
  defaultNotFoundComponent: () => (
    <div className="mx-auto max-w-md p-10 text-center text-sm text-[var(--ink-2)]">
      页面不存在，
      <a className="text-[var(--signal)] underline" href={BASEPATH}>
        回到榜单
      </a>
    </div>
  ),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
