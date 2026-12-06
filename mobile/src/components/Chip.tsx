/**
 * Chip — a small elevated pill for metadata (cluster facts, badges).
 * Tone maps to the palette; the label text always carries the meaning
 * (status is never color-only).
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { palette, radius, spacing, type } from '../theme/tokens';

export type ChipTone = 'neutral' | 'accent' | 'healthy' | 'warning' | 'critical';

export interface ChipProps {
  label: string;
  tone?: ChipTone;
  testID?: string;
}

function toneColor(tone: ChipTone): string {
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
  testID,
}: ChipProps): React.JSX.Element {
  return (
    <View
      style={[styles.chip, { borderColor: toneColor(tone) }]}
      testID={testID}
      accessibilityLabel={label}
    >
      <Text style={[styles.label, { color: toneColor(tone) }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    alignSelf: 'flex-start',
  },
  label: {
    ...type.caption,
    fontWeight: '600',
  },
});
