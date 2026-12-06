/**
 * App root smoke test: providers (gesture-handler root, SafeArea,
 * TanStack Query) + navigation tree mount without crashing, and session
 * bootstrap runs once on mount. Heavy native/navigation internals are
 * mocked at their boundaries; the real provider wiring is what's under
 * test here.
 */

import React from 'react';
import { render, waitFor } from '@testing-library/react-native';

jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'AccessibleWhenUnlockedThisDeviceOnly',
  },
  setGenericPassword: jest.fn(async () => true),
  getGenericPassword: jest.fn(async () => false),
  resetGenericPassword: jest.fn(async () => true),
}));

jest.mock('react-native-gesture-handler', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    GestureHandlerRootView: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(View, null, children),
  };
});

jest.mock('@react-navigation/native', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
    NavigationContainer: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(View, null, children),
    DarkTheme: { dark: true, colors: {} },
  };
});

jest.mock('@react-navigation/native-stack', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    createNativeStackNavigator: () => ({
      Navigator: ({ children }: { children: React.ReactNode }) =>
        ReactLib.createElement(View, null, children),
      Screen: () => null,
    }),
  };
});

jest.mock('@react-navigation/bottom-tabs', () => {
  const ReactLib = require('react');
  const { View } = require('react-native');
  return {
    createBottomTabNavigator: () => ({
      Navigator: ({ children }: { children: React.ReactNode }) =>
        ReactLib.createElement(View, null, children),
      Screen: () => null,
    }),
  };
});

// Skia/Victory cannot run inside jest — the chart wrapper is the seam.
jest.mock('../src/components/MetricChart', () => ({
  MetricChart: () => null,
  summarizePercentSeries: () => 'No samples',
}));

import App from '../App';
import { useSession } from '../src/state/session';

describe('App root', () => {
  it('mounts the provider tree and bootstraps the session once', async () => {
    useSession.setState({
      gatewayUrl: null,
      connected: false,
      sessionError: null,
      bootstrapped: false,
      unauthorizedCount: 0,
    });

    render(<App />);

    await waitFor(() => {
      expect(useSession.getState().bootstrapped).toBe(true);
    });
  });
});
