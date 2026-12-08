import { WebSocket, WebSocketServer } from 'ws';
import { originAllowed } from './config.mjs';
import { ensureSessionAccess } from './session-auth.mjs';

const MAX_CONNECTIONS = 32;
const MAX_PER_SESSION = 2;
const MAX_CLIENT_MESSAGE_BYTES = 1024;
const MAX_CLIENT_BUFFERED_BYTES = 512 * 1024;
const MAX_UPSTREAM_MESSAGE_BYTES = 2 * 1024 * 1024;
const PING_INTERVAL_MS = 30_000;
const SESSION_CHECK_INTERVAL_MS = 30_000;

function readCookie(header, name) {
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

function reject(socket, status, message) {
  socket.write(
    `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
  socket.destroy();
}

function byteLength(data) {
  if (Buffer.isBuffer(data)) return data.length;
  if (Array.isArray(data)) return data.reduce((sum, chunk) => sum + chunk.length, 0);
  return Buffer.byteLength(String(data));
}

/**
 * Proxies the browser's single WebSocket to the gateway. The browser never
 * sees the gateway URL, ticket, access token, or client credential.
 *
 * Hardening:
 *   - the session cookie is required and its Origin must be allowed;
 *   - logout/expiry closes every socket belonging to that session;
 *   - per-session and global connection caps;
 *   - client frames are rejected (the gateway feed is server-push only);
 *   - oversized frames and slow consumers are closed rather than buffered.
 */
export function attachWebSocketProxy({ server, config, gateway, sessionStore, logger = console }) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_CLIENT_MESSAGE_BYTES,
    perMessageDeflate: false,
  });

  /** session id -> Set<close(code, reason)> */
  const socketsBySession = new Map();
  let totalConnections = 0;

  // Revoke live sockets immediately when a session is logged out or expires.
  sessionStore.onDestroy((sessionId) => {
    const sockets = socketsBySession.get(sessionId);
    if (!sockets) return;
    for (const close of [...sockets]) close(1008, 'session ended');
  });

  server.on('upgrade', (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url || '/', 'http://dashboard.local');
    } catch {
      return reject(socket, 400, 'Bad Request');
    }
    if (url.pathname !== '/ws/monitor') {
      return reject(socket, 404, 'Not Found');
    }
    if (!req.headers.origin || !originAllowed(config, req.headers.origin)) {
      return reject(socket, 403, 'Forbidden');
    }
    const session = sessionStore.get(readCookie(req.headers.cookie, config.cookieName));
    if (!session) {
      return reject(socket, 401, 'Unauthorized');
    }
    if (
      (socketsBySession.get(session.id)?.size ?? 0) >= MAX_PER_SESSION ||
      totalConnections >= MAX_CONNECTIONS
    ) {
      return reject(socket, 429, 'Too Many Requests');
    }

    void (async () => {
      let ticket;
      try {
        const token = await ensureSessionAccess({ session, sessionStore, gateway });
        ticket = await gateway.wsTicket(token);
      } catch (error) {
        logger.warn?.('dashboard websocket auth failed', {
          code: error?.code || 'WS_AUTH_FAILED',
        });
        return reject(socket, error?.status === 401 ? 401 : 502, 'Bad Gateway');
      }

      // The session may have been revoked while the ticket was being fetched.
      if (!sessionStore.peek(session.id)) {
        return reject(socket, 401, 'Unauthorized');
      }

      wss.handleUpgrade(req, socket, head, (client) => {
        if (
          (socketsBySession.get(session.id)?.size ?? 0) >= MAX_PER_SESSION ||
          totalConnections >= MAX_CONNECTIONS
        ) {
          client.close(1013, 'connection limit');
          return;
        }

        const wsBase = config.gatewayUrl.replace(/^http/i, 'ws');
        const upstreamUrl = `${wsBase}/api/v1/ws/monitor?ticket=${encodeURIComponent(ticket)}`;
        const upstream = new WebSocket(upstreamUrl, {
          maxPayload: MAX_UPSTREAM_MESSAGE_BYTES,
          perMessageDeflate: false,
          handshakeTimeout: 10_000,
        });
        let closed = false;
        let cleaned = false;

        const unregister = () => {
          if (cleaned) return;
          cleaned = true;
          clearInterval(ping);
          clearInterval(sessionCheck);
          const sockets = socketsBySession.get(session.id);
          if (sockets) {
            sockets.delete(closeSocket);
            if (sockets.size === 0) socketsBySession.delete(session.id);
          }
          totalConnections = Math.max(0, totalConnections - 1);
        };

        const closeBoth = (code = 1011, reason = 'gateway closed') => {
          if (closed) return;
          closed = true;
          try {
            client.close(code, String(reason).slice(0, 120));
          } catch {
            /* already gone */
          }
          try {
            upstream.close();
          } catch {
            /* already gone */
          }
          unregister();
        };
        const closeSocket = (code, reason) => closeBoth(code, reason);

        let sockets = socketsBySession.get(session.id);
        if (!sockets) {
          sockets = new Set();
          socketsBySession.set(session.id, sockets);
        }
        sockets.add(closeSocket);
        totalConnections += 1;

        upstream.on('message', (data, isBinary) => {
          if (client.readyState !== WebSocket.OPEN) return;
          if (client.bufferedAmount > MAX_CLIENT_BUFFERED_BYTES) {
            closeBoth(1013, 'client too slow');
            return;
          }
          client.send(data, { binary: isBinary });
        });
        upstream.on('close', (code, reason) => {
          closeBoth(code === 1006 ? 1011 : code, reason?.toString() || 'gateway closed');
        });
        upstream.on('error', () => closeBoth(1011, 'gateway websocket error'));

        client.on('message', (data) => {
          // The gateway monitor feed is server-push only. Reject any client
          // frame instead of silently forwarding it upstream.
          if (byteLength(data) > MAX_CLIENT_MESSAGE_BYTES) {
            return closeBoth(1009, 'message too large');
          }
          closeBoth(1008, 'client messages are not accepted');
        });
        client.on('close', () => closeBoth(1000, 'client closed'));
        client.on('error', () => closeBoth(1011, 'client websocket error'));

        const ping = setInterval(() => {
          if (upstream.readyState === WebSocket.OPEN) upstream.ping();
          if (client.readyState === WebSocket.OPEN) client.ping();
        }, PING_INTERVAL_MS);
        ping.unref?.();

        // Do not touch lastSeenAt here: an idle session still ages out, and
        // the absolute lifetime always applies.
        const sessionCheck = setInterval(() => {
          if (!sessionStore.peek(session.id)) closeBoth(1008, 'session expired');
        }, SESSION_CHECK_INTERVAL_MS);
        sessionCheck.unref?.();
      });
    })();
  });

  return wss;
}
