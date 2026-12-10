// 全赛场提交频率与评测机低波动窗口分析（服务端与前端共用纯函数）
import { TZ_OFFSET_MS } from './format.ts';
import type {
  CadenceBucket,
  CadenceWindowSummary,
  HistoryPoint,
  HourlyCadence,
  LoadTier,
  Snapshot,
  SubmissionCadence,
  SubmissionTick,
} from './types.ts';

interface Segment {
  start: number;
  end: number;
  dtMin: number;
  ds: number;
  rate: number;
}

const MAX_GAP_MIN = 180;
const MIN_SEG_MIN = 1.5;
const MAX_SANE_RATE_PER_MIN = 200;
const HOUR_MS = 3_600_000;
const FIFTEEN_MIN_MS = 900_000;
const DAY_MS = 86_400_000;

const round2 = (n: number) => Math.round(n * 100) / 100;

function extractSegments(rawTicks: readonly SubmissionTick[]): Segment[] {
  const clean = rawTicks
    .filter((t) => Number.isFinite(t.at) && t.at > 0 && Number.isFinite(t.totalSubs) && t.totalSubs >= 0)
    .sort((a, b) => a.at - b.at);

  // 同时间戳去重（保留最后一条）
  const deduped: SubmissionTick[] = [];
  for (const t of clean) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.at === t.at) {
      deduped[deduped.length - 1] = t;
    } else {
      deduped.push(t);
    }
  }
  if (deduped.length < 2) return [];

  const segs: Segment[] = [];
  let anchor = deduped[0]!;
  for (let i = 1; i < deduped.length; i++) {
    const cur = deduped[i]!;
    const dtMin = (cur.at - anchor.at) / 60_000;
    const ds = cur.totalSubs - anchor.totalSubs;

    // 跳过上游计数回退（如作废提交）或超长断档
    if (ds < 0 || dtMin > MAX_GAP_MIN) {
      anchor = cur;
      continue;
    }

    // 合并过短间隔（< 1.5m），避免整数提交计数在 30s 粒度上出现 0/1 阶跃抖动
    const isLast = i === deduped.length - 1;
    if (dtMin < MIN_SEG_MIN && !(isLast && dtMin >= 0.5)) {
      continue;
    }
    if (dtMin < 0.5) continue;

    const rate = ds / dtMin;
    if (rate > MAX_SANE_RATE_PER_MIN) {
      anchor = cur;
      continue;
    }

    segs.push({ start: anchor.at, end: cur.at, dtMin, ds, rate });
    anchor = cur;
  }
  return segs;
}

function classifyTier(rate: number | null, quietThreshold: number, busyThreshold: number): LoadTier {
  if (rate == null || !Number.isFinite(rate)) return 'none';
  if (rate <= quietThreshold) return 'quiet';
  if (rate >= busyThreshold) return 'busy';
  return 'moderate';
}

function windowOverlap(segs: readonly Segment[], fromMs: number, toMs: number): { sumSubs: number; sumMin: number } {
  let sumSubs = 0;
  let sumMin = 0;
  for (const s of segs) {
    if (s.end <= fromMs || s.start >= toMs) continue;
    const ovStart = Math.max(s.start, fromMs);
    const ovEnd = Math.min(s.end, toMs);
    const ovMin = (ovEnd - ovStart) / 60_000;
    if (ovMin <= 0) continue;
    sumMin += ovMin;
    sumSubs += s.rate * ovMin;
  }
  return { sumSubs, sumMin };
}

