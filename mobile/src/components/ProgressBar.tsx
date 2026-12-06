/**
 * ProgressBar — rounded track on bg.elevated; the fill color encodes
 * severity (< 70 healthy, < 90 warning, >= 90 critical). A null percent is
 * an EMPTY track (unavailable), never a zero-width "0%" lie.
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import { formatPercent } from '../domain/format';
import { severityColor, severityForPercent } from '../domain/status';
import { palette, spacing } from '../theme/tokens';

export interface ProgressBarProps {
  percent: number | null;
  height?: number;
  /** Accessible name for the bar, e.g. "Memory usage". */
  label?: string;
  testID?: string;
}

export function ProgressBar({
  percent,
  height = 8,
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
      style={styles.trackWrapper}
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
  trackWrapper: {
    // Space for touch targets when bars are tappable rows.
    paddingVertical: spacing.xs,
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
