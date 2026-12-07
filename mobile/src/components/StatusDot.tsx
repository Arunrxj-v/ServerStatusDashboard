/**
 * StatusDot — colored dot whose accessible label carries the status word.
 * Color is NEVER the only signal: every usage pairs the dot with a word.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';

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
  size = 9,
  testID,
}: StatusDotProps): React.JSX.Element {
  return (
    <View
      accessible
      accessibilityRole="image"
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
    marginTop: 2,
  },
});
