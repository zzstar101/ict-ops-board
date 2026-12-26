import { Download, GitCompare, Star, X } from 'kubai-icons-react/line';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect } from 'react';
import { Button } from '../primitives/button.tsx';
import { NumberTicker } from '../primitives/number-ticker.tsx';

/**
 * tablecn 风格底部悬浮批量操作条（Sunbeam raised 材质 + Kubai 悬停微动效图标 + Motion spring 入场）
 */
export function DataTableFloatingBar({
  selectedCount,
  allStarred,
  canCompare,
  onCompare,
  onToggleStar,
  onExportCsv,
  onClear,
}: {
  selectedCount: number;
  allStarred: boolean;
  canCompare: boolean;
  onCompare?: () => void;
  onToggleStar: () => void;
  onExportCsv: () => void;
  onClear: () => void;
}) {
  useEffect(() => {
    if (selectedCount <= 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        onClear();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedCount, onClear]);

  return (
    <AnimatePresence>
      {selectedCount > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 20, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 16, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 460, damping: 34, mass: 0.8 }}
          className="pointer-events-none fixed inset-x-0 bottom-5 z-40 flex justify-center px-3 sm:bottom-6"
        >
          <div
            data-material="raised"
            role="region"
            aria-label="已选队伍批量操作"
            className="material-panel pointer-events-auto flex max-w-full flex-wrap items-center gap-1.5 rounded-[16px] p-1.5 pl-3"
          >
            <div className="flex items-center gap-1.5 pr-1 text-[12.5px] font-medium text-[var(--ink)]">
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-[6px] bg-[var(--ink)] px-1.5 text-[11px] font-semibold text-[var(--paper)]">
                <NumberTicker value={selectedCount} />
              </span>
              <span className="whitespace-nowrap">队已选</span>
            </div>

            <span className="mx-0.5 h-4 w-px bg-[var(--border)]" aria-hidden />

            {canCompare && onCompare && (
              <Button variant="primary" size="xs" onClick={onCompare} className="rounded-[10px]">
                <GitCompare size={14} strokeWidth={2} trigger="auto" />
                <span>双队 PK 对比</span>
              </Button>
            )}

            <Button variant="default" size="xs" onClick={onToggleStar} className="rounded-[10px]">
              <Star
                size={14}
                strokeWidth={1.85}
                variant={allStarred ? 'fill' : 'line-duo'}
                trigger="auto"
                className={allStarred ? 'text-[var(--gold)]' : undefined}
              />
              <span>{allStarred ? '取消关注' : '批量关注'}</span>
            </Button>

            <Button variant="default" size="xs" onClick={onExportCsv} className="rounded-[10px]">
              <Download size={14} strokeWidth={1.85} variant="line-duo" trigger="auto" />
              <span>导出所选</span>
            </Button>

            <Button
              variant="ghost"
              size="icon"
              onClick={onClear}
              aria-label="清空选择"
              title="清空选择 (Esc)"
              className="size-7 rounded-[9px]"
            >
              <X size={14} strokeWidth={2} trigger="auto" />
            </Button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
