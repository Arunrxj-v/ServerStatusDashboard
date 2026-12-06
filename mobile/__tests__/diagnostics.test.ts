/**
 * Diagnostics check logic with the api/bridge injected — no network, no
 * native module (nativeAvailable is false in jest, which is exactly the
 * honest-degradation path this module must handle).
 */

import {
  checkAuthStatus,
  checkGatewayReachability,
  checkNativeService,
  checkNodeInventory,
  describeNetworkFailure,
  refreshWidgetNow,
  type DiagnosticResult,
} from '../src/api/diagnostics';
import type { NodeDetail, NodesResponse } from '../src/domain/types';

function okResponse(data: unknown): { data: unknown } {
  return { data };
}

function makeNode(
  overrides: Partial<NodesResponse['nodes'][number]> = {},
): NodesResponse['nodes'][number] {
  return {
    node_id: 'home-server',
    hostname: 'home-server',
    status: 'online',
    freshness: 'live',
    registered_at: null,
    last_telemetry_at: null,
    age_seconds: 1,
    agent_version: '1.0.0',
    capabilities: null,
    ...overrides,
  };
}

describe('checkGatewayReachability (GET /api/v1/health, no auth)', () => {
  it('reports ok with the gateway uptime when healthy', async () => {
    const fetcher = {
      get: jest.fn(async () =>
        okResponse({
          status: 'ok',
          gateway_time: '2026-12-06T16:30:00Z',
          uptime_seconds: 86_400,
        }),
      ),
    };
    const result = await checkGatewayReachability(
      'https://gateway.example.ts.net/',
      fetcher,
    );
    expect(result.status).toBe('ok');
    expect(result.detail).toContain('up 1d 0h');
    expect(fetcher.get).toHaveBeenCalledWith(
      'https://gateway.example.ts.net/api/v1/health',
    );
  });

  it('reports failed with an honest reason on network error', async () => {
    const fetcher = {
      get: jest.fn(async () => {
        throw Object.assign(new Error('connect ECONNREFUSED'), {
          isAxiosError: true,
        });
      }),
    };
    const result = await checkGatewayReachability(
      'https://gateway.example.ts.net',
      fetcher,
    );
    expect(result.status).toBe('failed');
    expect(result.detail).toBe('Could not reach the gateway (network error).');
  });

  it('reports failed on a timeout', async () => {
    const fetcher = {
      get: jest.fn(async () => {
        throw Object.assign(new Error('timeout'), { isAxiosError: true, code: 'ECONNABORTED' });
      }),
    };
    const result = await checkGatewayReachability('https://g.example.ts.net', fetcher);
    expect(result.status).toBe('failed');
    expect(result.detail).toBe('Timed out waiting for the gateway.');
  });
});

describe('checkAuthStatus (verified by a REAL authenticated call)', () => {
  it('is unknown when no credential is stored', async () => {
    const result = await checkAuthStatus({
      api: null,
      accessExpiryMs: null,
      hasCredentials: false,
    });
    expect(result.status).toBe('unknown');
    expect(result.detail).toContain('No client credential stored');
  });

  it('is ok when the authenticated /nodes call succeeds', async () => {
    const api = {
      getNodes: jest.fn(async (): Promise<NodesResponse> => ({
        received_at: '2026-12-06T16:30:00Z',
        nodes: [makeNode()],
      })),
    };
    const result = await checkAuthStatus({
      api,
      accessExpiryMs: Date.now() + 600_000,
      hasCredentials: true,
    });
    expect(result.status).toBe('ok');
    expect(result.detail).toContain('Authenticated');
    expect(result.detail).toContain('1 node(s) visible');
  });

  it('is failed when the authenticated call is rejected', async () => {
    const api = {
      getNodes: jest.fn(async () => {
        throw Object.assign(new Error('401'), {
          isAxiosError: true,
          response: { status: 401, data: {} },
        });
      }),
    };
    const result = await checkAuthStatus({
      api,
      accessExpiryMs: null,
      hasCredentials: true,
    });
    expect(result.status).toBe('failed');
    expect(result.detail).toContain('Authenticated request failed');
  });
});

describe('checkNativeService (honest when the module is absent)', () => {
  it('reports unknown with the truthful "not in this build" detail', async () => {
    const result = await checkNativeService();
    expect(result.status).toBe('unknown');
    expect(result.detail).toContain('Native module not available');
  });

  it('refreshWidgetNow reports unknown (NOT ok) without the native module', async () => {
    const result = await refreshWidgetNow();
    expect(result.status).toBe('unknown');
    expect(result.detail).toContain('was not sent');
  });
});

describe('checkNodeInventory (agent + schema versions per node)', () => {
  it('aggregates per-node agent and schema versions', async () => {
    const api = {
      getNodes: jest.fn(async (): Promise<NodesResponse> => ({
        received_at: null,
        nodes: [makeNode({ agent_version: '1.2.0', capabilities: null })],
      })),
      getNode: jest.fn(async (): Promise<NodeDetail> => ({
        node_id: 'home-server',
        hostname: null,
        status: 'online',
        freshness: 'live',
        registered_at: null,
        last_telemetry_at: null,
        age_seconds: null,
        agent_version: '1.2.0',
        capabilities: null,
        snapshot: {
          schema_version: 1,
          node_id: 'home-server',
          sequence: null,
          boot_id: null,
          timestamp: null,
          uptime_seconds: null,
          cpu: null,
          memory: null,
          network: null,
          storage: null,
          temperatures: null,
          fans: null,
          gpu: null,
          process_summary: null,
          system: null,
          docker: null,
          ollama: null,
          health: null,
        },
      })),
    };
    const results: DiagnosticResult[] = await checkNodeInventory(api);
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe('ok');
    expect(results[0]?.detail).toBe('agent 1.2.0, schema v1');
  });

  it('is unknown when the node has no snapshot yet', async () => {
    const api = {
      getNodes: jest.fn(async (): Promise<NodesResponse> => ({
        received_at: null,
        nodes: [
          makeNode({
            node_id: 'hp-laptop',
            hostname: 'hp-laptop',
            status: 'unknown',
            freshness: null,
            agent_version: null,
          }),
        ],
      })),
      getNode: jest.fn(async (): Promise<NodeDetail> => {
        throw Object.assign(new Error('network'), { isAxiosError: true });
      }),
    };
    const results = await checkNodeInventory(api);
    expect(results[0]?.status).toBe('unknown');
    expect(results[0]?.detail).toContain('no snapshot available yet');
  });

  it('is failed when /nodes itself is unreachable', async () => {
    const api = {
      getNodes: jest.fn(async (): Promise<NodesResponse> => {
        throw Object.assign(new Error('network'), { isAxiosError: true });
      }),
      getNode: jest.fn(),
    };
    const results = await checkNodeInventory(api);
    expect(results).toHaveLength(1);
    expect(results[0]?.status).toBe('failed');
    expect(results[0]?.detail).toContain('Could not list nodes');
  });

  it('is unknown without an api (not connected)', async () => {
    const results = await checkNodeInventory(null);
    expect(results[0]?.status).toBe('unknown');
    expect(results[0]?.detail).toContain('No gateway connection configured');
  });
});

describe('describeNetworkFailure', () => {
  it('surfaces HTTP status codes verbatim', () => {
    const error = {
      isAxiosError: true,
      response: { status: 503, data: {} },
    };
    expect(describeNetworkFailure(error)).toBe(
      'Gateway responded with HTTP 503.',
    );
  });
});
