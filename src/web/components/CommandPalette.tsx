import { Dialog } from '@base-ui/react/dialog';
import {
  ArrowRight,
  Bell,
  BookOpen,
  Cpu,
  Moon,
  RotateCw,
  Search,
  Sun,
  X,
} from 'kubai-icons-react/line';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtScore } from '../../shared/format.ts';
import { searchTotalRows } from '../../shared/insights.ts';
import type { Snapshot } from '../../shared/types.ts';
import { cn } from '../lib/cn.ts';
import { cycleThemeMode, useThemeMode } from '../lib/theme.ts';
import type { Tab } from '../router.tsx';
import { DifficultyBadge, RankMark } from './ui.tsx';

type CommandEntry =
  | { kind: 'team'; id: string; teamKey: string; name: string; rank: number; score: number; passCount: number }
  | { kind: 'problem'; id: string; slug: string; title: string; difficulty: number; topScore: number | null }
  | { kind: 'action'; id: string; label: string; hint?: string; onRun: () => void };

export function CommandPalette({
  open,
  onOpenChange,
  snap,
  onOpenTeam,
  onPickProblem,
  onSelectTab,
  onOpenMatrix,
  onOpenRules,
  onOpenMcp,
  onToggleAlerts,
  onRefresh,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snap?: Snapshot;
  onOpenTeam: (teamKey: string) => void;
  onPickProblem: (slug: string) => void;
  onSelectTab: (tab: Tab) => void;
  onOpenMatrix: () => void;
  onOpenRules: () => void;
  onOpenMcp: () => void;
  onToggleAlerts: () => void;
  onRefresh: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const theme = useThemeMode();

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const entries = useMemo<CommandEntry[]>(() => {
    const q = query.trim().toLowerCase();
    const list: CommandEntry[] = [];

    if (snap) {
      const matchedTeams = q
        ? searchTotalRows(snap.total.rows, q).slice(0, 6)
        : snap.total.rows.slice(0, 4);
      for (const r of matchedTeams) {
        list.push({
          kind: 'team',
          id: `team:${r.teamKey}`,
          teamKey: r.teamKey,
          name: r.name,
          rank: r.rank,
          score: r.score,
          passCount: r.passCount,
        });
      }

      const matchedProbs = snap.problems
        .filter((p) => !q || p.meta.title.toLowerCase().includes(q) || p.meta.slug.toLowerCase().includes(q))
        .slice(0, q ? 5 : 4);
      for (const p of matchedProbs) {
        list.push({
          kind: 'problem',
          id: `prob:${p.meta.slug}`,
          slug: p.meta.slug,
          title: p.meta.title,
          difficulty: p.meta.difficulty,
          topScore: p.rows[0]?.score ?? null,
        });
      }
    }

    const actions: { id: string; label: string; keywords: string; hint?: string; onRun: () => void }[] = [
      { id: 'act:total', label: '切换到总榜总览', keywords: 'total 总榜 排名', onRun: () => onSelectTab('total') },
      { id: 'act:matrix', label: '打开全题矩阵视图', keywords: 'matrix 矩阵 10题', onRun: onOpenMatrix },
      { id: 'act:analysis', label: '查看榜首争夺与提分分析', keywords: 'analysis 榜首 区分度', onRun: () => onSelectTab('analysis') },
      { id: 'act:dist', label: '查看分数线走势与 24h 提交频率', keywords: 'dist cadence 走势 频率 图表 低谷', onRun: () => onSelectTab('dist') },
      { id: 'act:activity', label: '查看近期动态、藏分与撤分账本', keywords: 'activity sandbag penalty 动态 藏分 撤分', onRun: () => onSelectTab('activity') },
      { id: 'act:rules', label: '查看决赛规则与 5 波放点日程', keywords: 'rules schedule 规则 放点 红线', onRun: onOpenRules },
      { id: 'act:mcp', label: '打开公开 MCP 接入文档', keywords: 'mcp ai claude cursor', onRun: onOpenMcp },
      {
        id: 'act:theme',
        label: `切换主题外观（当前：${theme === 'dark' ? '深色终端' : theme === 'light' ? '暖纸浅色' : '跟随系统'}）`,
        keywords: 'theme dark light 暗色 浅色 主题',
        onRun: cycleThemeMode,
      },
      { id: 'act:alerts', label: '开启 / 关闭盯盘提醒', keywords: 'alert bell watch 提醒 盯盘', onRun: onToggleAlerts },
      { id: 'act:refresh', label: '强制刷新最新榜单快照', keywords: 'refresh sync 刷新 同步', onRun: onRefresh },
    ];

    for (const a of actions) {
      if (!q || a.label.toLowerCase().includes(q) || a.keywords.toLowerCase().includes(q)) {
        list.push({ kind: 'action', id: a.id, label: a.label, hint: a.hint, onRun: a.onRun });
      }
    }
    return list;
  }, [query, snap, theme, onSelectTab, onOpenMatrix, onOpenRules, onOpenMcp, onToggleAlerts, onRefresh]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const runEntry = (entry: CommandEntry | undefined) => {
    if (!entry) return;
    onOpenChange(false);
    if (entry.kind === 'team') onOpenTeam(entry.teamKey);
    else if (entry.kind === 'problem') onPickProblem(entry.slug);
    else entry.onRun();
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm transition-opacity duration-[150ms] data-[starting-style]:opacity-0 data-[ending-style]:opacity-0" />
        <Dialog.Popup
          data-material="raised"
          className={cn(
            'material-panel fixed top-[12vh] left-1/2 z-50 w-[min(600px,calc(100vw-1.5rem))] -translate-x-1/2 overflow-hidden rounded-[18px] outline-none',
            'transition-[transform,opacity] duration-[180ms] ease-[var(--ease-out-quart)]',
            'data-[starting-style]:scale-96 data-[starting-style]:opacity-0',
            'data-[ending-style]:scale-96 data-[ending-style]:opacity-0 data-[ending-style]:duration-[110ms]',
          )}
        >
          <Dialog.Title className="sr-only">全局命令与快捷搜索面板</Dialog.Title>
          <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-3.5 py-3">
            <Search size={16} strokeWidth={1.9} trigger="none" className="shrink-0 text-[var(--ink-3)]" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={(e) => {
                composing.current = false;
                setQuery(e.currentTarget.value);
              }}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (composing.current || e.nativeEvent.isComposing) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIndex((i) => (entries.length ? (i + 1) % entries.length : 0));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIndex((i) => (entries.length ? (i - 1 + entries.length) % entries.length : 0));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  runEntry(entries[activeIndex]);
                }
              }}
              placeholder="搜索任意队伍、算子名，或输入指令（如 矩阵 / 走势 / 规则 / 主题）…"
              className="w-full bg-transparent text-[14px] text-[var(--ink)] placeholder:text-[var(--ink-3)] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-[7px] text-[var(--ink-3)] hover:bg-[var(--flat-face)] hover:text-[var(--ink)]"
                aria-label="清除输入"
              >
                <X size={14} strokeWidth={2} trigger="none" />
              </button>
            )}
            <Dialog.Close className="num cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-3)] hover:text-[var(--ink)]">
              ESC
            </Dialog.Close>
          </div>

          <div className="max-h-[min(56vh,420px)] overflow-y-auto p-1.5">
            {entries.length === 0 ? (
              <div className="py-10 text-center text-[13px] text-[var(--ink-3)]">
                没有匹配「{query}」的队伍、算子或操作
              </div>
            ) : (
              entries.map((entry, idx) => {
                const active = idx === activeIndex;
                const prevKind = idx > 0 ? entries[idx - 1]!.kind : null;
                const showGroupHeader = entry.kind !== prevKind;
                const groupLabel =
                  entry.kind === 'team' ? '队伍诊断直达' : entry.kind === 'problem' ? '单题算子榜' : '工作台指令';

                return (
                  <div key={entry.id}>
                    {showGroupHeader && (
                      <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold text-[var(--ink-3)]">
                        {groupLabel}
                      </div>
                    )}
                    <button
                      type="button"
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => runEntry(entry)}
                      className={cn(
                        'flex w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] px-2.5 py-2 text-left text-[13px] transition-colors',
                        active
                          ? 'bg-[var(--flat-face-hover)] text-[var(--ink)] ring-1 ring-inset ring-[var(--border)]'
                          : 'text-[var(--ink-2)] hover:bg-[var(--flat-face)]',
                      )}
                    >
                      {entry.kind === 'team' ? (
                        <>
                          <div className="flex min-w-0 items-center gap-2">
                            <RankMark rank={entry.rank} />
                            <span className="truncate font-medium text-[var(--ink)]">{entry.name}</span>
                            <span className="num text-[11px] text-[var(--ink-3)]">
                              {entry.passCount}/{snap?.problems.length ?? 10}题
                            </span>
                          </div>
                          <span className="num shrink-0 font-semibold text-[var(--ink)]">
                            {fmtScore(entry.score)}
                          </span>
                        </>
                      ) : entry.kind === 'problem' ? (
                        <>
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-medium text-[var(--ink)]">{entry.title}</span>
                            <DifficultyBadge difficulty={entry.difficulty} compact />
                          </div>
                          <span className="num shrink-0 text-[11.5px] text-[var(--ink-3)]">
                            #1 {entry.topScore != null ? fmtScore(entry.topScore) : '—'}
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="flex items-center gap-2 font-medium">
                            {entry.id === 'act:rules' ? (
                              <BookOpen size={14} strokeWidth={1.85} trigger="none" />
                            ) : entry.id === 'act:mcp' ? (
                              <Cpu size={14} strokeWidth={1.85} trigger="none" />
                            ) : entry.id === 'act:theme' ? (
                              theme === 'dark' ? (
                                <Sun size={14} strokeWidth={1.85} trigger="none" />
                              ) : (
                                <Moon size={14} strokeWidth={1.85} trigger="none" />
                              )
                            ) : entry.id === 'act:alerts' ? (
                              <Bell size={14} strokeWidth={1.85} trigger="none" />
                            ) : entry.id === 'act:refresh' ? (
                              <RotateCw size={14} strokeWidth={1.85} trigger="none" />
                            ) : (
                              <ArrowRight size={14} strokeWidth={1.85} trigger="none" />
                            )}
                            <span>{entry.label}</span>
                          </span>
                          <span className="num text-[10.5px] text-[var(--ink-3)]">↵</span>
                        </>
                      )}
                    </button>
                  </div>
                );
              })
            )}
          </div>

          <div className="num flex items-center justify-between border-t border-[var(--border)] bg-[var(--background)]/45 px-3.5 py-2 text-[10.5px] text-[var(--ink-3)]">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-[4px] border border-[var(--border)] bg-[var(--card)] px-1 py-[1px] text-[9.5px] text-[var(--ink-2)]">↑↓</kbd>
                <span>选择</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-[4px] border border-[var(--border)] bg-[var(--card)] px-1 py-[1px] text-[9.5px] text-[var(--ink-2)]">↵</kbd>
                <span>打开</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <kbd className="rounded-[4px] border border-[var(--border)] bg-[var(--card)] px-1 py-[1px] text-[9.5px] text-[var(--ink-2)]">ESC</kbd>
                <span>关闭</span>
              </span>
            </div>
            <span>{snap ? `${snap.total.rows.length} 支队伍 · ${snap.problems.length} 道算子` : ''}</span>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
