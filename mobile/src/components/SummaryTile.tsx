/**
 * SummaryTile — compact command-centre statistic (machines, online, alerts).
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

export type SummaryTone = 'accent' | 'healthy' | 'warning' | 'critical' | 'neutral';

export interface SummaryTileProps {
  icon: LucideIcon;
  label: string;
  value: string;
  caption?: string;
  tone?: SummaryTone;
  testID?: string;
}

function toneColor(tone: SummaryTone): string {
  switch (tone) {
    case 'healthy':
      return palette.status.healthy;
    case 'warning':
      return palette.status.warning;
    case 'critical':
      return palette.status.critical;
    case 'accent':
      return palette.accent.primary;
    default:
      return palette.text.secondary;
  }
}

export function SummaryTile({
  icon: IconComponent,
  label,
  value,
  caption,
  tone = 'neutral',
  testID,
}: SummaryTileProps): React.JSX.Element {
  const color = toneColor(tone);
  return (
    <View style={[glassCard, styles.tile]} testID={testID}>
      <View style={[styles.iconWrap, { backgroundColor: `${color}18` }]}>
        <IconComponent size={iconSize.sm} color={color} strokeWidth={2} />
      </View>
      <Text style={styles.value} numberOfLines={1}>
        {value}
      </Text>
      <Text style={styles.label} numberOfLines={1}>
        {label}
      </Text>
      {caption ? (
        <Text style={styles.caption} numberOfLines={1}>
          {caption}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    flex: 1,
    minWidth: 74,
    padding: layout.cardPadding - 3,
    gap: 3,
  },
  iconWrap: {
    width: 26,
    height: 26,
    borderRadius: radius.chip,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xxs,
  },
  value: {
    ...type.metricValue,
    fontSize: 22,
    letterSpacing: -0.4,
  },
  label: {
    ...type.microLabel,
    fontSize: 9,
  },
  caption: {
    ...type.caption,
    fontSize: 10,
  },
});
