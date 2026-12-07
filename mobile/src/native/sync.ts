/**
 * Keep the native monitoring configuration in lockstep with the RN session.
 *
 * The historical failure mode: the dashboard used the correct gateway URL from
 * the Keychain session while the foreground service still had an older URL
 * stored in its own DataStore. The service failed DNS forever and the widget
 * never received a snapshot. This helper compares the native configuration
 * with the session and repairs it through the existing typed bridge (which
 * re-encrypts credentials and restarts/reschedules the pipeline as needed).
 */

import type { StoredSession } from '../api/auth';
import {
  monitoringBridge,
  nativeAvailable,
  type WidgetConfig,
} from './MonitoringBridge';

/** WorkManager fallback cadence (system minimum); not the in-app poll rate. */
const NATIVE_FALLBACK_INTERVAL_SECONDS = 900;

export interface SyncResult {
  attempted: boolean;
  updated: boolean;
  reason?: string;
}

export async function syncNativeConfiguration(
  session: StoredSession,
  options: { force?: boolean } = {},
): Promise<SyncResult> {
  if (!nativeAvailable) {
    return { attempted: false, updated: false, reason: 'native module unavailable' };
  }
  try {
    const config = (await monitoringBridge.getWidgetConfiguration()) as WidgetConfig;
    const nativeUrl =
      typeof config.gatewayUrl === 'string'
        ? config.gatewayUrl.trim().replace(/\/+$/, '')
        : null;
    const sessionUrl = session.gatewayUrl.trim().replace(/\/+$/, '');
    const credentialsConfigured = config.credentialsConfigured === true;

    if (!options.force && credentialsConfigured && nativeUrl === sessionUrl) {
      return { attempted: true, updated: false, reason: 'already in sync' };
    }

    await monitoringBridge.updateGatewayConfiguration({
      gatewayUrl: sessionUrl,
      clientId: session.clientId,
      clientSecret: session.clientSecret,
      pollIntervalSeconds: NATIVE_FALLBACK_INTERVAL_SECONDS,
    });
    return { attempted: true, updated: true };
  } catch (error) {
    return {
      attempted: true,
      updated: false,
      reason: error instanceof Error ? error.message : 'native sync failed',
    };
  }
}
