/**
 * Credential + token lifecycle, backed by react-native-keychain.
 *
 * Two independent consumers share one client credential (RN app and the
 * native service) but NEVER share refresh tokens — see
 * docs/contracts/android-bridge.md. This module is the RN app's consumer:
 *
 * - The client credential ({gatewayUrl, clientId, clientSecret}) is entered
 *   once by the user and stored in the Keychain.
 * - Access + refresh token pairs rotate on every refresh and persist to the
 *   Keychain (ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY).
 * - Secrets live ONLY in the Keychain; AsyncStorage keeps metadata only.
 */

import axios, { type AxiosInstance } from 'axios';
import * as Keychain from 'react-native-keychain';
import type { ApiErrorEnvelope, AuthTokenResponse } from '../domain/types';
import { createApiClient, type TokenProvider } from './client';

export const CREDENTIALS_SERVICE = 'homelab.mobile.credentials';
export const TOKENS_SERVICE = 'homelab.mobile.tokens';

/** Everything the app needs to talk to the gateway, except tokens. */
export interface StoredSession {
  gatewayUrl: string;
  clientId: string;
  clientSecret: string;
}

/** Persisted token pair (rotating refresh tokens). */
export interface StoredTokens {
  access_token: string;
  refresh_token: string;
  /** Epoch ms when the access token expires (may be null if unknown). */
  expires_at_ms: number | null;
}

/** Error with the gateway's error-envelope code attached. */
export class AuthError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

const KEYCHAIN_ACCESSIBLE = {
  accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
} as const;

function parseEnvelopeCode(data: unknown): string | null {
  if (data && typeof data === 'object') {
    const envelope = (data as ApiErrorEnvelope).error;
    if (envelope && typeof envelope.code === 'string') {
      return envelope.code;
    }
  }
  return null;
}

function normalizeGatewayUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** Bare HTTP client for auth routes — no interceptors, no recursion. */
export function createAuthHttpClient(gatewayUrl: string): AxiosInstance {
  return axios.create({
    baseURL: normalizeGatewayUrl(gatewayUrl),
    timeout: 15_000,
    headers: { 'Content-Type': 'application/json' },
  });
}

// ---------------------------------------------------------------------------
// Keychain persistence
// ---------------------------------------------------------------------------

export async function saveStoredSession(session: StoredSession): Promise<void> {
  await Keychain.setGenericPassword(
    'homelab-client',
    JSON.stringify(session),
    { service: CREDENTIALS_SERVICE, ...KEYCHAIN_ACCESSIBLE },
  );
}

