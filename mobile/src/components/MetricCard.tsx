/**
 * MetricCard — THE one metric card. Variants:
 * - 'default': glass card, 24pt hero value.
 * - 'compact': dense card for per-core grids and in-card metrics.
 * Optional StatusDot, optional trend Sparkline, honest "n/a" rendering for
 * unavailable metrics (`unavailable`).
 */

import React from 'react';
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { glassCard, layout, palette, spacing, type } from '../theme/tokens';
import { StatusDot } from './StatusDot';
import { Sparkline } from './Sparkline';

export type MetricCardVariant = 'default' | 'compact';

export interface MetricCardProps {
  title: string;
  /** Pre-formatted value (formatters render "n/a" for null). */
  value: string;
  unit?: string | null;
  /** True when the metric is unavailable — dims the value honestly. */
  unavailable?: boolean;
  /** Status word rendered as a dot next to the title. */
  status?: string | null;
  statusColor?: string | null;
  trend?: ReadonlyArray<number | null> | null;
  variant?: MetricCardVariant;
  caption?: string | null;
  /** Optional layout tweaks (width/flex for grids). */
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export function MetricCard({
  title,
  value,
  unit,
  unavailable = false,
  status,
  statusColor,
  trend,
  variant = 'default',
  caption,
  style,
  testID,
}: MetricCardProps): React.JSX.Element {
  const compact = variant === 'compact';

  return (
    <View
      style={[glassCard, compact ? styles.compactCard : styles.defaultCard, style]}
      testID={testID}
    >
      <View style={styles.titleRow}>
        {status !== null && status !== undefined && statusColor ? (
          <StatusDot color={statusColor} label={status} size={8} />
        ) : null}
        <Text
          style={compact ? styles.compactTitle : styles.title}
          numberOfLines={1}
        >
          {title}
        </Text>
      </View>
      <View style={styles.valueRow}>
        <Text
          style={[
            compact ? styles.compactValue : styles.value,
            unavailable ? styles.unavailableValue : null,
          ]}
          numberOfLines={1}
        >
          {value}
        </Text>
        {unit ? (
          <Text style={styles.unit} numberOfLines={1}>
            {unit}
          </Text>
        ) : null}
      </View>
      {caption ? (
        <Text style={styles.caption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
      {trend && trend.length > 1 ? (
        <Sparkline data={trend} height={compact ? 20 : 28} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  defaultCard: {
    padding: layout.cardPadding,
    gap: spacing.xs,
  },
  compactCard: {
    padding: spacing.md,
    gap: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  title: {
    ...type.cardTitle,
  },
  compactTitle: {
    ...type.cardTitle,
    fontSize: 11,
    letterSpacing: 1,
  },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.xs,
  },
  value: {
    ...type.metricValue,
  },
  compactValue: {
    ...type.metricValue,
    fontSize: 16,
  },
  unavailableValue: {
    color: palette.text.secondary,
  },
  unit: {
    ...type.metricUnit,
    paddingBottom: 3,
  },
  caption: {
    ...type.caption,
  },
});
