import type { ChangesPayload, HistoryPayload, HitEvent, PenaltiesPayload, ProblemBoard, Snapshot, StatsSummary, TeamHistoryPayload } from '../../shared/types.ts';
import { API_BASE, BASEPATH, IS_LOCAL, MODE, STATIC_SNAPSHOT_URL } from './config.ts';

export type SnapshotSource = 'live' | 'push' | 'static';

export interface SnapshotResult {
  snap: Snapshot;
  source: SnapshotSource;
  receivedAt: number;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getJson<T>(url: string, init?: RequestInit, timeoutMs = 25_000): Promise<T> {
  const res = await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) msg = body.error;
    } catch {
      /* ignore */
    }
    throw new HttpError(res.status, msg);
  }
  return (await res.json()) as T;
}

export async function fetchSnapshot(force = false): Promise<SnapshotResult> {
  if (MODE === 'pages' && !API_BASE) {
    const snap = await getJson<Snapshot>(`${STATIC_SNAPSHOT_URL}?t=${Date.now()}`, { cache: 'no-store' });
    return { snap, source: 'static', receivedAt: Date.now() };
  }
  const url = `${API_BASE}/api/snapshot${force ? '?force=1' : ''}`;
  try {
    const snap = await getJson<Snapshot>(url, { cache: 'no-store' }, MODE === 'pages' ? 12_000 : 25_000);
    return { snap, source: 'live', receivedAt: Date.now() };
  } catch (err) {
    if (MODE !== 'pages') throw err;
    const snap = await getJson<Snapshot>(`${STATIC_SNAPSHOT_URL}?t=${Date.now()}`, { cache: 'no-store' });
    return { snap, source: 'static', receivedAt: Date.now() };
  }
}

export async function fetchProblemBoard(slug: string): Promise<ProblemBoard | null> {
  const clean = slug.trim().toLowerCase();
  if (!clean) return null;
  if (MODE === 'pages' && !API_BASE) {
    try {
      const res = await getJson<{ kind: string; problem?: ProblemBoard }>(
        `${BASEPATH}data/board-${encodeURIComponent(clean)}.json?t=${Date.now()}`,
        { cache: 'no-store' },
      );
      return res.problem ?? null;
    } catch {
      return null;
    }
  }
  try {
    const res = await getJson<{ kind: string; problem?: ProblemBoard }>(
      `${API_BASE}/api/board/${encodeURIComponent(clean)}`,
      { cache: 'no-store' },
      12_000,
    );
    return res.problem ?? null;
  } catch {
    if (MODE === 'pages') {
      try {
        const res = await getJson<{ kind: string; problem?: ProblemBoard }>(
          `${BASEPATH}data/board-${encodeURIComponent(clean)}.json?t=${Date.now()}`,
          { cache: 'no-store' },
        );
        return res.problem ?? null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function csvUrl(boardId: string) {
  const u = new URLSearchParams({ board: boardId });
  return `${API_BASE}/api/export.csv?${u}`;
}

/** 纯前端触发 UTF-8 CSV 下载（支持静态快照降级模式与导出当前筛选结果） */
export function downloadCsv(csvText: string, filename: string) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function fetchHistory(): Promise<HistoryPayload> {
  if (MODE === 'pages' && !API_BASE) return { ok: true, points: [], events: [] };
  try {
    return await getJson<HistoryPayload>(`${API_BASE}/api/history`, { cache: 'no-store' }, 10_000);
  } catch {
    return { ok: true, points: [], events: [] };
  }
}

export async function fetchTeamHistory(
  teamKey: string,
  opts?: { slug?: string; limit?: number; beforeId?: number },
): Promise<TeamHistoryPayload> {
  const empty: TeamHistoryPayload = {
    ok: true,
    teamKey,
    pollIntervalSec: 150,
    trackedSince: null,
    peaks: [],
    totalChanges: [],
    problemChanges: [],
    totalProblemChanges: 0,
    hasMore: false,
    nextBeforeId: null,
  };
  if (MODE === 'pages' && !API_BASE) return empty;
  const params = new URLSearchParams();
  if (opts?.slug) params.set('slug', opts.slug);
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.beforeId && opts.beforeId > 0) params.set('beforeId', String(opts.beforeId));
  const qs = params.toString();
  try {
    return await getJson<TeamHistoryPayload>(
      `${API_BASE}/api/team/${encodeURIComponent(teamKey)}/history${qs ? `?${qs}` : ''}`,
      { cache: 'no-store' },
      10_000,
    );
  } catch {
    return empty;
  }
}

export async function fetchRecentChanges(opts?: {
  slug?: string;
  team?: string;
  signal?: string;
  hours?: number;
  limit?: number;
  beforeId?: number;
}): Promise<ChangesPayload> {
  const empty: ChangesPayload = {
    ok: true,
    pollIntervalSec: 150,
    trackedSince: null,
    totalRecorded: 0,
    matchedCount: 0,
    peakTrackedCount: 0,
    changes: [],
    sandbagAlerts: [],
    hasMore: false,
    nextBeforeId: null,
  };
  if (MODE === 'pages' && !API_BASE) return empty;
  const params = new URLSearchParams();
  if (opts?.slug) params.set('slug', opts.slug);
  if (opts?.team) params.set('team', opts.team);
  if (opts?.signal) params.set('signal', opts.signal);
  if (opts?.hours) params.set('hours', String(opts.hours));
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.beforeId && opts.beforeId > 0) params.set('beforeId', String(opts.beforeId));
  const qs = params.toString();
  try {
    return await getJson<ChangesPayload>(
      `${API_BASE}/api/changes${qs ? `?${qs}` : ''}`,
      { cache: 'no-store' },
      10_000,
    );
  } catch {
    return empty;
  }
}

export async function fetchPenalties(opts?: { limit?: number; events?: number }): Promise<PenaltiesPayload> {
  const empty: PenaltiesPayload = {
    ok: true,
    pollIntervalSec: 150,
    trackedSince: null,
    totalTeams: 0,
    vanishedCount: 0,
    rollbackCount: 0,
    summary: {
      medianPeakScore: null,
      maxPeakScore: null,
      medianBeforeScore: null,
      totalSubsDropped: 0,
    },
    teams: [],
    recentEvents: [],
  };
  if (MODE === 'pages' && !API_BASE) return empty;
  const params = new URLSearchParams();
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.events) params.set('events', String(opts.events));
  const qs = params.toString();
  try {
    return await getJson<PenaltiesPayload>(
      `${API_BASE}/api/penalties${qs ? `?${qs}` : ''}`,
      { cache: 'no-store' },
      10_000,
    );
  } catch {
    return empty;
  }
}

export function streamUrl(): string | null {
  if (MODE === 'pages' && !API_BASE) return null;
  const base = API_BASE || location.origin;
  return base.replace(/^http/, 'ws') + '/api/stream';
}

export function fetchStats(key: string, days: number) {
  return getJson<StatsSummary>(`${API_BASE}/api/stats?days=${days}`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: 'no-store',
  });
}

export function hit(evt: HitEvent) {
  if (IS_LOCAL || (MODE === 'pages' && !API_BASE)) return;
  try {
    const body = JSON.stringify(evt);
    const url = `${API_BASE}/api/hit`;
    if (!navigator.sendBeacon?.(url, new Blob([body], { type: 'text/plain' }))) {
      void fetch(url, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
    }
  } catch {
    /* ignore */
  }
}
