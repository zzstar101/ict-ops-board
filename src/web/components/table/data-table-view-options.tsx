import { RotateCcw, Sliders } from 'kubai-icons-react/line';
import { cn } from '../../lib/cn.ts';
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from '../primitives/menu.tsx';

export interface ColumnToggleItem {
  id: string;
  label: string;
  visible: boolean;
  onToggle: (next: boolean) => void;
}

/**
 * tablecn 风格列显示开关（Kubai Line-Duo 动态图标 + Base UI Menu）
 */
export function DataTableViewOptions({
  columns,
  onReset,
  className,
}: {
  columns: ColumnToggleItem[];
  onReset?: () => void;
  className?: string;
}) {
  if (!columns.length) return null;
  const hiddenCount = columns.filter((c) => !c.visible).length;

  return (
    <Menu>
      <MenuTrigger
        className={cn(
          'material-face inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] px-2.5 text-[12px] font-medium text-[var(--ink-2)] outline-none select-none',
          'transition-[background-color,color,transform] duration-[120ms] hover:text-[var(--ink)] active:scale-[0.98]',
          hiddenCount > 0 && 'text-[var(--ink)]',
          className,
        )}
      >
        <Sliders size={14} strokeWidth={1.85} variant="line-duo" trigger="auto" />
        <span className="hidden sm:inline">列显示</span>
        {hiddenCount > 0 && (
          <span className="num rounded-full bg-[var(--ink)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--paper)]">
            -{hiddenCount}
          </span>
        )}
      </MenuTrigger>
      <MenuPopup align="end" className="min-w-[176px]">
        <MenuGroup>
          <MenuGroupLabel>切换表格列</MenuGroupLabel>
          {columns.map((col) => (
            <MenuCheckboxItem
              key={col.id}
              checked={col.visible}
              onCheckedChange={(checked) => col.onToggle(Boolean(checked))}
            >
              {col.label}
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
        {hiddenCount > 0 && onReset && (
          <>
            <MenuSeparator />
            <MenuItem onClick={onReset}>
              <RotateCcw size={14} strokeWidth={1.85} trigger="auto" />
              <span>显示全部列</span>
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}
