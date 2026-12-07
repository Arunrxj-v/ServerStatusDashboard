/**
 * KeyValueRow — label (secondary) left, value right. Null renders a dim
 * "n/a" — never 0, never blank.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { palette, spacing, type } from '../theme/tokens';

export interface KeyValueRowProps {
  label: string;
  value: string | null;
  warn?: boolean;
  testID?: string;
}

export function KeyValueRow({
  label,
  value,
  warn = false,
  testID,
}: KeyValueRowProps): React.JSX.Element {
  const unavailable = value === null;
  return (
    <View style={styles.row} testID={testID}>
      <Text style={styles.label}>{label}</Text>
      <Text
        style={[
          styles.value,
          unavailable ? styles.unavailable : null,
          warn ? styles.warn : null,
        ]}
        numberOfLines={2}
      >
        {unavailable ? 'n/a' : value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.md,
    minHeight: 20,
  },
  label: {
    ...type.caption,
    color: palette.text.secondary,
    paddingTop: 1,
  },
  value: {
    ...type.body,
    fontSize: 13,
    lineHeight: 18,
    textAlign: 'right',
  },
  unavailable: {
    color: palette.text.muted,
  },
  warn: {
    color: palette.status.warning,
  },
});
