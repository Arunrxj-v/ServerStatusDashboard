// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from './app.mjs';
import { SessionStore } from './session-store.mjs';

function makeConfig(overrides = {}) {
  return {
    nodeEnv: 'test',
    isProduction: false,
    host: '127.0.0.1',
    port: 0,
    gatewayUrl: 'http://gateway.test',
    clientId: 'client-test',
    clientSecret: 'secret-test',
    configured: true,
    publicGatewayUrl: 'https://gateway.example:8445',
    allowedOrigins: ['http://127.0.0.1:8670'],
    cookieName: 'homelab_dashboard_session',
    cookieSecure: false,
    sessionTtlSeconds: 3600,
    staticDir: '/nonexistent',
    serveStatic: false,
    logLevel: 'silent',
    ...overrides,
  };
}

function makeGateway() {
  return {
    issueTokens: vi.fn().mockResolvedValue({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      expires_in: 900,
    }),
    refresh: vi.fn().mockResolvedValue({
      access_token: 'access-2',
      refresh_token: 'refresh-2',
      expires_in: 900,
    }),
    wsTicket: vi.fn().mockResolvedValue('ticket-1'),
    request: vi.fn(async (path) => {
      if (path === '/api/v1/health') {
        return { status: 200, ok: true, headers: new Headers(), text: '{"status":"ok"}', json: { status: 'ok' } };
      }
      if (path.startsWith('/api/v1/overview')) {
        return {
          status: 200,
          ok: true,
          headers: new Headers(),
          text: '{"nodes":[]}',
          json: { gateway_time: '2026-12-07T16:00:00Z', cluster: {}, nodes: [] },
        };
      }
      return {
        status: 404,
        ok: false,
        headers: new Headers(),
        text: '{"error":{"code":"NOT_FOUND","message":"no"}}',
        json: { error: { code: 'NOT_FOUND', message: 'no' } },
      };
    }),
  };
}

let store;
afterEach(() => {
  store?.close();
  store = undefined;
});

function appWith(config = makeConfig(), gateway = makeGateway()) {
  store = new SessionStore({ ttlSeconds: config.sessionTtlSeconds });
  const { app } = createApp({ config, gateway, sessionStore: store, logger: { warn() {}, error() {} } });
  return { app, gateway };
}

async function login(app) {
  return request(app)
    .post('/api/session')
    .set('Origin', 'http://127.0.0.1:8670')
    .set('X-Requested-With', 'homelab-dashboard')
    .expect(200);
}

