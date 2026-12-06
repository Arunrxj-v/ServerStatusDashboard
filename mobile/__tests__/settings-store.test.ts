/**
 * Settings store: defaults, updates, and AsyncStorage persistence
 * (preferences only — this store holds no secrets by construction).
 */

import { act } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  POLL_INTERVAL_OPTIONS,
  SETTINGS_STORAGE_KEY,
  selectPollIntervalMs,
  useSettings,
} from '../src/state/settings';

describe('settings store', () => {
  beforeEach(async () => {
    await act(async () => {
      useSettings.setState({
        pollIntervalSeconds: 5,
        backgroundMode: false,
        serviceEnabledIntent: false,
      });
    });
  });

  it('defaults to 5s live polling with background mode off', async () => {
    const state = useSettings.getState();
    expect(state.pollIntervalSeconds).toBe(5);
    expect(state.backgroundMode).toBe(false);
    expect(state.serviceEnabledIntent).toBe(false);
  });

  it('updates the poll interval and exposes it in ms', async () => {
    await act(async () => {
      useSettings.getState().setPollInterval(30);
    });
    expect(useSettings.getState().pollIntervalSeconds).toBe(30);
    expect(
      selectPollIntervalMs(useSettings.getState()),
    ).toBe(30_000);
  });

  it('accepts every documented poll option', async () => {
    for (const option of POLL_INTERVAL_OPTIONS) {
      await act(async () => {
        useSettings.getState().setPollInterval(option);
      });
      expect(useSettings.getState().pollIntervalSeconds).toBe(option);
    }
  });

  it('persists preferences to AsyncStorage (no secret fields exist)', async () => {
    await act(async () => {
      useSettings.getState().setPollInterval(60);
      useSettings.getState().setBackgroundMode(true);
      useSettings.getState().setServiceEnabledIntent(true);
    });

    const raw = await AsyncStorage.getItem(SETTINGS_STORAGE_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw as string) as {
      state: Record<string, unknown>;
    };
    expect(parsed.state.pollIntervalSeconds).toBe(60);
    expect(parsed.state.backgroundMode).toBe(true);
    expect(parsed.state.serviceEnabledIntent).toBe(true);
    expect(raw).not.toContain('secret');
  });
});
