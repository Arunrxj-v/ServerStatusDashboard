/**
 * MoreScreen — the More tab's index: links into Analytics, Alerts,
 * Settings, and Diagnostics (the nested stack of the More tab).
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation, type NavigationProp } from '@react-navigation/native';
import type { MoreStackParamList } from '../navigation';
import { glassCard, layout, palette, spacing, type } from '../theme/tokens';

interface MenuEntry {
  route: keyof MoreStackParamList;
  title: string;
  caption: string;
}

const ENTRIES: ReadonlyArray<MenuEntry> = [
  {
    route: 'Analytics',
    title: 'Analytics',
    caption: 'CPU, memory and network history charts per machine',
  },
  {
    route: 'Alerts',
    title: 'Alerts',
    caption: 'Open and resolved alert rules across the cluster',
  },
  {
    route: 'Settings',
    title: 'Settings',
    caption: 'Gateway connection, monitoring service, polling',
  },
  {
    route: 'Diagnostics',
    title: 'Diagnostics',
    caption: 'Reachability, authentication, native service, agent versions',
  },
];

type MoreNavigationProp = NavigationProp<MoreStackParamList>;

export function MoreScreen(): React.JSX.Element {
  const navigation = useNavigation<MoreNavigationProp>();
  return (
    <View style={styles.container}>
      <Text style={styles.title}>More</Text>
      <View style={[glassCard, styles.card]} testID="more-menu">
        {ENTRIES.map((entry) => (
          <TouchableOpacity
            key={entry.route}
            accessibilityRole="button"
            accessibilityLabel={`Open ${entry.title}`}
            onPress={() => {
              navigation.navigate(entry.route);
            }}
            style={styles.entry}
          >
            <View style={styles.entryTextColumn}>
              <Text style={styles.entryTitle}>{entry.title}</Text>
              <Text style={styles.entryCaption}>{entry.caption}</Text>
            </View>
            <Text style={styles.chevron}>&gt;</Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: palette.bg.base,
    paddingHorizontal: layout.screenPadding,
  },
  title: {
    ...type.screenTitle,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: layout.touchTarget,
  },
  entryTextColumn: {
    flex: 1,
    gap: 2,
  },
  entryTitle: {
    ...type.body,
    fontWeight: '600',
  },
  entryCaption: {
    ...type.caption,
  },
  chevron: {
    ...type.body,
    color: palette.text.secondary,
    fontWeight: '600',
  },
});