export async function loadStoredSession(): Promise<StoredSession | null> {
  const result = await Keychain.getGenericPassword({
    service: CREDENTIALS_SERVICE,
  });
  if (!result || typeof result !== 'object') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(result.password);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as StoredSession).gatewayUrl === 'string' &&
      typeof (parsed as StoredSession).clientId === 'string' &&
      typeof (parsed as StoredSession).clientSecret === 'string'
    ) {
      return {
        gatewayUrl: normalizeGatewayUrl((parsed as StoredSession).gatewayUrl),
        clientId: (parsed as StoredSession).clientId,
        clientSecret: (parsed as StoredSession).clientSecret,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function clearStoredSession(): Promise<void> {
  await Keychain.resetGenericPassword({ service: CREDENTIALS_SERVICE });
}

export async function saveStoredTokens(tokens: StoredTokens): Promise<void> {
  await Keychain.setGenericPassword(
    'homelab-mobile-tokens',
    JSON.stringify(tokens),
    { service: TOKENS_SERVICE, ...KEYCHAIN_ACCESSIBLE },
  );
}

export async function loadStoredTokens(): Promise<StoredTokens | null> {
  const result = await Keychain.getGenericPassword({
    service: TOKENS_SERVICE,
  });
  if (!result || typeof result !== 'object') {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(result.password);
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as StoredTokens).access_token === 'string' &&
      typeof (parsed as StoredTokens).refresh_token === 'string'
    ) {
      return {
        access_token: (parsed as StoredTokens).access_token,
        refresh_token: (parsed as StoredTokens).refresh_token,
        expires_at_ms:
          typeof (parsed as StoredTokens).expires_at_ms === 'number'
            ? (parsed as StoredTokens).expires_at_ms
            : null,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export async function clearStoredTokens(): Promise<void> {
  await Keychain.resetGenericPassword({ service: TOKENS_SERVICE });
}

// ---------------------------------------------------------------------------
// Token exchange / refresh against the real gateway
// ---------------------------------------------------------------------------

function parseTokenResponse(data: unknown): AuthTokenResponse {
  if (
    data &&
    typeof data === 'object' &&
    typeof (data as AuthTokenResponse).access_token === 'string' &&
    typeof (data as AuthTokenResponse).refresh_token === 'string'
  ) {
    return data as AuthTokenResponse;
  }
  throw new AuthError(
    'Gateway returned a malformed token response.',
    'MALFORMED_TOKEN_RESPONSE',
  );
}

/** POST /api/v1/auth/token — exchange the client credential. */
export async function exchangeCredential(
  http: AxiosInstance,
  credentials: { clientId: string; clientSecret: string },
): Promise<AuthTokenResponse> {
  try {
    const response = await http.post<AuthTokenResponse>('/api/v1/auth/token', {
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
    });
    return parseTokenResponse(response.data);
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const code = parseEnvelopeCode(error.response?.data) ?? 'AUTH_FAILED';
      if (error.response?.status === 401) {
        throw new AuthError(
          'The gateway rejected this client credential.',
          code === 'AUTH_FAILED' ? 'INVALID_CREDENTIALS' : code,
        );
      }
      if (error.response?.status === 429) {
        throw new AuthError(
          'The gateway rate-limited the login attempt. Wait a moment and retry.',
          code === 'AUTH_FAILED' ? 'RATE_LIMITED' : code,
        );
      }
      throw new AuthError(
        'Could not reach the gateway to validate the credential.',
        'GATEWAY_UNREACHABLE',
      );
    }
    throw error;
  }
}

/** POST /api/v1/auth/refresh — rotating refresh token. */
export async function refreshTokens(
  http: AxiosInstance,
  refreshToken: string,
): Promise<AuthTokenResponse> {
  try {
    const response = await http.post<AuthTokenResponse>(
      '/api/v1/auth/refresh',
      { refresh_token: refreshToken },
    );
    return parseTokenResponse(response.data);
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const code = parseEnvelopeCode(error.response?.data) ?? 'REFRESH_FAILED';
      if (error.response?.status === 401) {
        // Rotating refresh: a consumed/reused token revokes ALL tokens of the
        // credential. Clear our pair and fall back to a full exchange.
        throw new AuthError('Refresh token was rejected.', code);
      }
      throw new AuthError(
        'Token refresh failed — the gateway could not be reached.',
        'GATEWAY_UNREACHABLE',
      );
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// TokenProvider implementation used by the app
// ---------------------------------------------------------------------------

export interface TokenProviderExtras {
  /** Load credentials + tokens from the Keychain into memory. */
  hydrate(): Promise<void>;
  /** Adopt brand-new credentials (persisted) + a fresh token pair. */
  applyConnection(
    session: StoredSession,
    pair: AuthTokenResponse,
  ): Promise<void>;
  /** Epoch ms of access-token expiry, or null. */
  getAccessExpiry(): number | null;
  /** Whether a client credential is available for a fresh exchange. */
  hasCredentials(): boolean;
}

export type MobileTokenProvider = TokenProvider & TokenProviderExtras;

export interface CreateTokenProviderOptions {
  /** Called when authentication is definitively lost. */
  onSessionExpired(): void;
}

/**
 * Build the app's TokenProvider. In-memory token state; the Keychain is the
 * only persistence. `refreshAccessToken` first tries the rotating refresh
 * token and falls back to a full credential exchange (the credential itself
 * is long-lived; reuse-detection only revokes token pairs).
 */
export function createTokenProvider({
  onSessionExpired,
}: CreateTokenProviderOptions): MobileTokenProvider {
  let credentials: StoredSession | null = null;
  let tokens: StoredTokens | null = null;

  function http(): AxiosInstance {
    if (!credentials) {
      throw new AuthError(
        'No gateway credentials are stored.',
        'NO_CREDENTIALS',
      );
    }
    return createAuthHttpClient(credentials.gatewayUrl);
  }

  function persistPair(pair: AuthTokenResponse): StoredTokens {
    tokens = {
      access_token: pair.access_token,
      refresh_token: pair.refresh_token,
      expires_at_ms:
        typeof pair.expires_in === 'number'
          ? Date.now() + pair.expires_in * 1000
          : null,
    };
    return tokens;
  }

  async function clearTokens(): Promise<void> {
    tokens = null;
    await clearStoredTokens();
  }

  return {
    getAccessToken: () => tokens?.access_token ?? null,

    async refreshAccessToken(): Promise<string | null> {
      if (tokens?.refresh_token) {
        try {
          const pair = await refreshTokens(http(), tokens.refresh_token);
          const stored = persistPair(pair);
          await saveStoredTokens(stored);
          return stored.access_token;
        } catch {
          // Refresh rejected (reuse detection revokes all tokens) or gateway
          // unreachable for refresh — clear the dead pair, try a full
          // exchange below.
          await clearTokens();
        }
      }
      if (!credentials) {
        return null;
      }
      try {
        const pair = await exchangeCredential(http(), {
          clientId: credentials.clientId,
          clientSecret: credentials.clientSecret,
        });
        const stored = persistPair(pair);
        await saveStoredTokens(stored);
        return stored.access_token;
      } catch {
        return null;
      }
    },

    onSessionExpired,

    hydrate: async () => {
      const [storedCredentials, storedTokens] = await Promise.all([
        loadStoredSession(),
        loadStoredTokens(),
      ]);
      credentials = storedCredentials;
      tokens = storedTokens;
    },

    applyConnection: async (session, pair) => {
      credentials = {
        gatewayUrl: normalizeGatewayUrl(session.gatewayUrl),
        clientId: session.clientId,
        clientSecret: session.clientSecret,
      };
      const stored = persistPair(pair);
      await saveStoredSession(credentials);
      await saveStoredTokens(stored);
    },

    getAccessExpiry: () => tokens?.expires_at_ms ?? null,

    hasCredentials: () => credentials !== null,
  };
}
