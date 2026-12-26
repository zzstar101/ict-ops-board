import { ArrowDown, ArrowUp, ChevronsUpDown, EyeOff, RotateCcw } from 'kubai-icons-react/line';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../primitives/menu.tsx';

export type SortDir = false | 'asc' | 'desc';

/**
 * tablecn 风格可排序表头（Kubai Line 图标 + Base UI 下拉菜单）
 */
export function DataTableColumnHeader({
  title,
  subtitle,
  sorted,
  align = 'left',
  canHide = false,
  onSortAsc,
  onSortDesc,
  onClearSort,
  onToggleSort,
  onHide,
  className,
  tooltip,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  sorted: SortDir;
  align?: 'left' | 'right' | 'center';
  canHide?: boolean;
  onSortAsc?: () => void;
  onSortDesc?: () => void;
  onClearSort?: () => void;
  onToggleSort?: () => void;
  onHide?: () => void;
  className?: string;
  tooltip?: string;
}) {
  const alignClass =
    align === 'right' ? 'justify-end text-right' : align === 'center' ? 'justify-center text-center' : 'justify-start text-left';

  const Icon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ChevronsUpDown;
  const iconClass = cn(
    'shrink-0 transition-colors',
    sorted ? 'text-[var(--ink)]' : 'text-[var(--ink-3)] opacity-60 group-hover/col:opacity-100',
  );

  if (!canHide && onToggleSort && !onSortAsc) {
    return (
      <div className={cn('flex flex-col', align === 'right' ? 'items-end' : align === 'center' ? 'items-center' : 'items-start', className)}>
        <button
          type="button"
          title={tooltip}
          onClick={onToggleSort}
          className={cn(
            'group/col inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-1 -mx-1.5',
            'text-[11.5px] font-medium text-[var(--ink-2)] transition-[background-color,color] duration-[120ms]',
            'hover:bg-[var(--flat-face)] hover:text-[var(--ink)]',
            sorted && 'font-semibold text-[var(--ink)]',
            alignClass,
          )}
        >
          <span>{title}</span>
          <Icon size={12} strokeWidth={2} trigger="none" className={iconClass} />
        </button>
        {subtitle}
      </div>
    );
  }

  return (
    <div className={cn('flex flex-col', align === 'right' ? 'items-end' : align === 'center' ? 'items-center' : 'items-start', className)}>
      <Menu>
        <MenuTrigger
          title={tooltip}
          className={cn(
            'group/col inline-flex cursor-pointer items-center gap-1 rounded-[6px] px-1.5 py-1 -mx-1.5',
            'text-[11.5px] font-medium text-[var(--ink-2)] outline-none transition-[background-color,color] duration-[120ms]',
            'hover:bg-[var(--flat-face)] hover:text-[var(--ink)] data-[popup-open]:bg-[var(--flat-face-hover)] data-[popup-open]:text-[var(--ink)]',
            sorted && 'font-semibold text-[var(--ink)]',
            alignClass,
          )}
        >
          <span>{title}</span>
          <Icon size={12} strokeWidth={2} trigger="none" className={iconClass} />
        </MenuTrigger>
        <MenuPopup align={align === 'right' ? 'end' : 'start'} className="min-w-[144px]">
          {onSortDesc && (
            <MenuItem onClick={onSortDesc} className={cn(sorted === 'desc' && 'font-semibold text-[var(--ink)]')}>
              <ArrowDown size={14} strokeWidth={1.9} trigger="auto" />
              <span>从高到低</span>
            </MenuItem>
          )}
          {onSortAsc && (
            <MenuItem onClick={onSortAsc} className={cn(sorted === 'asc' && 'font-semibold text-[var(--ink)]')}>
              <ArrowUp size={14} strokeWidth={1.9} trigger="auto" />
              <span>从低到高</span>
            </MenuItem>
          )}
          {sorted && onClearSort && (
            <MenuItem onClick={onClearSort}>
              <RotateCcw size={14} strokeWidth={1.9} trigger="auto" />
              <span>恢复默认</span>
            </MenuItem>
          )}
          {canHide && onHide && (
            <>
              <MenuSeparator />
              <MenuItem onClick={onHide}>
                <EyeOff size={14} strokeWidth={1.9} trigger="auto" />
                <span>隐藏此列</span>
              </MenuItem>
            </>
          )}
        </MenuPopup>
      </Menu>
      {subtitle}
    </div>
  );
}
