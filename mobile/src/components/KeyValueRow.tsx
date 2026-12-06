/**
 * KeyValueRow — body label (secondary) left, value right. Null values must
 * be passed as null; they render as a dim "n/a" — never 0, never blank.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { palette, spacing, type } from '../theme/tokens';

export interface KeyValueRowProps {
  label: string;
  value: string | null;
  /** Render the value in the warning tone (e.g. "reboot required"). */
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
    minHeight: 22,
  },
  label: {
    ...type.caption,
    paddingTop: 2,
  },
  value: {
    ...type.body,
    fontSize: 14,
    textAlign: 'right',
  },
  unavailable: {
    color: palette.text.secondary,
  },
  warn: {
    color: palette.status.warning,
  },
});
