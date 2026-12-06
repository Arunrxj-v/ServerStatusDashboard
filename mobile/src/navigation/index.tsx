/**
 * Navigation: bottom tabs [Overview, Machines, Processes, Docker, More],
 * with the More tab hosting a nested stack (Analytics, Alerts, Settings,
 * Diagnostics) and MachineDetail pushed on the ROOT stack so every surface
 * can deep-link to it (widget tap → homelabmonitor://overview).
 */

import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  DarkTheme,
  NavigationContainer,
  type CompositeScreenProps,
  type LinkingOptions,
  type NavigatorScreenParams,
} from '@react-navigation/native';
import {
  createBottomTabNavigator,
  type BottomTabScreenProps,
} from '@react-navigation/bottom-tabs';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { palette } from '../theme/tokens';
import { AlertsScreen } from '../screens/AlertsScreen';
import { AnalyticsScreen } from '../screens/AnalyticsScreen';
import { DiagnosticsScreen } from '../screens/DiagnosticsScreen';
import { DockerScreen } from '../screens/DockerScreen';
import { MachineDetailScreen } from '../screens/MachineDetailScreen';
import { MachinesScreen } from '../screens/MachinesScreen';
import { MoreScreen } from '../screens/MoreScreen';
import { OverviewScreen } from '../screens/OverviewScreen';
import { ProcessesScreen } from '../screens/ProcessesScreen';
import { SettingsScreen } from '../screens/SettingsScreen';

// ---------------------------------------------------------------------------
// Param lists (type-safe routes)
// ---------------------------------------------------------------------------

export type RootTabParamList = {
  Overview: undefined;
  Machines: undefined;
  Processes: undefined;
  Docker: undefined;
  More: NavigatorScreenParams<MoreStackParamList> | undefined;
};

export type MoreStackParamList = {
  MoreHome: undefined;
  Analytics: undefined;
  Alerts: undefined;
  Settings: undefined;
  Diagnostics: undefined;
};

export type RootStackParamList = {
  Tabs: NavigatorScreenParams<RootTabParamList> | undefined;
  MachineDetail: { nodeId: string };
};

/** Tab screens (can also reach the root stack's MachineDetail). */
export type TabScreenProps<Route extends keyof RootTabParamList> =
  CompositeScreenProps<
    BottomTabScreenProps<RootTabParamList, Route>,
    NativeStackScreenProps<RootStackParamList>
  >;

/** MachineDetail (root stack). */
export type MachineDetailScreenProps = NativeStackScreenProps<
  RootStackParamList,
  'MachineDetail'
>;

/**
 * Screens inside the More stack. Three navigator levels deep, so the
 * composite chains: own stack → More tab → root stack (for MachineDetail).
 */
export type MoreScreenProps<Route extends keyof MoreStackParamList> =
  CompositeScreenProps<
    NativeStackScreenProps<MoreStackParamList, Route>,
    CompositeScreenProps<
      BottomTabScreenProps<RootTabParamList, 'More'>,
      NativeStackScreenProps<RootStackParamList>
    >
  >;

export type OverviewScreenProps = TabScreenProps<'Overview'>;
export type MachinesScreenProps = TabScreenProps<'Machines'>;
export type ProcessesScreenProps = TabScreenProps<'Processes'>;
export type DockerScreenProps = TabScreenProps<'Docker'>;

// ---------------------------------------------------------------------------
// Theme — dark-only per the design system
// ---------------------------------------------------------------------------

const homelabTheme = {
  ...DarkTheme,
  dark: true,
  colors: {
    ...DarkTheme.colors,
    primary: palette.accent.primary,
    background: palette.bg.base,
    card: palette.bg.surface,
    text: palette.text.primary,
    border: palette.border.subtle,
    notification: palette.status.critical,
  },
};

const linking: LinkingOptions<RootStackParamList> = {
  prefixes: ['homelabmonitor://'],
  config: {
    screens: {
      Tabs: {
        screens: {
          Overview: 'overview',
          Machines: 'machines',
          Processes: 'processes',
          Docker: 'docker',
          More: 'more',
        },
      },
      MachineDetail: 'machine/:nodeId',
    },
  },
};

// ---------------------------------------------------------------------------
// Tab glyphs — minimal geometric shapes, never emoji (iconography rule)
// ---------------------------------------------------------------------------

