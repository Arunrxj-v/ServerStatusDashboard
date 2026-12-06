/**
 * Axios instance factory for the gateway REST API.
 *
 * - Request interceptor: attaches `Authorization: Bearer <access>` from the
 *   injected TokenProvider.
 * - Response interceptor: on a single 401 (non-auth route), rotates the token
 *   via `POST /api/v1/auth/refresh` (or a fresh credential exchange — the
 *   provider decides) and retries the original request exactly once. A second
 *   401 clears the session and emits the unauthorized event. TLS verification
 *   is NEVER disabled (ADR-011: the app refuses silent downgrades).
 */

import axios, {
  type AxiosError,
  type AxiosInstance,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from 'axios';

/** Contract surface the app needs from wherever tokens live. */
export interface TokenProvider {
  /** Current access token, or null when unauthenticated. */
  getAccessToken(): string | null;
  /**
   * Obtain a fresh access token (refresh rotation, falling back to a
   * credential exchange). Persists the new pair. Returns null on failure —
   * the caller then treats the session as expired.
   */
  refreshAccessToken(): Promise<string | null>;
  /** Invoked when authentication is definitively lost. */
  onSessionExpired(): void;
}

export interface ApiClientConfig {
  baseURL: string;
  tokenProvider: TokenProvider;
  timeoutMs?: number;
  /** Extra axios options (tests inject a mock adapter). */
  axiosOptions?: AxiosRequestConfig;
}

/** Auth routes must never trigger the 401-retry loop. */
const AUTH_EXEMPT_PATHS = [
  '/api/v1/auth/token',
  '/api/v1/auth/refresh',
  '/api/v1/health',
];

type RetriableConfig = InternalAxiosRequestConfig & { _authRetried?: boolean };

function isAuthExempt(url: string | undefined): boolean {
  if (!url) {
    return false;
  }
  return AUTH_EXEMPT_PATHS.some((path) => url.includes(path));
}

function isAxiosError(error: unknown): error is AxiosError {
  return axios.isAxiosError(error);
}

export function createApiClient({
  baseURL,
  tokenProvider,
  timeoutMs = 15_000,
  axiosOptions,
}: ApiClientConfig): AxiosInstance {
  const http = axios.create({
    baseURL,
    timeout: timeoutMs,
    headers: { 'Content-Type': 'application/json' },
    ...axiosOptions,
  });

  http.interceptors.request.use((config) => {
    const token = tokenProvider.getAccessToken();
    if (token && !config.headers.get?.('Authorization')) {
      config.headers.set('Authorization', `Bearer ${token}`);
    }
    return config;
  });

  http.interceptors.response.use(
    (response) => response,
    async (error: unknown) => {
      if (!isAxiosError(error) || error.response?.status !== 401) {
        return Promise.reject(error);
      }
      const config = error.config as RetriableConfig | undefined;
      if (
        !config ||
        config._authRetried ||
        isAuthExempt(config.url)
      ) {
        // A retried request that 401s again: the session is definitively lost.
        if (config?._authRetried) {
          tokenProvider.onSessionExpired();
        }
        return Promise.reject(error);
      }

      const newToken = await tokenProvider.refreshAccessToken();
      if (!newToken) {
        tokenProvider.onSessionExpired();
        return Promise.reject(error);
      }

      config._authRetried = true;
      config.headers.set('Authorization', `Bearer ${newToken}`);
      try {
        // http.request re-enters this interceptor; a second 401 is handled
        // (and emitted) exactly once by the `_authRetried` branch above.
        return await http.request(config);
      } catch (retryError) {
        return Promise.reject(retryError);
      }
    },
  );

  return http;
}

/** Extract the uniform error envelope code/message for honest UI display. */
export function describeApiError(error: unknown): string {
  if (isAxiosError(error)) {
    const detail = error.response?.data as { error?: { code?: string; message?: string } } | undefined;
    if (detail?.error?.message) {
      return detail.error.code
        ? `${detail.error.code}: ${detail.error.message}`
        : detail.error.message;
    }
    if (error.code === 'ECONNABORTED') {
      return 'Request timed out — the gateway did not respond.';
    }
    if (!error.response) {
      return 'Network error — the gateway is unreachable.';
    }
    return `Gateway error ${error.response.status}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return 'Unknown error';
}
