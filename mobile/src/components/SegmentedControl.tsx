/**
 * SegmentedControl — the single segmented selector used for ranges, filters,
 * sort orders and machine selection. Selected state is reinforced by a border
 * and accessibilityState, not color alone.
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { iconSize, layout, palette, radius, spacing, type } from '../theme/tokens';

export interface SegmentOption<T extends string | number> {
  value: T;
  label: string;
  icon?: LucideIcon;
}

export interface SegmentedControlProps<T extends string | number> {
  options: ReadonlyArray<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label?: string;
  testID?: string;
}

export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  label,
  testID,
}: SegmentedControlProps<T>): React.JSX.Element {
  return (
    <View
      style={styles.row}
      testID={testID}
      accessibilityRole="tablist"
      accessibilityLabel={label}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const IconComponent = option.icon;
        return (
          <TouchableOpacity
            key={String(option.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={option.label}
            onPress={() => {
              onChange(option.value);
            }}
            style={[styles.option, selected ? styles.optionSelected : null]}
          >
            {IconComponent ? (
              <IconComponent
                size={iconSize.sm}
                color={
                  selected ? palette.accent.primary : palette.text.secondary
                }
                strokeWidth={2}
              />
            ) : null}
            <Text
              style={[styles.label, selected ? styles.labelSelected : null]}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: spacing.xs,
    backgroundColor: palette.bg.surface,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    borderRadius: radius.button,
    padding: 3,
  },
  option: {
    flex: 1,
    minHeight: 38,
    minWidth: layout.touchTarget - 4,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.button - 3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
  },
  optionSelected: {
    backgroundColor: palette.accent.soft,
  },
  label: {
    ...type.caption,
    fontSize: 12,
    fontWeight: '600',
    color: palette.text.secondary,
  },
  labelSelected: {
    color: palette.accent.primary,
    fontWeight: '700',
  },
});
