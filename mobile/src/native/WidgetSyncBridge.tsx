/**
 * React Native → native widget sync.
 *
 * The dashboard's TanStack Query cache is the freshest data the JS layer has.
 * Whenever an `overview` query succeeds, push the validated overview JSON to
 * the native bridge, which re-validates it with the same GatewayClient used by
 * the service/worker, persists it to the widget DataStore, and re-renders the
 * Glance widget. This makes the widget work even when the native service has
 * not run yet (or its connection config is stale) — without duplicating data
 * logic in JS or fabricating anything.
 *
 * Also refreshes active queries when the app returns to the foreground.
 */

import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { monitoringBridge, nativeAvailable } from './MonitoringBridge';
import type { OverviewResponse } from '../domain/types';

export function WidgetSyncBridge(): null {
  const queryClient = useQueryClient();
  const lastPushedJson = useRef<string>('');

  useEffect(() => {
    if (!nativeAvailable) {
      return;
    }

    const pushQuery = (query: Query): void => {
      if (query.queryKey[0] !== 'overview') {
        return;
      }
      if (query.state.status === 'error') {
        void monitoringBridge.markWidgetGatewayUnreachable().catch(() => {});
        return;
      }
      if (query.state.status !== 'success') {
        return;
      }
      const data = query.state.data as OverviewResponse | undefined;
      if (!data) {
        return;
      }
      let json: string;
      try {
        json = JSON.stringify(data);
      } catch {
        return;
      }
      if (json === lastPushedJson.current) {
        return;
      }
      lastPushedJson.current = json;
      void monitoringBridge.pushWidgetOverview(json).catch(() => {
        // Let the next successful poll retry the push.
        lastPushedJson.current = '';
      });
    };

    const cache = queryClient.getQueryCache();
    for (const query of cache.findAll({ queryKey: ['overview'] })) {
      pushQuery(query);
    }
    const unsubscribe = cache.subscribe((event) => {
      if (event.type === 'updated') {
        pushQuery(event.query);
      }
    });

    const appStateSubscription = AppState.addEventListener(
      'change',
      (state: AppStateStatus) => {
        if (state === 'active') {
          void queryClient.invalidateQueries();
        }
      },
    );

    return () => {
      unsubscribe();
      appStateSubscription.remove();
    };
  }, [queryClient]);

  return null;
}
