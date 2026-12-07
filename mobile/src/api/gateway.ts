/**
 * Typed gateway endpoints per docs/contracts/api-v1.md. Minimal validation:
 * every response must be an object with the envelope fields the contract
 * promises; anything else throws a GatewayError instead of rendering
 * half-parsed data. Metric fields stay nullable and are trusted as-is
 * (the contract's honesty policy already governs them).
 */

import type { AxiosInstance } from 'axios';
import type {
  AlertsResponse,
  DockerContainersResponse,
  DockerNodesResponse,
  DockerServicesResponse,
  HealthResponse,
  HistoryResponse,
  NetworkHistoryResponse,
  NodeDetail,
  NodeStatus,
  NodesResponse,
  OverviewResponse,
  ProcessesResponse,
  TelemetryPayload,
} from '../domain/types';

export class GatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayError';
  }
}

export type AlertStateFilter = 'open' | 'all';

export interface GatewayApi {
  getOverview(): Promise<OverviewResponse>;
  getNodes(): Promise<NodesResponse>;
  getNode(nodeId: string): Promise<NodeDetail>;
  getNodeProcesses(nodeId: string): Promise<ProcessesResponse>;
  getDockerNodes(): Promise<DockerNodesResponse>;
  getDockerServices(): Promise<DockerServicesResponse>;
  getDockerContainers(): Promise<DockerContainersResponse>;
  getHistoryCpu(nodeId: string, minutes: number): Promise<HistoryResponse>;
  getHistoryMemory(nodeId: string, minutes: number): Promise<HistoryResponse>;
  getHistoryNetwork(
    nodeId: string,
    minutes: number,
  ): Promise<NetworkHistoryResponse>;
  getAlerts(state: AlertStateFilter): Promise<AlertsResponse>;
  getHealth(): Promise<HealthResponse>;
}

const API_ROOT = '/api/v1';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function requireObject(data: unknown, what: string): Record<string, unknown> {
  if (!isObject(data)) {
    throw new GatewayError(
      `Malformed gateway response (${what}): expected a JSON object.`,
    );
  }
  return data;
}

function requireArray(
  data: unknown,
  key: string,
  what: string,
): unknown[] {
  const object = requireObject(data, what);
  const value = object[key];
  if (!Array.isArray(value)) {
    throw new GatewayError(
      `Malformed gateway response (${what}): missing "${key}" array.`,
    );
  }
  return value;
}

function requireString(
  data: Record<string, unknown>,
  key: string,
  what: string,
): string {
  const value = data[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw new GatewayError(
      `Malformed gateway response (${what}): missing "${key}" string.`,
    );
  }
  return value;
}

/** Accept `{key: [...]}` envelopes and (defensively) bare arrays. */
function arrayOf(data: unknown, key: string, what: string): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  return requireArray(data, key, what);
}

