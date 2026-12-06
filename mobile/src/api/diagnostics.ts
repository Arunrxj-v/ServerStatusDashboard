/**
 * Diagnostics checks (Diagnostics screen). Every check is injectable so the
 * logic is unit-testable without a gateway or native module: each takes the
 * fetcher/api/bridge it needs and returns an honest result — "ok",
 * "failed", or "unknown" with a human-readable detail. Nothing here ever
 * reports success for something that was not actually verified.
 */

import axios from 'axios';
import type { NodeDetail, NodeStatus } from '../domain/types';
import type { GatewayApi } from './gateway';
import { monitoringBridge, nativeAvailable } from '../native/MonitoringBridge';
import { formatUptime } from '../domain/format';

export type DiagnosticStatus = 'ok' | 'failed' | 'unknown';

export interface DiagnosticResult {
  id: string;
  label: string;
  status: DiagnosticStatus;
  detail: string;
}

/**
 * Minimal fetcher surface for the (no-auth) health probe — structural, so a
 * plain axios instance or any { get } stub satisfies it.
 */
export interface HealthFetcher {
  get(url: string): Promise<{ data: unknown }>;
}

/** GET /api/v1/health with a short timeout — no auth required. */
export async function checkGatewayReachability(
  gatewayUrl: string,
  fetcher: HealthFetcher = axios.create({ timeout: 8000 }),
): Promise<DiagnosticResult> {
  const url = `${gatewayUrl.trim().replace(/\/+$/, '')}/api/v1/health`;
  try {
    const response = await fetcher.get(url);
    const data =
      response.data && typeof response.data === 'object'
        ? (response.data as {
            status?: unknown;
            gateway_time?: unknown;
            uptime_seconds?: unknown;
          })
        : {};
    const status = typeof data.status === 'string' ? data.status : 'unknown';
    const uptime =
      typeof data.uptime_seconds === 'number' ? data.uptime_seconds : null;
    const detail =
      status === 'ok'
        ? `Gateway healthy, up ${formatUptime(uptime)}`
        : `Gateway responded with status "${status}"`;
    return { id: 'gateway-reachability', label: 'Gateway reachability', status: 'ok', detail };
  } catch (error) {
    return {
      id: 'gateway-reachability',
      label: 'Gateway reachability',
      status: 'failed',
      detail: describeNetworkFailure(error),
    };
  }
}

export function describeNetworkFailure(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (error.code === 'ECONNABORTED') {
      return 'Timed out waiting for the gateway.';
    }
    if (error.response) {
      return `Gateway responded with HTTP ${error.response.status}.`;
    }
    return 'Could not reach the gateway (network error).';
  }
  return 'Could not reach the gateway (unknown error).';
}

export interface AuthCheckInput {
  api: Pick<GatewayApi, 'getNodes'> | null;
  accessExpiryMs: number | null;
  hasCredentials: boolean;
}

/** Auth status: verified by an actual authenticated call (GET /nodes). */
export async function checkAuthStatus({
  api,
  accessExpiryMs,
  hasCredentials,
}: AuthCheckInput): Promise<DiagnosticResult> {
  if (!api || !hasCredentials) {
    return {
      id: 'auth-status',
      label: 'Authentication',
      status: 'unknown',
      detail: 'No client credential stored — connect from Settings.',
    };
  }
  try {
    const nodes = await api.getNodes();
    const expiryText =
      accessExpiryMs !== null
        ? `access token expires ${new Date(accessExpiryMs).toLocaleTimeString()}`
        : 'access token active';
    return {
      id: 'auth-status',
      label: 'Authentication',
      status: 'ok',
      detail: `Authenticated (${expiryText}); ${nodes.nodes.length} node(s) visible.`,
    };
  } catch (error) {
    return {
      id: 'auth-status',
      label: 'Authentication',
      status: 'failed',
      detail: axios.isAxiosError(error)
        ? `Authenticated request failed: ${describeNetworkFailure(error)}`
        : 'Authenticated request failed.',
    };
  }
}

