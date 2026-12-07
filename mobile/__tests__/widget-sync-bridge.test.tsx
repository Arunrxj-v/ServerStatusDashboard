/**
 * The missing data path regression: whenever the overview query succeeds, the
 * React Native layer must push the validated overview into the native widget
 * store. This test fails if a future refactor removes the bridge or stops
 * subscribing to the query cache.
 */

import React from 'react';
import { render, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockPush = jest.fn().mockResolvedValue(undefined);

jest.mock('../src/native/MonitoringBridge', () => ({
  nativeAvailable: true,
  monitoringBridge: {
    pushWidgetOverview: (json: string) => mockPush(json),
  },
}));

import { WidgetSyncBridge } from '../src/native/WidgetSyncBridge';
import type { OverviewResponse } from '../src/domain/types';

const overview: OverviewResponse = {
  gateway_time: '2026-12-07T12:00:00Z',
  cluster: {
    swarm: true,
    manager_count: 1,
    node_count: 2,
    nodes_ready: 2,
  },
  nodes: [
    {
      node_id: 'home-server',
      hostname: 'home-server',
      status: 'online',
      freshness: 'live',
      last_telemetry_at: '2026-12-07T12:00:00Z',
      age_seconds: 0,
      cpu_percent: 12.0,
      memory_used_percent: 40.0,
      temperature_celsius: 45.0,
      rx_bytes_per_second: 1000,
      tx_bytes_per_second: 500,
      uptime_seconds: 86400,
      docker_node_role: 'manager',
      ollama_available: true,
    },
    {
      node_id: 'hp-laptop',
      hostname: 'hp-laptop',
      status: 'online',
      freshness: 'live',
      last_telemetry_at: '2026-12-07T12:00:00Z',
      age_seconds: 0,
      cpu_percent: 8.0,
      memory_used_percent: 30.0,
      temperature_celsius: null,
      rx_bytes_per_second: null,
      tx_bytes_per_second: null,
      uptime_seconds: 3600,
      docker_node_role: 'worker',
      ollama_available: false,
    },
  ],
};

function Wrapper({ client }: { client: QueryClient }): React.JSX.Element {
  return (
    <QueryClientProvider client={client}>
      <WidgetSyncBridge />
    </QueryClientProvider>
  );
}

describe('WidgetSyncBridge', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('pushes a successful cached overview to the native widget store', async () => {
    const client = new QueryClient();
    client.setQueryData(['overview'], overview);
    const view = await render(<Wrapper client={client} />);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledTimes(1);
    });
    const pushed = JSON.parse(mockPush.mock.calls[0][0]) as OverviewResponse;
    expect(pushed.nodes).toHaveLength(2);
    expect(pushed.nodes[0].hostname).toBe('home-server');
    view.unmount();
    client.clear();
  });

  it('pushes again when a fresh overview replaces the cache entry', async () => {
    const client = new QueryClient();
    client.setQueryData(['overview'], overview);
    const view = await render(<Wrapper client={client} />);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledTimes(1);
    });

    const updated: OverviewResponse = {
      ...overview,
      nodes: overview.nodes.map((node) => ({
        ...node,
        cpu_percent: node.cpu_percent === null ? null : node.cpu_percent + 1,
      })),
    };
    client.setQueryData(['overview'], updated);
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledTimes(2);
    });
    view.unmount();
    client.clear();
  });
});
