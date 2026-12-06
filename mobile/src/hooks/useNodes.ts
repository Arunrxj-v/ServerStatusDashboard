/**
 * GET /api/v1/nodes and GET /api/v1/nodes/{id}. Both are live surfaces —
 * node status/freshness transitions must appear within seconds.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type { NodeDetail, NodesResponse } from '../domain/types';
import { useLiveQuery } from './useLiveQuery';

export function useNodes(): UseQueryResult<NodesResponse> {
  const live = useLiveQuery();
  return useQuery({
    queryKey: ['nodes'],
    queryFn: () => requireApi().getNodes(),
    ...live,
  });
}

export function useNodeDetail(nodeId: string): UseQueryResult<NodeDetail> {
  const live = useLiveQuery();
  return useQuery({
    queryKey: ['node', nodeId],
    queryFn: () => requireApi().getNode(nodeId),
    ...live,
  });
}
