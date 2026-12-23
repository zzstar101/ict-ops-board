import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { diffSnapshots, type LiveChange } from '../../shared/insights.ts';
import type { Snapshot, StreamHeartbeat } from '../../shared/types.ts';
import { clearUnreadAlerts, notifyWatchChanges } from './alerts.ts';
import { fetchSnapshot, streamUrl, type SnapshotResult } from './api.ts';
import { MODE } from './config.ts';
import { getStarKeys } from './stars.ts';
import { createStore } from './store.ts';

export type StreamState = 'connecting' | 'open' | 'off';

export interface LiveValue {
  data: SnapshotResult | undefined;
  error: Error | null;
  isFetching: boolean;
  stream: StreamState;
  lastCheckedAt: number | null;
  refresh: () => void;
}

const LiveContext = createContext<LiveValue | null>(null);

export const useLive = () => {
  const v = use(LiveContext);
  if (!v) throw new Error('useLive outside LiveProvider');
  return v;
};

export const changesStore = createStore<LiveChange[]>([]);
export const CHANGE_TTL_MS = 30 * 60_000;

const QUERY_KEY = ['ict-snapshot'];
const MAX_BACKOFF_MS = 30_000;

type DecodedFrame = { kind: 'heartbeat'; hb: StreamHeartbeat } | { kind: 'snapshot'; snap: Snapshot };