export function createGatewayApi(http: AxiosInstance): GatewayApi {
  async function get<T>(path: string, _what: string): Promise<T> {
    const response = await http.get<unknown>(path);
    return response.data as T;
  }

  function validatedNodes(data: unknown): NodeStatus[] {
    const nodes = arrayOf(data, 'nodes', 'GET /nodes').map((raw) => {
      const object = requireObject(raw, 'node entry');
      const nodeId = requireString(object, 'node_id', 'node entry');
      return {
        node_id: nodeId,
        hostname: asStringOrNull(object.hostname),
        status: asStatusValue(object.status),
        freshness: asFreshnessOrNull(object.freshness),
        registered_at: asStringOrNull(object.registered_at),
        last_telemetry_at: asStringOrNull(object.last_telemetry_at),
        age_seconds: asNumberOrNull(object.age_seconds),
        agent_version: asStringOrNull(object.agent_version),
        capabilities: asStringArrayOrNull(object.capabilities),
      } satisfies NodeStatus;
    });
    return nodes;
  }

  return {
    getOverview: async () => {
      const data: unknown = await get(`${API_ROOT}/overview`, 'GET /overview');
      const object = requireObject(data, 'GET /overview');
      requireString(object, 'gateway_time', 'GET /overview');
      const clusterObject = requireObject(
        object.cluster,
        'GET /overview cluster',
      );
      const nodes = requireArray(object, 'nodes', 'GET /overview');
      return {
        gateway_time: object.gateway_time as string,
        cluster: {
          swarm: asBooleanOrNull(clusterObject.swarm),
          manager_count: asNumberOrNull(clusterObject.manager_count),
          node_count: asNumberOrNull(clusterObject.node_count),
          nodes_ready: asNumberOrNull(clusterObject.nodes_ready),
        },
        nodes: nodes.map((raw) => {
          const entry = requireObject(raw, 'overview node entry');
          requireString(entry, 'node_id', 'overview node entry');
          return {
            node_id: entry.node_id as string,
            hostname: asStringOrNull(entry.hostname),
            status: asStatusValue(entry.status),
            freshness: asFreshnessOrNull(entry.freshness),
            last_telemetry_at: asStringOrNull(entry.last_telemetry_at),
            age_seconds: asNumberOrNull(entry.age_seconds),
            cpu_percent: asNumberOrNull(entry.cpu_percent),
            memory_used_percent: asNumberOrNull(entry.memory_used_percent),
            temperature_celsius: asNumberOrNull(entry.temperature_celsius),
            rx_bytes_per_second: asNumberOrNull(entry.rx_bytes_per_second),
            tx_bytes_per_second: asNumberOrNull(entry.tx_bytes_per_second),
            uptime_seconds: asNumberOrNull(entry.uptime_seconds),
            docker_node_role: asDockerRole(entry.docker_node_role),
            ollama_available: asBooleanOrNull(entry.ollama_available),
          };
        }),
      } satisfies OverviewResponse;
    },

    getNodes: async () => {
      const data: unknown = await get(`${API_ROOT}/nodes`, 'GET /nodes');
      const object = isObject(data) ? data : {};
      return {
        received_at: asStringOrNull(object.received_at),
        nodes: validatedNodes(data),
      } satisfies NodesResponse;
    },

    getNode: async (nodeId: string) => {
      const data: unknown = await get(
        `${API_ROOT}/nodes/${encodeURIComponent(nodeId)}`,
        'GET /nodes/{id}',
      );
      const object = requireObject(data, 'GET /nodes/{id}');
      requireString(object, 'node_id', 'GET /nodes/{id}');
      const nodes = validatedNodes([object]);
      const node = nodes[0];
      return {
        ...node,
        snapshot: isObject(object.snapshot)
          ? (object.snapshot as unknown as TelemetryPayload)
          : null,
      } satisfies NodeDetail;
    },

    getNodeProcesses: async (nodeId: string) => {
      const data: unknown = await get(
        `${API_ROOT}/nodes/${encodeURIComponent(nodeId)}/processes`,
        'GET /nodes/{id}/processes',
      );
      const object = requireObject(
        data,
        'GET /nodes/{id}/processes',
      );
      const summary = isObject(object.process_summary)
        ? object.process_summary
        : null;
      return {
        process_summary: summary as ProcessesResponse['process_summary'],
        collected_at: asStringOrNull(object.collected_at),
      } satisfies ProcessesResponse;
    },

    getDockerNodes: async () => {
      const data: unknown = await get(
        `${API_ROOT}/docker/nodes`,
        'GET /docker/nodes',
      );
      const nodes = arrayOf(data, 'nodes', 'GET /docker/nodes').map((raw) => {
        const object = isObject(raw) ? raw : {};
        return {
          node_id: asStringOrNull(object.node_id),
          hostname: asStringOrNull(object.hostname),
          swarm_node_id: asStringOrNull(object.swarm_node_id),
          swarm_node_state: asStringOrNull(object.swarm_node_state),
          node_role: asDockerRole(object.node_role),
          node_availability: asDockerAvailability(object.node_availability),
          manager_status: asManagerStatus(object.manager_status),
          engine_version: asStringOrNull(object.engine_version),
        };
      });
      return { nodes } satisfies DockerNodesResponse;
    },

    getDockerServices: async () => {
      const data: unknown = await get(
        `${API_ROOT}/docker/services`,
        'GET /docker/services',
      );
      const services = arrayOf(
        data,
        'services',
        'GET /docker/services',
      ).map((raw) => {
        const object = isObject(raw) ? raw : {};
        return {
          id: asStringOrNull(object.id),
          name: asStringOrNull(object.name),
          image: asStringOrNull(object.image),
          mode: asStringOrNull(object.mode),
          desired_replicas: asNumberOrNull(object.desired_replicas),
          running_replicas: asNumberOrNull(object.running_replicas),
        };
      });
      return { services } satisfies DockerServicesResponse;
    },

    getDockerContainers: async () => {
      const data: unknown = await get(
        `${API_ROOT}/docker/containers`,
        'GET /docker/containers',
      );
      const containers = arrayOf(
        data,
        'containers',
        'GET /docker/containers',
      ).map((raw) => {
        const object = isObject(raw) ? raw : {};
        return {
          node_id: asStringOrNull(object.node_id),
          id: asStringOrNull(object.id),
          name: asStringOrNull(object.name),
          image: asStringOrNull(object.image),
          state: asStringOrNull(object.state),
          status: asStringOrNull(object.status),
          created: asStringOrNull(object.created),
          health: asStringOrNull(object.health),
          restart_count: asNumberOrNull(object.restart_count),
          cpu_percent: asNumberOrNull(object.cpu_percent),
          memory_used_bytes: asNumberOrNull(object.memory_used_bytes),
        };
      });
      return { containers } satisfies DockerContainersResponse;
    },

    getHistoryCpu: async (nodeId, minutes) => {
      const data: unknown = await get(
        `${API_ROOT}/history/cpu?node_id=${encodeURIComponent(nodeId)}&minutes=${minutes}`,
        'GET /history/cpu',
      );
      return {
        samples: arrayOf(data, 'samples', 'GET /history/cpu') as HistoryResponse['samples'],
      } satisfies HistoryResponse;
    },

    getHistoryMemory: async (nodeId, minutes) => {
      const data: unknown = await get(
        `${API_ROOT}/history/memory?node_id=${encodeURIComponent(nodeId)}&minutes=${minutes}`,
        'GET /history/memory',
      );
      return {
        samples: arrayOf(
          data,
          'samples',
          'GET /history/memory',
        ) as HistoryResponse['samples'],
      } satisfies HistoryResponse;
    },

    getHistoryNetwork: async (nodeId, minutes) => {
      const data: unknown = await get(
        `${API_ROOT}/history/network?node_id=${encodeURIComponent(nodeId)}&minutes=${minutes}`,
        'GET /history/network',
      );
      return {
        samples: arrayOf(
          data,
          'samples',
          'GET /history/network',
        ) as NetworkHistoryResponse['samples'],
      } satisfies NetworkHistoryResponse;
    },

    getAlerts: async (state: AlertStateFilter) => {
      const data: unknown = await get(
        `${API_ROOT}/alerts?state=${state}`,
        'GET /alerts',
      );
      return {
        alerts: arrayOf(data, 'alerts', 'GET /alerts') as AlertsResponse['alerts'],
      } satisfies AlertsResponse;
    },

    getHealth: async () => {
      const data: unknown = await get(`${API_ROOT}/health`, 'GET /health');
      const object = requireObject(data, 'GET /health');
      requireString(object, 'status', 'GET /health');
      return {
        status: object.status as string,
        gateway_time: asStringOrNull(object.gateway_time),
        uptime_seconds: asNumberOrNull(object.uptime_seconds),
      } satisfies HealthResponse;
    },
  };
}

