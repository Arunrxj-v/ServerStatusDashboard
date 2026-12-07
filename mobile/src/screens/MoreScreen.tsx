/**
 * MoreScreen — the secondary navigation hub: analytics, alerts, settings and
 * diagnostics, plus a compact connection summary.
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation, type NavigationProp } from '@react-navigation/native';
import {
  BarChart3,
  Bell,
  ChevronRight,
  Settings,
  Stethoscope,
  Wifi,
} from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import type { MoreStackParamList } from '../navigation';
import { useSession } from '../state/session';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { Tag } from '../components/Tag';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

interface MenuEntry {
  route: keyof MoreStackParamList;
  title: string;
  caption: string;
  icon: LucideIcon;
}

const ENTRIES: ReadonlyArray<MenuEntry> = [
  {
    route: 'Analytics',
    title: 'Analytics',
    caption: 'CPU, memory and network history per machine',
    icon: BarChart3,
  },
  {
    route: 'Alerts',
    title: 'Alerts',
    caption: 'Open and resolved rules across the cluster',
    icon: Bell,
  },
  {
    route: 'Settings',
    title: 'Settings',
    caption: 'Gateway, monitoring service, widget and polling',
    icon: Settings,
  },
  {
    route: 'Diagnostics',
    title: 'Diagnostics',
    caption: 'Reachability, auth, widget sync, agent versions',
    icon: Stethoscope,
  },
];

type MoreNavigationProp = NavigationProp<MoreStackParamList>;

export function MoreScreen(): React.JSX.Element {
  const navigation = useNavigation<MoreNavigationProp>();
  const connected = useSession((state) => state.connected);
  const gatewayUrl = useSession((state) => state.gatewayUrl);

  return (
    <Screen
      title="More"
      subtitle="Tools and configuration for this homelab"
    >
      <SectionHeader
        title="Connection"
        icon={Wifi}
        right={
          <Tag
            label={connected ? 'connected' : 'not connected'}
            severity={connected ? 'healthy' : 'unknown'}
          />
        }
      />
      <View style={[glassCard, styles.connectionCard]}>
        <Text style={styles.connectionLabel} numberOfLines={1}>
          {gatewayUrl ?? 'No gateway configured'}
        </Text>
        <Text style={styles.caption}>
          {connected
            ? 'Live REST polling is active. The native service/widget run independently.'
            : 'Connect in Settings to enable monitoring and the widget.'}
        </Text>
      </View>

      <SectionHeader title="Tools" />
      <View style={[glassCard, styles.card]} testID="more-menu">
        {ENTRIES.map((entry, index) => {
          const IconComponent = entry.icon;
          return (
            <TouchableOpacity
              key={entry.route}
              accessibilityRole="button"
              accessibilityLabel={`Open ${entry.title}`}
              onPress={() => {
                navigation.navigate(entry.route);
              }}
              style={[
                styles.entry,
                index < ENTRIES.length - 1 ? styles.entryBorder : null,
              ]}
            >
              <View style={styles.iconWrap}>
                <IconComponent
                  size={iconSize.md}
                  color={palette.accent.primary}
                  strokeWidth={1.8}
                />
              </View>
              <View style={styles.entryTextColumn}>
                <Text style={styles.entryTitle}>{entry.title}</Text>
                <Text style={styles.entryCaption}>{entry.caption}</Text>
              </View>
              <ChevronRight
                size={iconSize.sm}
                color={palette.text.muted}
                strokeWidth={2}
              />
            </TouchableOpacity>
          );
        })}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  connectionCard: {
    padding: layout.cardPadding,
    gap: spacing.xs,
  },
  connectionLabel: {
    ...type.bodyStrong,
  },
  caption: {
    ...type.caption,
  },
  card: {
    padding: 0,
    overflow: 'hidden',
  },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: layout.cardPadding,
    paddingVertical: spacing.md,
    minHeight: 64,
  },
  entryBorder: {
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
  },
  iconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.inner,
    backgroundColor: palette.accent.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  entryTextColumn: {
    flex: 1,
    gap: 1,
  },
  entryTitle: {
    ...type.bodyStrong,
    fontSize: 15,
  },
  entryCaption: {
    ...type.caption,
    fontSize: 11,
  },
});