function buildBuckets(
  segs: readonly Segment[],
  bucketMs: number,
  fromMs: number,
  toMs: number,
  quietThreshold: number,
  busyThreshold: number,
): CadenceBucket[] {
  const acc = new Map<number, { sumSubs: number; sumMin: number }>();

  for (const s of segs) {
    if (s.end <= fromMs || s.start >= toMs) continue;
    const start = Math.max(s.start, fromMs);
    const end = Math.min(s.end, toMs);
    let cursor = Math.floor((start + TZ_OFFSET_MS) / bucketMs) * bucketMs - TZ_OFFSET_MS;
    while (cursor < end) {
      const next = cursor + bucketMs;
      const ovStart = Math.max(start, cursor);
      const ovEnd = Math.min(end, next);
      const ovMin = (ovEnd - ovStart) / 60_000;
      if (ovMin > 0) {
        const entry = acc.get(cursor) ?? { sumSubs: 0, sumMin: 0 };
        entry.sumSubs += s.rate * ovMin;
        entry.sumMin += ovMin;
        acc.set(cursor, entry);
      }
      cursor = next;
    }
  }

  return [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, v]) => v.sumMin >= Math.min(2, (bucketMs / 60_000) * 0.15))
    .map(([at, v]) => {
      const rate = round2(v.sumSubs / v.sumMin);
      return {
        at,
        endAt: at + bucketMs,
        rate,
        subs: Math.round(v.sumSubs),
        tier: classifyTier(rate, quietThreshold, busyThreshold),
      };
    });
}

function findBestWindow(
  hourly: readonly HourlyCadence[],
  mode: 'min' | 'max',
  spanHours = 3,
): CadenceWindowSummary | null {
  let best: CadenceWindowSummary | null = null;
  for (let start = 0; start < 24; start++) {
    let sum = 0;
    let valid = true;
    for (let k = 0; k < spanHours; k++) {
      const h = hourly[(start + k) % 24];
      if (!h || h.avgRate == null) {
        valid = false;
        break;
      }
      sum += h.avgRate;
    }
    if (!valid) continue;
    const avg = round2(sum / spanHours);
    if (!best || (mode === 'min' ? avg < best.avgRate : avg > best.avgRate)) {
      best = { startHour: start, endHour: (start + spanHours) % 24, avgRate: avg };
    }
  }
  if (best) return best;

  // 采样不足 3 个连续小时时降级到单小时极值
  const observed = hourly.filter((h) => h.avgRate != null);
  if (!observed.length) return null;
  const pick = observed.reduce((a, b) =>
    mode === 'min' ? (b.avgRate! < a.avgRate! ? b : a) : b.avgRate! > a.avgRate! ? b : a,
  );
  return { startHour: pick.hour, endHour: (pick.hour + 1) % 24, avgRate: pick.avgRate! };
}

/** 格式化小时区间标签，例如 05:00–08:00 */
export function fmtHourRange(startHour: number, endHour: number): string {
  const pad = (h: number) => `${String(((h % 24) + 24) % 24).padStart(2, '0')}:00`;
  return `${pad(startHour)}–${pad(endHour)}`;
}

