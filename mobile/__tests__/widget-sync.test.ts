/**
 * Native configuration-drift regression: the dashboard's correct session URL
 * must repair a stale native URL, and an already-matching configuration must
 * not restart anything. This is the data-path fix for the widget that stayed
 * "waiting for first update" while the dashboard worked.
 */

const mockGetWidgetConfiguration = jest.fn();
const mockUpdateGatewayConfiguration = jest.fn();

jest.mock('../src/native/MonitoringBridge', () => ({
  nativeAvailable: true,
  monitoringBridge: {
    getWidgetConfiguration: (...args: unknown[]) =>
      mockGetWidgetConfiguration(...args),
    updateGatewayConfiguration: (...args: unknown[]) =>
      mockUpdateGatewayConfiguration(...args),
  },
}));

import { syncNativeConfiguration } from '../src/native/sync';

const session = {
  gatewayUrl: 'https://server.tailda589d.ts.net:8445',
  clientId: 'client-test',
  clientSecret: 'secret-test',
};

describe('syncNativeConfiguration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetWidgetConfiguration.mockResolvedValue({
      gatewayUrl: 'https://stale.ts.net',
      credentialsConfigured: true,
    });
    mockUpdateGatewayConfiguration.mockResolvedValue(undefined);
  });

  it('repairs a stale native URL with the session URL', async () => {
    const result = await syncNativeConfiguration(session);
    expect(result).toEqual({ attempted: true, updated: true });
    expect(mockUpdateGatewayConfiguration).toHaveBeenCalledWith({
      gatewayUrl: session.gatewayUrl,
      clientId: session.clientId,
      clientSecret: session.clientSecret,
      pollIntervalSeconds: 900,
    });
  });

  it('does nothing when the native URL and credentials already match', async () => {
    mockGetWidgetConfiguration.mockResolvedValue({
      gatewayUrl: session.gatewayUrl,
      credentialsConfigured: true,
    });
    const result = await syncNativeConfiguration(session);
    expect(result.updated).toBe(false);
    expect(mockUpdateGatewayConfiguration).not.toHaveBeenCalled();
  });

  it('force-syncs even when the URL matches (credential rotation)', async () => {
    mockGetWidgetConfiguration.mockResolvedValue({
      gatewayUrl: session.gatewayUrl,
      credentialsConfigured: true,
    });
    const result = await syncNativeConfiguration(session, { force: true });
    expect(result.updated).toBe(true);
    expect(mockUpdateGatewayConfiguration).toHaveBeenCalledTimes(1);
  });

  it('does not fail the app when the native bridge rejects', async () => {
    mockUpdateGatewayConfiguration.mockRejectedValue(new Error('native down'));
    const result = await syncNativeConfiguration(session);
    expect(result).toEqual({
      attempted: true,
      updated: false,
      reason: 'native down',
    });
  });
});
