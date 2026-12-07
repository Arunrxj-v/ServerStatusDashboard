/**
 * AnalyticsScreen — real historical telemetry only. CPU, memory and network
 * charts come from the gateway's downsampled history API. The gateway may
 * clamp the 7d request (default cap 3 days); the screen says so explicitly
 * instead of relabeling clamped data. Temperature/storage history does not
 * exist in the gateway API and is not fabricated.
 */

import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { LucideIcon } from 'lucide-react-native';
import {
  Clock3,
  Cpu,
  MemoryStick,
  Network,
  Server,
} from 'lucide-react-native';
import { describeApiError } from '../api/client';
import { formatRate, parseTimestamp } from '../domain/format';
import {
  HISTORY_RANGE_OPTIONS,
  useHistoryCpu,
  useHistoryMemory,
  useHistoryNetwork,
  type HistoryRangeMinutes,
} from '../hooks/useHistory';
import { useNodes } from '../hooks/useNodes';
import type { MoreScreenProps } from '../navigation';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import {
  MetricChart,
  summarizePercentSeries,
} from '../components/MetricChart';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { SegmentedControl } from '../components/SegmentedControl';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
  spacing,
  type,
} from '../theme/tokens';

interface ChartPoint extends Record<string, number> {
  t: number;
}

export function AnalyticsScreen(): React.JSX.Element {
  const navigation = useNavigation<MoreScreenProps<'Analytics'>['navigation']>();
  const [minutes, setMinutes] = useState<HistoryRangeMinutes>(60);
  const connected = useSession((state) => state.connected);
  const nodesQuery = useNodes();
  const nodes = nodesQuery.data?.nodes ?? [];

  return (
    <Screen
      title="Analytics"
      subtitle="Historical CPU, memory and network from the gateway"
      onBack={() => {
        navigation.goBack();
      }}
    >
      {!connected ? (
        <EmptyState
          title="No gateway connected"
          message="Connect to a gateway in Settings to view history."
          actionLabel="Open Settings"
          onAction={() => {
            navigation.navigate('More', { screen: 'Settings' });
          }}
          testID="analytics-disconnected"
        />
      ) : nodesQuery.isPending && !nodesQuery.data ? (
        <LoadingSkeleton rows={4} testID="analytics-skeleton" />
      ) : nodesQuery.isError ? (
        <ErrorState
          message={describeApiError(nodesQuery.error)}
          onRetry={() => {
            void nodesQuery.refetch();
          }}
          testID="analytics-error"
        />
      ) : nodes.length === 0 ? (
        <EmptyState
          title="No nodes registered"
          message="History charts appear once agents send telemetry."
          testID="analytics-empty"
        />
      ) : (
        <>
          <View style={styles.rangeHeader}>
            <View style={styles.rangeTitleRow}>
              <Clock3
                size={16}
                color={palette.text.muted}
                strokeWidth={2}
              />
              <Text style={styles.rangeTitle}>Time range</Text>
            </View>
            <Text style={styles.rangeNote}>
              Samples are 10-second downscaled series. The gateway retains up
              to 30 days but may cap the API range (default 3 days); the charts
              only draw samples actually returned.
            </Text>
          </View>
          <SegmentedControl<HistoryRangeMinutes>
            options={HISTORY_RANGE_OPTIONS.map((option) => ({
              value: option.minutes,
              label: option.label,
            }))}
            value={minutes}
            onChange={setMinutes}
            label="History range"
            testID="analytics-ranges"
          />
          {minutes === 10080 ? (
            <Text style={styles.clampNote}>
              7d view: if this gateway still uses the default
              HISTORY_MINUTES_MAX=4320, it returns at most 3 days. Raise that
              setting on the gateway to see the full week.
            </Text>
          ) : null}
          <Text style={styles.clampNote}>
            Temperature and storage history are not exposed by the gateway API,
            so they are not charted or invented here.
          </Text>
          {nodes.map((node) => (
            <NodeCharts
              key={node.node_id}
              nodeId={node.node_id}
              minutes={minutes}
            />
          ))}
        </>
      )}
    </Screen>
  );
}

