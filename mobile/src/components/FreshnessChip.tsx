/**
 * FreshnessChip — every data surface shows the honest freshness bucket and
 * age computed from the gateway receipt time. Stale data is always visually
 * and textually distinct from live data.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ageSeconds, formatAge } from '../domain/format';
import { freshnessColor, freshnessFromReceipt } from '../domain/status';
import { palette, radius, spacing, type } from '../theme/tokens';

export interface FreshnessChipProps {
  receivedAtMs: number | null;
  nowMs: number;
  offline?: boolean;
  testID?: string;
}

export function FreshnessChip({
  receivedAtMs,
  nowMs,
  offline = false,
  testID,
}: FreshnessChipProps): React.JSX.Element {
  const bucket = freshnessFromReceipt(receivedAtMs, nowMs);
  const age = ageSeconds(receivedAtMs, nowMs);
  const ageText = receivedAtMs === null ? 'no data yet' : formatAge(age);

  const word = offline
    ? 'offline'
    : bucket === 'unknown'
      ? 'unknown'
      : bucket;
  const color = offline ? palette.status.critical : freshnessColor(bucket);

  return (
    <View
      accessible
      accessibilityRole="text"
      accessibilityLabel={`${word} data, ${ageText}`}
      testID={testID}
      style={styles.chip}
    >
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.word, { color }]}>{word}</Text>
      <Text style={styles.age}>{ageText}</Text>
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
    paddingHorizontal: spacing.sm,
    paddingVertical: 3,
    alignSelf: 'flex-start',
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  word: {
    ...type.caption,
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  age: {
    ...type.caption,
    fontSize: 11,
  },
});
