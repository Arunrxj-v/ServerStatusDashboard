/**
 * Typed wrapper for the native `HomelabMonitor` bridge
 * (docs/contracts/android-bridge.md).
 *
 * HONEST DEGRADATION: until an APK that includes the native module is
 * installed, `NativeModules.HomelabMonitor` is undefined. We surface that as
 * `nativeAvailable = false` and every method rejects with a clear error
 * instead of pretending the service exists. Screens render a truthful
 * "native module not available" notice on top of this flag.
 */

import { NativeModules } from 'react-native';

export interface MonitoringConfig {
  /** e.g. https://home-server.<tailnet>.ts.net */
  gatewayUrl: string;
  /** Mobile client credential. */
  clientId: string;
  clientSecret: string;
  /** WorkManager fallback cadence; default 900 (15-minute system minimum). */
  pollIntervalSeconds?: number;
}

export interface MonitoringStatus {
  running: boolean;
  serviceState:
    | 'idle'
    | 'starting'
    | 'running'
    | 'reconnecting'
    | 'workmanager'
    | 'stopped';
  transport: 'websocket' | 'polling' | 'workmanager' | 'none';
  /** Last SUCCESSFUL gateway contact, or null when never contacted. */
  lastUpdateEpochMs: number | null;
  lastError: string | null;
}

/**
 * Widget configuration as persisted natively. The bridge contract pins the
 * method but not (yet) the full shape; treat unknown keys as optional and
 * never render credentials from it (the native layer never stores secrets
 * in widget data).
 */
export interface WidgetConfig {
  gatewayUrl?: string | null;
  pollIntervalSeconds?: number;
  backgroundModeEnabled?: boolean;
  credentialsConfigured?: boolean;
  monitoringRunning?: boolean;
  serviceState?: string;
  transport?: string;
  [key: string]: unknown;
}

interface HomelabMonitorModule {
  startMonitoring(config: MonitoringConfig): Promise<void>;
  stopMonitoring(): Promise<void>;
  getMonitoringStatus(): Promise<MonitoringStatus>;
  refreshWidget(): Promise<void>;
  getWidgetConfiguration(): Promise<WidgetConfig>;
  updateGatewayConfiguration(config: MonitoringConfig): Promise<void>;
  pushWidgetOverview(overviewJson: string): Promise<void>;
  markWidgetGatewayUnreachable(): Promise<void>;
  setBackgroundMode(enabled: boolean): Promise<void>;
  consumePendingMachineDeepLink(): Promise<string | null>;
}

const nativeModule = NativeModules.HomelabMonitor as
  | HomelabMonitorModule
  | undefined;

/** True only when the native module actually exists in this binary. */
export const nativeAvailable: boolean = nativeModule !== undefined;

function unavailableError(): Error {
  return new Error(
    'The HomelabMonitor native module is not available in this build. ' +
      'The monitoring service, widget refresh, and background mode require ' +
      'the release APK that bundles the native Android service.',
  );
}

export interface MonitoringBridge {
  startMonitoring(config: MonitoringConfig): Promise<void>;
  stopMonitoring(): Promise<void>;
  getMonitoringStatus(): Promise<MonitoringStatus>;
  refreshWidget(): Promise<void>;
  getWidgetConfiguration(): Promise<WidgetConfig>;
  updateGatewayConfiguration(config: MonitoringConfig): Promise<void>;
  pushWidgetOverview(overviewJson: string): Promise<void>;
  markWidgetGatewayUnreachable(): Promise<void>;
  setBackgroundMode(enabled: boolean): Promise<void>;
  consumePendingMachineDeepLink(): Promise<string | null>;
}

export const monitoringBridge: MonitoringBridge = {
  startMonitoring: (config) =>
    nativeModule
      ? nativeModule.startMonitoring(config)
      : Promise.reject(unavailableError()),
  stopMonitoring: () =>
    nativeModule
      ? nativeModule.stopMonitoring()
      : Promise.reject(unavailableError()),
  getMonitoringStatus: () =>
    nativeModule
      ? nativeModule.getMonitoringStatus()
      : Promise.reject(unavailableError()),
  refreshWidget: () =>
    nativeModule
      ? nativeModule.refreshWidget()
      : Promise.reject(unavailableError()),
  getWidgetConfiguration: () =>
    nativeModule
      ? nativeModule.getWidgetConfiguration()
      : Promise.reject(unavailableError()),
  updateGatewayConfiguration: (config) =>
    nativeModule
      ? nativeModule.updateGatewayConfiguration(config)
      : Promise.reject(unavailableError()),
  pushWidgetOverview: (overviewJson) =>
    nativeModule
      ? nativeModule.pushWidgetOverview(overviewJson)
      : Promise.reject(unavailableError()),
  markWidgetGatewayUnreachable: () =>
    nativeModule
      ? nativeModule.markWidgetGatewayUnreachable()
      : Promise.reject(unavailableError()),
  setBackgroundMode: (enabled) =>
    nativeModule
      ? nativeModule.setBackgroundMode(enabled)
      : Promise.reject(unavailableError()),
  consumePendingMachineDeepLink: () =>
    nativeModule
      ? nativeModule.consumePendingMachineDeepLink()
      : Promise.reject(unavailableError()),
};
