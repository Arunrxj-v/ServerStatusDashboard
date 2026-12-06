/**
 * Docker aggregate routes. 3× the live cadence: the gateway's docker stats
 * come from a cached slow-cadence agent scan, so polling faster adds noise
 * without adding truth.
 */

import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { requireApi } from '../api/context';
import type {
  DockerContainersResponse,
  DockerNodesResponse,
  DockerServicesResponse,
} from '../domain/types';
import { useLiveQuery } from './useLiveQuery';

export function useDockerNodes(): UseQueryResult<DockerNodesResponse> {
  const live = useLiveQuery({ intervalMultiplier: 3 });
  return useQuery({
    queryKey: ['docker-nodes'],
    queryFn: () => requireApi().getDockerNodes(),
    ...live,
  });
}

export function useDockerServices(): UseQueryResult<DockerServicesResponse> {
  const live = useLiveQuery({ intervalMultiplier: 3 });
  return useQuery({
    queryKey: ['docker-services'],
    queryFn: () => requireApi().getDockerServices(),
    ...live,
  });
}

export function useDockerContainers(): UseQueryResult<DockerContainersResponse> {
  const live = useLiveQuery({ intervalMultiplier: 3 });
  return useQuery({
    queryKey: ['docker-containers'],
    queryFn: () => requireApi().getDockerContainers(),
    ...live,
  });
}
