/**
 * History routes (10 s downsampled samples, ADR-014). Ranges are minutes;
 * the gateway clamps to [5, 4320] (3 days max) — 7d is therefore NOT
 * offered anywhere in the app.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type { HistoryResponse, NetworkHistoryResponse } from '../domain/types';
import { useSession } from '../state/session';

/** 1h / 6h / 24h / 3d (4320 min is the gateway's hard maximum). */
export const HISTORY_RANGE_OPTIONS = [
  { minutes: 60, label: '1h' },
  { minutes: 360, label: '6h' },
  { minutes: 1440, label: '24h' },
  { minutes: 4320, label: '3d' },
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
