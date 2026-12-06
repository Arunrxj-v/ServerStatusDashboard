/** ErrorState — data could not be loaded; always offers Retry. */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { glassCard, layout, palette, radius, spacing, type } from '../theme/tokens';

export interface ErrorStateProps {
  title?: string;
  message: string | null;
  onRetry?: () => void;
  retryLabel?: string;
  testID?: string;
}

export function ErrorState({
  title = 'Could not load data',
  message,
  onRetry,
  retryLabel = 'Retry',
  testID,
}: ErrorStateProps): React.JSX.Element {
  return (
    <View style={[glassCard, styles.card]} testID={testID}>
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.message}>{message ?? 'Unknown error.'}</Text>
      {onRetry ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={retryLabel}
          onPress={onRetry}
          style={styles.retry}
        >
          <Text style={styles.retryLabel}>{retryLabel}</Text>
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
    color: palette.status.critical,
    fontWeight: '600',
  },
  message: {
    ...type.body,
    color: palette.text.secondary,
    fontSize: 13,
    lineHeight: 19,
  },
  retry: {
    minHeight: layout.touchTarget,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
  },
  retryLabel: {
    ...type.body,
    color: palette.accent.primary,
    fontWeight: '600',
  },
});
