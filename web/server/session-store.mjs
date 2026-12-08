import { randomBytes } from 'node:crypto';

/**
 * In-memory session store. Tokens never leave the BFF; the browser only gets
 * an opaque session ID in an HttpOnly cookie. A process restart invalidates
 * sessions by design (the user simply reconnects; no token is persisted).
 *
 * Two independent limits apply:
 *   - idle TTL: expires when the session is not used for `ttlSeconds`;
 *   - absolute TTL: expires at `createdAt + absoluteTtlSeconds` regardless of
 *     activity, so a session can never live forever.
 *
 * `onDestroy` listeners let the WebSocket proxy close sockets the moment a
 * session is logged out, revoked or expired.
 */
export class SessionStore {
  constructor({
    ttlSeconds = 8 * 60 * 60,
    absoluteTtlSeconds = 12 * 60 * 60,
  } = {}) {
    this.ttlMs = ttlSeconds * 1000;
    this.absoluteTtlMs = Math.max(this.ttlMs, absoluteTtlSeconds * 1000);
    this.sessions = new Map();
    this.destroyListeners = new Set();
    this.sweepTimer = setInterval(() => this.prune(), 5 * 60 * 1000);
    this.sweepTimer.unref?.();
  }

  create(tokens) {
    const id = randomBytes(32).toString('base64url');
    const now = Date.now();
    const session = {
      id,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      accessExpiresAt: now + Number(tokens.expires_in || 900) * 1000,
      createdAt: now,
      absoluteExpiresAt: now + this.absoluteTtlMs,
      lastSeenAt: now,
      refreshing: null,
    };
    this.sessions.set(id, session);
    return session;
  }

  /** Validate and touch the session. Returns null when absent or expired. */
  get(id) {
    return this.lookup(id, true);
  }

  /** Validate without extending the idle TTL (used by the WS liveness check). */
  peek(id) {
    return this.lookup(id, false);
  }

  lookup(id, touch) {
    if (!id) return null;
    const session = this.sessions.get(id);
    if (!session) return null;
    const now = Date.now();
    if (now - session.lastSeenAt > this.ttlMs || now >= session.absoluteExpiresAt) {
      this.destroy(id);
      return null;
    }
    if (touch) session.lastSeenAt = now;
    return session;
  }

  updateTokens(session, tokens) {
    session.accessToken = tokens.access_token;
    session.refreshToken = tokens.refresh_token;
    session.accessExpiresAt = Date.now() + Number(tokens.expires_in || 900) * 1000;
  }

  /** Subscribe to session revocation. Returns an unsubscribe function. */
  onDestroy(listener) {
    this.destroyListeners.add(listener);
    return () => this.destroyListeners.delete(listener);
  }

  destroy(id) {
    const existed = this.sessions.delete(id);
    if (!existed) return;
    for (const listener of this.destroyListeners) {
      try {
        listener(id);
      } catch {
        // A listener must never prevent the session from being removed.
      }
    }
  }

  prune(now = Date.now()) {
    for (const [id, session] of this.sessions) {
      if (now - session.lastSeenAt > this.ttlMs || now >= session.absoluteExpiresAt) {
        this.destroy(id);
      }
    }
  }

  close() {
    clearInterval(this.sweepTimer);
    for (const id of [...this.sessions.keys()]) this.destroy(id);
    this.sessions.clear();
    this.destroyListeners.clear();
  }
}