async function decodeFrame(data: ArrayBuffer | string): Promise<DecodedFrame> {
  if (typeof data === 'string') {
    const parsed = JSON.parse(data) as Partial<StreamHeartbeat> & Partial<Snapshot>;
    if (parsed.type === 'heartbeat' && typeof parsed.at === 'number') {
      return { kind: 'heartbeat', hb: parsed as StreamHeartbeat };
    }
    return { kind: 'snapshot', snap: parsed as Snapshot };
  }
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
  return { kind: 'snapshot', snap: (await new Response(stream).json()) as Snapshot };
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [stream, setStream] = useState<StreamState>('off');
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const lastCheckedRef = useRef<number>(0);
  const forceNext = useRef(false);

  const markChecked = useCallback((ts: number) => {
    lastCheckedRef.current = ts;
    setLastCheckedAt(ts);
  }, []);

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const force = forceNext.current;
      forceNext.current = false;
      const res = await fetchSnapshot(force);
      markChecked(res.receivedAt);
      return res;
    },
    // WS 正常连接时完全依赖 30s 推送/心跳（下方 watchdog 兜底），不再冗余轮询 /api/snapshot；断连时每 30s 轮询
    refetchInterval: (q) => {
      if (q.state.data?.source === 'static') return 60_000;
      return stream === 'open' ? false : 30_000;
    },
    refetchIntervalInBackground: true,
    staleTime: 10_000,
    retry: 2,
    retryDelay: (n) => Math.min(8_000, 1_000 * 2 ** n),
    structuralSharing: false,
  });

  // WS 静默看门狗：在线但连续 >95s 未收到任何心跳/快照帧时，自动触发一次 HTTP 补拉
  useEffect(() => {
    if (stream !== 'open') return;
    const id = setInterval(() => {
      if (lastCheckedRef.current > 0 && Date.now() - lastCheckedRef.current > 95_000) {
        void qc.invalidateQueries({ queryKey: QUERY_KEY });
      }
    }, 30_000);
    return () => clearInterval(id);
  }, [stream, qc]);

  useEffect(() => {
    const wsUrl = streamUrl();
    if (!wsUrl || typeof WebSocket === 'undefined' || typeof DecompressionStream === 'undefined') return;
    let ws: WebSocket | null = null;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const ac = new AbortController();

    const connect = () => {
      timer = undefined;
      if (disposed || ws) return;
      setStream('connecting');
      const socket = new WebSocket(wsUrl);
      ws = socket;
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        if (ws !== socket) return;
        tries = 0;
        setStream('open');
      };
      socket.onmessage = async (ev) => {
        try {
          const decoded = await decodeFrame(ev.data as ArrayBuffer | string);
          if (decoded.kind === 'heartbeat') {
            markChecked(decoded.hb.at);
            return;
          }
          const snap = decoded.snap;
          const now = Date.now();
          markChecked(now);
          const cur = qc.getQueryData<SnapshotResult>(QUERY_KEY);
          if (cur && Date.parse(snap.generatedAt) < Date.parse(cur.snap.generatedAt)) return;
          qc.setQueryData<SnapshotResult>(QUERY_KEY, { snap, source: 'push', receivedAt: now });
        } catch (err) {
          console.warn('[stream] bad frame', err);
        }
      };
      socket.onclose = () => {
        if (ws === socket) ws = null;
        if (disposed) return;
        setStream('off');
        // 不再永久放弃重连：采用有上限指数退避（1.5s → 3s → 6s → 12s → 24s → 30s），保证休眠/切网/失焦后自愈
        tries += 1;
        const delay = Math.min(MAX_BACKOFF_MS, 1_500 * 2 ** Math.min(tries - 1, 5));
        clearTimeout(timer);
        timer = setTimeout(connect, delay);
      };
      socket.onerror = () => {
        try {
          socket.close();
        } catch {
          /* ignore */
        }
      };
    };

    const ensureConnected = (clearUnread: boolean) => {
      if (clearUnread) clearUnreadAlerts();
      // 浏览器切回前台 / 获得焦点 / 网络恢复时：若 WS 已断则立即重连，且若超过 40 秒未收到帧则立刻补拉一次
      if (!ws) {
        clearTimeout(timer);
        timer = undefined;
        tries = 0;
        connect();
      }
      if (lastCheckedRef.current > 0 && Date.now() - lastCheckedRef.current > 40_000) {
        void qc.invalidateQueries({ queryKey: QUERY_KEY });
      }
    };

    const onVis = () => {
      if (document.visibilityState === 'visible') ensureConnected(true);
      // 注意：切到 hidden / 失焦时不再主动断开 WS，让副屏挂机、后台标签页与盯盘提醒持续接收推送
    };
    const onFocus = () => ensureConnected(true);
    const onOnline = () => ensureConnected(false);

    timer = setTimeout(connect, 0);
    document.addEventListener('visibilitychange', onVis, { signal: ac.signal });
    window.addEventListener('focus', onFocus, { signal: ac.signal });
    window.addEventListener('online', onOnline, { signal: ac.signal });
    return () => {
      disposed = true;
      clearTimeout(timer);
      ac.abort();
      ws?.close();
    };
  }, [qc, markChecked]);

  const prevSnap = useRef<Snapshot | null>(null);
  const snap = query.data?.snap;
  useEffect(() => {
    if (!snap) return;
    const prev = prevSnap.current;
    if (prev && Date.parse(snap.generatedAt) <= Date.parse(prev.generatedAt)) return;
    prevSnap.current = snap;
    if (!prev) return;
    const now = Date.now();
    const changes = diffSnapshots(prev, snap, now);
    if (!changes.length) return;
    changesStore.set((list) => [...changes, ...list.filter((c) => now - c.detectedAt < 6 * 3600_000)].slice(0, 400));
    notifyWatchChanges(changes, new Set(getStarKeys()));
  }, [snap]);

  const refresh = useCallback(() => {
    forceNext.current = MODE !== 'pages';
    void qc.invalidateQueries({ queryKey: QUERY_KEY });
  }, [qc]);

  const value = useMemo<LiveValue>(
    () => ({ data: query.data, error: query.error, isFetching: query.isFetching, stream, lastCheckedAt, refresh }),
    [query.data, query.error, query.isFetching, stream, lastCheckedAt, refresh],
  );
  return <LiveContext value={value}>{children}</LiveContext>;
}
