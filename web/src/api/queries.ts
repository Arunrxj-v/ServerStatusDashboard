import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import { api, ApiError } from './client';
import type {
  AlertsResponse,
  DockerContainersResponse,
  DockerNodesResponse,
  DockerServicesResponse,
  HealthResponse,
  HistoryResponse,
  NetworkHistoryResponse,
  NodeDetail,
  NodesResponse,
  OverviewResponse,
  ProcessesResponse,
  SessionInfo,
} from './types';
import { useLive } from '../live/context';
import { usePollingSeconds } from '../state/preferences';

function retry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError) {
    if ([401, 403, 404].includes(error.status)) return false;
    if (error.status >= 400 && error.status < 500) return false;
  }
  return failureCount < 1;
}

function useFallbackInterval(connectedInterval: number): number {
  const { state } = useLive();
  const pollingSeconds = usePollingSeconds();
  return state === 'connected' ? connectedInterval : pollingSeconds * 1000;
}

export function useSessionQuery(): UseQueryResult<SessionInfo, Error> {
  return useQuery<SessionInfo, Error>({
    queryKey: ['session'],
    queryFn: ({ signal }) => api.getSession(signal),
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useHealth(): UseQueryResult<HealthResponse, Error> {
  return useQuery<HealthResponse, Error>({
    queryKey: ['health'],
    queryFn: ({ signal }) => api.getHealth(signal),
    retry,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

export function useOverview(): UseQueryResult<OverviewResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<OverviewResponse, Error>({
    queryKey: ['overview'],
    queryFn: ({ signal }) => api.getOverview(signal),
    retry,
    staleTime: 5_000,
    refetchInterval: interval,
  });
}

export function useNodes(): UseQueryResult<NodesResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<NodesResponse, Error>({
    queryKey: ['nodes'],
    queryFn: ({ signal }) => api.getNodes(signal),
    retry,
    staleTime: 5_000,
    refetchInterval: interval,
  });
}

export function useNode(nodeId: string | null): UseQueryResult<NodeDetail, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<NodeDetail, Error>({
    queryKey: ['node', nodeId],
    queryFn: ({ signal }) => api.getNode(nodeId as string, signal),
    enabled: Boolean(nodeId),
    retry,
    staleTime: 5_000,
    refetchInterval: interval,
  });
}

export function useNodeProcesses(nodeId: string | null): UseQueryResult<ProcessesResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<ProcessesResponse, Error>({
    queryKey: ['processes', nodeId],
    queryFn: ({ signal }) => api.getNodeProcesses(nodeId as string, signal),
    enabled: Boolean(nodeId),
    retry,
    staleTime: 10_000,
    refetchInterval: interval,
  });
}

export function useCpuHistory(
  nodeId: string | null,
  minutes: number,
): UseQueryResult<HistoryResponse, Error> {
  return useQuery<HistoryResponse, Error>({
    queryKey: ['history', 'cpu', nodeId, minutes],
    queryFn: ({ signal }) => api.getHistoryCpu(nodeId as string, minutes, signal),
    enabled: Boolean(nodeId),
    retry,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useMemoryHistory(
  nodeId: string | null,
  minutes: number,
): UseQueryResult<HistoryResponse, Error> {
  return useQuery<HistoryResponse, Error>({
    queryKey: ['history', 'memory', nodeId, minutes],
    queryFn: ({ signal }) => api.getHistoryMemory(nodeId as string, minutes, signal),
    enabled: Boolean(nodeId),
    retry,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useNetworkHistory(
  nodeId: string | null,
  minutes: number,
): UseQueryResult<NetworkHistoryResponse, Error> {
  return useQuery<NetworkHistoryResponse, Error>({
    queryKey: ['history', 'network', nodeId, minutes],
    queryFn: ({ signal }) => api.getHistoryNetwork(nodeId as string, minutes, signal),
    enabled: Boolean(nodeId),
    retry,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function useAlerts(state: 'open' | 'all'): UseQueryResult<AlertsResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<AlertsResponse, Error>({
    queryKey: ['alerts', state],
    queryFn: ({ signal }) => api.getAlerts(state, signal),
    retry,
    staleTime: 10_000,
    refetchInterval: interval,
  });
}

export function useDockerNodes(): UseQueryResult<DockerNodesResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<DockerNodesResponse, Error>({
    queryKey: ['docker', 'nodes'],
    queryFn: ({ signal }) => api.getDockerNodes(signal),
    retry,
    staleTime: 10_000,
    refetchInterval: interval,
  });
}

export function useDockerServices(): UseQueryResult<DockerServicesResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<DockerServicesResponse, Error>({
    queryKey: ['docker', 'services'],
    queryFn: ({ signal }) => api.getDockerServices(signal),
    retry,
    staleTime: 10_000,
    refetchInterval: interval,
  });
}

export function useDockerContainers(): UseQueryResult<DockerContainersResponse, Error> {
  const interval = useFallbackInterval(60_000);
  return useQuery<DockerContainersResponse, Error>({
    queryKey: ['docker', 'containers'],
    queryFn: ({ signal }) => api.getDockerContainers(signal),
    retry,
    staleTime: 10_000,
    refetchInterval: interval,
  });
}
