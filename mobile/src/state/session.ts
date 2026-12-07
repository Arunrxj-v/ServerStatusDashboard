/**
 * Session state (zustand). What lives where:
 *
 * - Keychain (ONLY): client credential {gatewayUrl, clientId, clientSecret}
 *   and the rotating access/refresh token pair. Never AsyncStorage.
 * - AsyncStorage (metadata only): the gateway URL + bootstrap flags, so the
 *   app can show the last-known connection before the Keychain round-trip.
 * - In-memory (this store): connection status + the last session error.
 */

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as auth from '../api/auth';
import { configureApi, resetApi } from '../api/context';
import { syncNativeConfiguration } from '../native/sync';
import { monitoringBridge, nativeAvailable } from '../native/MonitoringBridge';
import { useSettings } from './settings';

export const SESSION_STORAGE_KEY = 'homelab.mobile.session.v1';

export interface SessionState {
  /** Gateway base URL of the stored connection (metadata, persisted). */
  gatewayUrl: string | null;
  /** True once a stored credential + working token pair are active. */
  connected: boolean;
  /** Last session-level error (auth loss, failed connect attempt). */
  sessionError: string | null;
  /** True once bootstrapSession() has completed (even with no session). */
  bootstrapped: boolean;
  /** Bumped every time authentication is definitively lost. */
  unauthorizedCount: number;
  setGatewayUrl(url: string | null): void;
  setConnected(connected: boolean, error?: string | null): void;
  setSessionError(error: string | null): void;
  markBootstrapped(): void;
  noteUnauthorized(): void;
  reset(): void;
}

export const useSession = create<SessionState>()(
  persist(
    (set) => ({
      gatewayUrl: null,
      connected: false,
      sessionError: null,
      bootstrapped: false,
      unauthorizedCount: 0,
      setGatewayUrl: (url) => set({ gatewayUrl: url }),
      setConnected: (connected, error = null) =>
        set((state) =>
          connected
            ? { connected: true, sessionError: null }
            : {
                connected: false,
                sessionError: error ?? state.sessionError,
              },
        ),
      setSessionError: (error) => set({ sessionError: error }),
      markBootstrapped: () => set({ bootstrapped: true }),
      noteUnauthorized: () =>
        set((state) => ({ unauthorizedCount: state.unauthorizedCount + 1 })),
      reset: () =>
        set({
          gatewayUrl: null,
          connected: false,
          sessionError: null,
          bootstrapped: true,
        }),
    }),
    {
      name: SESSION_STORAGE_KEY,
      storage: createJSONStorage(() => AsyncStorage),
      // Metadata only — NEVER secrets. `connected` is re-derived on every
      // boot from live auth checks, so it is not persisted either.
      partialize: (state) => ({ gatewayUrl: state.gatewayUrl }),
    },
  ),
);

// ---------------------------------------------------------------------------
// Unauthorized event bus
// ---------------------------------------------------------------------------

type UnauthorizedListener = () => void;

const unauthorizedListeners = new Set<UnauthorizedListener>();

/** Subscribe to definitive-auth-loss events. Returns an unsubscribe fn. */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function emitUnauthorized(): void {
  for (const listener of unauthorizedListeners) {
    listener();
  }
}

// ---------------------------------------------------------------------------
// Token provider + session lifecycle
// ---------------------------------------------------------------------------

const SESSION_EXPIRED_MESSAGE =
  'Session expired — reconnect from Settings.';

let tokenProvider: auth.MobileTokenProvider | null = null;

function ensureTokenProvider(): auth.MobileTokenProvider {
  if (!tokenProvider) {
    tokenProvider = auth.createTokenProvider({
      onSessionExpired: handleSessionExpired,
    });
  }
  return tokenProvider;
}

function handleSessionExpired(): void {
  useSession.getState().setConnected(false, SESSION_EXPIRED_MESSAGE);
  useSession.getState().noteUnauthorized();
  emitUnauthorized();
}

