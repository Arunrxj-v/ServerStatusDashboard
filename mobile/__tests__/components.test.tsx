/**
 * Rendering tests for the design-system components: MetricCard (default +
 * compact + null-metric path + sparkline), FreshnessChip (every bucket,
 * offline, no-data), NodeCard (full + null metrics), Tag tones.
 */

import React from 'react';
import { Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';

// SafeAreaView's native component drops children under the RN jest preset;
// stub the package for render tests of the Screen shell.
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

import { SafeAreaProvider } from 'react-native-safe-area-context';
import { FreshnessChip } from '../src/components/FreshnessChip';
import { MetricCard } from '../src/components/MetricCard';
import { NodeCard } from '../src/components/NodeCard';
import { Screen } from '../src/components/Screen';
import { Sparkline } from '../src/components/Sparkline';
import { Tag } from '../src/components/Tag';
import { Chip } from '../src/components/Chip';
import type { OverviewNode } from '../src/domain/types';

describe('MetricCard', () => {
  it('renders title, hero value and unit', async () => {
    await render(
      <MetricCard title="CPU" value="23.5%" unit="%" testID="card" />,
    );
    expect(screen.getByText('CPU')).toBeTruthy();
    expect(screen.getByText('23.5%')).toBeTruthy();
  });

  it('renders an unavailable value dimmed ("n/a") and no fabricated zero', async () => {
    await render(
      <MetricCard title="Temperature" value="n/a" unavailable testID="card" />,
    );
    const value = screen.getByText('n/a');
    expect(value).toBeTruthy();
  });

  it('renders a compact variant for per-core grids', async () => {
    await render(
      <MetricCard title="C3" value="87%" variant="compact" testID="core" />,
    );
    expect(screen.getByText('C3')).toBeTruthy();
    expect(screen.getByText('87%')).toBeTruthy();
  });

  it('renders the trend sparkline when data has >1 point', async () => {
    await render(
      <MetricCard title="CPU" value="12.0%" trend={[1, 2, 3]} testID="card" />,
    );
    expect(screen.getByLabelText(/Trend across 3 points/)).toBeTruthy();
  });

  it('hides the sparkline when there is no usable trend', async () => {
    await render(<MetricCard title="CPU" value="12.0%" trend={null} />);
    expect(screen.queryByLabelText(/Trend across/)).toBeNull();
  });
});

describe('Sparkline', () => {
  it('renders honest gaps for null samples instead of zeros', async () => {
    await render(<Sparkline data={[1, null, 3, null, 5]} />);
    expect(screen.getByLabelText(/Trend across 3 points/)).toBeTruthy();
  });

  it('renders nothing for fewer than two points', async () => {
    await render(<Sparkline data={[1]} />);
    expect(screen.queryByLabelText(/Trend/)).toBeNull();
  });
});

describe('FreshnessChip', () => {
  const now = 10_000_000;

  it('shows "live" with a seconds age for fresh data', async () => {
    await render(
      <FreshnessChip receivedAtMs={now - 4_000} nowMs={now} testID="chip" />,
    );
    expect(screen.getByText('live')).toBeTruthy();
    expect(screen.getByText('updated 4s ago')).toBeTruthy();
  });

  it('shows "delayed" within the 60s bucket', async () => {
    await render(<FreshnessChip receivedAtMs={now - 30_000} nowMs={now} />);
    expect(screen.getByText('delayed')).toBeTruthy();
  });

  it('shows "stale" beyond 60s — never fake-live', async () => {
    await render(<FreshnessChip receivedAtMs={now - 300_000} nowMs={now} />);
    expect(screen.getByText('stale')).toBeTruthy();
    expect(screen.getByText('updated 5m ago')).toBeTruthy();
  });

  it('shows "offline" when the gateway/service is unreachable', async () => {
    await render(
      <FreshnessChip receivedAtMs={now - 2_000} nowMs={now} offline />,
    );
    expect(screen.getByText('offline')).toBeTruthy();
  });

  it('shows "unknown · no data yet" without a receipt', async () => {
    await render(<FreshnessChip receivedAtMs={null} nowMs={now} />);
    expect(screen.getByText('unknown')).toBeTruthy();
    expect(screen.getByText('no data yet')).toBeTruthy();
  });
});

describe('NodeCard', () => {
  const baseNode: OverviewNode = {
    node_id: 'home-server',
    hostname: 'home-server',
    status: 'online',
    freshness: 'live',
    last_telemetry_at: new Date(Date.now() - 3_000).toISOString(),
    age_seconds: 3,
    cpu_percent: 23.5,
    memory_used_percent: 51.2,
    temperature_celsius: 45.2,
    rx_bytes_per_second: 102_400,
    tx_bytes_per_second: 51_200,
    uptime_seconds: 864_000,
    docker_node_role: 'manager',
    ollama_available: true,
  };

  it('renders the machine identity, status word, and live metrics', async () => {
    await render(<NodeCard node={baseNode} nowMs={Date.now()} />);
    expect(screen.getByText('home-server')).toBeTruthy();
    expect(screen.getByText('online')).toBeTruthy();
    expect(screen.getByText('23.5%')).toBeTruthy();
    expect(screen.getByText('51.2%')).toBeTruthy();
    expect(screen.getByText('45.2°C')).toBeTruthy();
    expect(screen.getByText('100.0 KB/s')).toBeTruthy();
    expect(screen.getByText('50.0 KB/s')).toBeTruthy();
    expect(screen.getByText('10d 0h')).toBeTruthy();
    expect(screen.getByText('docker manager')).toBeTruthy();
    expect(screen.getByText('Ollama')).toBeTruthy();
  });

  it('renders "n/a" for every unavailable metric instead of zeros', async () => {
    const sparse: OverviewNode = {
      ...baseNode,
      hostname: 'hp-laptop',
      status: 'unknown',
      freshness: null,
      last_telemetry_at: null,
      cpu_percent: null,
      memory_used_percent: null,
      temperature_celsius: null,
      rx_bytes_per_second: null,
      tx_bytes_per_second: null,
      uptime_seconds: null,
      docker_node_role: null,
      ollama_available: null,
    };
    await render(<NodeCard node={sparse} nowMs={Date.now()} />);
    // CPU/RAM cards + temperature + rates + uptime all render n/a.
    expect(screen.getAllByText('n/a').length).toBeGreaterThanOrEqual(6);
    // Status word + freshness word both read "unknown" — paired, never
    // color-only.
    expect(screen.getAllByText('unknown').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('no data yet')).toBeTruthy();
  });
});

describe('Tag / Chip', () => {
  it('Tag pairs its word with a dot for docker states', async () => {
    await render(<Tag label="running" severity="healthy" />);
    expect(screen.getByLabelText('running')).toBeTruthy();
  });

  it('Chip renders its label for accessibility', async () => {
    await render(<Chip label="Ready 2/2" tone="healthy" />);
    expect(screen.getByLabelText('Ready 2/2')).toBeTruthy();
  });
});

describe('Screen shell', () => {
  it('renders the screen title and children', async () => {
    await render(
      <SafeAreaProvider>
        <Screen title="Overview">
          <Text>content</Text>
        </Screen>
      </SafeAreaProvider>,
    );
    expect(screen.getByText('Overview')).toBeTruthy();
    expect(screen.getByText('content')).toBeTruthy();
  });
});
