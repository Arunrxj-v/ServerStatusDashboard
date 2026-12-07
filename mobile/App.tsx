/**
 * App root: gesture-handler root (charts + navigation gestures), safe-area
 * provider, TanStack Query client (REST polling per ADR-012), and the
 * navigation container (dark theme, homelabmonitor:// deep links from the
 * widget). Session bootstrap loads the stored Keychain connection; with no
 * stored connection the Overview shows an onboarding banner instead of
 * blocking.
 */

import React, { useEffect, useMemo } from 'react';
import { StatusBar } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppNavigationContainer } from './src/navigation';
import { createQueryClient } from './src/state/queries';
import { bootstrapSession } from './src/state/session';
import { WidgetSyncBridge } from './src/native/WidgetSyncBridge';

function App(): React.JSX.Element {
  const queryClient = useMemo(() => createQueryClient(), []);

  useEffect(() => {
    void bootstrapSession();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <StatusBar barStyle="light-content" />
          <WidgetSyncBridge />
          <AppNavigationContainer />
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default App;
