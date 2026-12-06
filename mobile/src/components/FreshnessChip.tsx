/**
 * FreshnessChip — present on EVERY data surface. Recomputes the freshness
 * bucket locally from the receipt epoch at render time (ADR-005) and shows
 * the honest age: "live · updated 3m ago". Stale data is always visually
 * and textually distinguishable from live data.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { ageSeconds, formatAge } from '../domain/format';
import { freshnessColor, freshnessFromReceipt } from '../domain/status';
import { palette, radius, spacing, type } from '../theme/tokens';

export interface FreshnessChipProps {
  /** Receipt epoch (ms) of the data being labeled — the only trusted clock. */
  receivedAtMs: number | null;
  nowMs: number;
  /** Gateway-unreachable / service-offline marker. */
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
  const ageText =
    receivedAtMs === null ? 'no data yet' : formatAge(age);

  const word = offline
    ? 'offline'
    : bucket === 'unknown'
      ? 'unknown'
      : bucket;
  const color = offline ? palette.status.critical : freshnessColor(bucket);

  return (
    <View
      accessible
      accessibilityLabel={`${word} data, ${ageText}`}
      testID={testID}
      style={styles.chip}
    >
      <View
        style={[styles.dot, { backgroundColor: color }]}
        accessibilityLabel={`${word} indicator`}
      />
      <Text style={[styles.word, { color }]}>{word}</Text>
      <Text style={styles.age}>{ageText}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    alignSelf: 'flex-start',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  word: {
    ...type.caption,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  age: {
    ...type.caption,
  },
});
