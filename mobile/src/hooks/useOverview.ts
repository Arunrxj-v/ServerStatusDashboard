/** GET /api/v1/overview — the home-screen payload (live, 5 s polling). */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type { OverviewResponse } from '../domain/types';
import { useLiveQuery } from './useLiveQuery';

export function useOverview(): UseQueryResult<OverviewResponse> {
  const live = useLiveQuery();
  return useQuery({
    queryKey: ['overview'],
    queryFn: () => requireApi().getOverview(),
    ...live,
  });
}
