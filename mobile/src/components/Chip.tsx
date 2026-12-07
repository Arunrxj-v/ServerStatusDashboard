/**
 * Chip — small metadata pill. Tone maps to the palette; the label always
 * carries the meaning (status is never color-only).
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { iconSize, palette, radius, spacing, type } from '../theme/tokens';

export type ChipTone = 'neutral' | 'accent' | 'healthy' | 'warning' | 'critical';

export interface ChipProps {
  label: string;
  tone?: ChipTone;
  icon?: LucideIcon;
  testID?: string;
}

export function toneColor(tone: ChipTone): string {
  switch (tone) {
    case 'accent':
      return palette.accent.primary;
    case 'healthy':
      return palette.status.healthy;
    case 'warning':
      return palette.status.warning;
    case 'critical':
      return palette.status.critical;
    default:
      return palette.text.secondary;
  }
}

export function Chip({
  label,
  tone = 'neutral',
  icon: IconComponent,
  testID,
}: ChipProps): React.JSX.Element {
  const color = toneColor(tone);
  return (
    <View
      style={[styles.chip, { borderColor: `${color}55` }]}
      testID={testID}
      accessibilityLabel={label}
    >
      {IconComponent ? (
        <IconComponent size={iconSize.xs} color={color} strokeWidth={2} />
      ) : null}
      <Text style={[styles.label, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    alignSelf: 'flex-start',
  },
  label: {
    ...type.caption,
    fontSize: 11,
    fontWeight: '600',
  },
});
