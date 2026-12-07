/**
 * ProgressBar — thin track with a severity-colored fill. A null percent is
 * an empty track (unavailable), never a fabricated 0%.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import { formatPercent } from '../domain/format';
import { severityColor, severityForPercent } from '../domain/status';
import { palette, spacing } from '../theme/tokens';

export interface ProgressBarProps {
  percent: number | null;
  height?: number;
  label?: string;
  testID?: string;
}

export function ProgressBar({
  percent,
  height = 5,
  label,
  testID,
}: ProgressBarProps): React.JSX.Element {
  const available =
    percent !== null && percent !== undefined && Number.isFinite(percent);
  const clamped = available ? Math.min(100, Math.max(0, percent)) : 0;
  const severity = severityForPercent(available ? percent : null);

  return (
    <View
      accessible
      accessibilityLabel={
        label
          ? `${label} ${available ? formatPercent(percent) : 'unavailable'}`
          : undefined
      }
      testID={testID}
      style={styles.wrapper}
    >
      <View
        style={[
          styles.track,
          {
            height,
            borderRadius: height / 2,
          },
        ]}
      >
        <View
          style={[
            styles.fill,
            {
              width: available ? `${clamped}%` : 0,
              height,
              borderRadius: height / 2,
              backgroundColor: severityColor(severity),
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    paddingVertical: spacing.xxs,
  },
  track: {
    flex: 1,
    overflow: 'hidden',
    backgroundColor: palette.bg.elevated,
  },
  fill: {
    alignSelf: 'flex-start',
  },
});
