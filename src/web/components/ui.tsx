import { Crown as KubaiCrown } from 'kubai-icons-react/duotone';
import type { ReactNode } from 'react';
import type { ChangeSignal, PenaltyTrigger, ProblemBatch } from '../../shared/types.ts';

export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

export function BatchBadge({ batch }: { batch: ProblemBatch }) {
  return (
    <span
      className={cx(
        'num inline-flex items-center rounded-[5px] border px-1.5 py-[2px] text-[10px] font-medium leading-none',
        batch === 'second'
          ? 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)]'
          : 'border-[var(--border)] bg-[var(--surface-muted)] text-[var(--ink-3)]',
      )}
    >
      {batch === 'second' ? '二批' : '一批'}
    </span>
  );
}

/** 紧凑逐用例热力条（适用于第二批 10..50 公开用例；每 10 个用例之间留小间距方便按批观察） */
export function CaseHeatmapStrip({
  heat,
  total,
}: {
  heat: string | undefined;
  total: number;
}) {
  if (!heat) return <span className="text-[11px] text-[var(--ink-3)]">—</span>;
  const len = Math.max(heat.length, total);
  const chars = heat.padEnd(len, '0').split('');
  const colorOf = (ch: string) => {
    if (ch === '1') return 'bg-[var(--pass)]';
    if (ch === '2') return 'bg-[var(--ink)]/55';
    if (ch === '3') return 'bg-[var(--primary)]';
    if (ch === '4') return 'bg-[var(--signal)]';
    return 'bg-[var(--rule)]';
  };
  return (
    <div
      className="inline-flex items-center gap-[1.5px]"
      title={`共 ${len} 个公开用例：绿 ≤1.05× · 灰 ≤1.3× · 黄 ≤2.0× · 红 >2.0× · 浅灰 未过`}
    >
      {chars.map((ch, i) => (
        <span
          key={i}
          className={cx(
            'inline-block h-3 rounded-[1.5px]',
            len > 30 ? 'w-[3px]' : len > 15 ? 'w-[4px]' : 'w-[6px]',
            i > 0 && i % 10 === 0 && 'ml-[3px]',
            colorOf(ch),
          )}
        />
      ))}
    </div>
  );
}

export function DifficultyBadge({ difficulty, compact = false }: { difficulty: number; compact?: boolean }) {
  const tone =
    difficulty >= 3
      ? 'bg-[var(--signal-soft)] text-[var(--signal)] border-[var(--signal-border)]'
      : difficulty === 2
        ? 'bg-[var(--gold-soft)] text-[var(--gold)] border-[var(--gold-border)]'
        : 'bg-[var(--pass-soft)] text-[var(--pass)] border-transparent';
  return (
    <span
      className={cx(
        'num inline-flex items-center rounded-[5px] border px-1.5 py-[2px] text-[10.5px] font-semibold leading-none',
        tone,
      )}
    >
      ×{difficulty}
      {!compact && <span className="ml-1 font-normal opacity-80">+{difficulty * 10}</span>}
    </span>
  );
}

export function RankMark({ rank }: { rank: number }) {
  if (rank === 1) {
    return (
      <span
        className="num inline-flex min-w-[28px] items-center justify-center rounded-[7px] px-1.5 py-0.5 text-[11.5px] font-bold text-[#141008]"
        style={{
          backgroundImage: 'linear-gradient(180deg, #fce07b 0%, #eab024 100%)',
          boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.55), 0 1px 3px rgb(245 184 46 / 0.28)',
        }}
      >
        01
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span
        className="num inline-flex min-w-[28px] items-center justify-center rounded-[7px] px-1.5 py-0.5 text-[11.5px] font-bold text-[#121317]"
        style={{
          backgroundImage: 'linear-gradient(180deg, #e4e6ec 0%, #b4b9c4 100%)',
          boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.65), 0 1px 2px rgb(0 0 0 / 0.25)',
        }}
      >
        02
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span
        className="num inline-flex min-w-[28px] items-center justify-center rounded-[7px] px-1.5 py-0.5 text-[11.5px] font-bold text-[#180f08]"
        style={{
          backgroundImage: 'linear-gradient(180deg, #e0a878 0%, #b57242 100%)',
          boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.4), 0 1px 2px rgb(0 0 0 / 0.25)',
        }}
      >
        03
      </span>
    );
  }
  if (rank <= 10) {
    return (
      <span className="num inline-flex min-w-[28px] items-center justify-center rounded-[6px] border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)]">
        {String(rank).padStart(2, '0')}
      </span>
    );
  }
  return <span className="num inline-block min-w-[28px] text-center text-[12px] text-[var(--ink-3)]">{rank}</span>;
}

export function CrownPill({ bonus, count }: { bonus: number; count?: number }) {
  if (bonus <= 0) return null;
  return (
    <span
      className="num inline-flex items-center gap-1 rounded-[6px] border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1.5 py-[2px] text-[10.5px] font-semibold leading-none text-[var(--gold)]"
      title={count ? `当前手握 ${count} 道算子题第 1 名，共获 +${bonus} 榜首奖励分` : `单题第 1 名奖励 +${bonus} 分`}
    >
      <KubaiCrown size={12} trigger="none" className="shrink-0" />+{bonus}
      {count != null && count > 1 && <span className="opacity-75">({count})</span>}
    </span>
  );
}

