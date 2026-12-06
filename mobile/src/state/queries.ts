/**
 * TanStack Query client factory.
 *
 * - staleTime 3000: data older than 3 s is refetchable, so 5 s polling
 *   always shows current gateway truth.
 * - retry 1: transient network blips get one retry; persistent failures
 *   surface as errors fast (honest states beat spinners).
 * - refetchOnWindowFocus false: backgrounding is handled by polling + the
 *   native service; refetch storms on focus are noise (ADR-012).
 */

import { QueryClient } from '@tanstack/react-query';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 3000,
        retry: 1,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
