/**
 * Navigation: bottom tabs [Overview, Machines, Processes, Docker, More],
 * with the More tab hosting a nested stack (Analytics, Alerts, Settings,
 * Diagnostics) and MachineDetail pushed on the ROOT stack so every surface
 * can deep-link to it (widget tap → homelabmonitor://machine/{nodeId}).
 */

import React from 'react';
import { AppState } from 'react-native';
import { LayoutDashboard, Server, ListTree, Boxes, SlidersHorizontal } from 'lucide-react-native';
import {
  DarkTheme,
  NavigationContainer,
  useNavigationContainerRef,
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
import { iconSize, palette } from '../theme/tokens';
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
import {
  monitoringBridge,
  nativeAvailable,
} from '../native/MonitoringBridge';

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
// Tab icons — one consistent Lucide set
// ---------------------------------------------------------------------------

function TabIcon({
  route,
  color,
}: {
  route: keyof RootTabParamList;
  color: string;
}): React.JSX.Element {
  const Icon = {
    Overview: LayoutDashboard,
    Machines: Server,
    Processes: ListTree,
    Docker: Boxes,
    More: SlidersHorizontal,
  }[route];
  return <Icon size={iconSize.lg} color={color} strokeWidth={2} />;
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
          backgroundColor: palette.bg.surface,
          borderTopColor: palette.border.subtle,
          borderTopWidth: 1,
          height: 64,
          paddingTop: 6,
          paddingBottom: 8,
        },
        tabBarLabelStyle: {
          fontSize: 10,
          fontWeight: '600',
          marginTop: 2,
        },
        tabBarIcon: ({ color }) => (
          <TabIcon route={route.name} color={color} />
        ),
        tabBarHideOnKeyboard: true,
        tabBarItemStyle: {
          borderRadius: 10,
        },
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
  const navigationRef = useNavigationContainerRef<RootStackParamList>();

  /**
   * Warm widget taps: MainActivity is singleTask, so Android delivers
   * `onNewIntent` and the native side records the node ID. Consume it when the
   * app becomes active and navigate explicitly. Cold starts continue through
   * React Navigation's Linking initial URL.
   */
  const consumePendingDeepLink = React.useCallback(async (): Promise<void> => {
    if (!nativeAvailable || !navigationRef.isReady()) {
      return;
    }
    try {
      const nodeId = await monitoringBridge.consumePendingMachineDeepLink();
      if (nodeId) {
        navigationRef.navigate('MachineDetail', { nodeId });
      }
    } catch {
      // Native module absent or activity gone — initial-URL linking still works.
    }
  }, [navigationRef]);

  React.useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void consumePendingDeepLink();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [consumePendingDeepLink]);

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={homelabTheme}
      linking={linking}
      onReady={() => {
        void consumePendingDeepLink();
      }}
    >
      <RootNavigator />
    </NavigationContainer>
  );
}
