/**
 * Safe-area screen shell. Every screen renders through this: consistent
 * background, header hierarchy, scrolling and bottom inset. Root tabs use the
 * tab bar's inset; pushed stack screens pass `bottomInset`.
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
import { ChevronLeft } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  iconSize,
  layout,
  palette,
  spacing,
  type,
} from '../theme/tokens';

export interface ScreenProps {
  title: string;
  /** Optional brand/context eyebrow above the title. */
  eyebrow?: string;
  /** Optional supporting line under the title. */
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  headerRight?: React.ReactNode;
  scroll?: boolean;
  bottomInset?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export function Screen({
  title,
  eyebrow,
  subtitle,
  onBack,
  backLabel = 'Back',
  headerRight,
  scroll = true,
  bottomInset = false,
  contentStyle,
  children,
}: ScreenProps): React.JSX.Element {
  const content = <View style={[styles.content, contentStyle]}>{children}</View>;

  return (
    <SafeAreaView
      edges={
        bottomInset
          ? ['top', 'left', 'right', 'bottom']
          : ['top', 'left', 'right']
      }
      style={styles.safeArea}
    >
      <View style={styles.headerRow}>
        {onBack ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={backLabel}
            onPress={onBack}
            style={styles.backTarget}
            hitSlop={8}
          >
            <ChevronLeft
              size={iconSize.lg}
              color={palette.accent.primary}
              strokeWidth={2}
            />
          </TouchableOpacity>
        ) : null}
        <View style={styles.titleBlock}>
          {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
          <Text
            accessibilityRole="header"
            style={styles.title}
            numberOfLines={1}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={2}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        <View style={styles.headerRight}>{headerRight}</View>
      </View>
      {scroll ? (
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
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
    gap: spacing.sm,
    paddingHorizontal: layout.screenPadding,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    minHeight: layout.touchTarget,
  },
  backTarget: {
    width: layout.touchTarget,
    height: layout.touchTarget,
    alignItems: 'flex-start',
    justifyContent: 'center',
  },
  titleBlock: {
    flex: 1,
    gap: 1,
  },
  eyebrow: {
    ...type.eyebrow,
  },
  title: {
    ...type.screenTitle,
  },
  subtitle: {
    ...type.caption,
    color: palette.text.secondary,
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
