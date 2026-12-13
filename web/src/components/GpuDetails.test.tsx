import { describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { GpuDetails } from './GpuDetails';
import type { GpuMetrics } from '../api/types';

const GTX_1050: GpuMetrics = {
  vendor: 'nvidia',
  model: 'NVIDIA GeForce GTX 1050',
  index: 0,
  uuid: 'GPU-11111111-2222-3333-4444-555555555555',
  pci_bus_id: '00000000:01:00.0',
  integrated: false,
  pcie_generation: 3,
  pcie_width: 16,
  pcie_rx_bytes_per_second: 1024 * 1024,
  pcie_tx_bytes_per_second: 512 * 1024,
  utilization_percent: 25,
  memory_utilization_percent: 40,
  temperature_celsius: 66,
  fan_speed_percent: 45,
  power_watts: 20.5,
  power_limit_watts: 75,
  graphics_clock_mhz: 1392,
  memory_clock_mhz: 3504,
  memory_used_bytes: 3 * 1024 ** 3,
  memory_total_bytes: 4 * 1024 ** 3,
  processes: [
    {
      pid: 1234,
      name: 'yolo',
      username: 'arun',
      type: 'C',
      gpu_utilization_percent: 37.5,
      memory_used_bytes: 2 * 1024 ** 3,
      cpu_percent: 12.5,
      memory_percent: 8.2,
    },
  ],
};

describe('GpuDetails', () => {
  it('renders full GTX 1050 details, VRAM, live charts and a process row', async () => {
    render(<GpuDetails gpus={[GTX_1050]} sampleTimestamp="2026-12-13T14:00:00Z" />);

    expect(screen.getByText('GPU 0 · NVIDIA GeForce GTX 1050')).toBeInTheDocument();
    expect(screen.getByText('PCIe Gen 3 x16')).toBeInTheDocument();
    expect(screen.getByText('discrete')).toBeInTheDocument();
    expect(screen.getByText('1392 MHz')).toBeInTheDocument();
    expect(screen.getByText('3504 MHz')).toBeInTheDocument();
    expect(screen.getByText('66.0°C')).toBeInTheDocument();
    expect(screen.getByText('20.5 W')).toBeInTheDocument();
    expect(screen.getByText('limit 75.0 W')).toBeInTheDocument();
    expect(screen.getByText('3.0 GB / 4.0 GB')).toBeInTheDocument();

    expect(screen.getByText('1234')).toBeInTheDocument();
    expect(screen.getByText('arun')).toBeInTheDocument();
    expect(screen.getByText('yolo')).toBeInTheDocument();
    expect(screen.getByText('37.5%')).toBeInTheDocument();
    expect(screen.getByText('2.0 GB')).toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByRole('img', { name: 'GPU utilization history' })).toBeInTheDocument(),
    );
    expect(screen.getByRole('img', { name: 'GPU memory utilization history' })).toBeInTheDocument();
  });

  it('shows the no-compute-processes empty state', () => {
    render(
      <GpuDetails
        gpus={[{ ...GTX_1050, processes: [] }]}
        sampleTimestamp="2026-12-13T14:00:02Z"
      />,
    );
    expect(screen.getByText('No compute processes reported.')).toBeInTheDocument();
  });
});
