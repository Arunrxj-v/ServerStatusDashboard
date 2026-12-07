/**
 * MetricCard — the single metric presentation component. Variants:
 * - 'default': primary card with an optional icon and progress bar;
 * - 'compact': dense variant for grids and in-card metrics.
 * Values are pre-formatted; null renders "n/a" via the caller's formatter.
 */

import React from 'react';
import {
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { glassCard, iconSize, layout, palette, spacing, type } from '../theme/tokens';
import { ProgressBar } from './ProgressBar';
import { StatusDot } from './StatusDot';
import { Sparkline } from './Sparkline';

export type MetricCardVariant = 'default' | 'compact';

export interface MetricCardProps {
  title: string;
  /** Pre-formatted value (formatters render "n/a" for null). */
  value: string;
  unit?: string | null;
  unavailable?: boolean;
  status?: string | null;
  statusColor?: string | null;
  trend?: ReadonlyArray<number | null> | null;
  variant?: MetricCardVariant;
  caption?: string | null;
  icon?: LucideIcon;
  /** Optional 0..100 bar under the value (the number remains the hero). */
  percent?: number | null;
  /** Optional value color override (e.g. severity). */
  valueColor?: string | null;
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
  icon: IconComponent,
  percent,
  valueColor,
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
        {IconComponent ? (
          <IconComponent
            size={compact ? iconSize.sm : iconSize.md}
            color={palette.text.muted}
            strokeWidth={1.8}
          />
        ) : null}
        {status !== null && status !== undefined && statusColor ? (
          <StatusDot color={statusColor} label={status} size={7} />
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
            valueColor ? { color: valueColor } : null,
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
      {percent !== undefined ? (
        <ProgressBar percent={percent} label={title} height={compact ? 4 : 5} />
      ) : null}
      {caption ? (
        <Text style={styles.caption} numberOfLines={2}>
          {caption}
        </Text>
      ) : null}
      {trend && trend.length > 1 ? (
        <Sparkline data={trend} height={compact ? 18 : 26} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  defaultCard: {
    padding: layout.cardPadding,
    gap: spacing.xs,
    flex: 1,
  },
  compactCard: {
    padding: spacing.md,
    gap: 2,
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 18,
  },
  title: {
    ...type.cardTitle,
    flex: 1,
  },
  compactTitle: {
    ...type.cardTitle,
    fontSize: 10,
    flex: 1,
  },
  valueRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.xs,
    minHeight: 32,
  },
  value: {
    ...type.metricValue,
  },
  compactValue: {
    ...type.metricValue,
    fontSize: 19,
    letterSpacing: -0.3,
  },
  unavailableValue: {
    color: palette.text.muted,
  },
  unit: {
    ...type.metricUnit,
    paddingBottom: 4,
  },
  caption: {
    ...type.caption,
    fontSize: 11,
  },
});
