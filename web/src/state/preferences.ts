import { useSyncExternalStore } from 'react';

const KEY = 'homelab.pollingSeconds';
export const POLL_OPTIONS = [10, 15, 30] as const;
const listeners = new Set<() => void>();

function read(): number {
  try {
    const value = Number(window.localStorage.getItem(KEY));
    return (POLL_OPTIONS as readonly number[]).includes(value) ? value : 15;
  } catch {
    return 15;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function setPollingSeconds(value: number): void {
  const safe = (POLL_OPTIONS as readonly number[]).includes(value) ? value : 15;
  try {
    window.localStorage.setItem(KEY, String(safe));
  } catch {
    // Private browsing/storage denial keeps the in-memory default.
  }
  for (const listener of listeners) listener();
}

export function usePollingSeconds(): number {
  return useSyncExternalStore(subscribe, read, () => 15);
}
