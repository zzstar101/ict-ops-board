import { Link } from '@tanstack/react-router';
import { fmtTime, timeAgo } from '../../shared/format.ts';
import { alertConfigStore, clearUnreadAlerts, toggleWatchAlerts, unreadAlertStore } from '../lib/alerts.ts';
import { useNow } from '../lib/hooks.ts';
import { useLive } from '../lib/live.tsx';
import { cycleThemeMode, useThemeMode } from '../lib/theme.ts';
import { cx } from './ui.tsx';

export function Header({
  onOpenActivity,
  onOpenRules,
}: {
  onOpenActivity?: () => void;
  onOpenRules?: () => void;
}) {
  const { data, error, isFetching, stream, lastCheckedAt, refresh } = useLive();
  const theme = useThemeMode();
  const alertCfg = alertConfigStore.use();
  const unread = unreadAlertStore.use();
  const now = useNow(1000);
  const gen = data ? Date.parse(data.snap.generatedAt) : null;
  const freshAt = lastCheckedAt ?? gen;

  let tone: 'live' | 'poll' | 'warn' | 'err' = 'poll';
  let label = '连接中';
  let shortLabel = '连接';
  let hint = '正在拉取 CANNJudge 公开榜单…';

  if (data) {
    if (data.source === 'static') {
      tone = 'warn';
      label = '静态快照';
      shortLabel = '静态';
      hint = '实时服务不可达，当前展示 GitHub Actions 定时抓取的静态快照';
    } else if (stream === 'open') {
      tone = 'live';
      label = '实时推送';
      shortLabel = '实时';
      hint = `WebSocket 已连接，服务端每 ${(data.snap.push?.intervalMs ?? 30_000) / 1000} 秒检查推送`;
    } else {
      tone = 'poll';
      label = '自动刷新';
      shortLabel = '轮询';
      hint = '每 30 秒自动轮询更新';
    }
    if (error) {
      tone = 'warn';
      label = '刷新受阻';
      shortLabel = '受阻';
      hint = `最近一次刷新失败（${error.message}），暂保留上一份快照`;
    }
  } else if (error) {
    tone = 'err';
    label = '连接失败';
    shortLabel = '离线';
    hint = error.message;
  }

  const dotClass = {
    live: 'bg-[var(--pass)] pulse-live',
    poll: 'bg-[var(--ink-2)]',
    warn: 'bg-[var(--gold)]',
    err: 'bg-[var(--signal)]',
  }[tone];

  const themeLabel = theme === 'system' ? '自动' : theme === 'light' ? '浅色' : '暗色';

  const onAlertClick = () => {
    if (unread > 0 && onOpenActivity) {
      clearUnreadAlerts();
      onOpenActivity();
      return;
    }
    void toggleWatchAlerts();
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--rule)] bg-[var(--surface)]/92 backdrop-blur-md">
      <div className="mx-auto flex h-13 max-w-[1360px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
        <Link to="/" search={{}} className="flex min-w-0 items-center gap-2 sm:gap-2.5">
          <svg viewBox="0 0 28 28" className="size-6.5 shrink-0 sm:size-7" fill="none" aria-hidden>
            <rect width="28" height="28" rx="6" className="fill-[var(--ink)]" />
            <rect x="6" y="15" width="3" height="7" rx="0.6" className="fill-[var(--ink-3)]" />
            <rect x="11" y="10" width="3" height="12" rx="0.6" className="fill-[var(--paper)]" />
            <rect x="16" y="6" width="3" height="16" rx="0.6" className="fill-[var(--signal)]" />
            <rect x="21" y="12" width="3" height="10" rx="0.6" className="fill-[var(--paper)]" />
          </svg>
          <span className="min-w-0">
            <span className="block truncate text-[13.5px] font-semibold tracking-tight text-[var(--ink)] sm:text-[14.5px]">
              <span className="sm:hidden">ICT 算子看板</span>
              <span className="hidden sm:inline">ICT 算子赛实时看板</span>
            </span>
          </span>
        </Link>

        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <button
            type="button"
            className="editorial-btn relative px-2 py-1 text-xs sm:px-2.5"
            aria-pressed={alertCfg.enabled}
            onClick={onAlertClick}
            title={
              unread > 0
                ? `有 ${unread} 条关注/榜首/tbest 新动态，点击查看`
                : alertCfg.enabled
                  ? '盯盘提醒已开启（关注队伍变动 / 榜首易主 / tbest 破纪录时提示，点击关闭）'
                  : '开启盯盘提醒（副屏挂机时提示关注队伍异动、榜首易主与 tbest 刷新）'
            }
          >
            <svg viewBox="0 0 20 20" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M15 8a5 5 0 0 0-10 0c0 4.5-2 5.5-2 5.5h14s-2-1-2-5.5ZM8.5 16.5a1.7 1.7 0 0 0 3 0"
              />
            </svg>
            <span className="hidden lg:inline">{alertCfg.enabled ? '盯盘中' : '提醒'}</span>
            {unread > 0 && (
              <span className="num ml-0.5 rounded-full bg-[var(--signal)] px-1.5 text-[10px] font-bold text-white">
                {unread}
              </span>
            )}
          </button>

          {onOpenRules && (
            <button
              type="button"
              className="editorial-btn px-2 py-1 text-xs sm:px-2.5"
              onClick={onOpenRules}
              title="查看决赛两批赛程、第二批 5 次放点时间表与 13 条合规红线"
            >
              规则
            </button>
          )}

          <Link to="/mcp" className="editorial-btn px-2 py-1 text-xs sm:px-2.5" activeProps={{ 'aria-current': 'page' }}>
            <span className="num">MCP</span>
          </Link>

          <button
            type="button"
            className="editorial-btn px-2 py-1 text-xs sm:px-2.5"
            onClick={cycleThemeMode}
            title={`当前外观：${themeLabel}（点击切换 自动 / 浅色 / 暗色）`}
          >
            <span className="hidden sm:inline">{themeLabel}</span>
            <span className="sm:hidden">{theme === 'dark' ? '暗' : theme === 'light' ? '浅' : '自'}</span>
          </button>

          <div
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--rule)] bg-[var(--surface-muted)] px-2 py-1 text-xs text-[var(--ink-2)] sm:px-2.5"
            title={hint}
          >
            <span className={cx('size-1.5 rounded-full', dotClass)} />
            <span className="font-medium text-[var(--ink)] sm:hidden">{shortLabel}</span>
            <span className="hidden font-medium text-[var(--ink)] sm:inline">{label}</span>
            {freshAt != null && (
              <span
                className="num hidden text-[11px] text-[var(--ink-3)] md:inline"
                title={`最近检查 ${fmtTime(freshAt, true)}${gen ? ` · 快照变动于 ${fmtTime(gen, true)}` : ''}（北京时间）`}
              >
                · {timeAgo(freshAt, now)}
              </span>
            )}
          </div>

          <button
            type="button"
            className="editorial-btn px-2 py-1 text-xs sm:px-2.5"
            onClick={refresh}
            disabled={isFetching}
            title="立即刷新（跳过缓存）"
          >
            <svg viewBox="0 0 20 20" className={cx('size-3.5', isFetching && 'animate-spin')} fill="none" aria-hidden>
              <path
                d="M16.5 10a6.5 6.5 0 1 1-1.9-4.6M16.5 3.5v3.2h-3.2"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="hidden sm:inline">刷新</span>
          </button>
        </div>
      </div>
    </header>
  );
}
