import React from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Activity,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  Boxes,
  Clock3,
  Cpu,
  Fan,
  Gauge,
  HardDrive,
  Info,
  ListTree,
  MemoryStick,
  Monitor,
  Network,
  Server,
  Sparkles,
  Thermometer,
} from 'lucide-react';
import type {
  CpuMetrics,
  DockerInfo,
  GpuMetrics,
  MemoryMetrics,
  NetworkMetrics,
  NodeDetail,
  OllamaInfo,
  ProcessRecord,
  StorageDeviceMetrics,
  SystemInfo,
  TelemetryPayload,
} from '../api/types';
import {
  useCpuHistory,
  useMemoryHistory,
  useNetworkHistory,
  useNode,
  useNodeProcesses,
} from '../api/queries';
import { useNow } from '../hooks/useNow';
import {
  formatAge,
  formatBytes,
  formatCpuPercent,
  formatDateTime,
  formatMhz,
  formatPercent,
  formatRate,
  formatRpm,
  formatTemp,
  formatUptime,
  ageSeconds,
} from '../lib/format';
import { uniqueKeys } from '../lib/cn';
import { freshnessForNode, freshnessTone, severityTone } from '../lib/status';
import { machineDisplayName, machineHostname } from '../lib/machines';
import { downsampleSeries, networkSeriesFromSamples, seriesFromSamples } from '../lib/series';
import { MetricChart } from '../components/MetricChart';
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  FreshnessChip,
  KeyValueRow,
  LoadingSkeleton,
  MetricCard,
  PageHeader,
  ProgressBar,
  SectionHeader,
} from '../components/ui';
import { cn } from '../lib/cn';
import { toneText } from '../lib/tone';

function Section({
  title,
  icon,
  children,
  right,
}: {
  title: string;
  icon: typeof Cpu;
  children: React.ReactNode;
  right?: React.ReactNode;
}): React.JSX.Element {
  return (
    <Card className="p-4 sm:p-5">
      <SectionHeader title={title} icon={icon} right={right} />
      {children}
    </Card>
  );
}

function Summary({ snapshot }: { snapshot: TelemetryPayload }): React.JSX.Element {
  const cpu = snapshot.cpu?.usage_percent ?? null;
  const memory = snapshot.memory?.used_percent ?? null;
  const temp = snapshot.cpu?.temperature_celsius ?? null;
  return (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <MetricCard
        title="CPU"
        value={formatPercent(cpu)}
        icon={Cpu}
        percent={cpu}
        tone={severityTone(cpu)}
      />
      <MetricCard
        title="RAM"
        value={formatPercent(memory)}
        icon={MemoryStick}
        percent={memory}
        tone={severityTone(memory)}
      />
      <MetricCard title="Temperature" value={formatTemp(temp)} icon={Thermometer} />
      <MetricCard title="Uptime" value={formatUptime(snapshot.uptime_seconds)} icon={Clock3} />
    </div>
  );
}

