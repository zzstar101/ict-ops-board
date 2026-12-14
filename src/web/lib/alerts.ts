// 可选盯盘提醒：标签页未读计数 + 浏览器桌面通知（仅针对关注队伍异动、榜首易主、tbest 破纪录）
import type { LiveChange } from '../../shared/insights.ts';
import { createStore } from './store.ts';

const STORAGE_KEY = 'ict-ops:watch-alert:v1';

export interface WatchAlertConfig {
  enabled: boolean;
}

function readInitial(): WatchAlertConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { enabled: false };
    const parsed = JSON.parse(raw) as Partial<WatchAlertConfig>;
    return { enabled: Boolean(parsed?.enabled) };
  } catch {
    return { enabled: false };
  }
}

export const alertConfigStore = createStore<WatchAlertConfig>(typeof window !== 'undefined' ? readInitial() : { enabled: false });
export const unreadAlertStore = createStore<number>(0);

function persist(cfg: WatchAlertConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    /* ignore */
  }
}

export async function toggleWatchAlerts(): Promise<void> {
  const nextEnabled = !alertConfigStore.get().enabled;
  if (nextEnabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      /* ignore */
    }
  }
  const next = { enabled: nextEnabled };
  alertConfigStore.set(next);
  persist(next);
  if (!nextEnabled) unreadAlertStore.set(0);
}

export function clearUnreadAlerts() {
  if (unreadAlertStore.get() !== 0) unreadAlertStore.set(0);
}

export function notifyWatchChanges(changes: LiveChange[], starredKeys: Set<string>) {
  if (!alertConfigStore.get().enabled || !changes.length) return;
  const matched = changes.filter(
    (c) => c.kind === 'release' || c.kind === 'crown' || c.kind === 'tbest' || (c.teamKey && starredKeys.has(c.teamKey)),
  );
  if (!matched.length) return;

  unreadAlertStore.set((n) => Math.min(99, n + matched.length));

  if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState === 'hidden') {
    const first = matched[0]!;
    const title =
      first.kind === 'release'
        ? `📦 ${first.name}`
        : first.kind === 'tbest'
          ? `⚡ ${first.name}`
          : first.kind === 'crown'
            ? `👑 ${first.boardTitle} 榜首易主：${first.name}`
            : `★ 关注队伍异动：${first.name}`;
    const body =
      matched.length > 1
        ? `${first.detail || `${first.boardTitle} #${first.rank} · ${first.score.toFixed(2)} 分`}（共 ${matched.length} 条变动）`
        : first.detail || `${first.boardTitle} #${first.rank} · ${first.score.toFixed(2)} 分`;
    try {
      new Notification(title, { body, tag: 'ict-ops-board-watch' });
    } catch {
      /* ignore */
    }
  }
}