/** Load the saved connection (credential + tokens from Keychain). */
export async function bootstrapSession(): Promise<void> {
  const provider = ensureTokenProvider();
  await provider.hydrate();
  const stored = await auth.loadStoredSession();
  const store = useSession.getState();
  if (stored) {
    configureApi({ gatewayUrl: stored.gatewayUrl, tokenProvider: provider });
    store.setGatewayUrl(stored.gatewayUrl);
    store.setConnected(true);
    // Repair configuration drift between the RN session and the native
    // service/widget store (a stale native URL silently starved the widget),
    // then restore the user's persisted foreground-service choice. This never
    // auto-enables monitoring for someone who never opted in.
    void (async () => {
      await syncNativeConfiguration(stored);
      await resumeMonitoringIfEnabled(stored);
    })();
  } else {
    resetApi();
    store.setConnected(false);
  }
  store.markBootstrapped();
}

/**
 * "Save & Test" from the Settings screen: exchanges the credential against
 * the REAL gateway (`POST /api/v1/auth/token`) before persisting anything.
 * On success the Keychain session + token pair are stored and the api is
 * reconfigured. Throws AuthError with a human-readable message on failure —
 * an existing working session is left untouched in that case.
 */
export async function connectGateway(input: {
  gatewayUrl: string;
  clientId: string;
  clientSecret: string;
}): Promise<void> {
  const gatewayUrl = input.gatewayUrl.trim().replace(/\/+$/, '');
  if (gatewayUrl.length === 0) {
    throw new auth.AuthError('Enter the gateway URL.', 'VALIDATION');
  }
  if (input.clientId.trim().length === 0 || input.clientSecret.length === 0) {
    throw new auth.AuthError(
      'Enter both the client ID and the client secret.',
      'VALIDATION',
    );
  }
  const http = auth.createAuthHttpClient(gatewayUrl);
  const pair = await auth.exchangeCredential(http, {
    clientId: input.clientId.trim(),
    clientSecret: input.clientSecret,
  });
  const provider = ensureTokenProvider();
  await provider.applyConnection(
    {
      gatewayUrl,
      clientId: input.clientId.trim(),
      clientSecret: input.clientSecret,
    },
    pair,
  );
  configureApi({ gatewayUrl, tokenProvider: provider });
  const store = useSession.getState();
  store.setGatewayUrl(gatewayUrl);
  store.setConnected(true);
  // "Save & Test" is the authoritative connection edit: push it to the
  // native service/worker immediately (force, even if the URL is unchanged,
  // because the credential may have been rotated).
  const session = {
    gatewayUrl,
    clientId: input.clientId.trim(),
    clientSecret: input.clientSecret,
  };
  void (async () => {
    await syncNativeConfiguration(session, { force: true });
    await resumeMonitoringIfEnabled(session);
  })();
}

/**
 * Restore a foreground service the user had explicitly enabled before the app
 * process was killed/updated. Stopping the service clears the persisted
 * intent, so this can never surprise a user who opted out.
 */
async function resumeMonitoringIfEnabled(session: {
  gatewayUrl: string;
  clientId: string;
  clientSecret: string;
}): Promise<void> {
  if (!nativeAvailable || !useSettings.getState().serviceEnabledIntent) {
    return;
  }
  try {
    const status = await monitoringBridge.getMonitoringStatus();
    if (status.running && status.transport !== 'workmanager') {
      return;
    }
    await monitoringBridge.startMonitoring({
      gatewayUrl: session.gatewayUrl,
      clientId: session.clientId,
      clientSecret: session.clientSecret,
      pollIntervalSeconds: 900,
    });
  } catch {
    // The service may be blocked by OS policy; the WorkManager fallback and
    // the Settings status remain the truthful source of truth.
  }
}

/** Forget the stored credential + tokens entirely. */
export async function disconnectGateway(): Promise<void> {
  // Stop the native pipeline first so it cannot keep polling with credentials
  // the user just removed. The widget keeps the last snapshot but stops
  // claiming new updates.
  try {
    const { monitoringBridge, nativeAvailable } = await import('../native/MonitoringBridge');
    if (nativeAvailable) {
      await monitoringBridge.stopMonitoring();
    }
  } catch {
    // Native module absent or stop failed; the JS session is still cleared.
  }
  await auth.clearStoredSession();
  await auth.clearStoredTokens();
  resetApi();
  useSession.getState().reset();
}

/** Current token provider (Settings/Diagnostics read expiry from it). */
export function getMobileTokenProvider(): auth.MobileTokenProvider | null {
  return tokenProvider;
}
