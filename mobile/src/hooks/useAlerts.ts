/**
 * GET /api/v1/alerts?state=open|all. 2× the live cadence — alerts are
 * evaluated server-side by the gateway's alert engine.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type { AlertStateFilter } from '../api/gateway';
import type { AlertsResponse } from '../domain/types';
import { useLiveQuery } from './useLiveQuery';

export function useAlerts(
  state: AlertStateFilter,
): UseQueryResult<AlertsResponse> {
  const live = useLiveQuery({ intervalMultiplier: 2 });
  return useQuery({
    queryKey: ['alerts', state],
    queryFn: () => requireApi().getAlerts(state),
    ...live,
  });
}
