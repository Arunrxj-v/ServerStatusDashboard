/**
 * AnalyticsScreen — range selector (1h/6h/24h/3d; the gateway clamps
 * `minutes` to [5, 4320], so 7d would silently lie and is NOT offered), one
 * CPU + memory + network chart per node from /history, Victory Native XL via
 * the mockable MetricChart wrapper, plus text summaries (accessibility:
 * charts are never the only representation).
 */

import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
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
import { MetricChart, summarizePercentSeries } from '../components/MetricChart';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { useSession } from '../state/session';
import { palette, radius, spacing, type } from '../theme/tokens';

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
          <View style={styles.rangeRow} testID="analytics-ranges">
            {HISTORY_RANGE_OPTIONS.map((option) => (
              <TouchableOpacity
                key={option.minutes}
                accessibilityRole="button"
                accessibilityLabel={`Range ${option.label}`}
                onPress={() => {
                  setMinutes(option.minutes);
                }}
                style={[
                  styles.rangeOption,
                  minutes === option.minutes ? styles.rangeOptionActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.rangeLabel,
                    minutes === option.minutes ? styles.rangeLabelActive : null,
                  ]}
                >
                  {option.label}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.rangeNote}>
            Samples are 10-second downscaled series; the gateway clamps
            ranges to 3 days maximum.
          </Text>
          {nodes.map((node) => (
            <NodeCharts key={node.node_id} nodeId={node.node_id} minutes={minutes} />
          ))}
        </>
      )}
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// Per-node chart trio
// ---------------------------------------------------------------------------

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
      <SectionHeader title={nodeId} />
      <ChartBlock
        label="CPU"
        query={cpu}
        chart={
          <MetricChart
            data={cpuPoints}
            series={[{ key: 'v', label: 'CPU %', color: palette.chart.series[0] }]}
            yDomain={[0, 100]}
            height={180}
            testID={`analytics-cpu-${nodeId}`}
          />
        }
        summary={summarizePercentSeries(cpuPoints, 'v')}
      />
      <ChartBlock
        label="Memory"
        query={memory}
        chart={
          <MetricChart
            data={memoryPoints}
            series={[{ key: 'v', label: 'RAM %', color: palette.chart.series[1] }]}
            yDomain={[0, 100]}
            height={180}
            testID={`analytics-memory-${nodeId}`}
          />
        }
        summary={summarizePercentSeries(memoryPoints, 'v')}
      />
      <ChartBlock
        label="Network"
        query={network}
        chart={
          <MetricChart
            data={networkPoints}
            series={[
              { key: 'rx', label: 'RX', color: palette.chart.series[0] },
              { key: 'tx', label: 'TX', color: palette.chart.series[1] },
            ]}
            height={180}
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
  query,
  chart,
  summary,
}: {
  label: string;
  query: QueryLike;
  chart: React.ReactNode;
  summary: string;
}): React.JSX.Element {
  return (
    <View style={styles.chartBlock}>
      <Text style={styles.chartLabel}>{label}</Text>
      {query.isPending && !query.isError ? (
        <LoadingSkeleton rows={2} rowHeight={72} />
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

// ---------------------------------------------------------------------------
// Sample conversion
// ---------------------------------------------------------------------------

type RawSample = { t: string | number; v: number | null };
type RawNetworkSample = { t: string | number; rx: number | null; tx: number | null };

function samplesToPoints(
  samples: readonly RawSample[] | undefined,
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
  samples: readonly RawNetworkSample[] | undefined,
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
  return `Latest RX ${formatRate(last.rx ?? null)}, TX ${formatRate(last.tx ?? null)}`;
}

const styles = StyleSheet.create({
  rangeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  rangeOption: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    paddingHorizontal: spacing.lg,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeOptionActive: {
    borderColor: palette.accent.primary,
  },
  rangeLabel: {
    ...type.body,
    color: palette.text.secondary,
    fontWeight: '600',
    fontSize: 14,
  },
  rangeLabelActive: {
    color: palette.accent.primary,
  },
  rangeNote: {
    ...type.caption,
  },
  nodeCharts: {
    gap: spacing.md,
  },
  chartBlock: {
    gap: spacing.sm,
  },
  chartLabel: {
    ...type.cardTitle,
  },
  summary: {
    ...type.caption,
  },
});
