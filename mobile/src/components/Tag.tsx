/**
 * Tag — Docker state/health labels. The word is the source of truth; the
 * tone only reinforces it. Pairs with a dot so the label is never
 * color-only.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { palette, radius, spacing } from '../theme/tokens';
import { type MetricSeverity, severityColor } from '../domain/status';

export interface TagProps {
  label: string;
  severity?: MetricSeverity;
  testID?: string;
}

export function Tag({
  label,
  severity = 'unknown',
  testID,
}: TagProps): React.JSX.Element {
  const color = severityColor(severity);
  return (
    <View style={styles.tag} testID={testID} accessibilityLabel={label}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text style={[styles.label, { color }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: spacing.xs,
    alignSelf: 'flex-start',
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
});