describe('dashboard BFF', () => {
  it('reports unauthenticated session and configured state without secrets', async () => {
    const { app } = appWith();
    const response = await request(app).get('/api/session').expect(200);
    expect(response.body.authenticated).toBe(false);
    expect(response.body.configured).toBe(true);
    expect(JSON.stringify(response.body)).not.toContain('secret-test');
    expect(JSON.stringify(response.body)).not.toContain('client-test');
  });

  it('rejects login without the CSRF header or with a foreign origin', async () => {
    const { app } = appWith();
    await request(app)
      .post('/api/session')
      .set('Origin', 'http://127.0.0.1:8670')
      .expect(400);
    await request(app)
      .post('/api/session')
      .set('Origin', 'https://evil.example')
      .set('X-Requested-With', 'homelab-dashboard')
      .expect(403);
  });

  it('rejects a login with no Origin header at all', async () => {
    const { app } = appWith();
    const response = await request(app)
      .post('/api/session')
      .set('X-Requested-With', 'homelab-dashboard')
      .expect(403);
    expect(response.body.error.code).toBe('ORIGIN_REJECTED');
  });

  it('rotates an existing session instead of reusing its cookie', async () => {
    const { app } = appWith();
    const first = await login(app);
    const oldCookie = first.headers['set-cookie'][0].split(';')[0];
    const second = await request(app)
      .post('/api/session')
      .set('Origin', 'http://127.0.0.1:8670')
      .set('X-Requested-With', 'homelab-dashboard')
      .set('Cookie', oldCookie)
      .expect(200);
    const newCookie = second.headers['set-cookie'][0].split(';')[0];
    expect(newCookie).not.toBe(oldCookie);
    const oldSession = await request(app).get('/api/session').set('Cookie', oldCookie).expect(200);
    expect(oldSession.body.authenticated).toBe(false);
    const newSession = await request(app).get('/api/session').set('Cookie', newCookie).expect(200);
    expect(newSession.body.authenticated).toBe(true);
  });

  it('creates an HttpOnly SameSite session and proxies allowlisted reads', async () => {
    const { app, gateway } = appWith();
    const response = await login(app);
    const cookie = response.headers['set-cookie'][0];
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).not.toContain('Secure');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();

    const session = await request(app).get('/api/session').set('Cookie', cookie).expect(200);
    expect(session.body.authenticated).toBe(true);
    expect(JSON.stringify(session.body)).not.toContain('access-1');

    const overview = await request(app)
      .get('/api/v1/overview')
      .set('Cookie', cookie)
      .expect(200);
    expect(overview.body.nodes).toEqual([]);
    expect(gateway.request).toHaveBeenCalledWith('/api/v1/overview', { token: 'access-1' });
    expect(overview.headers['cache-control']).toBe('no-store');
  });

  it('refreshes an expired access token once', async () => {
    const { app, gateway } = appWith();
    const response = await login(app);
    const cookie = response.headers['set-cookie'][0];
    const session = store.get(cookie.split(';')[0].split('=')[1]);
    session.accessExpiresAt = 0;
    await request(app).get('/api/v1/overview').set('Cookie', cookie).expect(200);
    expect(gateway.refresh).toHaveBeenCalledTimes(1);
    expect(gateway.request).toHaveBeenLastCalledWith('/api/v1/overview', { token: 'access-2' });
  });

  it('is read-only and does not expose auth/admin routes', async () => {
    const { app } = appWith();
    const response = await login(app);
    const cookie = response.headers['set-cookie'][0];
    const write = await request(app)
      .post('/api/v1/telemetry')
      .set('Cookie', cookie)
      .expect(405);
    expect(write.body.error.code).toBe('READ_ONLY');
    await request(app).get('/api/v1/auth/token').set('Cookie', cookie).expect(404);
  });

  it('requires a session for telemetry reads but not the gateway health probe', async () => {
    const { app } = appWith();
    await request(app).get('/api/v1/health').expect(200);
    const denied = await request(app).get('/api/v1/overview').expect(401);
    expect(denied.body.error.code).toBe('UNAUTHENTICATED');
  });

  it('logs out and clears the cookie', async () => {
    const { app } = appWith();
    const response = await login(app);
    const cookie = response.headers['set-cookie'][0];
    const logout = await request(app)
      .post('/api/session/logout')
      .set('Cookie', cookie)
      .set('Origin', 'http://127.0.0.1:8670')
      .set('X-Requested-With', 'homelab-dashboard')
      .expect(204);
    expect(logout.headers['set-cookie'][0]).toContain('Max-Age=0');
    await request(app).get('/api/session').set('Cookie', cookie).expect(200);
  });

  it('marks the cookie Secure in production', async () => {
    const { app } = appWith(makeConfig({ isProduction: true, cookieSecure: true }));
    const response = await login(app);
    expect(response.headers['set-cookie'][0]).toContain('Secure');
  });

  it('returns 503 when the BFF has no client credential', async () => {
    const { app } = appWith(makeConfig({ configured: false, clientId: '', clientSecret: '' }));
    const response = await request(app)
      .post('/api/session')
      .set('Origin', 'http://127.0.0.1:8670')
      .set('X-Requested-With', 'homelab-dashboard')
      .expect(503);
    expect(response.body.error.code).toBe('DASHBOARD_NOT_CONFIGURED');
  });
});
