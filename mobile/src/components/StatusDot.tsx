/**
 * StatusDot — colored dot whose accessible label carries the status word.
 * Color is NEVER the only signal: every usage pairs the dot with a word
 * (accessibility rule from the design system).
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import { spacing } from '../theme/tokens';

export interface StatusDotProps {
  color: string;
  /** The word paired with the color, exposed to accessibility services. */
  label: string;
  size?: number;
  testID?: string;
}

export function StatusDot({
  color,
  label,
  size = 10,
  testID,
}: StatusDotProps): React.JSX.Element {
  return (
    <View
      accessible
      accessibilityLabel={label}
      testID={testID}
      style={[
        styles.dot,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
        },
      ]}
    />
  );
}

const styles = StyleSheet.create({
  dot: {
    // Optical alignment against 15pt body text.
    marginTop: spacing.xs,
  },
});
