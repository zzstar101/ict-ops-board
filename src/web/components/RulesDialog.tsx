import {
  BATCH2_END_MS,
  BATCH2_TESTCASE_RELEASES,
  COMPLIANCE_REDLINES,
  OFFICIAL_CONTEST_URL,
  OFFICIAL_RULES_URL,
  OPERATOR_BATCHES,
  fmtRemainDuration,
} from '../../shared/schedule.ts';
import { useNow } from '../lib/hooks.ts';
import { cx } from './ui.tsx';

export function RulesDialog({ onClose }: { onClose: () => void }) {
  const now = useNow(60_000);
  const [b1, b2] = OPERATOR_BATCHES;

  const openRef = (el: HTMLDialogElement | null) => {
    if (el && !el.open) {
      el.showModal();
      el.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
  };

  return (
    <dialog
      ref={openRef}
      closedby="any"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className="m-auto max-h-[min(92dvh,880px)] w-[min(860px,calc(100vw-1.5rem))] rounded-xl border border-[var(--rule-strong)] bg-[var(--surface)] p-0 text-[var(--ink)] shadow-2xl max-sm:mb-0 max-sm:mt-auto max-sm:h-[92dvh] max-sm:max-h-[92dvh] max-sm:w-full max-sm:max-w-none max-sm:rounded-t-2xl max-sm:rounded-b-none max-sm:border-x-0 max-sm:border-b-0"
      aria-label="决赛规则、放点日程与违规红线"
    >
      <div className="flex h-full max-h-[inherit] flex-col">
        <header className="shrink-0 border-b border-[var(--rule)] px-4 pt-3 pb-3 sm:px-5 sm:pt-4">
          <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-[var(--rule-strong)] sm:hidden" aria-hidden="true" />
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="kicker text-[10px]">OFFICIAL FINALS RULES &amp; SCHEDULE</div>
              <h2 className="mt-0.5 text-base font-semibold tracking-tight text-[var(--ink)] sm:text-lg">
                决赛规则、第二批放点安排与合规红线
              </h2>
              <p className="mt-0.5 text-[11.5px] text-[var(--ink-3)]">
                摘录自第十一届华为 ICT 大赛组委会通知及官方评分机制公告（北京时间 UTC+8）
              </p>
            </div>
            <form method="dialog" className="contents">
              <button data-autofocus className="editorial-btn px-2.5 py-1 text-xs" aria-label="关闭">
                ✕
              </button>
            </form>
          </div>
        </header>

        <div className="safe-pb flex-1 space-y-5 overflow-y-auto px-4 py-4 text-xs sm:px-5">
          {/* 1. 两批赛题核心规则对比 */}
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-2)]">
              一、第一批 vs 第二批赛题核心机制
            </h3>
            <div className="overflow-x-auto rounded-lg border border-[var(--rule)]">
              <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--rule)] bg-[var(--paper)] text-[11px] font-semibold text-[var(--ink-2)]">
                    <th className="w-28 px-3 py-2">类别</th>
                    <th className="px-3 py-2">第一批赛题</th>
                    <th className="px-3 py-2">第二批赛题</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--rule)]">
                  <tr>
                    <td className="px-3 py-2 font-medium text-[var(--ink-2)]">赛题周期</td>
                    <td className="num px-3 py-2 text-[var(--ink)]">
                      {b1.start} 00:00 — {b1.end} {b1.endTime}
                    </td>
                    <td className="num px-3 py-2 font-medium text-[var(--ink)]">
                      {b2.start} 00:00 — <span className="text-[var(--signal)]">{b2.end} {b2.endTime}</span>
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-medium text-[var(--ink-2)]">单题测试点</td>
                    <td className="num px-3 py-2">50 个（固定公开 5 个 + 隐藏 45 个）</td>
                    <td className="num px-3 py-2">50 个（分 5 批公开，每批 +10 个，最终全公开）</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-medium text-[var(--ink-2)]">实时判分口径</td>
                    <td className="px-3 py-2">榜单总分对<strong>全部 50 个</strong>测试点实时判分</td>
                    <td className="px-3 py-2">
                      榜单总分<strong>仅对已公开的测试点</strong>实时判分（无隐藏点计分）
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-medium text-[var(--ink-2)]">每日提交上限</td>
                    <td className="num px-3 py-2">每位选手每日上限 50 次（3 人队理论 150 次）</td>
                    <td className="num px-3 py-2 font-medium text-[var(--signal)]">
                      每支队伍 3 名成员单日累计共享上限 100 次
                    </td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-medium text-[var(--ink-2)]">计分与排名</td>
                    <td colSpan={2} className="px-3 py-2 leading-relaxed text-[var(--ink)]">
                      单题满分 100 × 难度系数（易 ×1 / 中 ×2 / 难 ×3）+ 赛题第 1 名额外奖励（+10 / +20 / +30）；
                      <strong>第一批与第二批累计得分合计计入决赛最终排名</strong>。
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          {/* 2. 第二批 5 次测试点放点时间表 */}
          <section>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--ink-2)]">
                二、第二批赛题测试点分批公开时间表
              </h3>
              <span className="num text-[11px] text-[var(--ink-3)]">终榜截榜：2027-03-04 18:00</span>
            </div>
            <div className="divide-y divide-[var(--rule)] rounded-lg border border-[var(--rule)]">
              {BATCH2_TESTCASE_RELEASES.map((w, idx) => {
                const nextWave = BATCH2_TESTCASE_RELEASES[idx + 1];
                const isDone = now >= (nextWave ? nextWave.atMs : BATCH2_END_MS);
                const isActive = now >= w.atMs && !isDone;
                const isUpcoming = now < w.atMs;
                const remain = isUpcoming ? fmtRemainDuration(w.atMs - now) : null;
                return (
                  <div
                    key={w.wave}
                    className={cx(
                      'flex flex-wrap items-center justify-between gap-2 px-3 py-2',
                      w.isFinalRush
                        ? 'bg-[var(--signal-surface)]'
                        : isActive
                          ? 'bg-[var(--pass-soft)]/50'
                          : 'bg-[var(--surface)]',
                    )}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cx(
                          'num inline-flex min-w-[48px] justify-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold',
                          w.isFinalRush
                            ? 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)]'
                            : isActive
                              ? 'border-transparent bg-[var(--pass-soft)] text-[var(--pass)]'
                              : 'border-[var(--rule)] bg-[var(--paper)] text-[var(--ink-2)]',
                        )}
                      >
                        第 {w.wave} 批
                      </span>
                      <span className="num font-semibold text-[var(--ink)]">{w.dateLabel}</span>
                      <span className="num text-[var(--ink-2)]">
                        +{w.added} → 累计 <strong>{w.cumulative}/50</strong> 点
                      </span>
                      {w.note && (
                        <span
                          className={cx(
                            'text-[11px]',
                            w.isFinalRush ? 'font-semibold text-[var(--signal)]' : 'text-[var(--ink-3)]',
                          )}
                        >
                          · {w.note}
                        </span>
                      )}
                    </div>
                    <span className="num text-[11px]">
                      {isDone ? (
                        <span className="text-[var(--ink-3)]">已完成</span>
                      ) : isActive ? (
                        <span className="font-semibold text-[var(--pass)]">当前阶段</span>
                      ) : (
                        <span className={w.isFinalRush ? 'font-medium text-[var(--signal)]' : 'text-[var(--ink-3)]'}>
                          距今 {remain}
                        </span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--ink-3)]">
              提示：第 5 批最后 10 个测试点在 <strong className="num text-[var(--signal)]">03-04 17:30</strong> 才公开，距{' '}
              <strong className="num text-[var(--signal)]">18:00</strong> 终榜截榜仅剩 30 分钟且伴随全赛场排队高峰，务必提前保证算子对未知 shape / 数据的泛化性能。
            </p>
          </section>

          {/* 3. 官方 13 条违规红线 */}
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[var(--ink-2)]">
              三、算子开发规范与违规行为红线
            </h3>
            <div className="mb-2.5 rounded-lg border border-[var(--signal-border)] bg-[var(--signal-surface)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--signal)]">
              <strong>组委会核查警示：</strong>
              Host 侧仅负责参数校验、shape 推导、tiling 逻辑与启动配置；Kernel 侧须完成完整计算流程。赛程期间组委会持续开展违规行为核查，
              <strong>经核实存在违规行为的，有权取消违规提交者所在队伍决赛阶段的全部成绩。</strong>
            </div>
            <ol className="grid gap-1.5 rounded-lg border border-[var(--rule)] bg-[var(--paper)] p-3 sm:grid-cols-2">
              {COMPLIANCE_REDLINES.map((rule, idx) => (
                <li key={idx} className="flex items-start gap-2 text-[11.5px] leading-relaxed text-[var(--ink-2)]">
                  <span className="num mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded bg-[var(--surface-muted)] text-[10px] font-semibold text-[var(--ink-3)]">
                    {idx + 1}
                  </span>
                  <span>{rule}</span>
                </li>
              ))}
            </ol>
          </section>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule)] pt-3 text-[11.5px]">
            <div className="flex flex-wrap items-center gap-3">
              <a
                href={OFFICIAL_RULES_URL}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-[var(--signal)] underline decoration-[var(--signal)]/40 underline-offset-4 hover:decoration-[var(--signal)]"
              >
                查看华为人才在线官方评分机制公告 ↗
              </a>
              <a
                href={OFFICIAL_CONTEST_URL}
                target="_blank"
                rel="noreferrer"
                className="text-[var(--ink-2)] underline decoration-[var(--rule-strong)] underline-offset-4 hover:text-[var(--ink)]"
              >
                算子赛官网 ↗
              </a>
            </div>
            <span className="text-[var(--ink-3)]">以官方最新公告为准</span>
          </div>
        </div>
      </div>
    </dialog>
  );
}
