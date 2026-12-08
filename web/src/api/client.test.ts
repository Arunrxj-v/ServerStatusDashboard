import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, onUnauthorized } from './client';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api client', () => {
  it('uses same-origin cookies and the CSRF header for login', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ authenticated: true, configured: true }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const session = await api.login();
    expect(session.authenticated).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/session');
    expect(init.credentials).toBe('same-origin');
    expect((init.headers as Record<string, string>)['X-Requested-With']).toBe('homelab-dashboard');
  });

  it('parses the uniform error envelope', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({ error: { code: 'NODE_NOT_FOUND', message: 'Unknown node' } }, 404),
      ),
    );
    await expect(api.getNode('ghost')).rejects.toMatchObject({
      status: 404,
      code: 'NODE_NOT_FOUND',
      message: 'Unknown node',
    });
  });

  it('emits an unauthorized event on a 401', async () => {
    const listener = vi.fn();
    const unsubscribe = onUnauthorized(listener);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({ error: { code: 'SESSION_EXPIRED', message: 'expired' } }, 401),
      ),
    );
    await expect(api.getOverview()).rejects.toBeInstanceOf(ApiError);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('does not emit unauthorized for the session probe', async () => {
    const listener = vi.fn();
    const unsubscribe = onUnauthorized(listener);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({ authenticated: false, configured: true }),
      ),
    );
    const session = await api.getSession();
    expect(session.authenticated).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
