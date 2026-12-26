import { Link } from '@tanstack/react-router';
import { ArrowUpRight } from 'kubai-icons-react/line';
import { OFFICIAL_RULES_URL } from '../../shared/schedule.ts';

export function Footer({ onOpenRules }: { onOpenRules?: () => void }) {
  return (
    <footer className="mt-8 border-t border-[var(--border)] bg-[var(--card)]/70">
      <div className="mx-auto flex max-w-[1560px] flex-wrap items-center justify-between gap-3 px-3 py-4 text-[12px] text-[var(--ink-3)] sm:px-5">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="font-semibold text-[var(--ink-2)]">ICT 算子赛实时看板</span>
          <span aria-hidden>·</span>
          <span>
            数据源{' '}
            <a
              href="https://cannjudge.cn/public/ictcompetition"
              target="_blank"
              rel="noreferrer"
              className="num underline decoration-[var(--rule-strong)] underline-offset-4 transition-colors hover:text-[var(--ink)]"
            >
              cannjudge.cn
            </a>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {onOpenRules ? (
            <button
              type="button"
              onClick={onOpenRules}
              className="cursor-pointer transition-colors hover:text-[var(--ink)]"
            >
              规则与合规红线
            </button>
          ) : (
            <a
              href={OFFICIAL_RULES_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 transition-colors hover:text-[var(--ink)]"
            >
              官方评分公告
              <ArrowUpRight size={12} strokeWidth={1.9} trigger="auto" />
            </a>
          )}
          <Link to="/mcp" className="transition-colors hover:text-[var(--ink)]">
            MCP 接入文档
          </Link>
          <a
            href="https://github.com/zzstar101/ict-ops-board"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 transition-colors hover:text-[var(--ink)]"
          >
            GitHub
            <ArrowUpRight size={12} strokeWidth={1.9} trigger="auto" />
          </a>
          <span className="num">MIT</span>
        </div>
      </div>
    </footer>
  );
}
