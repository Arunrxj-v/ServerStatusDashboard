/**
 * LoadingSkeleton — shimmering placeholder rows while the first page of data
 * loads. Uses RN's built-in Animated (opacity pulse only, per the motion
 * contract: subtle, no bouncing).
 */

import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { glassCard, layout, palette, radius, spacing } from '../theme/tokens';

/**
 * True when running under the React Native jest preset. Declared (rather
 * than imported) so this module stays dependency-free.
 */
declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_NATIVE_TEST_ENVIRONMENT: boolean | undefined;
}

export interface LoadingSkeletonProps {
  rows?: number;
  /** Height of each shimmer row. */
  rowHeight?: number;
  testID?: string;
}

export function LoadingSkeleton({
  rows = 3,
  rowHeight = 56,
  testID,
}: LoadingSkeletonProps): React.JSX.Element {
  const pulse = useRef(new Animated.Value(0.35)).current;
  const isTestEnvironment =
    globalThis.IS_REACT_NATIVE_TEST_ENVIRONMENT === true;

  useEffect(() => {
    if (isTestEnvironment) {
      // Animated timers firing outside act() would just be noise under
      // jest; a static skeleton renders identically for assertions.
      return;
    }
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.8,
          duration: 600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: false,
        }),
        Animated.timing(pulse, {
          toValue: 0.35,
          duration: 600,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: false,
        }),
      ]),
    );
    animation.start();
    return () => {
      if (!isTestEnvironment) {
        animation.stop();
      }
    };
  }, [pulse, isTestEnvironment]);

  return (
    <View
      style={[glassCard, styles.card]}
      testID={testID}
      accessibilityLabel="Loading"
    >
      {Array.from({ length: rows }, (_, index) => (
        <Animated.View
          key={index}
          style={[
            styles.row,
            { height: rowHeight, opacity: pulse },
          ]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  row: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
  },
});
