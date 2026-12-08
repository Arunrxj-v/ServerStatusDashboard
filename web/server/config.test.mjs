// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { loadConfig, originAllowed, validateGatewayUrl } from './config.mjs';

describe('gateway URL validation', () => {
  it('accepts loopback http and non-loopback https', () => {
    expect(validateGatewayUrl('http://127.0.0.1:8666')).toBe('http://127.0.0.1:8666');
    expect(validateGatewayUrl('https://gateway.tailnet.ts.net')).toBe(
      'https://gateway.tailnet.ts.net',
    );
  });

  it('rejects malformed, non-http and credential-bearing URLs', () => {
    expect(() => validateGatewayUrl('not a url')).toThrow(/absolute http/);
    expect(() => validateGatewayUrl('ftp://127.0.0.1:8666')).toThrow(/http/);
    expect(() => validateGatewayUrl('http://user:pass@127.0.0.1:8666')).toThrow(/credentials/);
    expect(() => validateGatewayUrl('http://127.0.0.1:8666/api')).toThrow(/path/);
    expect(() => validateGatewayUrl('http://127.0.0.1:8666?x=1')).toThrow(/path/);
  });

  it('rejects plaintext non-loopback gateway URLs', () => {
    expect(() => validateGatewayUrl('http://gateway.tailnet.ts.net')).toThrow(/https/);
  });
});

describe('config', () => {
  it('derives tight WebSocket connect sources from allowed origins', () => {
    const config = loadConfig({
      HOMELAB_GATEWAY_URL: 'http://127.0.0.1:8666',
      HOMELAB_ALLOWED_ORIGINS: 'https://server.tailda589d.ts.net:8446,http://127.0.0.1:8670',
    });
    expect(config.connectSources).toContain("'self'");
    expect(config.connectSources).toContain('wss://server.tailda589d.ts.net:8446');
    expect(config.connectSources).toContain('ws://127.0.0.1:8670');
    expect(config.connectSources).not.toContain('ws:');
    expect(config.connectSources).not.toContain('wss:');
  });

  it('requires a matching Origin and rejects a missing one', () => {
    const config = loadConfig({
      NODE_ENV: 'production',
      HOMELAB_ALLOWED_ORIGINS: 'https://server.tailda589d.ts.net:8446',
    });
    expect(originAllowed(config, 'https://server.tailda589d.ts.net:8446')).toBe(true);
    expect(originAllowed(config, 'https://evil.example')).toBe(false);
    expect(originAllowed(config, undefined)).toBe(false);
    expect(originAllowed(config, '')).toBe(false);
  });

  it('allows localhost origins only outside production', () => {
    const dev = loadConfig({ NODE_ENV: 'development' });
    expect(originAllowed(dev, 'http://127.0.0.1:5173')).toBe(true);
    const prod = loadConfig({ NODE_ENV: 'production' });
    expect(originAllowed(prod, 'http://127.0.0.1:5173')).toBe(false);
  });

  it('keeps the absolute session lifetime at least as long as the idle TTL', () => {
    const config = loadConfig({
      HOMELAB_SESSION_TTL_SECONDS: '3600',
      HOMELAB_SESSION_ABSOLUTE_TTL_SECONDS: '60',
    });
    expect(config.sessionTtlSeconds).toBe(3600);
    expect(config.sessionAbsoluteTtlSeconds).toBe(60);
  });
});
