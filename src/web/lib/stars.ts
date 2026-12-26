import { useMemo } from 'react';
import { createStore } from './store.ts';

const STORAGE_KEY = 'ict-ops:stars:v1';

function readInitial(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 40) : [];
  } catch {
    return [];
  }
}

const starsStore = createStore<string[]>(typeof window !== 'undefined' ? readInitial() : []);

export const getStarKeys = () => starsStore.get();

function persist(list: string[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function toggleStarKey(teamKey: string): boolean {
  if (!teamKey) return false;
  let added = false;
  starsStore.set((prev) => {
    const exists = prev.includes(teamKey);
    added = !exists;
    const next = exists ? prev.filter((k) => k !== teamKey) : [teamKey, ...prev].slice(0, 40);
    persist(next);
    return next;
  });
  return added;
}

export function addStarKeys(teamKeys: string[]): number {
  let added = 0;
  starsStore.set((prev) => {
    const set = new Set(prev);
    const fresh = teamKeys.filter((k) => k && !set.has(k));
    added = fresh.length;
    if (!added) return prev;
    const next = [...fresh, ...prev].slice(0, 40);
    persist(next);
    return next;
  });
  return added;
}

export function removeStarKeys(teamKeys: string[]): number {
  const drop = new Set(teamKeys);
  let removed = 0;
  starsStore.set((prev) => {
    const next = prev.filter((k) => !drop.has(k));
    removed = prev.length - next.length;
    if (!removed) return prev;
    persist(next);
    return next;
  });
  return removed;
}

export function clearStars() {
  starsStore.set([]);
  persist([]);
}

export function useStars() {
  const keys = starsStore.use();
  const set = useMemo(() => new Set(keys), [keys]);
  return useMemo(
    () => ({
      keys,
      set,
      isStarred: (teamKey: string) => set.has(teamKey),
      toggle: toggleStarKey,
      addMany: addStarKeys,
      removeMany: removeStarKeys,
      clear: clearStars,
    }),
    [keys, set],
  );
}