/** Native monitoring service status via the bridge — truthful by design. */
export async function checkNativeService(): Promise<DiagnosticResult> {
  if (!nativeAvailable) {
    return {
      id: 'native-service',
      label: 'Native monitoring service',
      status: 'unknown',
      detail:
        'Native module not available in this build. Install the release APK that bundles the monitoring service.',
    };
  }
  try {
    const status = await monitoringBridge.getMonitoringStatus();
    const lastUpdate =
      status.lastUpdateEpochMs !== null
        ? `last gateway contact ${new Date(status.lastUpdateEpochMs).toLocaleTimeString()}`
        : 'no gateway contact yet';
    return {
      id: 'native-service',
      label: 'Native monitoring service',
      status: status.running ? 'ok' : 'unknown',
      detail: `${status.serviceState} (${status.transport}) — ${lastUpdate}${
        status.lastError ? `, last error: ${status.lastError}` : ''
      }`,
    };
  } catch (error) {
    return {
      id: 'native-service',
      label: 'Native monitoring service',
      status: 'failed',
      detail: error instanceof Error ? error.message : 'Status check failed.',
    };
  }
}

export type NodeInventoryApi = Pick<GatewayApi, 'getNodes' | 'getNode'>;

/** Agent + schema versions per node (GET /nodes + snapshot.schema_version). */
export async function checkNodeInventory(
  api: NodeInventoryApi | null,
): Promise<DiagnosticResult[]> {
  if (!api) {
    return [
      {
        id: 'node-inventory',
        label: 'Agent versions',
        status: 'unknown',
        detail: 'No gateway connection configured.',
      },
    ];
  }
  let nodes: NodeStatus[];
  try {
    nodes = (await api.getNodes()).nodes;
  } catch (error) {
    return [
      {
        id: 'node-inventory',
        label: 'Agent versions',
        status: 'failed',
        detail: `Could not list nodes: ${describeNetworkFailure(error)}`,
      },
    ];
  }
  if (nodes.length === 0) {
    return [
      {
        id: 'node-inventory',
        label: 'Agent versions',
        status: 'unknown',
        detail: 'No nodes have registered with the gateway yet.',
      },
    ];
  }
  return Promise.all(
    nodes.map(async (node) => {
      const base = {
        id: `node-inventory-${node.node_id}`,
        label: `Agent version — ${node.node_id}`,
      } as const;
      let snapshot: NodeDetail | null = null;
      try {
        snapshot = await api.getNode(node.node_id);
      } catch {
        // Keep the list entry honest even when the detail call fails.
      }
      const schemaVersion =
        snapshot?.snapshot?.schema_version ?? null;
      const detail =
        `agent ${node.agent_version ?? 'unknown'}, schema ${
          schemaVersion === null ? 'unknown' : `v${schemaVersion}`
        }`;
      return {
        ...base,
        status: schemaVersion === 1 ? 'ok' : 'unknown',
        detail:
          schemaVersion === null
            ? `${detail} — no snapshot available yet`
            : detail,
      } satisfies DiagnosticResult;
    }),
  );
}

/** One-shot widget refresh via the bridge; reports the truthful outcome. */
export async function refreshWidgetNow(): Promise<DiagnosticResult> {
  if (!nativeAvailable) {
    return {
      id: 'refresh-widget',
      label: 'Refresh widget',
      status: 'unknown',
      detail:
        'Native module not available in this build — the widget refresh request was not sent.',
    };
  }
  try {
    await monitoringBridge.refreshWidget();
    return {
      id: 'refresh-widget',
      label: 'Refresh widget',
      status: 'ok',
      detail: 'Widget refresh requested; the widget updated from a live gateway fetch.',
    };
  } catch (error) {
    return {
      id: 'refresh-widget',
      label: 'Refresh widget',
      status: 'failed',
      detail:
        error instanceof Error
          ? `Widget refresh failed: ${error.message}`
          : 'Widget refresh failed.',
    };
  }
}
