/**
 * History routes (10 s downsampled samples, ADR-014). Ranges are minutes.
 * The gateway clamps requests to its configured HISTORY_MINUTES_MAX (default
 * 4320 = 3 days, 30-day retention). The app offers 7d because deployments may
 * raise that limit; the Analytics screen explicitly reports when the gateway
 * returned less than the requested span instead of pretending it is 7 days.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type { HistoryResponse, NetworkHistoryResponse } from '../domain/types';
import { useSession } from '../state/session';

/** 1h / 6h / 24h / 7d (the gateway may clamp the last range). */
export const HISTORY_RANGE_OPTIONS = [
  { minutes: 60, label: '1h' },
  { minutes: 360, label: '6h' },
  { minutes: 1440, label: '24h' },
  { minutes: 10080, label: '7d' },
] as const;

export type HistoryRangeMinutes = (typeof HISTORY_RANGE_OPTIONS)[number]['minutes'];

function useHistoryConnection() {
  const connected = useSession((state) => state.connected);
  return {
    enabled: connected,
    refetchInterval: 60_000,
    staleTime: 30_000,
  };
}

export function useHistoryCpu(
  nodeId: string,
  minutes: number,
): UseQueryResult<HistoryResponse> {
  const options = useHistoryConnection();
  return useQuery({
    queryKey: ['history-cpu', nodeId, minutes],
    queryFn: () => requireApi().getHistoryCpu(nodeId, minutes),
    ...options,
  });
}

export function useHistoryMemory(
  nodeId: string,
  minutes: number,
): UseQueryResult<HistoryResponse> {
  const options = useHistoryConnection();
  return useQuery({
    queryKey: ['history-memory', nodeId, minutes],
    queryFn: () => requireApi().getHistoryMemory(nodeId, minutes),
    ...options,
  });
}

export function useHistoryNetwork(
  nodeId: string,
  minutes: number,
): UseQueryResult<NetworkHistoryResponse> {
  const options = useHistoryConnection();
  return useQuery({
    queryKey: ['history-network', nodeId, minutes],
    queryFn: () => requireApi().getHistoryNetwork(nodeId, minutes),
    ...options,
  });
}
