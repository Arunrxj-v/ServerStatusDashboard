/**
 * SectionHeader — a quiet uppercase section label with an optional icon and
 * right-side action. Consistent across every screen.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { iconSize, palette, spacing, type } from '../theme/tokens';

export interface SectionHeaderProps {
  title: string;
  icon?: LucideIcon;
  right?: React.ReactNode;
  testID?: string;
}

export function SectionHeader({
  title,
  icon: IconComponent,
  right,
  testID,
}: SectionHeaderProps): React.JSX.Element {
  return (
    <View style={styles.row} testID={testID}>
      <View style={styles.left}>
        {IconComponent ? (
          <IconComponent
            size={iconSize.xs}
            color={palette.text.muted}
            strokeWidth={2}
          />
        ) : null}
        <Text style={styles.title}>{title}</Text>
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: spacing.sm,
    minHeight: 24,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flex: 1,
  },
  title: {
    ...type.cardTitle,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
});
