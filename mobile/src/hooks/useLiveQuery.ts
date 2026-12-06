/**
 * Shared options for live TanStack Query hooks.
 *
 * Polling cadences follow the data contracts:
 * - overview/nodes/node detail: every `pollIntervalSeconds` (default 5 s,
 *   ADR-012 REST polling).
 * - docker: 3× the live cadence — gateway docker stats come from a cached
 *   slow-cadence scan, so polling faster would be dishonest noise.
 * - alerts: 2× the live cadence (server-side alert engine).
 */

import { useSession } from '../state/session';
import { useSettings } from '../state/settings';

export interface LiveQueryOptions {
  /** Multiplier on the user's live poll interval. */
  intervalMultiplier?: number;
}

export function useLiveQuery({ intervalMultiplier = 1 }: LiveQueryOptions = {}) {
  const connected = useSession((state) => state.connected);
  const pollSeconds = useSettings((state) => state.pollIntervalSeconds);
  return {
    enabled: connected,
    refetchInterval: pollSeconds * 1000 * intervalMultiplier,
  };
}
