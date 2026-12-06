/**
 * SectionHeader — the 13pt semibold uppercase card-title style with +2
 * tracking; optional right element (e.g. "View all").
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { layout, spacing, type } from '../theme/tokens';

export interface SectionHeaderProps {
  title: string;
  right?: React.ReactNode;
  testID?: string;
}

export function SectionHeader({
  title,
  right,
  testID,
}: SectionHeaderProps): React.JSX.Element {
  return (
    <View style={styles.row} testID={testID}>
      <Text style={styles.title}>{title}</Text>
      <View style={styles.right}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    // Optical breathing room above section labels.
    marginTop: spacing.sm,
  },
  title: {
    ...type.cardTitle,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: layout.touchTarget,
  },
});
