/** EmptyState — an honest "there is nothing here (yet)" surface. */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Inbox } from 'lucide-react-native';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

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
      <View style={styles.iconWrap}>
        <Inbox size={iconSize.lg} color={palette.text.secondary} strokeWidth={1.6} />
      </View>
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
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.inner,
    backgroundColor: palette.bg.elevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...type.bodyStrong,
    fontSize: 16,
  },
  message: {
    ...type.body,
    color: palette.text.secondary,
    lineHeight: 20,
  },
  action: {
    minHeight: layout.touchTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    backgroundColor: palette.accent.soft,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: `${palette.accent.primary}66`,
  },
  actionLabel: {
    ...type.bodyStrong,
    color: palette.accent.primary,
  },
});