export function StarButton({
  on,
  onClick,
  label,
}: {
  on: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      aria-pressed={on}
      aria-label={on ? `取消关注 ${label}` : `关注 ${label}`}
      title={on ? '取消关注' : '关注队伍（置顶对比）'}
      className={cx(
        'group/star inline-flex size-6 cursor-pointer items-center justify-center rounded-[7px]',
        'transition-[color,background-color,transform] duration-[120ms] ease-[var(--ease-out-quart)] active:scale-85',
        on
          ? 'text-[var(--gold)] hover:bg-[var(--gold-soft)]'
          : 'text-[var(--ink-3)] hover:bg-[var(--flat-face)] hover:text-[var(--ink)]',
      )}
    >
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill={on ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.95"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className="transition-transform duration-[150ms] ease-[var(--ease-out-quart)] group-hover/star:scale-110"
      >
        <path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z" />
      </svg>
    </button>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <div className="py-14 text-center text-sm text-[var(--ink-2)]">{children}</div>;
}

export const SIGNAL_META: Record<ChangeSignal, { label: string; tone: string }> = {
  crown: {
    label: '夺冠',
    tone: 'border-[var(--gold-border)] bg-[var(--gold-soft)] text-[var(--gold)] font-semibold',
  },
  revoked: {
    label: '撤分回滚',
    tone: 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)] font-semibold',
  },
  sandbag: {
    label: '藏分回撤',
    tone: 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)] font-semibold',
  },
  probe: {
    label: '疑似 Probe',
    tone: 'border-[var(--gold-border)] bg-[var(--gold-soft)] text-[var(--gold)] font-semibold',
  },
  restore: {
    label: '亮牌恢复',
    tone: 'border-transparent bg-[var(--pass-soft)] text-[var(--pass)] font-semibold',
  },
  hidden_gain: {
    label: '隐藏突破',
    tone: 'border-transparent bg-[var(--pass-soft)] text-[var(--pass)] font-medium',
  },
  visible_spike: {
    label: '公开冲刺',
    tone: 'border-[var(--rule-strong)] bg-[var(--surface-muted)] text-[var(--ink)] font-medium',
  },
  case_drop: {
    label: '新点承压',
    tone: 'border-[var(--gold-border)] bg-[var(--gold-soft)] text-[var(--gold)] font-semibold',
  },
  case_adapt: {
    label: '新点适配',
    tone: 'border-transparent bg-[var(--pass-soft)] text-[var(--pass)] font-semibold',
  },
  pb: {
    label: '刷新峰值',
    tone: 'border-transparent bg-[var(--pass-soft)] text-[var(--pass)] font-medium',
  },
  new: {
    label: '首次上榜',
    tone: 'border-[var(--rule)] bg-[var(--paper)] text-[var(--ink-2)]',
  },
  submit: {
    label: '常规提交',
    tone: 'border-[var(--rule)] bg-[var(--surface-muted)] text-[var(--ink-2)]',
  },
};

export function SignalBadge({ signal }: { signal: ChangeSignal }) {
  const m = SIGNAL_META[signal] ?? SIGNAL_META.submit;
  return (
    <span className={cx('inline-flex items-center rounded-[5px] border px-1.5 py-[2px] text-[10.5px] leading-none', m.tone)}>
      {m.label}
    </span>
  );
}

export const PENALTY_TRIGGER_META: Record<PenaltyTrigger, { label: string; tone: string; hint: string }> = {
  team_vanished: {
    label: '整队离榜',
    tone: 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)] font-semibold',
    hint: '连续多帧健康快照中从公开总榜彻底消失',
  },
  subs_rollback: {
    label: '提交回退',
    tone: 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)] font-semibold',
    hint: '公开总榜累计提交数净下降（上游作废/清理历史提交）',
  },
  problem_removed: {
    label: '单题移除',
    tone: 'border-[var(--gold-border)] bg-[var(--gold-soft)] text-[var(--gold)] font-semibold',
    hint: '曾有正分的算子题记录从该题单题榜彻底消失',
  },
  time_rollback: {
    label: '时间回滚',
    tone: 'border-[var(--gold-border)] bg-[var(--gold-soft)] text-[var(--gold)] font-semibold',
    hint: '单题最新提交时间戳倒流至更早提交（原最新提交被撤销）',
  },
  peak_archive: {
    label: '存量离榜',
    tone: 'border-[var(--rule-strong)] bg-[var(--surface-muted)] text-[var(--ink-2)] font-medium',
    hint: '历史峰值账本留存有成绩记录，当前已不在公开总榜',
  },
};

export function PenaltyTriggerBadge({ trigger }: { trigger: PenaltyTrigger }) {
  const m = PENALTY_TRIGGER_META[trigger] ?? PENALTY_TRIGGER_META.subs_rollback;
  return (
    <span
      title={m.hint}
      className={cx(
        'inline-flex items-center rounded-[5px] border px-1.5 py-[2px] text-[10px] leading-none whitespace-nowrap',
        m.tone,
      )}
    >
      {m.label}
    </span>
  );
}
