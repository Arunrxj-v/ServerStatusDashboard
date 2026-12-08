/**
 * Runtime verification for the deployed dashboard.
 *
 * Runs on the server as the dashboard service user. It checks the real Nginx ->
 * BFF -> gateway path, the session cookie flags, the read-only API allowlist,
 * static assets, both registered nodes, and WebSocket logout revocation.
 *
 * It never prints the session cookie or gateway tokens.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const base = (process.env.DASHBOARD_URL || 'http://127.0.0.1:8670').replace(/\/+$/, '');
const origin = process.env.DASHBOARD_ORIGIN || base;
const appDir = process.env.APP_DIR || '/drive1/homelab-dashboard/app';
const cookieName = process.env.DASHBOARD_COOKIE_NAME || 'homelab_dashboard_session';
const expectSecure = String(process.env.EXPECT_SECURE || 'true') === 'true';
const expectedNodes = String(process.env.EXPECTED_NODES || 'home-server,hp-laptop')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

const require = createRequire(path.join(appDir, 'package.json'));
const { WebSocket } = require('ws');

const checks = {};
const warnings = [];
const nodeSummary = [];
const frames = [];

function record(name, ok, detail) {
  checks[name] = { ok, detail };
  return ok;
}
function pass(name, detail) {
  return record(name, true, detail);
}
function fail(name, detail) {
  return record(name, false, detail);
}
function assert(name, condition, detail) {
  return condition ? pass(name, detail) : fail(name, detail);
}
function warn(message) {
  warnings.push(message);
}
function hasTokenMaterial(text) {
  // The login page intentionally names the server-side environment variables;
  // those names are not secret material. Scan everything else.
  const cleaned = String(text)
    .replaceAll('HOMELAB_WEB_CLIENT_SECRET', '')
    .replaceAll('HOMELAB_WEB_CLIENT_ID', '');
  return /client_secret|refresh_token|access_token|BEGIN PRIVATE KEY/i.test(cleaned);
}

async function request(pathname, options = {}) {
  try {
    return await fetch(`${base}${pathname}`, {
      redirect: 'manual',
      ...options,
      headers: { Accept: 'application/json', ...(options.headers || {}) },
    });
  } catch (error) {
    throw new Error(`${pathname} could not be fetched: ${error.message}`);
  }
}

function setCookieHeaders(response) {
  if (typeof response.headers.getSetCookie === 'function') {
    return response.headers.getSetCookie();
  }
  const raw = response.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function waitForOpen(socket, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket open timed out')), timeoutMs);
    socket.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForFrame(socket, predicate, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for a WebSocket frame'));
    }, timeoutMs);
    const onMessage = (data) => {
      try {
        const frame = JSON.parse(String(data));
        if (predicate(frame)) {
          cleanup();
          resolve(frame);
        }
      } catch {
        // Ignore malformed frames; a later valid frame may still arrive.
      }
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('WebSocket closed before the expected frame'));
    };
    function cleanup() {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('error', onError);
      socket.off('close', onClose);
    }
    socket.on('message', onMessage);
    socket.on('error', onError);
    socket.on('close', onClose);
  });
}

function waitForClose(socket, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    if (socket.readyState === WebSocket.CLOSED) {
      resolve(1006);
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for WebSocket close'));
    }, timeoutMs);
    const onClose = (code) => {
      cleanup();
      resolve(code);
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    function cleanup() {
      clearTimeout(timer);
      socket.off('close', onClose);
      socket.off('error', onError);
    }
    socket.on('close', onClose);
    socket.on('error', onError);
  });
}

async function main() {
  const health = await request('/api/v1/health');
  const healthJson = await health.json().catch(() => null);
  assert('gatewayHealth', health.status === 200 && healthJson?.status === 'ok', `HTTP ${health.status}`);

  const login = await request('/api/session', {
    method: 'POST',
    headers: {
      Origin: origin,
      'X-Requested-With': 'homelab-dashboard',
    },
  });
  const loginJson = await login.json().catch(() => null);
  assert('login', login.status === 200 && loginJson?.authenticated === true, `HTTP ${login.status}`);
  assert('loginConfigured', loginJson?.configured === true, 'server-side credential configured');

  const cookies = setCookieHeaders(login);
  const cookieText = cookies.join('\n');
  const sessionCookie = cookies
    .map((value) => value.split(';')[0])
    .find((value) => value.startsWith(`${cookieName}=`));
  assert('sessionCookie', Boolean(sessionCookie), 'opaque session cookie issued');
  assert('cookieHttpOnly', /HttpOnly/i.test(cookieText), 'HttpOnly');
  assert('cookieSameSiteStrict', /SameSite=Strict/i.test(cookieText), 'SameSite=Strict');
  if (expectSecure) {
    assert('cookieSecure', /(^|;)\s*Secure(;|$)/im.test(cookieText), 'Secure');
  } else {
    pass('cookieSecure', 'skipped for local HTTP verification');
  }
  if (!sessionCookie) {
    throw new Error('no session cookie; cannot continue');
  }

  const authHeaders = {
    Cookie: sessionCookie,
    Origin: origin,
    'X-Requested-With': 'homelab-dashboard',
  };

  const overview = await request('/api/v1/overview', { headers: authHeaders });
  const overviewJson = await overview.json().catch(() => null);
  const nodes = Array.isArray(overviewJson?.nodes) ? overviewJson.nodes : [];
  assert('overview', overview.status === 200 && Array.isArray(overviewJson?.nodes), `HTTP ${overview.status}`);
  assert('nodesPresent', nodes.length > 0, `${nodes.length} registered node(s)`);
  for (const node of nodes) {
    nodeSummary.push({
      node_id: node.node_id,
      status: node.status,
      freshness: node.freshness,
      age_seconds: node.age_seconds,
    });
  }
  for (const expected of expectedNodes) {
    if (!nodes.some((node) => node.node_id === expected)) {
      warn(`expected node '${expected}' is not registered in the gateway`);
    }
  }
  const overviewText = JSON.stringify(overviewJson);
  assert(
    'overviewNoSecrets',
    !hasTokenMaterial(overviewText),
    'no token material in overview response',
  );

  let detailsOk = 0;
  let snapshotsOk = 0;
  for (const node of nodes) {
    const detail = await request(`/api/v1/nodes/${encodeURIComponent(node.node_id)}`, {
      headers: authHeaders,
    });
    const detailJson = await detail.json().catch(() => null);
    if (detail.status === 200) detailsOk += 1;
    if (detailJson?.snapshot) snapshotsOk += 1;
    else warn(`node '${node.node_id}' has no telemetry snapshot yet`);
  }
  assert('nodeDetails', detailsOk === nodes.length, `${detailsOk}/${nodes.length} detail endpoints returned 200`);
  assert('nodeSnapshots', snapshotsOk > 0, `${snapshotsOk}/${nodes.length} node(s) have snapshots`);

  if (nodes.length > 0) {
    const nodeId = encodeURIComponent(nodes[0].node_id);
    const history = await request(`/api/v1/history/cpu?node_id=${nodeId}&minutes=60`, {
      headers: authHeaders,
    });
    const historyJson = await history.json().catch(() => null);
    assert('history', history.status === 200 && Array.isArray(historyJson?.samples), `HTTP ${history.status}`);
    if (Array.isArray(historyJson?.samples) && historyJson.samples.length === 0) {
      warn('CPU history returned zero samples for the first node');
    }
  }

  for (const [name, pathname] of [
    ['alerts', '/api/v1/alerts?state=open'],
    ['dockerNodes', '/api/v1/docker/nodes'],
    ['dockerServices', '/api/v1/docker/services'],
    ['dockerContainers', '/api/v1/docker/containers'],
  ]) {
    const response = await request(pathname, { headers: authHeaders });
    assert(name, response.status === 200, `HTTP ${response.status}`);
  }

  const writeAttempt = await request('/api/v1/telemetry', {
    method: 'POST',
    headers: authHeaders,
    body: '{}',
  });
  assert('readOnlyTelemetry', writeAttempt.status === 405, `HTTP ${writeAttempt.status}`);
  const authRoute = await request('/api/v1/auth/token', { headers: authHeaders });
  assert('noAuthProxy', authRoute.status === 404, `HTTP ${authRoute.status}`);

  const index = await request('/');
  const html = await index.text();
  assert('staticIndex', index.status === 200 && html.includes('id="root"'), `HTTP ${index.status}`);
  assert(
    'indexNoSecrets',
    !hasTokenMaterial(html),
    'no token material in index.html',
  );
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)]
    .map((match) => match[1])
    .filter((value, indexValue, all) => all.indexOf(value) === indexValue);
  let assetsOk = 0;
  for (const asset of assets) {
    const response = await request(asset);
    const text = await response.text();
    if (response.status === 200) assetsOk += 1;
    if (hasTokenMaterial(text)) {
      fail('assetSecrets', `token material found in ${asset}`);
    }
  }
  assert('staticAssets', assets.length > 0 && assetsOk === assets.length, `${assetsOk}/${assets.length} assets returned 200`);
  if (!checks.assetSecrets) pass('assetSecrets', 'no token material in static assets');

  const wsUrl = `${base.replace(/^http/i, 'ws')}/ws/monitor`;
  const socket = new WebSocket(wsUrl, {
    headers: { Cookie: sessionCookie, Origin: origin },
    handshakeTimeout: 10_000,
  });
  try {
    await waitForOpen(socket);
    const hello = await waitForFrame(socket, (frame) => frame.type === 'hello', 15_000);
    frames.push(hello.type);
    assert('websocketHello', hello.type === 'hello', 'hello frame received');
    try {
      const next = await waitForFrame(socket, () => true, 15_000);
      frames.push(next.type);
      assert('websocketUpdates', true, `received ${next.type} frame`);
    } catch (error) {
      warn(`no follow-up WebSocket frame within 15s: ${error.message}`);
    }

    const closed = waitForClose(socket);
    const logout = await request('/api/session/logout', {
      method: 'POST',
      headers: authHeaders,
    });
    assert('logout', logout.status === 204, `HTTP ${logout.status}`);
    const closeCode = await closed;
    assert('websocketRevoked', closeCode === 1008, `close code ${closeCode}`);
  } finally {
    if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      try {
        socket.close();
      } catch {
        // The socket may have failed before the handshake completed.
      }
    }
  }

  const oldSession = await request('/api/session', { headers: { Cookie: sessionCookie } });
  const oldSessionJson = await oldSession.json().catch(() => null);
  assert(
    'oldSessionInvalidated',
    oldSession.status === 200 && oldSessionJson?.authenticated === false,
    `HTTP ${oldSession.status}`,
  );

  const failed = Object.entries(checks).filter(([, value]) => !value.ok);
  console.log(
    JSON.stringify(
      {
        base,
        checks,
        warnings,
        nodes: nodeSummary,
        websocketFrames: frames,
        result: failed.length === 0 ? 'PASS' : 'FAIL',
      },
      null,
      2,
    ),
  );
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(
    JSON.stringify(
      {
        base,
        result: 'FAIL',
        error: error.message,
        checks,
        warnings,
      },
      null,
      2,
    ),
  );
  process.exitCode = 1;
});
