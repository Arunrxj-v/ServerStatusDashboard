/**
 * Session store + lifecycle: zustand persistence writes ONLY metadata
 * (gatewayUrl) to AsyncStorage — never secrets — and the unauthorized flow
 * clears the connection and notifies listeners.
 *
 * The Keychain and the auth module are mocked at the boundary (the token
 * provider stays real and exercises the mocked Keychain); no network.
 */

import { act } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';

jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'AccessibleWhenUnlockedThisDeviceOnly',
  },
  setGenericPassword: jest.fn(async () => true),
  getGenericPassword: jest.fn(async () => false),
  resetGenericPassword: jest.fn(async () => true),
}));

jest.mock('../src/api/auth', () => {
  const actual = jest.requireActual('../src/api/auth');
  return {
    ...actual,
    createAuthHttpClient: jest.fn(() => ({ post: jest.fn() })),
    exchangeCredential: jest.fn(),
    loadStoredSession: jest.fn(),
    loadStoredTokens: jest.fn(),
    saveStoredSession: jest.fn(async () => undefined),
    saveStoredTokens: jest.fn(async () => undefined),
    clearStoredSession: jest.fn(async () => undefined),
    clearStoredTokens: jest.fn(async () => undefined),
  };
});

jest.mock('../src/api/context', () => ({
  configureApi: jest.fn(() => ({ getOverview: jest.fn() })),
  resetApi: jest.fn(),
  getApi: jest.fn(() => null),
  requireApi: jest.fn(() => {
    throw new Error('No gateway connection is configured.');
  }),
}));

import * as auth from '../src/api/auth';
import {
  SESSION_STORAGE_KEY,
  bootstrapSession,
  connectGateway,
  disconnectGateway,
  getMobileTokenProvider,
  onUnauthorized,
  useSession,
} from '../src/state/session';

const mocked = (fn: unknown) => fn as jest.Mock;
function resetStore(): void {
  useSession.setState({
    gatewayUrl: null,
    connected: false,
    sessionError: null,
    bootstrapped: false,
    unauthorizedCount: 0,
  });
}

describe('session store persistence (metadata only)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetStore();
  });

  it('persists ONLY the gateway URL — no client secret ever hits AsyncStorage', async () => {
    await act(async () => {
      useSession.getState().setGatewayUrl('https://gateway.example.ts.net');
    });

    const raw = await AsyncStorage.getItem(SESSION_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw as string) as {
      state: Record<string, unknown>;
    };
    expect(parsed.state.gatewayUrl).toBe('https://gateway.example.ts.net');
    expect(raw).not.toContain('clientSecret');
    expect(raw).not.toContain('client_secret');
  });

  it('starts disconnected and honest when no stored session exists', async () => {
    mocked(auth.loadStoredSession).mockResolvedValue(null);

    await act(async () => {
      await bootstrapSession();
    });

    const state = useSession.getState();
    expect(state.bootstrapped).toBe(true);
    expect(state.connected).toBe(false);
    expect(state.gatewayUrl).toBeNull();
  });

  it('restores the stored connection (credential + tokens) on bootstrap', async () => {
    mocked(auth.loadStoredSession).mockResolvedValue({
      gatewayUrl: 'https://home-server.example.ts.net',
      clientId: 'pixel-tablet',
      clientSecret: 'sekrit',
    });

    await act(async () => {
      await bootstrapSession();
    });

    const state = useSession.getState();
    expect(state.connected).toBe(true);
    expect(state.gatewayUrl).toBe('https://home-server.example.ts.net');
  });
});

describe('connectGateway (Save & Test) + unauthorized flow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetStore();
  });

  it('rejects empty input without touching the gateway', async () => {
    await expect(
      connectGateway({ gatewayUrl: ' ', clientId: 'x', clientSecret: 'y' }),
    ).rejects.toThrow('Enter the gateway URL.');
    expect(mocked(auth.exchangeCredential)).not.toHaveBeenCalled();
  });

  it('marks connected only after a REAL successful exchange, and persists via the Keychain path', async () => {
    mocked(auth.exchangeCredential).mockResolvedValue({
      access_token: 'access-1',
      refresh_token: 'refresh-1',
      token_type: 'bearer',
      expires_in: 900,
    });

    await act(async () => {
      await connectGateway({
        gatewayUrl: 'https://gateway.example.ts.net/',
        clientId: 'pixel-tablet',
        clientSecret: 'sekrit',
      });
    });

    const state = useSession.getState();
    expect(state.connected).toBe(true);
    expect(state.sessionError).toBeNull();
    // Trailing slash is normalized.
    expect(state.gatewayUrl).toBe('https://gateway.example.ts.net');
    expect(mocked(auth.exchangeCredential)).toHaveBeenCalledTimes(1);
    const [, credentials] = mocked(auth.exchangeCredential).mock.calls[0];
    expect(credentials).toEqual({
      clientId: 'pixel-tablet',
      clientSecret: 'sekrit',
    });
    // The REAL token provider persists the pair through the (mocked)
    // Keychain — one write for the session, one for the rotating tokens.
    expect(
      mocked(Keychain.setGenericPassword).mock.calls.length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('leaves the previous state untouched when the exchange fails', async () => {
    mocked(auth.exchangeCredential).mockRejectedValue(
      new auth.AuthError(
        'The gateway rejected this client credential.',
        'INVALID_CREDENTIALS',
      ),
    );

    await expect(
      connectGateway({
        gatewayUrl: 'https://gateway.example.ts.net',
        clientId: 'pixel-tablet',
        clientSecret: 'wrong',
      }),
    ).rejects.toBeInstanceOf(auth.AuthError);

    expect(useSession.getState().connected).toBe(false);
  });

  it('clears the connection and notifies unauthorized listeners on expiry (via the token provider hook)', async () => {
    mocked(auth.loadStoredSession).mockResolvedValue(null);
    const listener = jest.fn();
    const unsubscribe = onUnauthorized(listener);

    await act(async () => {
      await bootstrapSession();
    });
    useSession.getState().setConnected(true);

    const provider = getMobileTokenProvider();
    expect(provider).not.toBeNull();
    await act(async () => {
      provider?.onSessionExpired();
    });

    const state = useSession.getState();
    expect(state.connected).toBe(false);
    expect(state.sessionError).toBe('Session expired — reconnect from Settings.');
    expect(state.unauthorizedCount).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    await act(async () => {
      provider?.onSessionExpired();
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('disconnect removes stored credentials and tokens', async () => {
    await act(async () => {
      await disconnectGateway();
    });
    expect(auth.clearStoredSession).toHaveBeenCalled();
    expect(auth.clearStoredTokens).toHaveBeenCalled();
    expect(useSession.getState().connected).toBe(false);
  });
});
