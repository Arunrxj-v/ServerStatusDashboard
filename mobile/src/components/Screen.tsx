/**
 * Safe-area screen wrapper — the shell every screen renders inside.
 * Applies screen padding (20), the base background, the 28 semibold screen
 * title (one per screen), and an optional back action for stack screens.
 */

import React from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { layout, palette, spacing, type } from '../theme/tokens';

export interface ScreenProps {
  title: string;
  /** Stack screens pass goBack to render a back action. */
  onBack?: () => void;
  backLabel?: string;
  /** Right-aligned element in the title row (e.g. a live status chip). */
  headerRight?: React.ReactNode;
  scroll?: boolean;
  /** Apply the bottom safe-area inset (root-stack screens without a tab bar). */
  bottomInset?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export function Screen({
  title,
  onBack,
  backLabel = 'Back',
  headerRight,
  scroll = true,
  bottomInset = false,
  contentStyle,
  children,
}: ScreenProps): React.JSX.Element {
  const content = (
    <View style={[styles.content, contentStyle]}>{children}</View>
  );

  return (
    <SafeAreaView
      edges={bottomInset ? ['top', 'left', 'right', 'bottom'] : ['top', 'left', 'right']}
      style={styles.safeArea}
    >
      <View style={styles.headerRow}>
        {onBack ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={backLabel}
            onPress={onBack}
            style={styles.backTarget}
          >
            <Text style={styles.backLabel}>{backLabel}</Text>
          </TouchableOpacity>
        ) : null}
        <Text style={styles.title}>{title}</Text>
        <View style={styles.headerRight}>{headerRight}</View>
      </View>
      {scroll ? (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {content}
        </ScrollView>
      ) : (
        content
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: palette.bg.base,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: layout.screenPadding,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    minHeight: layout.touchTarget,
  },
  backTarget: {
    minHeight: layout.touchTarget,
    justifyContent: 'center',
  },
  backLabel: {
    ...type.body,
    color: palette.accent.primary,
    fontWeight: '600',
  },
  title: {
    ...type.screenTitle,
    flex: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  content: {
    gap: layout.cardGap,
    paddingBottom: spacing.xxxl,
  },
  scrollContent: {
    paddingHorizontal: layout.screenPadding,
    paddingBottom: spacing.xxxl,
  },
});
