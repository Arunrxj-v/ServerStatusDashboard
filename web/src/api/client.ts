import type {
  AlertsResponse,
  ApiErrorEnvelope,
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

export class ApiError extends Error {
  status: number;
  code: string;
  detail: unknown;

  constructor(status: number, code: string, message: string, detail: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

function emitUnauthorized() {
  for (const listener of unauthorizedListeners) listener();
}

function parseEnvelope(text: string): ApiErrorEnvelope | null {
  try {
    return text ? (JSON.parse(text) as ApiErrorEnvelope) : null;
  } catch {
    return null;
  }
}

async function request<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    headers?: Record<string, string>;
    body?: unknown;
    signal?: AbortSignal;
    emitUnauthorized?: boolean;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options.headers,
  };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';

  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method || 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK_ERROR', 'The dashboard server is unreachable.');
  }

  const text = await response.text();
  if (!response.ok) {
    const envelope = parseEnvelope(text);
    const error = new ApiError(
      response.status,
      envelope?.error?.code || `HTTP_${response.status}`,
      envelope?.error?.message || `Request failed with status ${response.status}.`,
      envelope?.error?.detail ?? null,
    );
    if (response.status === 401 && options.emitUnauthorized !== false) {
      emitUnauthorized();
    }
    throw error;
  }

  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(502, 'INVALID_RESPONSE', 'The server returned invalid JSON.');
  }
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

const API = '/api/v1';

export const api = {
  getSession(signal?: AbortSignal): Promise<SessionInfo> {
    return request<SessionInfo>('/api/session', {
      signal,
      emitUnauthorized: false,
    });
  },

  login(signal?: AbortSignal): Promise<SessionInfo> {
    return request<SessionInfo>('/api/session', {
      method: 'POST',
      headers: { 'X-Requested-With': 'homelab-dashboard' },
      signal,
      emitUnauthorized: false,
    });
  },

  async logout(signal?: AbortSignal): Promise<void> {
    await request<void>('/api/session/logout', {
      method: 'POST',
      headers: { 'X-Requested-With': 'homelab-dashboard' },
      signal,
      emitUnauthorized: false,
    });
  },

  getHealth(signal?: AbortSignal): Promise<HealthResponse> {
    return request<HealthResponse>(`${API}/health`, { signal, emitUnauthorized: false });
  },

  getOverview(signal?: AbortSignal): Promise<OverviewResponse> {
    return request<OverviewResponse>(`${API}/overview`, { signal });
  },

  getNodes(signal?: AbortSignal): Promise<NodesResponse> {
    return request<NodesResponse>(`${API}/nodes`, { signal });
  },

  getNode(nodeId: string, signal?: AbortSignal): Promise<NodeDetail> {
    return request<NodeDetail>(`${API}/nodes/${encodeURIComponent(nodeId)}`, { signal });
  },

  getNodeProcesses(nodeId: string, signal?: AbortSignal): Promise<ProcessesResponse> {
    return request<ProcessesResponse>(
      `${API}/nodes/${encodeURIComponent(nodeId)}/processes`,
      { signal },
    );
  },

  getHistoryCpu(nodeId: string, minutes: number, signal?: AbortSignal): Promise<HistoryResponse> {
    return request<HistoryResponse>(
      `${API}/history/cpu${query({ node_id: nodeId, minutes })}`,
      { signal },
    );
  },

  getHistoryMemory(
    nodeId: string,
    minutes: number,
    signal?: AbortSignal,
  ): Promise<HistoryResponse> {
    return request<HistoryResponse>(
      `${API}/history/memory${query({ node_id: nodeId, minutes })}`,
      { signal },
    );
  },

  getHistoryNetwork(
    nodeId: string,
    minutes: number,
    signal?: AbortSignal,
  ): Promise<NetworkHistoryResponse> {
    return request<NetworkHistoryResponse>(
      `${API}/history/network${query({ node_id: nodeId, minutes })}`,
      { signal },
    );
  },

  getAlerts(state: 'open' | 'all', signal?: AbortSignal): Promise<AlertsResponse> {
    return request<AlertsResponse>(`${API}/alerts${query({ state })}`, { signal });
  },

  getDockerNodes(signal?: AbortSignal): Promise<DockerNodesResponse> {
    return request<DockerNodesResponse>(`${API}/docker/nodes`, { signal });
  },

  getDockerServices(signal?: AbortSignal): Promise<DockerServicesResponse> {
    return request<DockerServicesResponse>(`${API}/docker/services`, { signal });
  },

  getDockerContainers(signal?: AbortSignal): Promise<DockerContainersResponse> {
    return request<DockerContainersResponse>(`${API}/docker/containers`, { signal });
  },
};
