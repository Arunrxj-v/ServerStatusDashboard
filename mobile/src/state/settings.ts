/**
 * User settings (zustand + AsyncStorage persistence). No secrets here —
 * only preferences the UI needs instantly on next launch.
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const SETTINGS_STORAGE_KEY = 'homelab.mobile.settings.v1';

/** In-app REST polling cadence (ADR-012: REST polling, 5 s default). */
export const POLL_INTERVAL_OPTIONS = [5, 10, 30, 60] as const;

export type PollIntervalSeconds = (typeof POLL_INTERVAL_OPTIONS)[number];

export interface SettingsState {
  /** TanStack Query refetch interval for live screens (seconds). */
  pollIntervalSeconds: PollIntervalSeconds;
  /** WorkManager background mode intent (ADR-008 fallback cadence). */
  backgroundMode: boolean;
  /** Whether the user intends the native foreground service to run. */
  serviceEnabledIntent: boolean;
  setPollInterval(seconds: PollIntervalSeconds): void;
  setBackgroundMode(enabled: boolean): void;
  setServiceEnabledIntent(enabled: boolean): void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      pollIntervalSeconds: 5,
      backgroundMode: false,
      serviceEnabledIntent: false,
      setPollInterval: (seconds) => set({ pollIntervalSeconds: seconds }),
      setBackgroundMode: (enabled) => set({ backgroundMode: enabled }),
      setServiceEnabledIntent: (enabled) =>
        set({ serviceEnabledIntent: enabled }),
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        pollIntervalSeconds: state.pollIntervalSeconds,
        backgroundMode: state.backgroundMode,
        serviceEnabledIntent: state.serviceEnabledIntent,
      }),
    },
  ),
);

/** Live-screen polling interval in milliseconds (component-safe selector). */
export function selectPollIntervalMs(state: SettingsState): number {
  return state.pollIntervalSeconds * 1000;
}
