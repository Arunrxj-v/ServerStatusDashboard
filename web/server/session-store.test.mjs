// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionStore } from './session-store.mjs';

const tokens = { access_token: 'access', refresh_token: 'refresh', expires_in: 900 };

let stores = [];
function makeStore(options) {
  const store = new SessionStore(options);
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores) store.close();
  stores = [];
  vi.restoreAllMocks();
});

describe('SessionStore', () => {
  it('expires an idle session and does not return it', () => {
    const store = makeStore({ ttlSeconds: 60, absoluteTtlSeconds: 3600 });
    const session = store.create(tokens);
    session.lastSeenAt = Date.now() - 61_000;
    expect(store.get(session.id)).toBeNull();
    expect(store.peek(session.id)).toBeNull();
  });

  it('expires at the absolute lifetime even when active', () => {
    const store = makeStore({ ttlSeconds: 60, absoluteTtlSeconds: 120 });
    const session = store.create(tokens);
    session.lastSeenAt = Date.now();
    session.absoluteExpiresAt = Date.now() - 1;
    expect(store.get(session.id)).toBeNull();
  });

  it('peek validates without extending the idle TTL', () => {
    const store = makeStore({ ttlSeconds: 60, absoluteTtlSeconds: 3600 });
    const session = store.create(tokens);
    session.lastSeenAt = Date.now() - 30_000;
    const before = session.lastSeenAt;
    expect(store.peek(session.id)).toBe(session);
    expect(session.lastSeenAt).toBe(before);
    expect(store.get(session.id)).toBe(session);
    expect(session.lastSeenAt).toBeGreaterThan(before);
  });

  it('notifies destroy listeners exactly once for logout and expiry', () => {
    const store = makeStore({ ttlSeconds: 60, absoluteTtlSeconds: 3600 });
    const listener = vi.fn();
    const unsubscribe = store.onDestroy(listener);
    const first = store.create(tokens);
    store.destroy(first.id);
    store.destroy(first.id);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(first.id);

    const second = store.create(tokens);
    second.absoluteExpiresAt = Date.now() - 1;
    expect(store.get(second.id)).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    const third = store.create(tokens);
    store.destroy(third.id);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('prunes expired sessions and closes cleanly', () => {
    const store = makeStore({ ttlSeconds: 60, absoluteTtlSeconds: 3600 });
    const expired = store.create(tokens);
    const live = store.create(tokens);
    expired.lastSeenAt = Date.now() - 61_000;
    store.prune();
    expect(store.peek(expired.id)).toBeNull();
    expect(store.peek(live.id)).toBe(live);
    store.close();
    expect(store.peek(live.id)).toBeNull();
  });
});
