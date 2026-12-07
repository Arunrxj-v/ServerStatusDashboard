/** ErrorState — data could not be loaded; always offers Retry. */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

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
      <View style={styles.iconWrap}>
        <AlertTriangle
          size={iconSize.lg}
          color={palette.status.critical}
          strokeWidth={1.8}
        />
      </View>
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
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.inner,
    backgroundColor: 'rgba(251,113,133,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...type.bodyStrong,
    fontSize: 16,
    color: palette.status.critical,
  },
  message: {
    ...type.body,
    color: palette.text.secondary,
    lineHeight: 20,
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
    ...type.bodyStrong,
    color: palette.accent.primary,
  },
});
