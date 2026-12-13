import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MachineCard } from './MachineCard';
import type { OverviewNode } from '../api/types';

const node: OverviewNode = {
  node_id: 'home-server',
  hostname: 'server',
  status: 'online',
  freshness: 'live',
  last_telemetry_at: new Date().toISOString(),
  age_seconds: 2,
  cpu_percent: 23.4,
  memory_used_percent: 54.2,
  temperature_celsius: 45.2,
  rx_bytes_per_second: 102400,
  tx_bytes_per_second: 51200,
  uptime_seconds: 86_400,
  docker_node_role: 'manager',
  ollama_available: true,
  gpu_count: 0,
  gpu_vendor: null,
  gpu_model: null,
  gpu_utilization_percent: null,
  gpu_temperature_celsius: null,
  gpu_memory_used_bytes: null,
  gpu_memory_total_bytes: null,
  gpu_power_watts: null,
};

const gpuNode: OverviewNode = {
  ...node,
  node_id: 'hp-laptop',
  hostname: 'arunhplap',
  gpu_count: 1,
  gpu_vendor: 'nvidia',
  gpu_model: 'NVIDIA GeForce GTX 1050',
  gpu_utilization_percent: 0,
  gpu_temperature_celsius: 47,
  gpu_memory_used_bytes: 3145728,
  gpu_memory_total_bytes: 4294967296,
};

describe('MachineCard', () => {
  it('renders a machine with its GPU summary and a detail link', () => {
    const now = Date.now();
    render(
      <MemoryRouter>
        <MachineCard node={gpuNode} fetchedAt={now} now={now} />
      </MemoryRouter>,
    );
    expect(screen.getByText('HP Laptop')).toBeInTheDocument();
    expect(screen.getByText(/Online · arunhplap/)).toBeInTheDocument();
    expect(screen.getByText('23.4%')).toBeInTheDocument();
    expect(screen.getByText('54.2%')).toBeInTheDocument();
    expect(screen.getByText('45.2°C')).toBeInTheDocument();
    expect(screen.getByText('100.0 KB/s')).toBeInTheDocument();
    expect(screen.getByText('GPU')).toBeInTheDocument();
    expect(screen.getByText('NVIDIA GeForce GTX 1050 · 0.0% · 47.0°C')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /HP Laptop/i })).toHaveAttribute(
      'href',
      '/machines/hp-laptop',
    );
  });

  it('omits the GPU block when no GPU is reported', () => {
    const now = Date.now();
    render(
      <MemoryRouter>
        <MachineCard node={node} fetchedAt={now} now={now} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Home Server')).toBeInTheDocument();
    expect(screen.queryByText('GPU')).not.toBeInTheDocument();
    expect(screen.queryByText(/NVIDIA/)).not.toBeInTheDocument();
  });

  it('renders unavailable metrics as n/a and shows stale, not live', () => {
    const now = Date.now();
    render(
      <MemoryRouter>
        <MachineCard
          node={{ ...node, status: 'delayed', freshness: 'delayed', cpu_percent: null, temperature_celsius: null, age_seconds: 30 }}
          fetchedAt={now}
          now={now}
        />
      </MemoryRouter>,
    );
    expect(screen.getAllByText('n/a').length).toBeGreaterThan(0);
    expect(screen.getByText('delayed')).toBeInTheDocument();
    expect(screen.queryByText('live')).not.toBeInTheDocument();
  });
});
