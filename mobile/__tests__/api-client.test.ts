/**
 * The 401 → refresh → retry-once flow, driven by a mock axios adapter
 * (no jest.mock of axios itself — the real interceptor runs against a
 * scripted adapter). Covers: successful rotation + retry, refresh failure
 * → session-expired, second-401 → session-expired, and auth-exempt routes
 * never looping.
 */

import { AxiosError, type AxiosAdapter, type AxiosRequestConfig } from 'axios';
import { createApiClient, describeApiError, type TokenProvider } from '../src/api/client';

interface AdapterCall {
  url: string;
  authorization: string | undefined;
}

/**
 * Scripted adapter: each step is a function receiving the request and
 * returning [status, body]. Records every call for assertions. Errors are
 * thrown as real AxiosErrors (a resolving adapter would make axios treat
 * 4xx as success — adapters own the settle step).
 */
function makeAdapter(
  steps: Array<(config: AxiosRequestConfig) => [number, unknown]>,
): { adapter: AxiosAdapter; calls: AdapterCall[] } {
  const calls: AdapterCall[] = [];
  let index = 0;
  const adapter: AxiosAdapter = async (config) => {
    const recorded: AdapterCall = {
      url: config.url ?? '',
      authorization:
        (config.headers?.Authorization as string | undefined) ?? undefined,
    };
    calls.push(recorded);
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    const [status, body] = step(config);
    const response = {
      data: body,
      status,
      statusText: String(status),
      headers: {},
      config,
      request: {},
    };
    if (status < 200 || status >= 300) {
      throw new AxiosError(
        `Request failed with status ${status}`,
        String(status),
        config,
        {},
        response,
      );
    }
    return response;
  };
  return { adapter, calls };
}

function makeTokenProvider(overrides?: Partial<TokenProvider>): TokenProvider {
  return {
    getAccessToken: () => 'stale-token',
    refreshAccessToken: jest.fn(async () => 'fresh-token'),
    onSessionExpired: jest.fn(),
    ...overrides,
  };
}

describe('createApiClient 401 handling', () => {
  it('refreshes once and retries the original request with the new token', async () => {
    const { adapter, calls } = makeAdapter([
      () => [401, { error: { code: 'UNAUTHORIZED', message: 'expired' } }],
      () => [200, { ok: true, received_at: 'now' }],
    ]);
    const provider = makeTokenProvider();
    const http = createApiClient({
      baseURL: 'https://gateway.example.ts.net',
      tokenProvider: provider,
      axiosOptions: { adapter },
    });

    const response = await http.get('/api/v1/overview');

    expect(response.status).toBe(200);
    expect(response.data).toEqual({ ok: true, received_at: 'now' });
    // First attempt used the stale token, retry used the fresh one.
    expect(calls[0]?.authorization).toBe('Bearer stale-token');
    expect(calls[1]?.authorization).toBe('Bearer fresh-token');
    expect(provider.onSessionExpired).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it('clears the session when the refresh fails', async () => {
    const { adapter, calls } = makeAdapter([
      () => [401, { error: { code: 'UNAUTHORIZED', message: 'expired' } }],
    ]);
    const provider = makeTokenProvider({
      refreshAccessToken: jest.fn(async () => null),
    });
    const http = createApiClient({
      baseURL: 'https://gateway.example.ts.net',
      tokenProvider: provider,
      axiosOptions: { adapter },
    });

    await expect(http.get('/api/v1/nodes')).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(provider.onSessionExpired).toHaveBeenCalledTimes(1);
    // No retry was issued.
    expect(calls).toHaveLength(1);
  });

  it('clears the session on a second 401 after a successful refresh', async () => {
    const { adapter, calls } = makeAdapter([
      () => [401, {}],
      () => [401, {}],
    ]);
    const provider = makeTokenProvider();
    const http = createApiClient({
      baseURL: 'https://gateway.example.ts.net',
      tokenProvider: provider,
      axiosOptions: { adapter },
    });

    await expect(http.get('/api/v1/nodes')).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(provider.onSessionExpired).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
  });

  it('never loops on auth routes (401 on /auth/token rejects directly)', async () => {
    const { adapter, calls } = makeAdapter([
      () => [401, { error: { code: 'INVALID_CREDENTIALS', message: 'bad' } }],
    ]);
    const provider = makeTokenProvider();
    const http = createApiClient({
      baseURL: 'https://gateway.example.ts.net',
      tokenProvider: provider,
      axiosOptions: { adapter },
    });

    await expect(http.post('/api/v1/auth/token', {})).rejects.toMatchObject({
      response: { status: 401 },
    });
    expect(provider.refreshAccessToken).not.toHaveBeenCalled();
    expect(provider.onSessionExpired).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it('attaches the bearer token from the provider on every request', async () => {
    const { adapter, calls } = makeAdapter([() => [200, {}]]);
    const provider = makeTokenProvider();
    const http = createApiClient({
      baseURL: 'https://gateway.example.ts.net',
      tokenProvider: provider,
      axiosOptions: { adapter },
    });

    await http.get('/api/v1/health');
    expect(calls[0]?.authorization).toBe('Bearer stale-token');
  });

  it('never disables TLS verification (no insecure agents in config)', () => {
    const { adapter } = makeAdapter([() => [200, {}]]);
    const provider = makeTokenProvider();
    const http = createApiClient({
      baseURL: 'https://gateway.example.ts.net',
      tokenProvider: provider,
      axiosOptions: { adapter },
    });
    expect(http.defaults.httpsAgent).toBeUndefined();
  });
});

describe('describeApiError (honest messages)', () => {
  it('prefers the gateway error envelope', () => {
    const error = {
      isAxiosError: true,
      response: {
        status: 403,
        data: { error: { code: 'NODE_MISMATCH', message: 'bound elsewhere' } },
      },
    };
    expect(describeApiError(error)).toBe(
      'NODE_MISMATCH: bound elsewhere',
    );
  });

  it('describes timeouts and unreachable gateways without inventing causes', () => {
    expect(describeApiError({ isAxiosError: true, code: 'ECONNABORTED' })).toBe(
      'Request timed out — the gateway did not respond.',
    );
    expect(describeApiError({ isAxiosError: true })).toBe(
      'Network error — the gateway is unreachable.',
    );
    expect(describeApiError(new Error('boom'))).toBe('boom');
    expect(describeApiError('mystery')).toBe('Unknown error');
  });
});
