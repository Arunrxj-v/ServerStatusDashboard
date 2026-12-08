/**
 * Server-side gateway client. This is the only component that sees the
 * dashboard client secret or raw access/refresh tokens. It never logs them.
 */
export function createGatewayClient({
  baseUrl,
  fetchImpl = fetch,
  timeoutMs = 15_000,
}) {
  const root = baseUrl.replace(/\/+$/, '');

  async function request(path, { method = 'GET', token, body, signal } = {}) {
    const url = `${root}${path}`;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await response.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }
      return {
        status: response.status,
        ok: response.ok,
        headers: response.headers,
        text,
        json,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    request,

    async issueTokens(clientId, clientSecret) {
      const result = await request('/api/v1/auth/token', {
        method: 'POST',
        body: { client_id: clientId, client_secret: clientSecret },
      });
      if (!result.ok || !result.json?.access_token || !result.json?.refresh_token) {
        const error = new Error('Gateway rejected the dashboard credential.');
        error.status = result.status;
        error.code = result.json?.error?.code || 'AUTH_FAILED';
        throw error;
      }
      return result.json;
    },

    async refresh(refreshToken) {
      const result = await request('/api/v1/auth/refresh', {
        method: 'POST',
        body: { refresh_token: refreshToken },
      });
      if (!result.ok || !result.json?.access_token || !result.json?.refresh_token) {
        const error = new Error('Gateway refresh failed.');
        error.status = result.status;
        error.code = result.json?.error?.code || 'REFRESH_FAILED';
        throw error;
      }
      return result.json;
    },

    async wsTicket(accessToken) {
      const result = await request('/api/v1/auth/ws-ticket', {
        method: 'POST',
        token: accessToken,
      });
      if (!result.ok || !result.json?.ticket) {
        const error = new Error('Could not obtain a WebSocket ticket.');
        error.status = result.status;
        error.code = result.json?.error?.code || 'WS_TICKET_FAILED';
        throw error;
      }
      return result.json.ticket;
    },
  };
}
