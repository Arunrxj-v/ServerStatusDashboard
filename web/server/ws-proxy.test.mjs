// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import { WebSocket, WebSocketServer } from 'ws';
import { createApp } from './app.mjs';
import { SessionStore } from './session-store.mjs';
import { attachWebSocketProxy } from './ws-proxy.mjs';

function waitForMessage(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for frame')), 5000);
    socket.once('message', (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(String(data)));
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

let cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup = [];
});

describe('dashboard WebSocket proxy', () => {
  it('authenticates the session and forwards gateway frames', async () => {
    const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise((resolve) => upstream.once('listening', resolve));
    const upstreamPort = upstream.address().port;
    upstream.on('connection', (socket) => {
      socket.send(JSON.stringify({ type: 'hello', gateway_time: '2026-12-07T16:00:00Z', nodes: [] }));
    });
    cleanup.push(() => new Promise((resolve) => upstream.close(resolve)));

    const config = {
      nodeEnv: 'test',
      isProduction: false,
      gatewayUrl: `http://127.0.0.1:${upstreamPort}`,
      clientId: 'client',
      clientSecret: 'secret',
      configured: true,
      publicGatewayUrl: null,
      allowedOrigins: ['http://127.0.0.1:8670'],
      cookieName: 'homelab_dashboard_session',
      cookieSecure: false,
      sessionTtlSeconds: 3600,
      staticDir: '/nonexistent',
      serveStatic: false,
    };
    const gateway = {
      issueTokens: async () => ({ access_token: 'a', refresh_token: 'r', expires_in: 900 }),
      refresh: async () => ({ access_token: 'a2', refresh_token: 'r2', expires_in: 900 }),
      wsTicket: vi.fn(async () => 'one-time-ticket'),
      request: async () => ({ status: 200, ok: true, headers: new Headers(), text: '{}', json: {} }),
    };
    const sessionStore = new SessionStore({ ttlSeconds: 3600 });
    cleanup.push(() => sessionStore.close());
    const { app } = createApp({ config, gateway, sessionStore, logger: { warn() {}, error() {} } });
    const server = http.createServer(app);
    attachWebSocketProxy({ server, config, gateway, sessionStore, logger: { warn() {}, error() {} } });
    const bffPort = await listen(server);
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));

    const login = await request(app)
      .post('/api/session')
      .set('Origin', 'http://127.0.0.1:8670')
      .set('X-Requested-With', 'homelab-dashboard')
      .expect(200);
    const cookie = login.headers['set-cookie'][0].split(';')[0];

    const socket = new WebSocket(`ws://127.0.0.1:${bffPort}/ws/monitor`, {
      headers: { Cookie: cookie, Origin: 'http://127.0.0.1:8670' },
    });
    cleanup.push(() => socket.close());
    const frame = await waitForMessage(socket);
    expect(frame.type).toBe('hello');
    expect(gateway.wsTicket).toHaveBeenCalledTimes(1);

    // Logout revokes the server-side session and must close the live socket.
    const closed = new Promise((resolve) => socket.once('close', (code) => resolve(code)));
    await request(app)
      .post('/api/session/logout')
      .set('Cookie', cookie)
      .set('Origin', 'http://127.0.0.1:8670')
      .set('X-Requested-With', 'homelab-dashboard')
      .expect(204);
    expect(await closed).toBe(1008);
  });

  it('rejects a WebSocket without a session', async () => {
    const config = {
      nodeEnv: 'test',
      isProduction: false,
      gatewayUrl: 'http://127.0.0.1:9',
      clientId: 'c',
      clientSecret: 's',
      configured: true,
      publicGatewayUrl: null,
      allowedOrigins: ['http://127.0.0.1:8670'],
      cookieName: 'homelab_dashboard_session',
      cookieSecure: false,
      sessionTtlSeconds: 3600,
      staticDir: '/nonexistent',
      serveStatic: false,
    };
    const gateway = {
      issueTokens: async () => ({ access_token: 'a', refresh_token: 'r', expires_in: 900 }),
      refresh: async () => ({ access_token: 'a2', refresh_token: 'r2', expires_in: 900 }),
      wsTicket: async () => 'ticket',
      request: async () => ({ status: 200, ok: true, headers: new Headers(), text: '{}', json: {} }),
    };
    const sessionStore = new SessionStore({ ttlSeconds: 3600 });
    cleanup.push(() => sessionStore.close());
    const { app } = createApp({ config, gateway, sessionStore, logger: { warn() {}, error() {} } });
    const server = http.createServer(app);
    attachWebSocketProxy({ server, config, gateway, sessionStore, logger: { warn() {}, error() {} } });
    const bffPort = await listen(server);
    cleanup.push(() => new Promise((resolve) => server.close(resolve)));

    const socket = new WebSocket(`ws://127.0.0.1:${bffPort}/ws/monitor`, {
      headers: { Origin: 'http://127.0.0.1:8670' },
    });
    const error = await new Promise((resolve) => {
      socket.once('error', resolve);
      socket.once('close', () => resolve(new Error('closed')));
    });
    expect(error).toBeTruthy();
  });
});