function CpuSection({
  cpu,
  nodeId,
}: {
  cpu: CpuMetrics | null;
  nodeId: string;
}): React.JSX.Element {
  const history = useCpuHistory(nodeId, 60);
  const cores = cpu?.per_core ?? [];
  const load = cpu?.load_average ?? [];
  return (
    <Section title="CPU" icon={Cpu}>
      <div className="grid gap-3 sm:grid-cols-2">
        <MetricCard
          title="CPU usage"
          value={formatPercent(cpu?.usage_percent)}
          icon={Cpu}
          percent={cpu?.usage_percent}
          tone={severityTone(cpu?.usage_percent)}
        />
        <MetricCard title="CPU temperature" value={formatTemp(cpu?.temperature_celsius)} icon={Thermometer} />
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <KeyValueRow label="Model" value={cpu?.model_name} />
        <KeyValueRow label="Architecture" value={cpu?.architecture} />
        <KeyValueRow
          label="Cores"
          value={
            cpu?.logical_cores === null || cpu?.logical_cores === undefined
              ? null
              : `${cpu.logical_cores} logical${cpu.physical_cores !== null ? ` / ${cpu.physical_cores} physical` : ''}`
          }
        />
        <KeyValueRow
          label="Frequency"
          value={
            cpu?.frequency_mhz === null || cpu?.frequency_mhz === undefined
              ? null
              : `${formatMhz(cpu.frequency_mhz)}${cpu.frequency_max_mhz !== null ? ` (max ${formatMhz(cpu.frequency_max_mhz)})` : ''}`
          }
        />
        <KeyValueRow
          label="Load 1m / 5m / 15m"
          value={load.length ? load.map((value) => (value === null ? 'n/a' : value.toFixed(2))).join(' / ') : null}
        />
      </div>
      {cores.length > 0 ? (
        <div className="mt-4">
          <p className="mb-2 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">Per-core utilization</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
            {cores.map((value, index) => (
              <div key={`core-${index}`} className="rounded-inner border border-line-subtle bg-bg-base p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-ink-secondary">C{index}</span>
                  <span className={cn('text-xs font-bold tabular-nums', toneText[severityTone(value)])}>
                    {formatPercent(value, 0)}
                  </span>
                </div>
                <ProgressBar percent={value} tone={severityTone(value)} label={`Core ${index}`} className="mt-2" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="mt-4 text-xs text-ink-muted">Per-core utilization is unavailable for this node.</p>
      )}
      <div className="mt-5 border-t border-line-subtle pt-4">
        <SectionHeader title="CPU history · last hour" icon={Activity} />
        {history.isPending ? (
          <LoadingSkeleton rows={2} />
        ) : history.isError ? (
          <ErrorState message={history.error.message} onRetry={() => void history.refetch()} />
        ) : (
          <MetricChart
            data={downsampleSeries(seriesFromSamples(history.data?.samples ?? []), ['v'])}
            series={[{ key: 'v', label: 'CPU %', color: '#7C9CFF' }]}
            rangeMinutes={60}
            yDomain={[0, 100]}
            formatY={(value) => `${Math.round(value)}%`}
            formatValue={(value) => formatPercent(value)}
            title="CPU history"
          />
        )}
      </div>
    </Section>
  );
}

function MemorySection({
  memory,
  nodeId,
}: {
  memory: MemoryMetrics | null;
  nodeId: string;
}): React.JSX.Element {
  const history = useMemoryHistory(nodeId, 60);
  return (
    <Section title="Memory" icon={MemoryStick}>
      <div className="grid gap-3 sm:grid-cols-2">
        <MetricCard
          title="Used"
          value={formatPercent(memory?.used_percent)}
          icon={MemoryStick}
          percent={memory?.used_percent}
          tone={severityTone(memory?.used_percent)}
        />
        <MetricCard
          title="Swap"
          value={formatPercent(memory?.swap_percent)}
          icon={HardDrive}
          percent={memory?.swap_percent}
          tone={severityTone(memory?.swap_percent)}
        />
      </div>
      <div className="mt-4 grid gap-x-6 sm:grid-cols-2">
        <KeyValueRow label="Total" value={formatBytes(memory?.total_bytes)} />
        <KeyValueRow label="Used" value={formatBytes(memory?.used_bytes)} />
        <KeyValueRow label="Available" value={formatBytes(memory?.available_bytes)} />
        <KeyValueRow label="Cached" value={formatBytes(memory?.cached_bytes)} />
        <KeyValueRow label="Buffers" value={formatBytes(memory?.buffers_bytes)} />
        <KeyValueRow label="Free" value={formatBytes(memory?.free_bytes)} />
        <KeyValueRow
          label="Swap used"
          value={
            memory?.swap_used_bytes === null || memory?.swap_used_bytes === undefined
              ? null
              : `${formatBytes(memory.swap_used_bytes)}${memory.swap_total_bytes !== null ? ` of ${formatBytes(memory.swap_total_bytes)}` : ''}`
          }
        />
      </div>
      {memory?.swap_total_bytes === 0 ? <p className="mt-2 text-xs text-ink-muted">No swap configured.</p> : null}
      <div className="mt-5 border-t border-line-subtle pt-4">
        <SectionHeader title="Memory history · last hour" icon={Activity} />
        {history.isPending ? (
          <LoadingSkeleton rows={2} />
        ) : history.isError ? (
          <ErrorState message={history.error.message} onRetry={() => void history.refetch()} />
        ) : (
          <MetricChart
            data={downsampleSeries(seriesFromSamples(history.data?.samples ?? []), ['v'])}
            series={[{ key: 'v', label: 'RAM %', color: '#34D399' }]}
            rangeMinutes={60}
            yDomain={[0, 100]}
            formatY={(value) => `${Math.round(value)}%`}
            formatValue={(value) => formatPercent(value)}
            title="Memory history"
          />
        )}
      </div>
    </Section>
  );
}

function StorageSection({ devices }: { devices: StorageDeviceMetrics[] | null }): React.JSX.Element {
  const keys = uniqueKeys(devices ?? [], (device) => device.mount_point ?? device.device ?? 'disk');
  return (
    <Section title="Storage" icon={HardDrive}>
      {devices === null ? (
        <p className="text-sm text-ink-secondary">Storage metrics were not reported by this node.</p>
      ) : devices.length === 0 ? (
        <p className="text-sm text-ink-secondary">No storage devices were reported.</p>
      ) : (
        <div className="space-y-4">
          {devices.map((device, index) => (
            <div key={keys[index]} className="border-b border-line-subtle pb-4 last:border-0 last:pb-0">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-ink-primary">
                    {device.mount_point ?? device.device ?? 'disk'}
                  </p>
                  <p className="truncate text-xs text-ink-secondary">
                    {device.device ?? 'device n/a'}
                    {device.filesystem_type ? ` · ${device.filesystem_type}` : ''}
                  </p>
                </div>
                <span className={cn('text-sm font-bold tabular-nums', toneText[severityTone(device.used_percent)])}>
                  {formatPercent(device.used_percent)}
                </span>
              </div>
              <ProgressBar
                percent={device.used_percent}
                tone={severityTone(device.used_percent)}
                label={`${device.mount_point ?? 'disk'} usage`}
                className="mt-2"
              />
              <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
                <KeyValueRow label="Used" value={formatBytes(device.used_bytes)} />
                <KeyValueRow label="Free" value={formatBytes(device.free_bytes)} />
                <KeyValueRow label="Total" value={formatBytes(device.total_bytes)} />
                <KeyValueRow label="I/O utilization" value={formatPercent(device.io_utilization_percent, 0)} />
                <KeyValueRow
                  label="Read / write"
                  value={
                    device.read_bytes_per_second === null && device.write_bytes_per_second === null
                      ? null
                      : `${formatRate(device.read_bytes_per_second)} / ${formatRate(device.write_bytes_per_second)}`
                  }
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function NetworkSection({ network, nodeId }: { network: NetworkMetrics | null; nodeId: string }): React.JSX.Element {
  const history = useNetworkHistory(nodeId, 60);
  const rawInterfaces = network?.interfaces;
  const interfaces = (rawInterfaces ?? []).filter((iface) => !iface.is_loopback);
  return (
    <Section title="Network" icon={Network}>
      <div className="grid gap-3 sm:grid-cols-2">
        <MetricCard title="Download" value={formatRate(network?.rx_bytes_per_second)} icon={ArrowDownToLine} />
        <MetricCard title="Upload" value={formatRate(network?.tx_bytes_per_second)} icon={ArrowUpFromLine} />
      </div>
      <div className="mt-4 grid gap-x-6 sm:grid-cols-2">
        <KeyValueRow label="RX transferred" value={formatBytes(network?.rx_bytes_total)} />
        <KeyValueRow label="TX transferred" value={formatBytes(network?.tx_bytes_total)} />
      </div>
      {rawInterfaces === null || rawInterfaces === undefined ? (
        <p className="mt-3 text-xs text-ink-muted">Network interface metrics were not reported.</p>
      ) : interfaces.length === 0 ? (
        <p className="mt-3 text-xs text-ink-muted">No non-loopback interfaces were reported.</p>
      ) : (
        <div className="mt-4 space-y-2">
          {interfaces.map((iface) => (
            <div key={iface.name} className="rounded-inner border border-line-subtle bg-bg-base p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Network className="size-4 text-ink-muted" aria-hidden="true" />
                  <span className="text-sm font-semibold text-ink-primary">{iface.name}</span>
                  {iface.is_tailscale ? <Badge tone="info">Tailscale</Badge> : null}
                </div>
                <Badge tone={iface.status_up === false ? 'critical' : iface.status_up === true ? 'healthy' : 'neutral'}>
                  {iface.status_up === null ? 'state n/a' : iface.status_up ? 'up' : 'down'}
                </Badge>
              </div>
              <div className="mt-2 grid gap-x-6 sm:grid-cols-2">
                <KeyValueRow label="RX" value={formatRate(iface.rx_bytes_per_second)} />
                <KeyValueRow label="TX" value={formatRate(iface.tx_bytes_per_second)} />
                <KeyValueRow
                  label="Addresses"
                  value={[...(iface.ipv4_addresses ?? []), ...(iface.ipv6_addresses ?? [])].join(', ') || null}
                />
                <KeyValueRow
                  label="Errors / drops"
                  value={(() => {
                    const values = [iface.errors_rx, iface.errors_tx, iface.drops_rx, iface.drops_tx];
                    if (values.every((value) => value === null || value === undefined)) return null;
                    if (values.every((value) => value === 0)) return 'none reported';
                    return `${iface.errors_rx ?? 'n/a'}/${iface.errors_tx ?? 'n/a'} · ${iface.drops_rx ?? 'n/a'}/${iface.drops_tx ?? 'n/a'}`;
                  })()}
                />
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="mt-5 border-t border-line-subtle pt-4">
        <SectionHeader title="Network history · last hour" icon={Activity} />
        {history.isPending ? (
          <LoadingSkeleton rows={2} />
        ) : history.isError ? (
          <ErrorState message={history.error.message} onRetry={() => void history.refetch()} />
        ) : (
          <MetricChart
            data={downsampleSeries(networkSeriesFromSamples(history.data?.samples ?? []), ['rx', 'tx'])}
            series={[
              { key: 'rx', label: 'RX', color: '#7C9CFF' },
              { key: 'tx', label: 'TX', color: '#34D399' },
            ]}
            rangeMinutes={60}
            formatY={(value) => formatRate(value)}
            formatValue={(value) => formatRate(value)}
            title="Network history"
          />
        )}
      </div>
    </Section>
  );
}

function SensorsSection({ snapshot }: { snapshot: TelemetryPayload }): React.JSX.Element {
  const temperatures = snapshot.temperatures;
  const fans = snapshot.fans;
  return (
    <Section title="Sensors" icon={Thermometer}>
      {temperatures == null && fans == null ? (
        <p className="text-sm leading-6 text-ink-secondary">
          Sensor metrics were not reported by this node.
        </p>
      ) : (temperatures?.length ?? 0) === 0 && (fans?.length ?? 0) === 0 ? (
        <p className="text-sm leading-6 text-ink-secondary">
          No temperature or fan sensors were reported. Hardware or permissions may not expose them;
          no reading is invented.
        </p>
      ) : (
        <div className="grid gap-x-6 sm:grid-cols-2">
          {(temperatures ?? []).map((reading, index) => (
            <KeyValueRow
              key={`temp-${index}`}
              label={`${reading.label ?? 'temperature'}${reading.source ? ` · ${reading.source}` : ''}`}
              value={formatTemp(reading.celsius)}
            />
          ))}
          {(fans ?? []).map((fan, index) => (
            <KeyValueRow key={`fan-${index}`} label={fan.label ?? 'fan'} value={formatRpm(fan.rpm)} />
          ))}
        </div>
      )}
      <p className="mt-3 text-[11px] text-ink-muted">
        Temperature history is not exposed by the gateway; only current readings are shown.
      </p>
    </Section>
  );
}

function GpuSection({ gpus }: { gpus: GpuMetrics[] | null }): React.JSX.Element {
  return (
    <Section title="GPU" icon={Monitor}>
      {gpus === null ? (
        <p className="text-sm leading-6 text-ink-secondary">GPU metrics were not reported by this node.</p>
      ) : gpus.length === 0 ? (
        <p className="text-sm leading-6 text-ink-secondary">
          No GPU was exposed by this node. Integrated GPUs often do not expose utilization on Linux.
        </p>
      ) : (
        <div className="space-y-4">
          {gpus.map((gpu, index) => (
            <div key={`gpu-${index}`} className="border-b border-line-subtle pb-4 last:border-0 last:pb-0">
              <p className="text-sm font-semibold text-ink-primary">
                {gpu.model ?? 'GPU'}
                {gpu.vendor ? ` · ${gpu.vendor}` : ''}
              </p>
              <div className="mt-2 grid gap-x-6 sm:grid-cols-2">
                <KeyValueRow label="Utilization" value={formatPercent(gpu.utilization_percent)} />
                <KeyValueRow label="Temperature" value={formatTemp(gpu.temperature_celsius)} />
                <KeyValueRow
                  label="VRAM"
                  value={
                    gpu.memory_used_bytes === null
                      ? null
                      : `${formatBytes(gpu.memory_used_bytes)}${gpu.memory_total_bytes !== null ? ` of ${formatBytes(gpu.memory_total_bytes)}` : ''}`
                  }
                />
                <KeyValueRow label="Power" value={gpu.power_watts === null ? null : `${gpu.power_watts.toFixed(1)} W`} />
              </div>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}

function DockerSection({ docker }: { docker: DockerInfo | null }): React.JSX.Element {
  const containers = docker?.containers;
  return (
    <Section
      title="Docker"
      icon={Boxes}
      right={
        <Link to="/docker" className="text-xs font-semibold text-accent hover:underline">
          Open Docker
        </Link>
      }
    >
      {!docker || docker.available === null ? (
        <p className="text-sm leading-6 text-ink-secondary">
          Docker availability was not reported by this node.
        </p>
      ) : docker.available === false ? (
        <p className="text-sm leading-6 text-ink-secondary">
          Docker is not available on this node (socket absent or unreadable). This is not an error state.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {docker.node_role ? <Badge tone="neutral" dot>role: {docker.node_role}</Badge> : null}
            {docker.node_availability ? <Badge tone="neutral">availability: {docker.node_availability}</Badge> : null}
            {docker.engine_version ? <Badge tone="info">engine {docker.engine_version}</Badge> : null}
          </div>
          <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
            <KeyValueRow label="Swarm state" value={docker.swarm_node_state} />
            <KeyValueRow label="Manager status" value={docker.manager_status} />
            <KeyValueRow label="Containers" value={containers == null ? null : String(containers.length)} />
            <KeyValueRow label="Running" value={containers == null ? null : String(containers.filter((container) => container.state === 'running').length)} />
          </div>
          {containers && containers.length > 0 ? (
            <div className="mt-3 space-y-2">
              {containers.slice(0, 6).map((container, index) => (
                <div key={container.id ?? `container-${index}`} className="flex items-center justify-between gap-3 rounded-inner border border-line-subtle bg-bg-base px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-ink-primary">{container.name ?? 'container'}</p>
                    <p className="truncate text-[11px] text-ink-secondary">{container.image ?? 'image n/a'}</p>
                  </div>
                  <Badge tone={container.state === 'running' ? 'healthy' : container.state === 'exited' ? 'critical' : 'warning'}>
                    {container.state ?? 'state n/a'}
                  </Badge>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

function SystemSection({ system, detail }: { system: SystemInfo | null; detail: NodeDetail }): React.JSX.Element {
  const health = detail.snapshot?.health;
  return (
    <Section title="System & agent" icon={Info}>
      <div className="grid gap-x-6 sm:grid-cols-2">
        <KeyValueRow label="Hostname" value={system?.hostname ?? detail.hostname} />
        <KeyValueRow
          label="Distribution"
          value={
            system?.distribution === null || system?.distribution === undefined
              ? null
              : `${system.distribution}${system.distribution_version ? ` ${system.distribution_version}` : ''}`
          }
        />
        <KeyValueRow label="Kernel" value={system?.kernel} />
        <KeyValueRow label="Architecture" value={system?.architecture} />
        <KeyValueRow label="Uptime" value={formatUptime(system?.uptime_seconds ?? detail.snapshot?.uptime_seconds)} />
        <KeyValueRow label="Boot time" value={system?.boot_time ? formatDateTime(system.boot_time) : null} />
        <KeyValueRow label="Logged-in users" value={system?.logged_in_users == null ? null : String(system.logged_in_users)} />
        <KeyValueRow label="Agent version" value={detail.agent_version ?? health?.agent_version} />
        <KeyValueRow label="Last telemetry" value={formatDateTime(detail.last_telemetry_at)} />
        <KeyValueRow label="Registered" value={formatDateTime(detail.registered_at)} />
        <KeyValueRow label="Capabilities" value={(detail.capabilities ?? []).join(', ') || null} />
        <KeyValueRow label="Clock synchronized" value={health?.clock_synchronized == null ? null : health.clock_synchronized ? 'yes' : 'no'} />
        <KeyValueRow label="Collection errors" value={health?.collection_errors == null ? null : String(health.collection_errors)} />
        <KeyValueRow label="Queue depth" value={health?.queue_depth == null ? null : String(health.queue_depth)} />
        <KeyValueRow label="Send failures" value={health?.send_failures == null ? null : String(health.send_failures)} />
        <KeyValueRow label="Last send error" value={health?.last_send_error} />
      </div>
      {system?.reboot_required ? (
        <div className="mt-3">
          <Badge tone="warning" dot>
            reboot required
          </Badge>
        </div>
      ) : null}
    </Section>
  );
}

function ProcessesPreview({ nodeId }: { nodeId: string }): React.JSX.Element {
  const processes = useNodeProcesses(nodeId);
  const rows = processes.data?.process_summary?.top_cpu ?? [];
  return (
    <Section
      title="Top processes"
      icon={ListTree}
      right={
        <Link to={`/processes?node=${encodeURIComponent(nodeId)}`} className="text-xs font-semibold text-accent hover:underline">
          All processes
        </Link>
      }
    >
      {processes.isPending ? (
        <LoadingSkeleton rows={2} />
      ) : processes.isError ? (
        <ErrorState message={processes.error.message} onRetry={() => void processes.refetch()} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-secondary">No process scan has been reported yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[10px] uppercase tracking-[0.1em] text-ink-muted">
              <tr>
                <th className="py-2 font-semibold">PID</th>
                <th className="py-2 font-semibold">Process</th>
                <th className="py-2 text-right font-semibold">CPU</th>
                <th className="py-2 text-right font-semibold">RAM</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 5).map((record: ProcessRecord) => (
                <tr key={record.pid} className="border-t border-line-subtle">
                  <td className="py-2 font-mono text-ink-secondary">{record.pid}</td>
                  <td className="max-w-[220px] truncate py-2 font-semibold text-ink-primary">{record.name ?? 'unknown'}</td>
                  <td className={cn('py-2 text-right font-semibold tabular-nums', toneText[severityTone(record.cpu_percent)])}>
                    {formatCpuPercent(record.cpu_percent, 0)}
                  </td>
                  <td className="py-2 text-right font-semibold tabular-nums text-ink-primary">
                    {formatPercent(record.memory_percent, 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}


function OllamaSection({ ollama }: { ollama: OllamaInfo | null }): React.JSX.Element {
  return (
    <Section title="Ollama" icon={Sparkles}>
      {ollama === null ? (
        <p className="text-sm leading-6 text-ink-secondary">
          Ollama status was not reported by this node. It is an optional integration.
        </p>
      ) : ollama.available === null ? (
        <p className="text-sm leading-6 text-ink-secondary">
          Ollama availability is unknown for this node.
        </p>
      ) : !ollama.available ? (
        <div className="space-y-2">
          <p className="text-sm leading-6 text-ink-secondary">
            Ollama not detected on this machine. This is an optional integration, not an error.
          </p>
          {ollama.error ? <p className="text-xs text-status-warning">{ollama.error}</p> : null}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Badge tone="healthy" dot>available</Badge>
            {ollama.version ? <Badge tone="info">v{ollama.version}</Badge> : null}
          </div>
          {ollama.error ? <p className="text-xs text-status-warning">{ollama.error}</p> : null}
          <div>
            <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">
              Installed models
            </p>
            {(ollama.models ?? []).length === 0 ? (
              <p className="text-xs text-ink-secondary">No installed models reported.</p>
            ) : (
              (ollama.models ?? []).map((model, index) => (
                <KeyValueRow key={`model-${index}`} label={model.name ?? 'model'} value={formatBytes(model.size_bytes)} />
              ))
            )}
          </div>
          <div>
            <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">
              Loaded in memory
            </p>
            {(ollama.loaded ?? []).length === 0 ? (
              <p className="text-xs text-ink-secondary">No loaded models reported.</p>
            ) : (
              (ollama.loaded ?? []).map((model, index) => (
                <KeyValueRow key={`loaded-${index}`} label={model.name ?? 'model'} value={formatBytes(model.size_bytes)} />
              ))
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

export function MachineDetailPage(): React.JSX.Element {
  const { nodeId = '' } = useParams();
  const now = useNow();
  const node = useNode(nodeId || null);
  const data = node.data;
  const snapshot = data?.snapshot ?? null;
  const hasGpu = (snapshot?.gpu?.length ?? 0) > 0;
  const displayName = machineDisplayName(nodeId, data?.hostname);
  const hostname = machineHostname(nodeId, data?.hostname);
  const freshness = data ? freshnessForNode(data, node.dataUpdatedAt || now, now) : 'unknown';
  const fTone = freshnessTone(freshness);

  return (
    <div>
      <PageHeader
        title={displayName}
        subtitle={`${hostname} · node ${nodeId}${data ? ` · ${data.status}` : ''}`}
        eyebrow="Machine"
        actions={
          <>
            <Link
              to="/machines"
              className="inline-flex min-h-11 items-center gap-2 rounded-button border border-line-subtle bg-bg-surface px-3 text-xs font-semibold text-ink-secondary hover:border-line-strong hover:text-ink-primary"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
              Machines
            </Link>
            {data ? (
              <>
                <FreshnessChip word={freshness} age={formatAge(ageSeconds(data.last_telemetry_at, now))} tone={fTone} />
              </>
            ) : null}
          </>
        }
      />

      {node.isPending && !data ? (
        <LoadingSkeleton rows={6} />
      ) : node.isError ? (
        <ErrorState message={node.error.message} onRetry={() => void node.refetch()} />
      ) : !snapshot ? (
        <EmptyState
          title="No telemetry snapshot yet"
          message="This node is registered but has not sent a complete payload. Sections populate after the first accepted telemetry."
        />
      ) : (
        <div className="space-y-4">
          <Summary snapshot={snapshot} />
          <div className="grid items-start gap-4 xl:grid-cols-2">
            <CpuSection cpu={snapshot.cpu} nodeId={nodeId} />
            {hasGpu ? <GpuSection gpus={snapshot.gpu} /> : null}
            <MemorySection memory={snapshot.memory} nodeId={nodeId} />
            <StorageSection devices={snapshot.storage} />
            <NetworkSection network={snapshot.network} nodeId={nodeId} />
            <SensorsSection snapshot={snapshot} />
            {hasGpu ? null : <GpuSection gpus={snapshot.gpu} />}
            <DockerSection docker={snapshot.docker} />
            <ProcessesPreview nodeId={nodeId} />
          </div>
          <SystemSection system={snapshot.system} detail={data as NodeDetail} />
          <OllamaSection ollama={snapshot.ollama} />
          <div className="flex items-center gap-2 text-[11px] text-ink-muted">
            <Server className="size-4" aria-hidden="true" />
            {nodeId} · last snapshot {formatDateTime(data?.last_telemetry_at)}
            <span className="text-ink-muted">·</span>
            <Gauge className="size-4" aria-hidden="true" />
            {formatPercent(snapshot.cpu?.usage_percent)} CPU
            <span className="text-ink-muted">·</span>
            <Fan className="size-4" aria-hidden="true" />
            {formatTemp(snapshot.cpu?.temperature_celsius)}
          </div>
        </div>
      )}
    </div>
  );
}
