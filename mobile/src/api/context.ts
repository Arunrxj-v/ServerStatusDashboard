/**
 * App-wide gateway API holder. The api instance is built once a gateway URL +
 * token provider exist (session bootstrap or "Save & Test"), and released on
 * disconnect. Screens/hooks never touch axios directly — they go through
 * `getApi()`-backed hooks (src/hooks/**).
 */

import type { AxiosInstance } from 'axios';
import type { TokenProvider } from './client';
import { createApiClient } from './client';
import { createGatewayApi, type GatewayApi } from './gateway';

export interface ConfigureApiInput {
  gatewayUrl: string;
  tokenProvider: TokenProvider;
}

let currentApi: GatewayApi | null = null;
let currentHttp: AxiosInstance | null = null;

/** Build + install the api for the given gateway. Returns the new instance. */
export function configureApi({
  gatewayUrl,
  tokenProvider,
}: ConfigureApiInput): GatewayApi {
  const normalizedUrl = gatewayUrl.trim().replace(/\/+$/, '');
  const http = createApiClient({
    baseURL: normalizedUrl,
    tokenProvider,
  });
  currentHttp = http;
  currentApi = createGatewayApi(http);
  return currentApi;
}

export function getApi(): GatewayApi | null {
  return currentApi;
}

/** Like getApi(), but throws a friendly, honest error when unconfigured. */
export function requireApi(): GatewayApi {
  if (!currentApi) {
    throw new Error(
      'No gateway connection is configured. Open Settings and connect first.',
    );
  }
  return currentApi;
}

export function resetApi(): void {
  currentApi = null;
  currentHttp = null;
}

/** Test seam: current axios instance (used by diagnostics, never by screens). */
export function getHttp(): AxiosInstance | null {
  return currentHttp;
}
