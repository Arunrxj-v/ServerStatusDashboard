/** EmptyState — an honest "there is nothing here (yet)" surface. */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { glassCard, layout, palette, radius, spacing, type } from '../theme/tokens';

export interface EmptyStateProps {
  title: string;
  message?: string | null;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}

export function EmptyState({
  title,
  message,
  actionLabel,
  onAction,
  testID,
}: EmptyStateProps): React.JSX.Element {
  return (
    <View style={[glassCard, styles.card]} testID={testID}>
      <Text style={styles.title}>{title}</Text>
      {message ? <Text style={styles.message}>{message}</Text> : null}
      {actionLabel && onAction ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          onPress={onAction}
          style={styles.action}
        >
          <Text style={styles.actionLabel}>{actionLabel}</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
    alignItems: 'flex-start',
  },
  title: {
    ...type.body,
    color: palette.text.primary,
    fontWeight: '600',
  },
  message: {
    ...type.body,
    color: palette.text.secondary,
    fontSize: 13,
    lineHeight: 19,
  },
  action: {
    minHeight: layout.touchTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
  },
  actionLabel: {
    ...type.body,
    color: palette.accent.primary,
    fontWeight: '600',
  },
});
