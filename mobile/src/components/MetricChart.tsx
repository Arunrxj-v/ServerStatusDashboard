/**
 * MetricChart — the shared Victory Native XL (Skia) wrapper. Axes are
 * styled from the design tokens, series colors come from `chart.series`,
 * and the first series gets a 12%-opacity area fill per the design system.
 *
 * Tests never render this component: it is isolated behind this single
 * wrapper precisely so `jest.mock` can replace it (Skia cannot run in
 * jsdom/jest). Accessibility: every chart usage also renders a text
 * summary nearby (see AnalyticsScreen).
 */

import React, { useMemo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { matchFont } from 'react-native-skia';
import { Area, CartesianChart, Line } from 'victory-native';
import { formatPercent } from '../domain/format';
import { palette, spacing, type } from '../theme/tokens';

export interface MetricChartSeries {
  /** Key on each datum, e.g. "v" or "rx"/"tx". */
  key: string;
  label: string;
  color: string;
}

export interface MetricChartProps {
  /** Data points: { t: epoch ms, [seriesKey]: number }. */
  data: ReadonlyArray<Record<string, number>>;
  series: ReadonlyArray<MetricChartSeries>;
  /** Y-axis domain, e.g. [0, 100] for percentages. */
  yDomain?: [number, number];
  /** Renders "n/a" instead of an empty frame when there is no data. */
  emptyLabel?: string;
  height?: number;
  /** Format for y tick labels. */
  formatY?: (value: number) => string;
  /** Format for x tick labels (epoch ms input). */
  formatX?: (value: number) => string;
  testID?: string;
}

const CHART_FONT = matchFont({
  fontFamily: Platform.select({ android: 'sans-serif', default: 'Helvetica' }),
  fontSize: 11,
});

function defaultFormatY(value: number): string {
  return `${Math.round(value)}`;
}

function defaultFormatX(value: number): string {
  const date = new Date(value);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function MetricChart({
  data,
  series,
  yDomain,
  emptyLabel = 'No samples yet',
  height = 220,
  formatY = defaultFormatY,
  formatX = defaultFormatX,
  testID,
}: MetricChartProps): React.JSX.Element {
  const points = useMemo(() => {
    // Defensive copy with only finite series values; Victory treats missing
    // keys as gaps instead of fabricating zeros.
    return data
      .map((datum) => {
        const point: Record<string, number> = { t: datum.t };
        for (const s of series) {
          const value = datum[s.key];
          if (typeof value === 'number' && Number.isFinite(value)) {
            point[s.key] = value;
          }
        }
        return point;
      })
      .filter((datum) => series.some((s) => typeof datum[s.key] === 'number'))
      .sort((a, b) => a.t - b.t);
  }, [data, series]);

  if (points.length === 0) {
    return (
      <View style={styles.empty} testID={testID}>
        <Text style={styles.emptyText}>{emptyLabel}</Text>
      </View>
    );
  }

  const yKeys = series.map((s) => s.key);

  return (
    <View style={{ height }} testID={testID}>
      <CartesianChart
        data={points}
        xKey="t"
        yKeys={yKeys}
        domain={yDomain ? { y: yDomain } : undefined}
        axisOptions={{
          font: CHART_FONT,
          labelColor: palette.text.secondary,
          lineColor: palette.border.subtle,
          lineWidth: StyleSheet.hairlineWidth,
          tickCount: { x: 4, y: 4 },
          labelOffset: { x: 4, y: 6 },
          formatXLabel: (label: number) => formatX(label),
          formatYLabel: (label: number) => formatY(label),
        }}
      >
        {({ points, chartBounds }) => (
          <>
            {series.map((s, index) => (
              <React.Fragment key={s.key}>
                {index === 0 ? (
                  <Area
                    points={points[s.key]}
                    y0={chartBounds.bottom}
                    color={s.color}
                    opacity={0.12}
                    curveType="natural"
                    connectMissingData={false}
                  />
                ) : null}
                <Line
                  points={points[s.key]}
                  color={s.color}
                  strokeWidth={2}
                  curveType="natural"
                  connectMissingData={false}
                />
              </React.Fragment>
            ))}
          </>
        )}
      </CartesianChart>
      <View style={styles.legendRow}>
        {series.map((s) => (
          <View key={s.key} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: s.color }]} />
            <Text style={styles.legendLabel}>{s.label}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** Text summary for a percent series — the accessible version of a chart. */
export function summarizePercentSeries(
  data: ReadonlyArray<Record<string, number>>,
  key: string,
): string {
  const values = data
    .map((datum) => datum[key])
    .filter((value): value is number => typeof value === 'number');
  if (values.length === 0) {
    return 'No samples';
  }
  const last = values[values.length - 1];
  const min = Math.min(...values);
  const max = Math.max(...values);
  return `Latest ${formatPercent(last)}, min ${formatPercent(
    min,
  )}, max ${formatPercent(max)}`;
}

const styles = StyleSheet.create({
  empty: {
    height: 160,
    justifyContent: 'center',
    alignItems: 'center',
  },
  emptyText: {
    ...type.caption,
  },
  legendRow: {
    flexDirection: 'row',
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  legendLabel: {
    ...type.caption,
  },
});
