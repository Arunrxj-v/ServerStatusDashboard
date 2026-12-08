import path from 'node:path';

function bool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeUrl(value) {
  return String(value ?? '').trim().replace(/\/+$/, '');
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

/**
 * The BFF talks to the gateway over a server-side URL. Reject malformed
 * values, embedded credentials and plaintext non-loopback endpoints so a
 * typo can never silently send a bearer token over the network in clear.
 */
export function validateGatewayUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('HOMELAB_GATEWAY_URL must be an absolute http(s) URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('HOMELAB_GATEWAY_URL must use http:// or https://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('HOMELAB_GATEWAY_URL must not contain embedded credentials.');
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    throw new Error('HOMELAB_GATEWAY_URL must not contain a path, query or fragment.');
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname) && parsed.protocol !== 'https:') {
    throw new Error('A non-loopback HOMELAB_GATEWAY_URL must use https://.');
  }
  return `${parsed.origin}`;
}

function wsOrigin(origin) {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsed.host}`;
  } catch {
    return null;
  }
}

function buildConnectSources(allowedOrigins) {
  const sources = new Set(["'self'"]);
  for (const origin of allowedOrigins) {
    const ws = wsOrigin(origin);
    if (ws) sources.add(ws);
  }
  return [...sources];
}

export function loadConfig(env = process.env, cwd = process.cwd()) {
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';
  const gatewayUrl = validateGatewayUrl(
    normalizeUrl(env.HOMELAB_GATEWAY_URL || 'http://127.0.0.1:8666'),
  );
  const clientId = String(env.HOMELAB_WEB_CLIENT_ID || '').trim();
  const clientSecret = String(env.HOMELAB_WEB_CLIENT_SECRET || '').trim();
  const allowedOrigins = String(env.HOMELAB_ALLOWED_ORIGINS || '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const configured = Boolean(clientId && clientSecret && gatewayUrl);

  return {
    nodeEnv,
    isProduction,
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 8671),
    gatewayUrl,
    clientId,
    clientSecret,
    configured,
    publicGatewayUrl: normalizeUrl(env.HOMELAB_PUBLIC_GATEWAY_URL || ''),
    allowedOrigins,
    connectSources: buildConnectSources(allowedOrigins),
    cookieName: env.HOMELAB_SESSION_COOKIE || 'homelab_dashboard_session',
    cookieSecure: bool(env.HOMELAB_COOKIE_SECURE, isProduction),
    sessionTtlSeconds: int(env.HOMELAB_SESSION_TTL_SECONDS, 8 * 60 * 60),
    sessionAbsoluteTtlSeconds: int(
      env.HOMELAB_SESSION_ABSOLUTE_TTL_SECONDS,
      12 * 60 * 60,
    ),
    staticDir: path.resolve(cwd, env.HOMELAB_STATIC_DIR || 'dist'),
    serveStatic: bool(env.HOMELAB_SERVE_STATIC, true),
    logLevel: env.LOG_LEVEL || 'info',
  };
}

export function originAllowed(config, origin) {
  if (!origin) return false;
  if (config.allowedOrigins.includes(origin)) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      !config.isProduction
    );
  } catch {
    return false;
  }
}
