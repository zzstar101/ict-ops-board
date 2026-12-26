import { Link } from '@tanstack/react-router';
import { Bell, BellRing, BookOpen, Cpu, Monitor, Moon, RotateCw, Search, Sun } from 'kubai-icons-react/line';
import { motion } from 'motion/react';
import { fmtTime, timeAgo } from '../../shared/format.ts';
import { alertConfigStore, clearUnreadAlerts, toggleWatchAlerts, unreadAlertStore } from '../lib/alerts.ts';
import { cn } from '../lib/cn.ts';
import { useNow } from '../lib/hooks.ts';
import { useLive } from '../lib/live.tsx';
import { setThemeMode, useThemeMode, type ThemeMode } from '../lib/theme.ts';
import { toast } from '../lib/toast.ts';
import type { Tab } from '../router.tsx';
import { Button } from './primitives/button.tsx';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from './primitives/menu.tsx';
import { Tooltip } from './primitives/tooltip.tsx';

export interface NavTabDef {
  id: Tab;
  label: string;
  shortLabel: string;
  count?: number;
  alertDot?: boolean;
}

export function FloatingNavIsland({
  activeTab,
  onSelectTab,
  onOpenCommand,
  onOpenRules,
  problemCount = 10,
  alertCount = 0,
  standalone = false,
  standaloneTitle,
}: {
  activeTab?: Tab;
  onSelectTab?: (tab: Tab) => void;
  onOpenCommand?: () => void;
  onOpenRules?: () => void;
  problemCount?: number;
  alertCount?: number;
  standalone?: boolean;
  standaloneTitle?: string;
}) {
  const theme = useThemeMode();
  const alertCfg = alertConfigStore.use();
  const unread = unreadAlertStore.use();
  const now = useNow(1000);

  // standalone pages (/mcp, /stats) run outside LiveProvider
  let live: ReturnType<typeof useLive> | null = null;
  if (!standalone) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    live = useLive();
  }

  const data = live?.data;
  const error = live?.error;
  const isFetching = live?.isFetching ?? false;
  const stream = live?.stream ?? 'off';
  const lastCheckedAt = live?.lastCheckedAt ?? null;
  const gen = data ? Date.parse(data.snap.generatedAt) : null;
  const freshAt = lastCheckedAt ?? gen;

  let tone: 'live' | 'poll' | 'warn' | 'err' = 'poll';
  let statusLabel = '同步中';
  let statusHint = '正在连接实时榜单…';

  if (data) {
    if (data.source === 'static') {
      tone = 'warn';
      statusLabel = '静态';
      statusHint = '当前展示定时构建的静态快照';
    } else if (stream === 'open') {
      tone = 'live';
      statusLabel = '实时';
      statusHint = `WebSocket 已连接，每 ${(data.snap.push?.intervalMs ?? 30_000) / 1000} 秒推送`;
    } else {
      tone = 'poll';
      statusLabel = '在线';
      statusHint = '每 30 秒自动轮询更新';
    }
    if (error) {
      tone = 'warn';
      statusLabel = '受阻';
      statusHint = `刷新受阻：${error.message}`;
    }
  } else if (error) {
    tone = 'err';
    statusLabel = '离线';
    statusHint = error.message;
  }

  const dotClass = {
    live: 'bg-[var(--pass)] pulse-live',
    poll: 'bg-[var(--pass)]/75',
    warn: 'bg-[var(--primary)]',
    err: 'bg-[var(--signal)]',
  }[tone];

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const themeOptions: { mode: ThemeMode; label: string; Icon: typeof Sun }[] = [
    { mode: 'dark', label: '深色终端', Icon: Moon },
    { mode: 'light', label: '暖纸浅色', Icon: Sun },
    { mode: 'system', label: '跟随系统', Icon: Monitor },
  ];

  const navTabs: NavTabDef[] = [
    { id: 'total', label: '总榜', shortLabel: '总榜' },
    { id: 'problem', label: '单题算子', shortLabel: '单题', count: problemCount },
    { id: 'analysis', label: '榜首分析', shortLabel: '榜首' },
    { id: 'dist', label: '走势频率', shortLabel: '走势' },
    { id: 'activity', label: '动态预警', shortLabel: '动态', count: alertCount > 0 ? alertCount : undefined, alertDot: unread > 0 },
  ];

  const onAlertClick = () => {
    if (unread > 0 && onSelectTab) {
      clearUnreadAlerts();
      onSelectTab('activity');
      return;
    }
    void toggleWatchAlerts();
  };

  const onRefreshClick = () => {
    if (!live) return;
    live.refresh();
    toast.info('正在同步最新榜单', '跳过本地缓存向实时数据源校验');
  };

  return (
    <div className="sticky top-0 z-30 w-full px-2.5 pt-2.5 pb-1 sm:px-5 sm:pt-3">
      <header className="floating-island mx-auto max-w-[1560px] rounded-[18px]">
        <div className="flex h-12 items-center justify-between gap-2 px-2.5 sm:h-[52px] sm:gap-3 sm:px-3.5">
          {/* Left: Brand + Live Heartbeat */}
          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            <Link to="/" search={{}} className="group flex min-w-0 items-center gap-2">
              <span className="relative flex size-7 shrink-0 items-center justify-center rounded-[9px] border border-[var(--raised-edge)] bg-[#141418] shadow-[inset_0_1px_0_rgb(255_255_255/0.14),var(--shadow-1)] transition-transform duration-[140ms] ease-[var(--ease-out-quart)] group-hover:scale-[1.04]">
                <svg viewBox="0 0 28 28" className="size-4.5" fill="none" aria-hidden>
                  <rect x="4" y="15" width="3.5" height="8" rx="1" fill="#686876" />
                  <rect x="9.5" y="10" width="3.5" height="13" rx="1" fill="#b4b4c0" />
                  <rect x="15" y="5" width="3.5" height="18" rx="1" fill="#f5b82e" />
                  <rect x="20.5" y="11.5" width="3.5" height="11.5" rx="1" fill="#d4d4de" />
                </svg>
              </span>
              <span className="truncate text-[14.5px] font-semibold tracking-tight text-[var(--ink)] sm:text-[15px]">
                ICT 算子看板
              </span>
            </Link>

            {!standalone && (
              <Tooltip
                content={
                  <div className="space-y-0.5">
                    <div className="font-medium">{statusHint}</div>
                    {freshAt != null && (
                      <div className="num opacity-75">
                        检查 {fmtTime(freshAt, true)}
                        {gen ? ` · 快照 ${fmtTime(gen, true)}` : ''}
                      </div>
                    )}
                  </div>
                }
              >
                <div className="hidden items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--background)]/60 px-2 py-0.5 text-[11px] text-[var(--ink-2)] sm:inline-flex">
                  <span className={cn('size-1.5 rounded-full', dotClass)} />
                  <span className="font-medium text-[var(--ink)]">{statusLabel}</span>
                  {freshAt != null && (
                    <span className="num hidden text-[10.5px] text-[var(--ink-3)] xl:inline">
                      {timeAgo(freshAt, now)}
                    </span>
                  )}
                </div>
              </Tooltip>
            )}

            {standalone && standaloneTitle && (
              <span className="hidden items-center gap-1.5 text-[12.5px] text-[var(--ink-3)] sm:inline-flex">
                <span>/</span>
                <span className="font-medium text-[var(--ink-2)]">{standaloneTitle}</span>
              </span>
            )}
          </div>

          {/* Center: Floating Pill Navigation Dock (Desktop lg+) */}
          {!standalone && onSelectTab && (
            <nav
              role="tablist"
              aria-label="看板主导航"
              className="material-well hidden items-center gap-0.5 rounded-[12px] p-[3px] lg:flex"
            >
              {navTabs.map((t) => {
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => onSelectTab(t.id)}
                    className={cn(
                      'relative inline-flex h-7.5 cursor-pointer items-center gap-1.5 rounded-[9px] px-3 text-[12.5px] font-medium whitespace-nowrap select-none',
                      'transition-colors duration-[140ms] ease-[var(--ease-out-quart)]',
                      active ? 'text-[var(--ink)]' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="island-nav-pill"
                        transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                        className="raised-pill absolute inset-0 rounded-[9px]"
                      />
                    )}
                    <span className="relative z-10 inline-flex items-center gap-1.5">
                      <span>{t.label}</span>
                      {t.count != null && (
                        <span
                          className={cn(
                            'num rounded-full px-1.5 py-[1px] text-[10px] font-semibold',
                            t.id === 'activity'
                              ? 'bg-[var(--signal-soft)] text-[var(--signal)]'
                              : active
                                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                                : 'bg-[var(--flat-face)] text-[var(--ink-3)]',
                          )}
                        >
                          {t.count}
                        </span>
                      )}
                      {t.alertDot && <span className="size-1.5 rounded-full bg-[var(--signal)]" />}
                    </span>
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: Command Palette + Utility Actions */}
          <div className="flex shrink-0 items-center gap-1">
            {!standalone && onOpenCommand && (
              <>
                <button
                  type="button"
                  onClick={onOpenCommand}
                  className="material-well inline-flex h-8 cursor-pointer items-center gap-2 rounded-[10px] border border-[var(--border)] px-2 text-[12px] text-[var(--ink-3)] transition-[border-color,color] duration-[120ms] hover:border-[var(--rule-strong)] hover:text-[var(--ink-2)] sm:px-2.5"
                  aria-label="打开命令面板"
                  title="快速跳转队伍、算子或执行指令 (⌘K)"
                >
                  <Search size={14} strokeWidth={1.9} trigger="none" />
                  <span className="hidden xl:inline">快速跳转 / 指令…</span>
                  <kbd className="num hidden rounded-[5px] border border-[var(--border)] bg-[var(--card)] px-1.5 py-[1px] text-[10px] text-[var(--ink-2)] shadow-[var(--shadow-1)] sm:inline-block">
                    ⌘K
                  </kbd>
                </button>
                <span className="mx-0.5 hidden h-4 w-px bg-[var(--border)] sm:inline-block" aria-hidden />
              </>
            )}

            {!standalone && (
              <Tooltip
                content={
                  unread > 0
                    ? `有 ${unread} 条关注/榜首/tbest 新动态，点击查看`
                    : alertCfg.enabled
                      ? '盯盘提醒已开启（点击关闭）'
                      : '开启盯盘提醒（关注队伍异动 / 榜首易主 / tbest 破纪录）'
                }
              >
                <Button
                  variant={alertCfg.enabled ? 'primary' : 'ghost'}
                  size="icon"
                  aria-pressed={alertCfg.enabled}
                  aria-label="盯盘提醒"
                  onClick={onAlertClick}
                  className="relative"
                >
                  {alertCfg.enabled ? (
                    <BellRing size={15} strokeWidth={1.95} variant="line-duo" trigger="auto" />
                  ) : (
                    <Bell size={15} strokeWidth={1.85} variant="line-duo" trigger="auto" />
                  )}
                  {unread > 0 && (
                    <span className="num absolute -top-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-[var(--signal)] text-[9.5px] font-bold text-white">
                      {unread > 9 ? '9+' : unread}
                    </span>
                  )}
                </Button>
              </Tooltip>
            )}

            {onOpenRules && (
              <Tooltip content="决赛赛程、放点时间表与 13 条合规红线">
                <Button variant="ghost" size="icon" onClick={onOpenRules} aria-label="规则与赛程">
                  <BookOpen size={15} strokeWidth={1.85} variant="line-duo" trigger="auto" />
                </Button>
              </Tooltip>
            )}

            <Tooltip content="公开 MCP 接口文档">
              <Link
                to="/mcp"
                aria-label="MCP 文档"
                className={cn(
                  'inline-flex h-8 items-center gap-1 rounded-[10px] px-2 text-[12px] font-medium text-[var(--ink-2)] transition-[background-color,color] duration-[120ms] hover:bg-[var(--flat-face)] hover:text-[var(--ink)]',
                )}
                activeProps={{
                  className: 'bg-[var(--primary)] text-[var(--primary-foreground)] font-semibold hover:bg-[var(--primary)] hover:text-[var(--primary-foreground)]',
                }}
              >
                <Cpu size={15} strokeWidth={1.85} variant="line-duo" trigger="auto" />
                <span className="num hidden sm:inline">MCP</span>
              </Link>
            </Tooltip>

            <span className="mx-0.5 hidden h-4 w-px bg-[var(--border)] sm:inline-block" aria-hidden />

            <Menu>
              <MenuTrigger
                aria-label="切换外观主题"
                title="切换外观主题"
                className="inline-flex size-8 cursor-pointer items-center justify-center rounded-[10px] text-[var(--ink-2)] outline-none transition-[background-color,color,transform] duration-[120ms] hover:bg-[var(--flat-face)] hover:text-[var(--ink)] active:scale-95"
              >
                <ThemeIcon size={15} strokeWidth={1.85} variant="line-duo" trigger="auto" />
              </MenuTrigger>
              <MenuPopup align="end" className="min-w-[144px]">
                {themeOptions.map(({ mode, label, Icon }) => (
                  <MenuItem
                    key={mode}
                    onClick={() => setThemeMode(mode)}
                    className={cn(theme === mode && 'bg-[var(--flat-face)] font-semibold text-[var(--ink)]')}
                  >
                    <Icon size={14} strokeWidth={1.85} variant="line-duo" trigger="auto" />
                    <span>{label}</span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>

            {!standalone && (
              <Tooltip content="立即刷新（跳过缓存）">
                <Button
                  variant="default"
                  size="icon"
                  onClick={onRefreshClick}
                  disabled={isFetching}
                  aria-label="立即刷新"
                >
                  <RotateCw
                    size={15}
                    strokeWidth={1.9}
                    trigger={isFetching ? 'none' : 'auto'}
                    className={cn(isFetching && 'animate-spin')}
                  />
                </Button>
              </Tooltip>
            )}
          </div>
        </div>

        {/* Mobile / Tablet compact navigation strip tucked cleanly inside the island */}
        {!standalone && onSelectTab && (
          <nav
            role="tablist"
            aria-label="看板视图切换"
            className="no-scrollbar flex items-center justify-between gap-1 overflow-x-auto border-t border-[var(--border)] px-2 py-1.5 lg:hidden"
          >
            {navTabs.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectTab(t.id)}
                  className={cn(
                    'relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors',
                    active
                      ? 'raised-pill font-semibold text-[var(--ink)]'
                      : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
                  )}
                >
                  <span>{t.shortLabel}</span>
                  {t.count != null && (
                    <span
                      className={cn(
                        'num rounded-full px-1 text-[10px]',
                        t.id === 'activity'
                          ? 'bg-[var(--signal-soft)] text-[var(--signal)]'
                          : active
                            ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                            : 'bg-[var(--flat-face)] text-[var(--ink-3)]',
                      )}
                    >
                      {t.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        )}
      </header>
    </div>
  );
}
