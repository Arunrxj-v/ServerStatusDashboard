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
};

describe('MachineCard', () => {
  it('renders one machine with real values and a detail link', () => {
    const now = Date.now();
    render(
      <MemoryRouter>
        <MachineCard node={node} fetchedAt={now} now={now} />
      </MemoryRouter>,
    );
    expect(screen.getByText('Home Server')).toBeInTheDocument();
    expect(screen.getByText(/Online · server/)).toBeInTheDocument();
    expect(screen.getByText('23.4%')).toBeInTheDocument();
    expect(screen.getByText('54.2%')).toBeInTheDocument();
    expect(screen.getByText('45.2°C')).toBeInTheDocument();
    expect(screen.getByText('100.0 KB/s')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Home Server/i })).toHaveAttribute(
      'href',
      '/machines/home-server',
    );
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
