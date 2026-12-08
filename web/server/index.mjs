import http from 'node:http';
import { loadConfig } from './config.mjs';
import { createGatewayClient } from './gateway-client.mjs';
import { createApp } from './app.mjs';
import { attachWebSocketProxy } from './ws-proxy.mjs';

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(`[homelab-dashboard] configuration error: ${error.message}`);
  process.exit(1);
}
const gateway = createGatewayClient({ baseUrl: config.gatewayUrl });
const { app, sessionStore } = createApp({ config, gateway });
const server = http.createServer(app);
attachWebSocketProxy({ server, config, gateway, sessionStore });

server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

server.listen(config.port, config.host, () => {
  console.log(
    `[homelab-dashboard] listening on http://${config.host}:${config.port} ` +
      `(gateway=${config.gatewayUrl}, configured=${config.configured})`,
  );
  if (!config.configured) {
    console.warn(
      '[homelab-dashboard] HOMELAB_WEB_CLIENT_ID/SECRET are missing; login will return 503.',
    );
  }
  if (config.isProduction && config.allowedOrigins.length === 0) {
    console.warn(
      '[homelab-dashboard] HOMELAB_ALLOWED_ORIGINS is empty; browser login will be rejected.',
    );
  }
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[homelab-dashboard] ${signal}; shutting down`);
  sessionStore.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
