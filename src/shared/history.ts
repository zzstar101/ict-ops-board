// 快照内容指纹（去重 WS 推送 & DO 写入）+ 持久化历史采样与事件日志纯函数。
import { TZ_OFFSET_MS } from './format.ts';
import type { HistoryPoint, HistoryProblemPoint, PersistedEvent, Snapshot } from './types.ts';

const CUTOFF_RANKS = [1, 3, 10, 20, 50, 100] as const;

function fnv1aUpdate(h: number, str: string): number {
  let hash = h >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * 计算快照的稳定内容指纹（刻意忽略 generatedAt / fetchedAt / push 等易变元数据），
 * 当上游榜单实质无变动时返回完全相同的字符串，避免 DO 重复落盘和 685KB WS 空广播。
 */
export function computeSnapshotDigest(snap: Snapshot): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const feed = (s: string) => {
    h1 = fnv1aUpdate(h1, s);
    h2 = fnv1aUpdate(h2 ^ s.length, s);
  };

  feed(`c:${snap.contest.participantCount}:${snap.contest.submissionCount}:${snap.contest.problemCount}`);
  feed(`t:${snap.total.rows.length}:${snap.total.reportedTotal}`);
  for (const r of snap.total.rows) {
    feed(`${r.teamKey}|${r.rank}|${r.score}|${r.passCount}|${r.submissionCount}|${r.leaderBonus}`);
  }
  for (const pb of snap.problems) {
    const tbestStr = pb.meta.visibleTestcases.map((v) => (v.tbest != null ? v.tbest.toFixed(4) : '')).join(',');
    feed(`p:${pb.meta.slug}|${pb.meta.submissionCount}|${pb.meta.passCount}|${pb.rows.length}|${tbestStr}`);
    for (const r of pb.rows) {
      feed(`${r.teamKey}|${r.rank}|${r.score}|${r.submittedAt ?? ''}|${r.status ?? ''}`);
    }
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/** 从完整快照提取极轻量的历史采样点（仅数 KB） */
export function extractHistoryPoint(snap: Snapshot, at = Date.now()): HistoryPoint {
  const validTotal = snap.total.rows.filter((r) => Number.isFinite(r.score) && r.score > 0);
  const cutoffs: Record<string, number | null> = {};
  for (const rk of CUTOFF_RANKS) {
    const hit = validTotal[rk - 1];
    cutoffs[String(rk)] = hit ? Math.round(hit.score * 100) / 100 : null;
  }

  const problems: Record<string, HistoryProblemPoint> = {};
  for (const pb of snap.problems) {
    const validRows = pb.rows.filter((r) => r.score > 0);
    problems[pb.meta.slug] = {
      top1: validRows[0] ? Math.round(validRows[0].score * 100) / 100 : null,
      top10: validRows[9] ? Math.round(validRows[9].score * 100) / 100 : null,
      tbest: pb.meta.visibleTestcases.map((v) => (v.tbest != null ? Math.round(v.tbest * 1000) / 1000 : null)),
    };
  }

  const fullPassCount =
    snap.problems.length > 0 ? snap.total.rows.filter((r) => r.passCount >= snap.problems.length).length : 0;

  return {
    at,
    cutoffs,
    fullPassCount,
    scoredCount: validTotal.length,
    submissionCount: snap.contest.submissionCount,
    problems,
  };
}

const bjDayOf = (ms: number) => new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);

function hasSignificantShift(prev: HistoryPoint, next: HistoryPoint): boolean {
  for (const k of ['1', '10', '50', '100']) {
    const a = prev.cutoffs[k];
    const b = next.cutoffs[k];
    if (a != null && b != null && Math.abs(a - b) >= 0.5) return true;
  }
  for (const [slug, np] of Object.entries(next.problems)) {
    const op = prev.problems[slug];
    if (!op) return true;
    for (let i = 0; i < np.tbest.length; i++) {
      const nt = np.tbest[i];
      const ot = op.tbest[i];
      if (nt != null && ot != null && Math.abs(nt - ot) >= 0.005) return true;
    }
  }
  return false;
}

/** 按间隔或显著变动追加历史点，控制最大长度 */
export function appendHistoryPoint(
  points: HistoryPoint[],
  next: HistoryPoint,
  { minIntervalMs = 30 * 60_000, shiftIntervalMs = 10 * 60_000, maxPoints = 360 } = {},
): HistoryPoint[] {
  const last = points[points.length - 1];
  if (!last) return [next];
  const elapsed = next.at - last.at;
  const dayFlipped = bjDayOf(last.at) !== bjDayOf(next.at);
  const shifted = elapsed >= shiftIntervalMs && hasSignificantShift(last, next);
  if (elapsed < minIntervalMs && !dayFlipped && !shifted) return points;
  const out = [...points, next];
  return out.length > maxPoints ? out.slice(out.length - maxPoints) : out;
}

/** 合并并截断持久化事件流（优先保留 crown / tbest 与高排名刷分事件） */
export function mergeHistoryEvents(
  existing: PersistedEvent[],
  incoming: PersistedEvent[],
  { maxEvents = 200, maxAgeMs = 7 * 86_400_000, now = Date.now() } = {},
): PersistedEvent[] {
  const important = incoming.filter(
    (e) => e.kind === 'crown' || e.kind === 'tbest' || (e.kind === 'submit' && e.rank <= 30),
  );
  if (!important.length) {
    return existing.filter((e) => now - e.detectedAt <= maxAgeMs).slice(0, maxEvents);
  }
  const seen = new Set<string>();
  const merged: PersistedEvent[] = [];
  for (const evt of [...important, ...existing]) {
    if (now - evt.detectedAt > maxAgeMs) continue;
    const dedupeKey = `${evt.kind}:${evt.boardId}:${evt.teamKey}:${Math.round(evt.score * 100)}:${evt.detail ?? ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    merged.push(evt);
    if (merged.length >= maxEvents) break;
  }
  return merged;
}
