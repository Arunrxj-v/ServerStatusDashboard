/**
 * OverviewScreen states with the data hooks mocked: loading skeleton,
 * error + retry, empty nodes, disconnected onboarding banner, and the
 * loaded dashboard (gateway header, NodeCards, cluster strip, alerts).
 */

import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { render, screen, fireEvent } from '@testing-library/react-native';

jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

jest.mock('../src/hooks/useOverview', () => ({
  useOverview: jest.fn(),
}));

jest.mock('../src/hooks/useAlerts', () => ({
  useAlerts: jest.fn(() => ({
    data: { alerts: [] },
    isPending: false,
    isError: false,
    error: null,
  })),
}));

jest.mock('../src/hooks/useNow', () => ({
  useNow: jest.fn(() => 1_764_000_000_000),
}));

// SafeAreaView's native component drops children under the RN jest preset.
jest.mock('react-native-safe-area-context', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(View, null, children),
    SafeAreaView: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(View, null, children),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 320, height: 640 }),
  };
});

import { useOverview } from '../src/hooks/useOverview';
import { OverviewScreen } from '../src/screens/OverviewScreen';
import { useSession } from '../src/state/session';
import type { OverviewResponse } from '../src/domain/types';

const mockedOverview = useOverview as jest.Mock;

const NOW = 1_764_000_000_000;

function setSession(connected: boolean): void {
  useSession.setState({
    gatewayUrl: connected ? 'https://gateway.example.ts.net' : null,
    connected,
    sessionError: null,
    bootstrapped: true,
    unauthorizedCount: 0,
  });
}

function makeData(): OverviewResponse {
  const isoNow = new Date(NOW - 3_000).toISOString();
  return {
    gateway_time: isoNow,
    cluster: { swarm: true, manager_count: 1, node_count: 2, nodes_ready: 2 },
    nodes: [
      {
        node_id: 'home-server',
        hostname: 'home-server',
        status: 'online',
        freshness: 'live',
        last_telemetry_at: isoNow,
        age_seconds: 3,
        cpu_percent: 23.5,
        memory_used_percent: 51.2,
        temperature_celsius: 45.2,
        rx_bytes_per_second: 102_400,
        tx_bytes_per_second: 51_200,
        uptime_seconds: 864_000,
        docker_node_role: 'manager',
        ollama_available: true,
      },
      {
        node_id: 'hp-laptop',
        hostname: 'hp-laptop',
        status: 'delayed',
        freshness: 'delayed',
        last_telemetry_at: new Date(NOW - 40_000).toISOString(),
        age_seconds: 40,
        cpu_percent: 12.0,
        memory_used_percent: 63.0,
        temperature_celsius: null,
        rx_bytes_per_second: null,
        tx_bytes_per_second: null,
        uptime_seconds: 3_600,
        docker_node_role: 'worker',
        ollama_available: false,
      },
    ],
  };
}

async function renderScreen(): Promise<ReturnType<typeof render>> {
  return await render(
    <SafeAreaProvider>
      <OverviewScreen />
    </SafeAreaProvider>,
  );
}

describe('OverviewScreen states', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setSession(true);
  });

  it('renders the onboarding banner when no gateway is connected', async () => {
    setSession(false);
    mockedOverview.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
      dataUpdatedAt: 0,
    });

    await renderScreen();

    expect(screen.getByText('No gateway connected')).toBeTruthy();
    expect(screen.getByText('Open Settings')).toBeTruthy();
    // No skeleton or error state — the banner IS the honest state.
    expect(screen.queryByTestId('overview-skeleton')).toBeNull();
    expect(screen.queryByTestId('overview-error')).toBeNull();
  });

  it('renders a loading skeleton while the first fetch is in flight', async () => {
    mockedOverview.mockReturnValue({
      data: undefined,
      isPending: true,
      isError: false,
      error: null,
      refetch: jest.fn(),
      dataUpdatedAt: 0,
    });

    await renderScreen();

    expect(screen.getByTestId('overview-skeleton')).toBeTruthy();
  });

  it('renders an honest error state with a working Retry', async () => {
    const refetch = jest.fn();
    mockedOverview.mockReturnValue({
      data: undefined,
      isPending: false,
      isError: true,
      error: { isAxiosError: true },
      refetch,
      dataUpdatedAt: 0,
    });

    await renderScreen();

    expect(screen.getByText('Could not load data')).toBeTruthy();
    expect(screen.getByText('Network error — the gateway is unreachable.')).toBeTruthy();
    fireEvent.press(screen.getByText('Retry'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('renders an empty state when the gateway knows no nodes', async () => {
    mockedOverview.mockReturnValue({
      data: {
        gateway_time: new Date(NOW).toISOString(),
        cluster: { swarm: null, manager_count: null, node_count: 0, nodes_ready: null },
        nodes: [],
      },
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
      dataUpdatedAt: NOW,
    });

    await renderScreen();

    expect(screen.getByText('No nodes registered')).toBeTruthy();
  });

  it('renders the full dashboard: gateway header, both NodeCards, cluster strip, alerts', async () => {
    mockedOverview.mockReturnValue({
      data: makeData(),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
      dataUpdatedAt: NOW,
    });

    await renderScreen();

    // Gateway header.
    expect(screen.getByText('Gateway reachable')).toBeTruthy();
    expect(screen.getByText('home-server')).toBeTruthy();
    expect(screen.getByText('hp-laptop')).toBeTruthy();
    // Both machines with their status words (never color-only). The
    // laptop's status word AND its freshness chip read "delayed".
    expect(screen.getAllByText('online').length).toBe(1);
    expect(screen.getAllByText('delayed').length).toBeGreaterThanOrEqual(2);
    // Cluster strip.
    expect(screen.getByText('Swarm · 2 nodes')).toBeTruthy();
    expect(screen.getByText('1 manager')).toBeTruthy();
    expect(screen.getByText('Ready 2/2')).toBeTruthy();
    // Ollama badge (only the node that reports it).
    expect(screen.getByText('Ollama · home-server')).toBeTruthy();
    // Alerts preview empty note.
    expect(screen.getByText('No open alerts.')).toBeTruthy();
    // Null metrics on the laptop render n/a honestly.
    // Laptop: temperature, RX and TX are null (uptime is real).
    expect(screen.getAllByText('n/a').length).toBeGreaterThanOrEqual(3);
  });

  it('shows the session-error banner when authentication was lost', async () => {
    useSession.setState({
      sessionError: 'Session expired — reconnect from Settings.',
    });
    mockedOverview.mockReturnValue({
      data: makeData(),
      isPending: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
      dataUpdatedAt: NOW,
    });

    await renderScreen();

    expect(screen.getByText('Session expired — reconnect from Settings.')).toBeTruthy();
  });
});
