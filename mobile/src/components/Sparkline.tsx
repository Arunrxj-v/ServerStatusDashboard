/**
 * Sparkline — a lightweight, SVG-free trend chart built from plain Views
 * (thin vertical bars). Used for tiny in-card trends where Skia/Victory
 * would be overkill; the real charts (Analytics) use MetricChart.
 *
 * Null points (unavailable samples) render as a minimal dim bar — honest
 * gaps, never fabricated zeros.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatPercent } from '../domain/format';
import { palette, spacing } from '../theme/tokens';

export interface SparklineProps {
  data: ReadonlyArray<number | null> | null;
  height?: number;
  color?: string;
  testID?: string;
}

export function Sparkline({
  data,
  height = 28,
  color = palette.accent.primary,
  testID,
}: SparklineProps): React.JSX.Element | null {
  const points = data ?? [];
  if (points.length < 2) {
    return null;
  }
  const finite = points.filter(
    (value): value is number =>
      value !== null && value !== undefined && Number.isFinite(value),
  );
  const min = finite.length > 0 ? Math.min(...finite) : 0;
  const max = finite.length > 0 ? Math.max(...finite) : 0;
  const span = max - min;
  const latest = finite.length > 0 ? finite[finite.length - 1] : null;

  return (
    <View
      style={[styles.row, { height }]}
      testID={testID}
      accessible
      accessibilityLabel={
        latest === null
          ? 'Trend unavailable'
          : `Trend across ${finite.length} points, latest ${formatPercent(latest)}`
      }
    >
      {points.map((value, index) => {
        const isNull =
          value === null || value === undefined || !Number.isFinite(value);
        if (isNull) {
          return (
            <View
              key={index}
              style={[styles.bar, { height: 2, backgroundColor: palette.border.subtle }]}
            />
          );
        }
        const normalized = span > 0 ? (value - min) / span : 0.5;
        const barHeight = Math.max(2, normalized * height);
        return (
          <View
            key={index}
            style={[styles.bar, { height: barHeight, backgroundColor: color }]}
          />
        );
      })}
      <Text style={styles.hidden}> </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 1.5,
  },
  bar: {
    flex: 1,
    borderRadius: 1,
  },
  hidden: {
    // Layout-only guard so the row keeps intrinsic height in tests.
    fontSize: 1,
    color: 'transparent',
    marginLeft: spacing.xs,
  },
});
