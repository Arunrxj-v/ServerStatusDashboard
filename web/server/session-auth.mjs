/**
 * Refresh an expiring access token exactly once per session. Shared by the
 * REST proxy and the WebSocket ticket acquisition path.
 */
export async function ensureSessionAccess({ session, sessionStore, gateway }) {
  if (Date.now() < session.accessExpiresAt - 60_000) {
    return session.accessToken;
  }
  if (session.refreshing) return session.refreshing;
  session.refreshing = (async () => {
    try {
      const tokens = await gateway.refresh(session.refreshToken);
      sessionStore.updateTokens(session, tokens);
      return session.accessToken;
    } catch {
      sessionStore.destroy(session.id);
      const denied = new Error('Session expired.');
      denied.status = 401;
      denied.code = 'SESSION_EXPIRED';
      throw denied;
    } finally {
      session.refreshing = null;
    }
  })();
  return session.refreshing;
}