type GlyphKind = 'overview' | 'machines' | 'processes' | 'docker' | 'more';

function TabGlyph({ kind, color }: { kind: GlyphKind; color: string }): React.JSX.Element {
  switch (kind) {
    case 'overview':
      return <View style={[styles.glyphBase, { backgroundColor: color }]} />;
    case 'machines':
      return (
        <View style={[styles.glyphBase, { backgroundColor: 'transparent', borderColor: color, borderWidth: 2 }]} />
      );
    case 'processes':
      return (
        <View style={styles.glyphBars}>
          <View style={[styles.glyphBar, { backgroundColor: color, height: 10 }]} />
          <View style={[styles.glyphBar, { backgroundColor: color, height: 6 }]} />
          <View style={[styles.glyphBar, { backgroundColor: color, height: 8 }]} />
        </View>
      );
    case 'docker':
      return (
        <View
          style={[
            styles.glyphBase,
            { backgroundColor: 'transparent', borderColor: color, borderWidth: 2, width: 12 },
          ]}
        />
      );
    case 'more':
      return (
        <View style={styles.glyphRingRow}>
          <View style={[styles.glyphBase, { backgroundColor: color, width: 6, height: 6 }]} />
        </View>
      );
    default:
      return <View style={[styles.glyphBase, { backgroundColor: color }]} />;
  }
}

function glyphFor(route: keyof RootTabParamList): GlyphKind {
  switch (route) {
    case 'Overview':
      return 'overview';
    case 'Machines':
      return 'machines';
    case 'Processes':
      return 'processes';
    case 'Docker':
      return 'docker';
    case 'More':
      return 'more';
    default:
      return 'more';
  }
}

// ---------------------------------------------------------------------------
// Navigators
// ---------------------------------------------------------------------------

const BottomTab = createBottomTabNavigator<RootTabParamList>();
const MoreStack = createNativeStackNavigator<MoreStackParamList>();
const RootStack = createNativeStackNavigator<RootStackParamList>();

function TabNavigator(): React.JSX.Element {
  return (
    <BottomTab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: palette.accent.primary,
        tabBarInactiveTintColor: palette.text.secondary,
        tabBarStyle: {
          backgroundColor: palette.bg.base,
          borderTopColor: palette.border.subtle,
          borderTopWidth: 1,
        },
        tabBarLabelStyle: {
          fontSize: 11,
          fontWeight: '600',
        },
        tabBarIcon: ({ color }) => (
          <TabGlyph kind={glyphFor(route.name)} color={color} />
        ),
      })}
    >
      <BottomTab.Screen name="Overview" component={OverviewScreen} />
      <BottomTab.Screen name="Machines" component={MachinesScreen} />
      <BottomTab.Screen name="Processes" component={ProcessesScreen} />
      <BottomTab.Screen name="Docker" component={DockerScreen} />
      <BottomTab.Screen name="More" component={MoreStackNavigator} />
    </BottomTab.Navigator>
  );
}

function MoreStackNavigator(): React.JSX.Element {
  return (
    <MoreStack.Navigator screenOptions={{ headerShown: false }}>
      <MoreStack.Screen name="MoreHome" component={MoreScreen} />
      <MoreStack.Screen name="Analytics" component={AnalyticsScreen} />
      <MoreStack.Screen name="Alerts" component={AlertsScreen} />
      <MoreStack.Screen name="Settings" component={SettingsScreen} />
      <MoreStack.Screen name="Diagnostics" component={DiagnosticsScreen} />
    </MoreStack.Navigator>
  );
}

export function RootNavigator(): React.JSX.Element {
  return (
    <RootStack.Navigator screenOptions={{ headerShown: false }}>
      <RootStack.Screen name="Tabs" component={TabNavigator} />
      <RootStack.Screen name="MachineDetail" component={MachineDetailScreen} />
    </RootStack.Navigator>
  );
}

export function AppNavigationContainer(): React.JSX.Element {
  return (
    <NavigationContainer theme={homelabTheme} linking={linking}>
      <RootNavigator />
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  glyphBase: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  glyphBars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    height: 10,
  },
  glyphBar: {
    width: 3,
    borderRadius: 1,
  },
  glyphRingRow: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 10,
    height: 10,
  },
});
