import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Fan,
  Gauge,
  MemoryStick,
  Monitor,
  Thermometer,
  Zap,
} from 'lucide-react';
import type { GpuMetrics, GpuProcess } from '../api/types';
import { isFiniteNumber, formatBytes, formatCpuPercent, formatMhz, formatPercent, formatRate, formatTemp } from '../lib/format';
import { severityTone } from '../lib/status';
import { cn } from '../lib/cn';
import { toneText } from '../lib/tone';
import { MetricChart, type ChartPoint } from './MetricChart';
import { Badge, Card, MetricCard, ProgressBar, SectionHeader } from './ui';

const MAX_POINTS = 120;
const RANGE_MINUTES = 4;

function formatWatts(value: number | null | undefined): string {
  return isFiniteNumber(value) ? `${value.toFixed(1)} W` : 'n/a';
}

function formatPcie(gpu: GpuMetrics): string {
  if (gpu.pcie_generation == null && gpu.pcie_width == null) return 'PCIe n/a';
  return `PCIe Gen ${gpu.pcie_generation ?? 'n/a'} x${gpu.pcie_width ?? 'n/a'}`;
}

function shortTime(timestamp: string | number | null | undefined): number {
  if (typeof timestamp === 'number' && Number.isFinite(timestamp)) return timestamp;
  if (typeof timestamp === 'string') {
    const parsed = Date.parse(timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function useLiveGpuPoints(
  gpu: GpuMetrics,
  sampleTimestamp: string | number | null | undefined,
): ChartPoint[] {
  const [points, setPoints] = useState<ChartPoint[]>([]);
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    const t = shortTime(sampleTimestamp);
    const key = `${t}:${gpu.utilization_percent}:${gpu.memory_utilization_percent}`;
    if (lastKey.current === key) return;
    lastKey.current = key;
    setPoints((current) =>
      [
        ...current,
        {
          t,
          gpu: gpu.utilization_percent,
          memory: gpu.memory_utilization_percent,
        },
      ].slice(-MAX_POINTS),
    );
  }, [gpu.memory_utilization_percent, gpu.utilization_percent, sampleTimestamp]);
  return points;
}

function GpuProcessTable({ processes }: { processes: GpuProcess[] }): React.JSX.Element {
  return (
    <div className="mt-4">
      <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">
        Compute processes
      </p>
      {processes.length === 0 ? (
        <p className="text-sm text-ink-secondary">No compute processes reported.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className="text-[10px] uppercase tracking-[0.1em] text-ink-muted">
              <tr>
                <th className="py-2 font-semibold">PID</th>
                <th className="py-2 font-semibold">User</th>
                <th className="py-2 font-semibold">Type</th>
                <th className="py-2 text-right font-semibold">GPU %</th>
                <th className="py-2 text-right font-semibold">MEM</th>
                <th className="py-2 text-right font-semibold">CPU %</th>
                <th className="py-2 font-semibold">Process</th>
              </tr>
            </thead>
            <tbody>
              {processes.map((process) => (
                <tr key={`${process.pid}-${process.name ?? 'gpu'}`} className="border-t border-line-subtle">
                  <td className="py-2 font-mono text-ink-secondary">{process.pid}</td>
                  <td className="py-2 text-ink-secondary">{process.username ?? 'n/a'}</td>
                  <td className="py-2 font-semibold text-ink-secondary">{process.type ?? 'n/a'}</td>
                  <td className="py-2 text-right font-semibold tabular-nums text-ink-primary">
                    {formatPercent(process.gpu_utilization_percent)}
                  </td>
                  <td className="py-2 text-right font-semibold tabular-nums text-ink-primary">
                    {formatBytes(process.memory_used_bytes)}
                  </td>
                  <td className={cn('py-2 text-right font-semibold tabular-nums', toneText[severityTone(process.cpu_percent)])}>
                    {formatCpuPercent(process.cpu_percent)}
                  </td>
                  <td className="max-w-[260px] truncate py-2 font-semibold text-ink-primary">
                    {process.name ?? 'n/a'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function GpuCard({
  gpu,
  displayIndex,
  sampleTimestamp,
}: {
  gpu: GpuMetrics;
  displayIndex: number;
  sampleTimestamp: string | number | null | undefined;
}): React.JSX.Element {
  const points = useLiveGpuPoints(gpu, sampleTimestamp);
  const index = gpu.index ?? displayIndex;
  const processes = gpu.processes ?? [];
  const used = gpu.memory_used_bytes;
  const total = gpu.memory_total_bytes;
  const vramPercent =
    used !== null && total !== null && total > 0 ? Math.min(100, (used / total) * 100) : null;

  if (gpu.integrated) {
    return (
      <div className="border-b border-line-subtle pb-4 last:border-0 last:pb-0">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-semibold text-ink-primary">
            GPU {index} · {gpu.model ?? 'GPU'}
          </p>
          {gpu.vendor ? <Badge tone="neutral">{gpu.vendor}</Badge> : null}
          <Badge tone="info">integrated</Badge>
          <Badge tone="neutral">{formatPcie(gpu)}</Badge>
          <span className="text-[11px] text-ink-secondary">
            RX {formatRate(gpu.pcie_rx_bytes_per_second)} / TX {formatRate(gpu.pcie_tx_bytes_per_second)}
          </span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {gpu.utilization_percent != null ? (
            <MetricCard title="GPU utilization" value={formatPercent(gpu.utilization_percent)} icon={Activity} />
          ) : null}
          {gpu.memory_utilization_percent != null ? (
            <MetricCard title="Memory utilization" value={formatPercent(gpu.memory_utilization_percent)} icon={MemoryStick} />
          ) : null}
          {gpu.temperature_celsius != null ? (
            <MetricCard title="Temperature" value={formatTemp(gpu.temperature_celsius)} icon={Thermometer} />
          ) : null}
          {gpu.graphics_clock_mhz != null ? (
            <MetricCard title="Graphics clock" value={formatMhz(gpu.graphics_clock_mhz)} icon={Gauge} />
          ) : null}
        </div>
        {gpu.utilization_percent == null &&
        gpu.memory_utilization_percent == null &&
        gpu.temperature_celsius == null &&
        gpu.graphics_clock_mhz == null ? (
          <p className="mt-2 text-xs text-ink-muted">
            This integrated GPU exposes no performance counters through sysfs.
          </p>
        ) : null}
        {processes.length > 0 ? <GpuProcessTable processes={processes} /> : null}
      </div>
    );
  }

  return (
    <div className="border-b border-line-subtle pb-4 last:border-0 last:pb-0">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className="min-w-0 truncate text-sm font-semibold text-ink-primary">
          GPU {index} · {gpu.model ?? 'GPU'}
        </p>
        {gpu.vendor ? <Badge tone="neutral">{gpu.vendor}</Badge> : null}
        <Badge tone="healthy">discrete</Badge>
        <Badge tone="neutral">{formatPcie(gpu)}</Badge>
        {gpu.pci_bus_id ? (
          <span className="font-mono text-[10px] text-ink-muted">{gpu.pci_bus_id}</span>
        ) : null}
        <span className="text-[11px] text-ink-secondary">
          RX {formatRate(gpu.pcie_rx_bytes_per_second)} / TX {formatRate(gpu.pcie_tx_bytes_per_second)}
        </span>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
        <MetricCard
          title="GPU utilization"
          value={formatPercent(gpu.utilization_percent)}
          icon={Activity}
          percent={gpu.utilization_percent}
          tone={severityTone(gpu.utilization_percent)}
        />
        <MetricCard
          title="Memory utilization"
          value={formatPercent(gpu.memory_utilization_percent)}
          icon={MemoryStick}
          percent={gpu.memory_utilization_percent}
          tone={severityTone(gpu.memory_utilization_percent)}
        />
        <MetricCard title="Temperature" value={formatTemp(gpu.temperature_celsius)} icon={Thermometer} />
        <MetricCard title="Fan" value={formatPercent(gpu.fan_speed_percent, 0)} icon={Fan} />
        <MetricCard
          title="Power"
          value={formatWatts(gpu.power_watts)}
          icon={Zap}
          caption={`limit ${formatWatts(gpu.power_limit_watts)}`}
        />
        <MetricCard title="Graphics clock" value={formatMhz(gpu.graphics_clock_mhz)} icon={Gauge} />
        <MetricCard title="Memory clock" value={formatMhz(gpu.memory_clock_mhz)} icon={Gauge} />
      </div>

      <div className="mt-4 rounded-inner border border-line-subtle bg-bg-base p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">VRAM</p>
          <p className="text-xs font-semibold tabular-nums text-ink-primary">
            {formatBytes(used)} / {formatBytes(total)}
          </p>
        </div>
        <ProgressBar
          percent={vramPercent}
          tone={severityTone(vramPercent)}
          label="GPU memory used"
          className="mt-2"
        />
      </div>

      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="min-w-0">
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">
            GPU utilization · last {RANGE_MINUTES} min
          </p>
          <MetricChart
            data={points}
            series={[{ key: 'gpu', label: 'GPU %', color: '#38BDF8' }]}
            rangeMinutes={RANGE_MINUTES}
            height={180}
            yDomain={[0, 100]}
            formatY={(value) => `${Math.round(value)}%`}
            formatValue={(value) => formatPercent(value)}
            emptyMessage="Waiting for live GPU samples."
            title="GPU utilization history"
          />
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">
            Memory utilization · last {RANGE_MINUTES} min
          </p>
          <MetricChart
            data={points}
            series={[{ key: 'memory', label: 'Memory %', color: '#A78BFA' }]}
            rangeMinutes={RANGE_MINUTES}
            height={180}
            yDomain={[0, 100]}
            formatY={(value) => `${Math.round(value)}%`}
            formatValue={(value) => formatPercent(value)}
            emptyMessage="Waiting for live GPU samples."
            title="GPU memory utilization history"
          />
        </div>
      </div>

      <GpuProcessTable processes={processes} />
    </div>
  );
}

export function GpuDetails({
  gpus,
  sampleTimestamp,
  className,
}: {
  gpus: GpuMetrics[] | null;
  sampleTimestamp?: string | number | null;
  className?: string;
}): React.JSX.Element {
  return (
    <Card className={cn('p-4 sm:p-5', className)}>
      <SectionHeader title="GPU" icon={Monitor} />
      {gpus === null ? (
        <p className="text-sm leading-6 text-ink-secondary">GPU metrics were not reported by this node.</p>
      ) : gpus.length === 0 ? (
        <p className="text-sm leading-6 text-ink-secondary">
          No GPU was exposed by this node. Integrated GPUs often do not expose utilization on Linux.
        </p>
      ) : (
        <div className="space-y-4">
          {gpus.map((gpu, index) => (
            <GpuCard
              key={`gpu-${gpu.uuid ?? gpu.index ?? index}`}
              gpu={gpu}
              displayIndex={index}
              sampleTimestamp={sampleTimestamp}
            />
          ))}
        </div>
      )}
    </Card>
  );
}
