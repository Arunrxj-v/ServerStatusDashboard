/**
 * Ticking clock for receipt-based freshness. Freshness must be recomputed at
 * render time from the receipt epoch (ADR-005) — when gateway updates stop,
 * the chips must honestly roll to "delayed"/"stale" on their own.
 */

import { useEffect, useState } from 'react';

/** Re-renders the caller with a fresh `Date.now()` every `intervalMs`. */
export function useNow(intervalMs = 5000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => {
      clearInterval(id);
    };
  }, [intervalMs]);

  return nowMs;
}