// ---------------------------------------------------------------------------
// Lenient field coercers (unknown → typed nullable). Unparseable metric
// values become null — never 0, never NaN.
// ---------------------------------------------------------------------------

export function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function asBooleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function asStringArrayOrNull(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  return value.filter((item): item is string => typeof item === 'string');
}

function asFreshnessOrNull(
  value: unknown,
): 'live' | 'delayed' | 'stale' | null {
  if (value === 'live') return 'live';
  if (value === 'delayed') return 'delayed';
  if (value === 'stale') return 'stale';
  return null;
}

function asStatusValue(value: unknown): NodeStatus['status'] {
  if (value === 'online') return 'online';
  if (value === 'delayed') return 'delayed';
  if (value === 'offline') return 'offline';
  if (value === 'degraded') return 'degraded';
  // Unknown status words are rendered honestly as "unknown", never guessed.
  return 'unknown';
}

function asDockerRole(value: unknown): 'manager' | 'worker' | null {
  if (value === 'manager') return 'manager';
  if (value === 'worker') return 'worker';
  return null;
}

function asDockerAvailability(
  value: unknown,
): 'active' | 'drain' | 'pause' | null {
  if (value === 'active') return 'active';
  if (value === 'drain') return 'drain';
  if (value === 'pause') return 'pause';
  return null;
}

function asManagerStatus(value: unknown): 'leader' | 'reachable' | null {
  if (value === 'leader') return 'leader';
  if (value === 'reachable') return 'reachable';
  return null;
}