/** 根据全赛场 submissionCount 心跳序列计算 24 小时负载画像、实时频率与低波动冲分窗口 */
export function computeSubmissionCadence(
  rawTicks: readonly SubmissionTick[],
  now = Date.now(),
): SubmissionCadence {
  const segs = extractSegments(rawTicks);
  const bjNow = new Date(now + TZ_OFFSET_MS);
  const currentHourBj = bjNow.getUTCHours();
  const currentMinBj = bjNow.getUTCMinutes();

  // 按北京时间 00..23 小时边界精确切分每一段采样（计算时间加权均值）
  const hourAcc = Array.from({ length: 24 }, () => ({
    sumSubs: 0,
    sumMin: 0,
    rawMin: Number.POSITIVE_INFINITY,
    rawMax: Number.NEGATIVE_INFINITY,
    bucketMin: Number.POSITIVE_INFINITY,
    bucketMax: Number.NEGATIVE_INFINITY,
    samples: 0,
  }));

  // 同步聚合为等长 15 分钟桶（消除 2 分钟与 10 分钟不等长采样带来的泊松极值噪音）
  const fifteenMinAcc = new Map<number, { sumSubs: number; sumMin: number }>();

  for (const s of segs) {
    let cursor = Math.floor((s.start + TZ_OFFSET_MS) / HOUR_MS) * HOUR_MS - TZ_OFFSET_MS;
    while (cursor < s.end) {
      const next = cursor + HOUR_MS;
      const ovStart = Math.max(s.start, cursor);
      const ovEnd = Math.min(s.end, next);
      const ovMin = (ovEnd - ovStart) / 60_000;
      if (ovMin > 0) {
        const bjHour = new Date(cursor + TZ_OFFSET_MS).getUTCHours();
        const b = hourAcc[bjHour]!;
        b.sumSubs += s.rate * ovMin;
        b.sumMin += ovMin;
        b.rawMin = Math.min(b.rawMin, s.rate);
        b.rawMax = Math.max(b.rawMax, s.rate);
        b.samples += 1;
      }
      cursor = next;
    }

    let qCursor = Math.floor((s.start + TZ_OFFSET_MS) / FIFTEEN_MIN_MS) * FIFTEEN_MIN_MS - TZ_OFFSET_MS;
    while (qCursor < s.end) {
      const qNext = qCursor + FIFTEEN_MIN_MS;
      const ovStart = Math.max(s.start, qCursor);
      const ovEnd = Math.min(s.end, qNext);
      const ovMin = (ovEnd - ovStart) / 60_000;
      if (ovMin > 0) {
        const entry = fifteenMinAcc.get(qCursor) ?? { sumSubs: 0, sumMin: 0 };
        entry.sumSubs += s.rate * ovMin;
        entry.sumMin += ovMin;
        fifteenMinAcc.set(qCursor, entry);
      }
      qCursor = qNext;
    }
  }

  for (const [bucketAt, v] of fifteenMinAcc) {
    if (v.sumMin < 6) continue;
    const rate = v.sumSubs / v.sumMin;
    const bjHour = new Date(bucketAt + TZ_OFFSET_MS).getUTCHours();
    const b = hourAcc[bjHour]!;
    b.bucketMin = Math.min(b.bucketMin, rate);
    b.bucketMax = Math.max(b.bucketMax, rate);
  }

  const rawAvgByHour = hourAcc.map((b) => (b.sumMin >= 2 ? round2(b.sumSubs / b.sumMin) : null));
  const validAvgs = rawAvgByHour.filter((v): v is number => v != null);

  let quietThreshold = 2.5;
  let busyThreshold = 6.0;
  if (validAvgs.length >= 6) {
    const minH = Math.min(...validAvgs);
    const maxH = Math.max(...validAvgs);
    const span = maxH - minH;
    if (span >= 1.0) {
      quietThreshold = round2(minH + span * 0.32);
      busyThreshold = round2(minH + span * 0.68);
    } else {
      quietThreshold = round2(Math.max(1.5, minH * 0.85));
      busyThreshold = round2(Math.max(quietThreshold + 1.5, maxH * 1.15));
    }
  }

  const hourly: HourlyCadence[] = hourAcc.map((b, hour) => {
    const avgRate = rawAvgByHour[hour]!;
    const minVal = Number.isFinite(b.bucketMin) ? b.bucketMin : b.rawMin;
    const maxVal = Number.isFinite(b.bucketMax) ? b.bucketMax : b.rawMax;
    return {
      hour,
      avgRate,
      minRate: avgRate != null && Number.isFinite(minVal) ? round2(minVal) : null,
      maxRate: avgRate != null && Number.isFinite(maxVal) ? round2(maxVal) : null,
      coveredMin: Math.round(b.sumMin),
      samples: b.samples,
      tier: classifyTier(avgRate, quietThreshold, busyThreshold),
    };
  });

  // 当前实时频率：取最新有效片段回溯 ~15 分钟加权平均（数据距今不超过 90 分钟）
  let currentRatePerMin: number | null = null;
  const lastSeg = segs[segs.length - 1];
  if (lastSeg && now - lastSeg.end <= 90 * 60_000) {
    let accSubs = 0;
    let accMin = 0;
    for (let i = segs.length - 1; i >= 0; i--) {
      const s = segs[i]!;
      if (lastSeg.end - s.end > 45 * 60_000 && accMin > 0) break;
      accSubs += s.ds;
      accMin += s.dtMin;
      if (accMin >= 15) break;
    }
    if (accMin > 0) currentRatePerMin = round2(accSubs / accMin);
  }

  const w1h = windowOverlap(segs, now - HOUR_MS, now);
  const rate1hPerMin = w1h.sumMin >= 5 ? round2(w1h.sumSubs / w1h.sumMin) : null;
  const subs1h =
    w1h.sumMin >= 50 ? Math.round(w1h.sumSubs) : rate1hPerMin != null ? Math.round(rate1hPerMin * 60) : null;

  const w24h = windowOverlap(segs, now - DAY_MS, now);
  const subs24h = w24h.sumMin >= 60 ? Math.round(w24h.sumSubs) : null;

  const currentHourBaseline = hourly[currentHourBj]?.avgRate ?? null;
  const vsBaselinePct =
    currentRatePerMin != null && currentHourBaseline != null && currentHourBaseline >= 0.2
      ? Math.round(((currentRatePerMin - currentHourBaseline) / currentHourBaseline) * 100)
      : null;

  const quietWindow = findBestWindow(hourly, 'min', 3);
  const peakWindow = findBestWindow(hourly, 'max', 3);
  const peakToTroughRatio =
    validAvgs.length >= 2 && Math.min(...validAvgs) > 0.05
      ? round2(Math.max(...validAvgs) / Math.min(...validAvgs))
      : null;

  let nextQuietInMin: number | null = null;
  let nextQuietHour: number | null = null;
  if (hourly[currentHourBj]?.tier === 'quiet') {
    nextQuietInMin = 0;
    nextQuietHour = currentHourBj;
  } else {
    for (let offset = 1; offset <= 23; offset++) {
      const h = (currentHourBj + offset) % 24;
      if (hourly[h]?.tier === 'quiet') {
        nextQuietHour = h;
        nextQuietInMin = (offset - 1) * 60 + (60 - currentMinBj);
        break;
      }
    }
  }

  const recent15m = buildBuckets(segs, FIFTEEN_MIN_MS, now - DAY_MS, now, quietThreshold, busyThreshold);
  const recent1h = buildBuckets(segs, HOUR_MS, now - 7 * DAY_MS, now, quietThreshold, busyThreshold);

  const firstAt = segs[0]?.start ?? rawTicks[0]?.at ?? now;
  const lastAt = lastSeg?.end ?? rawTicks[rawTicks.length - 1]?.at ?? now;
  const spanHours = segs.length ? round2(Math.max(0, lastAt - firstAt) / HOUR_MS) : 0;

  return {
    updatedAt: lastAt,
    sampleCount: rawTicks.length,
    spanHours,
    currentRatePerMin,
    currentTier: classifyTier(currentRatePerMin, quietThreshold, busyThreshold),
    rate1hPerMin,
    subs1h,
    subs24h,
    currentHourBj,
    currentHourBaseline,
    vsBaselinePct,
    quietThreshold,
    busyThreshold,
    peakToTroughRatio,
    quietWindow,
    peakWindow,
    nextQuietInMin,
    nextQuietHour,
    hourly,
    recent15m,
    recent1h,
  };
}

/** 前端降级或从 HistoryPoint[]（可选合并当前实时快照）构造提交频率分析 */
export function cadenceFromHistoryPoints(
  points: readonly HistoryPoint[],
  liveSnap?: Snapshot | null,
  now = Date.now(),
): SubmissionCadence {
  const ticks: SubmissionTick[] = points.map((p) => ({ at: p.at, totalSubs: p.submissionCount }));
  if (liveSnap && liveSnap.contest.submissionCount > 0) {
    const snapAt = liveSnap.total.fetchedAt || Date.parse(liveSnap.generatedAt) || now;
    const last = ticks[ticks.length - 1];
    if (!last || snapAt > last.at + 30_000) {
      ticks.push({ at: snapAt, totalSubs: liveSnap.contest.submissionCount });
    }
  }
  return computeSubmissionCadence(ticks, now);
}