function NodeCharts({
  nodeId,
  minutes,
}: {
  nodeId: string;
  minutes: number;
}): React.JSX.Element {
  const cpu = useHistoryCpu(nodeId, minutes);
  const memory = useHistoryMemory(nodeId, minutes);
  const network = useHistoryNetwork(nodeId, minutes);

  const cpuPoints = useMemo<ChartPoint[]>(
    () => samplesToPoints(cpu.data?.samples, ['v']),
    [cpu.data],
  );
  const memoryPoints = useMemo<ChartPoint[]>(
    () => samplesToPoints(memory.data?.samples, ['v']),
    [memory.data],
  );
  const networkPoints = useMemo<ChartPoint[]>(
    () => networkSamplesToPoints(network.data?.samples),
    [network.data],
  );

  return (
    <View style={styles.nodeCharts}>
      <SectionHeader title={nodeId} icon={Server} />
      <ChartBlock
        label="CPU utilization"
        icon={Cpu}
        query={cpu}
        chart={
          <MetricChart
            data={cpuPoints}
            series={[
              {
                key: 'v',
                label: 'CPU %',
                color: palette.chart.series[0],
              },
            ]}
            yDomain={[0, 100]}
            height={170}
            formatY={(value) => `${Math.round(value)}%`}
            testID={`analytics-cpu-${nodeId}`}
          />
        }
        summary={summarizePercentSeries(cpuPoints, 'v')}
      />
      <ChartBlock
        label="Memory pressure"
        icon={MemoryStick}
        query={memory}
        chart={
          <MetricChart
            data={memoryPoints}
            series={[
              {
                key: 'v',
                label: 'RAM %',
                color: palette.chart.series[1],
              },
            ]}
            yDomain={[0, 100]}
            height={170}
            formatY={(value) => `${Math.round(value)}%`}
            testID={`analytics-memory-${nodeId}`}
          />
        }
        summary={summarizePercentSeries(memoryPoints, 'v')}
      />
      <ChartBlock
        label="Network throughput"
        icon={Network}
        query={network}
        chart={
          <MetricChart
            data={networkPoints}
            series={[
              { key: 'rx', label: 'RX', color: palette.chart.series[0] },
              { key: 'tx', label: 'TX', color: palette.chart.series[1] },
            ]}
            height={170}
            testID={`analytics-network-${nodeId}`}
          />
        }
        summary={summarizeRateSeries(networkPoints)}
      />
    </View>
  );
}

interface QueryLike {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

function ChartBlock({
  label,
  icon: IconComponent,
  query,
  chart,
  summary,
}: {
  label: string;
  icon: LucideIcon;
  query: QueryLike;
  chart: React.ReactNode;
  summary: string;
}): React.JSX.Element {
  return (
    <View style={[glassCard, styles.chartCard]}>
      <View style={styles.chartHeader}>
        <IconComponent
          size={16}
          color={palette.text.muted}
          strokeWidth={2}
        />
        <Text style={styles.chartLabel}>{label}</Text>
      </View>
      {query.isPending && !query.isError ? (
        <LoadingSkeleton rows={2} rowHeight={64} />
      ) : query.isError ? (
        <ErrorState
          title={`${label} unavailable`}
          message={describeApiError(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : (
        <>
          {chart}
          <Text style={styles.summary}>{summary}</Text>
        </>
      )}
    </View>
  );
}

function samplesToPoints(
  samples: readonly { t: string | number; v: number | null }[] | undefined,
  keys: readonly string[],
): ChartPoint[] {
  if (!samples) {
    return [];
  }
  const points: ChartPoint[] = [];
  for (const sample of samples) {
    const t = parseTimestamp(sample.t);
    if (t === null) {
      continue;
    }
    const point: ChartPoint = { t };
    let hasAny = false;
    for (const key of keys) {
      const value = (sample as Record<string, unknown>)[key];
      if (typeof value === 'number' && Number.isFinite(value)) {
        point[key] = value;
        hasAny = true;
      }
    }
    if (hasAny) {
      points.push(point);
    }
  }
  return points;
}

function networkSamplesToPoints(
  samples:
    | readonly { t: string | number; rx: number | null; tx: number | null }[]
    | undefined,
): ChartPoint[] {
  if (!samples) {
    return [];
  }
  const points: ChartPoint[] = [];
  for (const sample of samples) {
    const t = parseTimestamp(sample.t);
    if (t === null) {
      continue;
    }
    const point: ChartPoint = { t };
    let hasAny = false;
    if (typeof sample.rx === 'number' && Number.isFinite(sample.rx)) {
      point.rx = sample.rx;
      hasAny = true;
    }
    if (typeof sample.tx === 'number' && Number.isFinite(sample.tx)) {
      point.tx = sample.tx;
      hasAny = true;
    }
    if (hasAny) {
      points.push(point);
    }
  }
  return points;
}

function summarizeRateSeries(points: readonly ChartPoint[]): string {
  if (points.length === 0) {
    return 'No samples';
  }
  const last = points[points.length - 1];
  return `Latest RX ${formatRate(last.rx ?? null)}, TX ${formatRate(
    last.tx ?? null,
  )}`;
}

const styles = StyleSheet.create({
  rangeHeader: {
    gap: spacing.xs,
  },
  rangeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rangeTitle: {
    ...type.cardTitle,
  },
  rangeNote: {
    ...type.caption,
    fontSize: 11,
  },
  clampNote: {
    ...type.caption,
    fontSize: 11,
    color: palette.text.muted,
  },
  nodeCharts: {
    gap: spacing.md,
    marginTop: spacing.sm,
  },
  chartCard: {
    padding: layout.cardPadding,
    gap: spacing.sm,
  },
  chartHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  chartLabel: {
    ...type.bodyStrong,
    fontSize: 13,
  },
  summary: {
    ...type.caption,
    fontSize: 11,
  },
});
