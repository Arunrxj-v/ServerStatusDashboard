import express from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { originAllowed } from './config.mjs';
import { SessionStore } from './session-store.mjs';
import { ensureSessionAccess } from './session-auth.mjs';

// Paths are relative to the /api/v1 mount below.
const READ_ROUTES = [
  /^\/overview$/,
  /^\/nodes$/,
  /^\/nodes\/[A-Za-z0-9._-]{1,64}$/,
  /^\/nodes\/[A-Za-z0-9._-]{1,64}\/(cpu|memory|disk|network|processes|hardware)$/,
  /^\/history\/(cpu|memory|network)$/,
  /^\/alerts$/,
  /^\/docker\/(nodes|services|containers)$/,
];

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      return part.slice(index + 1).trim();
    }
  }
  return null;
}

function setSessionCookie(res, config, id) {
  const parts = [
    `${config.cookieName}=${id}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${config.sessionTtlSeconds}`,
    'Priority=High',
  ];
  if (config.cookieSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, config) {
  const parts = [
    `${config.cookieName}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    'Priority=High',
  ];
  if (config.cookieSecure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function apiError(res, status, code, message) {
  res.status(status).json({ error: { code, message } });
}

function safeGatewayError(result) {
  return result?.json?.error?.message || 'The gateway rejected the request.';
}

export function createApp({
  config,
  gateway,
  sessionStore = new SessionStore({
    ttlSeconds: config.sessionTtlSeconds,
    absoluteTtlSeconds: config.sessionAbsoluteTtlSeconds,
  }),
  logger = console,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          fontSrc: ["'self'"],
          connectSrc: config.connectSources || ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          upgradeInsecureRequests: config.isProduction ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'no-referrer' },
      xFrameOptions: { action: 'deny' },
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  const loginAttempts = new Map();
  function loginAllowed(ip) {
    const now = Date.now();
    const windowStart = now - 60_000;
    const attempts = (loginAttempts.get(ip) || []).filter((ts) => ts > windowStart);
    if (attempts.length >= 10) {
      loginAttempts.set(ip, attempts);
      return false;
    }
    attempts.push(now);
    loginAttempts.set(ip, attempts);
    return true;
  }

  function requireOrigin(req, res, next) {
    // A browser always sends Origin on state-changing requests. Requiring it
    // prevents a non-browser client from minting a session with only the
    // static request header; tailnet ACLs remain the outer authorization
    // boundary (documented in README).
    if (!req.headers.origin || !originAllowed(config, req.headers.origin)) {
      return apiError(res, 403, 'ORIGIN_REJECTED', 'Request origin is not allowed.');
    }
    if (req.headers['x-requested-with'] !== 'homelab-dashboard') {
      return apiError(res, 400, 'CSRF_HEADER_MISSING', 'Missing dashboard request header.');
    }
    next();
  }

  function sessionInfo(session) {
    return {
      authenticated: true,
      configured: true,
      expiresAt: new Date(
        Math.min(
          session.lastSeenAt + config.sessionTtlSeconds * 1000,
          session.absoluteExpiresAt,
        ),
      ).toISOString(),
      sessionTtlSeconds: config.sessionTtlSeconds,
      gatewayUrl: config.publicGatewayUrl || null,
    };
  }

  app.get('/healthz', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.get('/api/session', (req, res) => {
    const session = sessionStore.get(readCookie(req, config.cookieName));
    if (!session) {
      return res.json({
        authenticated: false,
        configured: config.configured,
        gatewayUrl: config.publicGatewayUrl || null,
      });
    }
    res.json(sessionInfo(session));
  });

  app.post('/api/session', requireOrigin, async (req, res) => {
    if (!config.configured) {
      return apiError(
        res,
        503,
        'DASHBOARD_NOT_CONFIGURED',
        'The dashboard server has no gateway client credential configured.',
      );
    }
    if (!loginAllowed(req.ip || req.socket.remoteAddress || 'unknown')) {
      res.setHeader('Retry-After', '60');
      return apiError(res, 429, 'RATE_LIMITED', 'Too many connection attempts.');
    }
    try {
      const tokens = await gateway.issueTokens(config.clientId, config.clientSecret);
      // Rotate any session this browser already held, so a login cannot keep
      // an older opaque session ID alive (session fixation).
      const previousId = readCookie(req, config.cookieName);
      if (previousId) sessionStore.destroy(previousId);
      const session = sessionStore.create(tokens);
      setSessionCookie(res, config, session.id);
      res.json(sessionInfo(session));
    } catch (error) {
      logger.warn?.('dashboard login failed', {
        code: error?.code || 'AUTH_FAILED',
        status: error?.status || 0,
      });
      apiError(
        res,
        502,
        'GATEWAY_AUTH_FAILED',
        'The dashboard could not authenticate to the gateway.',
      );
    }
  });

  app.post('/api/session/logout', requireOrigin, (req, res) => {
    const id = readCookie(req, config.cookieName);
    if (id) sessionStore.destroy(id);
    clearSessionCookie(res, config);
    res.status(204).end();
  });

  // The gateway health probe is intentionally unauthenticated and leak-free.
  app.get('/api/v1/health', async (_req, res) => {
    try {
      const result = await gateway.request('/api/v1/health');
      res.status(result.status).type('application/json').send(result.text || '{}');
    } catch {
      apiError(res, 502, 'GATEWAY_UNREACHABLE', 'The gateway is unreachable.');
    }
  });

  app.use('/api/v1', async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return apiError(res, 405, 'READ_ONLY', 'The dashboard API is read-only.');
    }
    if (!READ_ROUTES.some((pattern) => pattern.test(req.path))) {
      return apiError(res, 404, 'NOT_FOUND', 'Unknown dashboard API route.');
    }
    const session = sessionStore.get(readCookie(req, config.cookieName));
    if (!session) return apiError(res, 401, 'UNAUTHENTICATED', 'Connect the dashboard first.');

    const original = new URL(req.originalUrl, 'http://dashboard.local');
    if (original.search.length > 1024) {
      return apiError(res, 414, 'QUERY_TOO_LONG', 'Query string is too long.');
    }
    const upstreamPath = `/api/v1${req.path}${original.search}`;

    try {
      let token = await ensureSessionAccess({ session, sessionStore, gateway });
      let result = await gateway.request(upstreamPath, { token });
      if (result.status === 401) {
        session.accessExpiresAt = 0;
        token = await ensureSessionAccess({ session, sessionStore, gateway });
        result = await gateway.request(upstreamPath, { token });
      }
      if (result.status === 401) {
        sessionStore.destroy(session.id);
        clearSessionCookie(res, config);
        return apiError(res, 401, 'SESSION_EXPIRED', 'The gateway session has expired.');
      }
      if (result.json === null) {
        return apiError(res, 502, 'INVALID_GATEWAY_RESPONSE', 'The gateway returned invalid JSON.');
      }
      res.setHeader('Cache-Control', 'no-store');
      if (result.status === 429 && result.headers.get('retry-after')) {
        res.setHeader('Retry-After', result.headers.get('retry-after'));
      }
      if (result.status >= 400) {
        return res.status(result.status).json({
          error: {
            code: result.json?.error?.code || 'GATEWAY_ERROR',
            message: safeGatewayError(result),
            detail: result.json?.error?.detail ?? null,
          },
        });
      }
      res.status(result.status).json(result.json);
    } catch (error) {
      if (error?.status === 401) {
        clearSessionCookie(res, config);
        return apiError(res, 401, 'SESSION_EXPIRED', 'The gateway session has expired.');
      }
      logger.warn?.('dashboard proxy failed', { code: error?.code || 'PROXY_FAILED' });
      apiError(res, 502, 'GATEWAY_UNREACHABLE', 'The gateway is unreachable.');
    }
  });

  if (config.serveStatic) {
    const indexFile = path.join(config.staticDir, 'index.html');
    app.use(
      express.static(config.staticDir, {
        index: false,
        maxAge: config.isProduction ? '1y' : 0,
        immutable: config.isProduction,
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store');
        },
      }),
    );
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/') || req.path === '/ws/monitor') {
        return next();
      }
      if (!fs.existsSync(indexFile)) {
        return apiError(res, 404, 'NOT_BUILT', 'The dashboard frontend has not been built.');
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(indexFile);
    });
  }

  app.use((req, res) => {
    apiError(res, 404, 'NOT_FOUND', `No route for ${req.method} ${req.path}.`);
  });

  app.use((error, _req, res, _next) => {
    logger.error?.('dashboard error', { message: error?.message || 'unknown' });
    if (res.headersSent) return;
    apiError(res, 500, 'INTERNAL_ERROR', 'The dashboard encountered an unexpected error.');
  });

  return { app, sessionStore };
}
