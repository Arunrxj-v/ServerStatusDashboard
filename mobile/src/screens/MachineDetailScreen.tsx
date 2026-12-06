/**
 * MachineDetailScreen — full node detail from the latest telemetry snapshot
 * (GET /nodes/{id}). Sections per the design-system contract: CPU (value +
 * per-core grid + load + frequency), Memory (+ swap + cached), Storage
 * (per-mount bars + I/O), Network (per-interface + totals), Sensors, GPU,
 * System info, Docker node info. Null metrics render "n/a" — never zeros.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { describeApiError } from '../api/client';
import {
  formatBytes,
  formatMhz,
  formatPercent,
  formatRate,
  formatRpm,
  formatTemp,
  formatUptime,
  parseTimestamp,
} from '../domain/format';
import {
  severityColor,
  severityForPercent,
  statusColor,
} from '../domain/status';
import type {
  CpuMetrics,
  DockerInfo,
  GpuMetrics,
  MemoryMetrics,
  NetworkMetrics,
  StorageDeviceMetrics,
  SystemInfo,
  TelemetryPayload,
} from '../domain/types';
import { useNow } from '../hooks/useNow';
import { useNodeDetail } from '../hooks/useNodes';
import type { MachineDetailScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FreshnessChip } from '../components/FreshnessChip';
import { KeyValueRow } from '../components/KeyValueRow';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { MetricCard } from '../components/MetricCard';
import { ProgressBar } from '../components/ProgressBar';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { StatusDot } from '../components/StatusDot';
import { Tag } from '../components/Tag';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
  spacing,
  type,
} from '../theme/tokens';

const PER_CORE_COLUMNS = 4;

export function MachineDetailScreen({
  route,
  navigation,
}: MachineDetailScreenProps): React.JSX.Element {
  const nodeId = route.params.nodeId;
  const nowMs = useNow();
  const connected = useSession((state) => state.connected);
  const detail = useNodeDetail(nodeId);

  let body: React.ReactNode;
  if (!connected) {
    body = (
      <EmptyState
        title="No gateway connected"
        message="Connect to a gateway in Settings to inspect machines."
        actionLabel="Open Settings"
        onAction={() => {
          navigation.navigate('Tabs', {
            screen: 'More',
            params: { screen: 'Settings' },
          });
        }}
        testID="machine-detail-disconnected"
      />
    );
  } else if (detail.isPending && !detail.data) {
    body = <LoadingSkeleton rows={5} testID="machine-detail-skeleton" />;
  } else if (detail.isError) {
    body = (
      <ErrorState
        message={describeApiError(detail.error)}
        onRetry={() => {
          void detail.refetch();
        }}
        testID="machine-detail-error"
      />
    );
  } else if (detail.data) {
    const node = detail.data;
    body = node.snapshot ? (
      <SnapshotSections snapshot={node.snapshot} />
    ) : (
      <EmptyState
        title="No telemetry snapshot yet"
        message="This node is registered but has not sent a complete payload. Sections below populate within seconds of the first accepted telemetry."
        testID="machine-detail-no-snapshot"
      />
    );
  } else {
    body = null;
  }

  return (
    <Screen
      title={detail.data?.hostname ?? nodeId}
      onBack={() => {
        navigation.goBack();
      }}
      bottomInset
      headerRight={
        connected && detail.data ? (
          <View style={styles.headerStatusRow}>
            <StatusDot
              color={statusColor(detail.data.status)}
              label={`Status ${detail.data.status}`}
            />
            <FreshnessChip
              receivedAtMs={parseTimestamp(detail.data.last_telemetry_at)}
              nowMs={nowMs}
              testID="machine-detail-chip"
            />
          </View>
        ) : null
      }
    >
      {body}
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// Section scaffolding
// ---------------------------------------------------------------------------

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <View>
      <SectionHeader title={title} />
      <View style={[glassCard, styles.sectionCard]}>{children}</View>
    </View>
  );
}

function SnapshotSections({
  snapshot,
}: {
  snapshot: TelemetryPayload;
}): React.JSX.Element {
  return (
    <>
      {snapshot.cpu ? <CpuSection cpu={snapshot.cpu} /> : null}
      {snapshot.memory ? <MemorySection memory={snapshot.memory} /> : null}
      {snapshot.storage && snapshot.storage.length > 0 ? (
        <StorageSection devices={snapshot.storage} />
      ) : null}
      {snapshot.network ? <NetworkSection network={snapshot.network} /> : null}
      <SensorsSection snapshot={snapshot} />
      <GpuSection gpus={snapshot.gpu} />
      {snapshot.system ? <SystemSection system={snapshot.system} health={snapshot.health} /> : null}
      <DockerSection docker={snapshot.docker} />
    </>
  );
}

// ---------------------------------------------------------------------------
// CPU
// ---------------------------------------------------------------------------

function CpuSection({ cpu }: { cpu: CpuMetrics }): React.JSX.Element {
  const cores = cpu.per_core ?? [];
  const load = cpu.load_average ?? [];
  return (
    <Section title="CPU">
      <View style={styles.metricRow}>
        <MetricCard
          title="CPU usage"
          value={formatPercent(cpu.usage_percent)}
          unavailable={cpu.usage_percent === null}
          variant="compact"
          testID="cpu-usage-card"
        />
        <MetricCard
          title="CPU temp"
          value={formatTemp(cpu.temperature_celsius)}
          unavailable={cpu.temperature_celsius === null}
          variant="compact"
        />
      </View>
      <ProgressBar
        percent={cpu.usage_percent}
        label="CPU usage"
        testID="cpu-usage-bar"
      />
      {cores.length > 0 ? (
        <View style={styles.coreGrid} testID="cpu-core-grid">
          {cores.map((value, index) => {
            const severity = severityForPercent(value);
            return (
              <MetricCard
                key={index}
                title={`C${index}`}
                value={formatPercent(value, 0)}
                unavailable={value === null}
                status={severity}
                statusColor={severityColor(severity)}
                variant="compact"
                style={styles.coreCell}
                testID={`cpu-core-${index}`}
              />
            );
          })}
        </View>
      ) : (
        <Text style={styles.unavailableNote}>Per-core usage unavailable.</Text>
      )}
      <KeyValueRow label="Model" value={cpu.model_name} />
      <KeyValueRow label="Architecture" value={cpu.architecture} />
      <KeyValueRow
        label="Cores"
        value={
          cpu.logical_cores === null
            ? null
            : `${cpu.logical_cores} logical${
                cpu.physical_cores !== null ? ` / ${cpu.physical_cores} physical` : ''
              }`
        }
      />
      <KeyValueRow
        label="Frequency"
        value={
          cpu.frequency_mhz === null
            ? null
            : `${formatMhz(cpu.frequency_mhz)}${
                cpu.frequency_max_mhz !== null
                  ? ` (max ${formatMhz(cpu.frequency_max_mhz)})`
                  : ''
              }`
        }
      />
      <KeyValueRow
        label="Load 1m / 5m / 15m"
        value={
          load.length === 0
            ? null
            : load.map((value) => (value === null ? 'n/a' : value.toFixed(2))).join(' / ')
        }
      />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

function MemorySection({ memory }: { memory: MemoryMetrics }): React.JSX.Element {
  return (
    <Section title="Memory">
      <View style={styles.metricRow}>
        <MetricCard
          title="Used"
          value={formatPercent(memory.used_percent)}
          unavailable={memory.used_percent === null}
          variant="compact"
          testID="memory-used-card"
        />
        <MetricCard
          title="Swap"
          value={formatPercent(memory.swap_percent)}
          unavailable={memory.swap_percent === null}
          variant="compact"
        />
      </View>
      <ProgressBar percent={memory.used_percent} label="Memory usage" />
      <KeyValueRow label="Total" value={formatBytes(memory.total_bytes)} />
      <KeyValueRow label="Used" value={formatBytes(memory.used_bytes)} />
      <KeyValueRow label="Available" value={formatBytes(memory.available_bytes)} />
      <KeyValueRow label="Cached" value={formatBytes(memory.cached_bytes)} />
      <KeyValueRow label="Buffers" value={formatBytes(memory.buffers_bytes)} />
      <KeyValueRow label="Free" value={formatBytes(memory.free_bytes)} />
      <KeyValueRow
        label="Swap used"
        value={
          memory.swap_used_bytes === null
            ? null
            : `${formatBytes(memory.swap_used_bytes)}${
                memory.swap_total_bytes !== null
                  ? ` of ${formatBytes(memory.swap_total_bytes)}`
                  : ''
              }`
        }
      />
      {memory.swap_total_bytes === 0 ? (
        <Text style={styles.unavailableNote}>No swap configured.</Text>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

function StorageSection({
  devices,
}: {
  devices: StorageDeviceMetrics[];
}): React.JSX.Element {
  return (
    <Section title="Storage">
      {devices.map((device, index) => (
        <View key={`${device.device ?? device.mount_point ?? index}`} style={styles.deviceBlock}>
          <View style={styles.deviceTitleRow}>
            <Text style={styles.deviceName} numberOfLines={1}>
              {device.device ?? 'device'}
            </Text>
            <Text style={styles.deviceMount} numberOfLines={1}>
              {device.mount_point ?? 'mount unknown'}
              {device.filesystem_type ? ` · ${device.filesystem_type}` : ''}
            </Text>
          </View>
          <ProgressBar
            percent={device.used_percent}
            label={`${device.mount_point ?? device.device ?? 'disk'} usage`}
          />
          <KeyValueRow label="Used" value={formatBytes(device.used_bytes)} />
          <KeyValueRow label="Free" value={formatBytes(device.free_bytes)} />
          <KeyValueRow label="Total" value={formatBytes(device.total_bytes)} />
          <KeyValueRow
            label="Read / write"
            value={
              device.read_bytes_per_second === null &&
              device.write_bytes_per_second === null
                ? null
                : `${formatRate(device.read_bytes_per_second)} / ${formatRate(
                    device.write_bytes_per_second,
                  )}`
            }
          />
          <KeyValueRow
            label="I/O utilization"
            value={formatPercent(device.io_utilization_percent, 0)}
          />
        </View>
      ))}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

function NetworkSection({ network }: { network: NetworkMetrics }): React.JSX.Element {
  const interfaces = (network.interfaces ?? []).filter((iface) => !iface.is_loopback);
  return (
    <Section title="Network">
      <View style={styles.metricRow}>
        <MetricCard
          title="RX total"
          value={formatRate(network.rx_bytes_per_second)}
          unavailable={network.rx_bytes_per_second === null}
          variant="compact"
        />
        <MetricCard
          title="TX total"
          value={formatRate(network.tx_bytes_per_second)}
          unavailable={network.tx_bytes_per_second === null}
          variant="compact"
        />
      </View>
      {interfaces.length === 0 ? (
        <Text style={styles.unavailableNote}>
          No non-loopback interfaces reported.
        </Text>
      ) : (
        interfaces.map((iface) => (
          <View key={iface.name} style={styles.deviceBlock}>
            <View style={styles.deviceTitleRow}>
              <Text style={styles.deviceName} numberOfLines={1}>
                {iface.name}
              </Text>
              <View style={styles.badgesRow}>
                <Tag
                  label={iface.status_up === null ? 'state n/a' : iface.status_up ? 'up' : 'down'}
                  severity={iface.status_up === null ? 'unknown' : iface.status_up ? 'healthy' : 'critical'}
                />
                {iface.is_tailscale ? <Chip label="Tailscale" tone="accent" /> : null}
              </View>
            </View>
            <KeyValueRow label="RX" value={formatRate(iface.rx_bytes_per_second)} />
            <KeyValueRow label="TX" value={formatRate(iface.tx_bytes_per_second)} />
            {(iface.errors_rx ?? 0) + (iface.errors_tx ?? 0) > 0 ||
            (iface.drops_rx ?? 0) + (iface.drops_tx ?? 0) > 0 ? (
              <KeyValueRow
                label="Errors / drops"
                value={`${iface.errors_rx ?? 0}/${iface.errors_tx ?? 0} · ${iface.drops_rx ?? 0}/${iface.drops_tx ?? 0}`}
                warn
              />
            ) : null}
          </View>
        ))
      )}
      <KeyValueRow label="RX transferred" value={formatBytes(network.rx_bytes_total)} />
      <KeyValueRow label="TX transferred" value={formatBytes(network.tx_bytes_total)} />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Sensors
// ---------------------------------------------------------------------------

function SensorsSection({
  snapshot,
}: {
  snapshot: TelemetryPayload;
}): React.JSX.Element {
  const temperatures = snapshot.temperatures ?? [];
  const fans = snapshot.fans ?? [];
  return (
    <Section title="Sensors">
      {temperatures.length === 0 && fans.length === 0 ? (
        <Text style={styles.unavailableNote}>
          No temperature or fan sensors reported (permissions or hardware may
          not expose them).
        </Text>
      ) : (
        <>
          {temperatures.map((reading, index) => (
            <KeyValueRow
              key={`${reading.label ?? 'temp'}-${index}`}
              label={reading.label ?? 'temperature'}
              value={formatTemp(reading.celsius)}
            />
          ))}
          {fans.map((fan, index) => (
            <KeyValueRow
              key={`${fan.label ?? 'fan'}-${index}`}
              label={fan.label ?? 'fan'}
              value={formatRpm(fan.rpm)}
            />
          ))}
        </>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// GPU
// ---------------------------------------------------------------------------

function GpuSection({ gpus }: { gpus: GpuMetrics[] | null }): React.JSX.Element {
  const list = gpus ?? [];
  return (
    <Section title="GPU">
      {list.length === 0 ? (
        <Text style={styles.unavailableNote}>No GPU exposed by this node.</Text>
      ) : (
        list.map((gpu, index) => (
          <View key={`${gpu.model ?? 'gpu'}-${index}`} style={styles.deviceBlock}>
            <Text style={styles.deviceName} numberOfLines={1}>
              {gpu.model ?? 'GPU'}
              {gpu.vendor ? ` · ${gpu.vendor}` : ''}
            </Text>
            <KeyValueRow
              label="Utilization"
              value={formatPercent(gpu.utilization_percent)}
            />
            <ProgressBar percent={gpu.utilization_percent} label="GPU usage" />
            <KeyValueRow label="Temperature" value={formatTemp(gpu.temperature_celsius)} />
            <KeyValueRow
              label="VRAM"
              value={
                gpu.memory_used_bytes === null
                  ? null
                  : `${formatBytes(gpu.memory_used_bytes)}${
                      gpu.memory_total_bytes !== null
                        ? ` of ${formatBytes(gpu.memory_total_bytes)}`
                        : ''
                    }`
              }
            />
            <KeyValueRow
              label="Power"
              value={gpu.power_watts === null ? null : `${gpu.power_watts.toFixed(1)} W`}
            />
          </View>
        ))
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// System info + agent health
// ---------------------------------------------------------------------------

function SystemSection({
  system,
  health,
}: {
  system: SystemInfo;
  health: TelemetryPayload['health'];
}): React.JSX.Element {
  const distribution =
    system.distribution === null
      ? null
      : `${system.distribution}${
          system.distribution_version ? ` ${system.distribution_version}` : ''
        }`;
  return (
    <Section title="System">
      <KeyValueRow label="Hostname" value={system.hostname} />
      <KeyValueRow label="Distribution" value={distribution} />
      <KeyValueRow label="Kernel" value={system.kernel} />
      <KeyValueRow label="Architecture" value={system.architecture} />
      <KeyValueRow label="Uptime" value={formatUptime(system.uptime_seconds)} />
      <KeyValueRow
        label="Boot time"
        value={
          system.boot_time === null
            ? null
            : new Date(system.boot_time * 1000).toLocaleString()
        }
      />
      <KeyValueRow
        label="Logged in users"
        value={
          system.logged_in_users === null
            ? null
            : String(system.logged_in_users)
        }
      />
      {system.reboot_required ? (
        <View style={styles.badgesRow}>
          <Tag label="Reboot required" severity="warning" />
        </View>
      ) : null}
      {health ? (
        <>
          <KeyValueRow label="Agent version" value={health.agent_version} />
          <View style={styles.badgesRow}>
            <Tag
              label={
                health.clock_synchronized === null
                  ? 'Clock n/a'
                  : health.clock_synchronized
                    ? 'Clock synced'
                    : 'Clock unsynced'
              }
              severity={
                health.clock_synchronized === null
                  ? 'unknown'
                  : health.clock_synchronized
                    ? 'healthy'
                    : 'warning'
              }
            />
            {(health.collection_errors ?? 0) > 0 ? (
              <Tag label={`Collection errors: ${health.collection_errors}`} severity="warning" />
            ) : null}
          </View>
          <KeyValueRow label="Queue depth" value={health.queue_depth === null ? null : String(health.queue_depth)} />
          <KeyValueRow
            label="Send failures"
            value={health.send_failures === null ? null : String(health.send_failures)}
          />
          <KeyValueRow label="Last send error" value={health.last_send_error} />
        </>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Docker node info
// ---------------------------------------------------------------------------

function DockerSection({ docker }: { docker: DockerInfo | null }): React.JSX.Element {
  if (docker === null || docker.available === false) {
    return (
      <Section title="Docker">
        <Text style={styles.unavailableNote} testID="docker-unavailable-note">
          Docker is not available on this node (socket absent or unreadable).
          This is not an error state.
        </Text>
      </Section>
    );
  }
  const containers = docker.containers ?? [];
  return (
    <Section title="Docker">
      <View style={styles.badgesRow}>
        {docker.node_role ? <Tag label={`Role: ${docker.node_role}`} severity={docker.node_role === 'manager' ? 'healthy' : 'unknown'} /> : null}
        {docker.node_availability ? (
          <Tag
            label={`Availability: ${docker.node_availability}`}
            severity={docker.node_availability === 'active' ? 'healthy' : 'warning'}
          />
        ) : null}
        {docker.manager_status ? (
          <Chip label={`Manager: ${docker.manager_status}`} tone="accent" />
        ) : null}
      </View>
      <KeyValueRow label="Engine" value={docker.engine_version} />
      <KeyValueRow label="Swarm state" value={docker.swarm_node_state} />
      <KeyValueRow
        label="Containers"
        value={containers.length === 0 ? null : `${containers.length} on this node`}
      />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  headerStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  sectionCard: {
    padding: layout.cardPadding,
    gap: spacing.sm,
  },
  metricRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  coreGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  coreCell: {
    flexBasis: `${Math.floor(100 / PER_CORE_COLUMNS) - 3}%`,
  },
  deviceBlock: {
    gap: spacing.sm,
    paddingBottom: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
  },
  deviceTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  deviceName: {
    ...type.body,
    fontWeight: '600',
  },
  deviceMount: {
    ...type.caption,
    flex: 1,
    textAlign: 'right',
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  unavailableNote: {
    ...type.caption,
  },
});
