/**
 * GET /api/v1/nodes/{id}/processes. Live cadence: the agent refreshes the
 * process scan on a slower cadence (default 5 s) and serves the cached
 * result on the fast tick — the screen shows `collected_at` honestly.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type { ProcessesResponse } from '../domain/types';
import { useLiveQuery } from './useLiveQuery';

export function useNodeProcesses(
  nodeId: string,
): UseQueryResult<ProcessesResponse> {
  const live = useLiveQuery();
  return useQuery({
    queryKey: ['processes', nodeId],
    queryFn: () => requireApi().getNodeProcesses(nodeId),
    ...live,
  });
}
