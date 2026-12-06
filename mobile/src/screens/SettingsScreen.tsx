/**
 * SettingsScreen — gateway connection (URL + client credential, "Save &
 * Test" performs a REAL token exchange before persisting anything),
 * monitoring service (native bridge with a live MonitoringStatus chip and
 * the truthful Android 15 dataSync-budget explanation), background
 * (WorkManager) mode, and the in-app polling interval.
 *
 * Honest degradation: when the native module is absent (debug JS-only
 * build), both native toggles are disabled with a clear notice instead of
 * pretending the service exists.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  PermissionsAndroid,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import * as auth from '../api/auth';
import {
  monitoringBridge,
  nativeAvailable,
  type MonitoringConfig,
  type MonitoringStatus,
} from '../native/MonitoringBridge';
import { formatAge, parseTimestamp, ageSeconds } from '../domain/format';
import { useNow } from '../hooks/useNow';
import type { MoreScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { EmptyState } from '../components/EmptyState';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { Tag } from '../components/Tag';
import {
  connectGateway,
  disconnectGateway,
  useSession,
} from '../state/session';
import {
  POLL_INTERVAL_OPTIONS,
  useSettings,
} from '../state/settings';
import {
  glassCard,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

const WORKMANAGER_CADENCE_SECONDS = 900; // Android 15-minute minimum.

export function SettingsScreen(): React.JSX.Element {
  const navigation = useNavigation<MoreScreenProps<'Settings'>['navigation']>();
  const nowMs = useNow(10_000);

  const connected = useSession((state) => state.connected);
  const gatewayUrl = useSession((state) => state.gatewayUrl);
  const sessionError = useSession((state) => state.sessionError);

  const pollIntervalSeconds = useSettings((s) => s.pollIntervalSeconds);
  const setPollInterval = useSettings((s) => s.setPollInterval);
  const backgroundMode = useSettings((s) => s.backgroundMode);
  const setBackgroundMode = useSettings((s) => s.setBackgroundMode);
  const serviceEnabledIntent = useSettings((s) => s.serviceEnabledIntent);
  const setServiceEnabledIntent = useSettings((s) => s.setServiceEnabledIntent);

  const [formUrl, setFormUrl] = useState('');
  const [formClientId, setFormClientId] = useState('');
  const [formClientSecret, setFormClientSecret] = useState('');
  const [testing, setTesting] = useState(false);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [serviceStatus, setServiceStatus] = useState<MonitoringStatus | null>(null);
  const [serviceBusy, setServiceBusy] = useState(false);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);

  // Prefill from the stored credential (Keychain — read only, never shown
  // back in plain text beyond what the user already knows).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const stored = await auth.loadStoredSession();
        if (!cancelled && stored) {
          setFormUrl((current) => (current.length === 0 ? stored.gatewayUrl : current));
          setFormClientId((current) =>
            current.length === 0 ? stored.clientId : current,
          );
        }
      } catch {
        // Keychain read failure leaves the form empty — honest default.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Live native status poll (consistency rule: the RN Settings screen reads
  // getMonitoringStatus() — it never assumes the service is running).
  useEffect(() => {
    if (!nativeAvailable) {
      return;
    }
    let cancelled = false;
    const tick = () => {
      monitoringBridge
        .getMonitoringStatus()
        .then((status) => {
          if (!cancelled) {
            setServiceStatus(status);
          }
        })
        .catch((error: unknown) => {
          if (!cancelled) {
            setServiceError(
              error instanceof Error ? error.message : 'Status read failed.',
            );
          }
        });
    };
    tick();
    const id = setInterval(tick, 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const runSaveAndTest = useCallback(async () => {
    setTesting(true);
    setFormError(null);
    setFormMessage(null);
    try {
      await connectGateway({
        gatewayUrl: formUrl,
        clientId: formClientId,
        clientSecret: formClientSecret,
      });
      setFormMessage('Connected — the gateway accepted this credential.');
      setFormClientSecret('');
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : 'Could not verify the credential against the gateway.',
      );
    } finally {
      setTesting(false);
    }
  }, [formUrl, formClientId, formClientSecret]);

  const runDisconnect = useCallback(async () => {
    await disconnectGateway();
    setFormMessage('Disconnected — stored credentials were removed.');
    setFormError(null);
    setFormClientId('');
    setFormClientSecret('');
  }, []);

  const requestNotificationPermission = useCallback(async (): Promise<boolean> => {
    if (Platform.OS !== 'android') {
      return true;
    }
    try {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
        {
          title: 'Homelab Monitor notifications',
          message:
            'Allows the monitoring service to show its persistent status notification while it runs.',
          buttonPositive: 'Allow',
          buttonNegative: 'Not now',
        },
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    } catch {
      return false;
    }
  }, []);

  /**
   * Build the MonitoringConfig for the bridge. Prefers live form values,
   * but after an app relaunch the secret exists ONLY in the Keychain — so
   * fall back to the stored session rather than sending empty credentials.
   */
  const buildMonitoringConfig = useCallback(async (): Promise<MonitoringConfig | null> => {
    let url = formUrl.trim() || (gatewayUrl ?? '');
    let clientId = formClientId.trim();
    let clientSecret = formClientSecret;
    if (!url || !clientId || !clientSecret) {
      try {
        const stored = await auth.loadStoredSession();
        if (stored) {
          url = url || stored.gatewayUrl;
          clientId = clientId || stored.clientId;
          clientSecret = clientSecret || stored.clientSecret;
        }
      } catch {
        // Keychain read failure falls through to the validation below.
      }
    }
    if (!url || !clientId || !clientSecret) {
      return null;
    }
    return {
      gatewayUrl: url,
      clientId,
      clientSecret,
      pollIntervalSeconds: WORKMANAGER_CADENCE_SECONDS,
    };
  }, [formClientId, formClientSecret, formUrl, gatewayUrl]);

  const startService = useCallback(async () => {
    if (!nativeAvailable) {
      return;
    }
    if (!connected) {
      setServiceError('Connect to the gateway first (Save & Test above).');
      return;
    }
    setServiceBusy(true);
    setServiceError(null);
    try {
      const config = await buildMonitoringConfig();
      if (!config) {
        setServiceError(
          'The stored client credential is incomplete — re-enter it with Save & Test.',
        );
        return;
      }
      const permissionGranted = await requestNotificationPermission();
      await monitoringBridge.startMonitoring(config);
      setServiceEnabledIntent(true);
      if (!permissionGranted) {
        setServiceError(
          'Notifications permission was denied — the service runs, but Android may hide its status notification.',
        );
      }
    } catch (error) {
      setServiceError(error instanceof Error ? error.message : 'Could not start the service.');
      setServiceEnabledIntent(false);
    } finally {
      setServiceBusy(false);
    }
  }, [
    buildMonitoringConfig,
    connected,
    requestNotificationPermission,
    setServiceEnabledIntent,
  ]);

  const stopService = useCallback(async () => {
    if (!nativeAvailable) {
      return;
    }
    setServiceBusy(true);
    setServiceError(null);
    try {
      await monitoringBridge.stopMonitoring();
      setServiceEnabledIntent(false);
    } catch (error) {
      setServiceError(error instanceof Error ? error.message : 'Could not stop the service.');
    } finally {
      setServiceBusy(false);
    }
  }, [setServiceEnabledIntent]);

  const toggleService = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        void startService();
      } else {
        void stopService();
      }
    },
    [startService, stopService],
  );

  const toggleBackgroundMode = useCallback(
    (enabled: boolean) => {
      setBackgroundMode(enabled);
      if (!nativeAvailable) {
        return;
      }
      setBackgroundBusy(true);
      setServiceError(null);
      void (async () => {
        try {
          const config = await buildMonitoringConfig();
          if (!config) {
            setServiceError(
              'The stored client credential is incomplete — re-enter it with Save & Test.',
            );
            return;
          }
          // Hand the (possibly updated) config to native: a running service
          // hot-reconfigures; otherwise this is the same explicit user
          // action the bridge contract exposes for scheduling the fallback.
          if (serviceStatus?.running) {
            await monitoringBridge.updateGatewayConfiguration(config);
          } else {
            await monitoringBridge.startMonitoring(config);
            setServiceEnabledIntent(true);
          }
        } catch (error) {
          setServiceError(
            error instanceof Error
              ? error.message
              : 'Could not apply background mode.',
          );
        } finally {
          setBackgroundBusy(false);
        }
      })();
    },
    [
      buildMonitoringConfig,
      serviceStatus?.running,
      setBackgroundMode,
      setServiceEnabledIntent,
    ],
  );

  return (
    <Screen
      title="Settings"
      onBack={() => {
        navigation.goBack();
      }}
    >
      {/* ------------------------------------------------ Connection */}
      <SectionHeader
        title="Gateway connection"
        right={
          <Tag
            label={connected ? 'connected' : 'not connected'}
            severity={connected ? 'healthy' : 'unknown'}
          />
        }
      />
      <View style={[glassCard, styles.card]} testID="settings-connection">
        <Text style={styles.fieldLabel}>Gateway URL</Text>
        <TextInput
          accessibilityLabel="Gateway URL"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          placeholder="https://home-server.tailnet.ts.net"
          placeholderTextColor={palette.text.secondary}
          value={formUrl}
          onChangeText={setFormUrl}
          style={styles.input}
          testID="settings-gateway-url"
        />
        <Text style={styles.fieldLabel}>Client ID</Text>
        <TextInput
          accessibilityLabel="Client ID"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="pixel-tablet"
          placeholderTextColor={palette.text.secondary}
          value={formClientId}
          onChangeText={setFormClientId}
          style={styles.input}
          testID="settings-client-id"
        />
        <Text style={styles.fieldLabel}>Client secret</Text>
        <TextInput
          accessibilityLabel="Client secret"
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          placeholder="stored once, kept only in the Keychain"
          placeholderTextColor={palette.text.secondary}
          value={formClientSecret}
          onChangeText={setFormClientSecret}
          style={styles.input}
          testID="settings-client-secret"
        />
        <View style={styles.buttonRow}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Save and test connection"
            disabled={testing}
            onPress={() => {
              void runSaveAndTest();
            }}
            style={[styles.primaryButton, testing ? styles.buttonDisabled : null]}
            testID="settings-save-test"
          >
            <Text style={styles.primaryButtonLabel}>
              {testing ? 'Testing…' : 'Save & Test'}
            </Text>
          </TouchableOpacity>
          {connected ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Disconnect gateway"
              onPress={() => {
                void runDisconnect();
              }}
              style={styles.secondaryButton}
              testID="settings-disconnect"
            >
              <Text style={styles.secondaryButtonLabel}>Disconnect</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        {formMessage ? (
          <Text style={styles.successText} testID="settings-form-success">
            {formMessage}
          </Text>
        ) : null}
        {formError ? (
          <Text style={styles.errorText} testID="settings-form-error">
            {formError}
          </Text>
        ) : null}
        {sessionError ? (
          <Text style={styles.errorText}>{sessionError}</Text>
        ) : null}
        <Text style={styles.noteText}>
          Save &amp; Test exchanges the credential against the real gateway
          (POST /api/v1/auth/token). The secret is stored ONLY in the Android
          Keystore-backed Keychain; the token pair rotates on every refresh.
        </Text>
      </View>

      {/* ---------------------------------------- Monitoring service */}
      <SectionHeader title="Monitoring service" />
      <View style={[glassCard, styles.card]} testID="settings-service">
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>Foreground service</Text>
          <Switch
            accessibilityLabel="Monitoring service"
            disabled={!nativeAvailable || serviceBusy}
            value={
              nativeAvailable
                ? serviceEnabledIntent || (serviceStatus?.running ?? false)
                : false
            }
            onValueChange={toggleService}
            trackColor={{ true: palette.accent.primary, false: palette.bg.elevated }}
            thumbColor={palette.text.primary}
            testID="settings-service-toggle"
          />
        </View>
        {!nativeAvailable ? (
          <View style={styles.notice} testID="settings-native-unavailable">
            <Text style={styles.noticeText}>
              The native monitoring module is not available in this build.
              Install the release APK that bundles the service to enable it.
              Everything else in the app keeps working via REST polling.
            </Text>
          </View>
        ) : (
          <>
            {serviceStatus ? (
              <View style={styles.statusChipRow}>
                <Tag
                  label={serviceStatus.serviceState}
                  severity={
                    serviceStatus.serviceState === 'running'
                      ? 'healthy'
                      : serviceStatus.serviceState === 'stopped'
                        ? 'unknown'
                        : 'warning'
                  }
                />
                <Chip label={`transport: ${serviceStatus.transport}`} />
                <Chip
                  label={
                    serviceStatus.lastUpdateEpochMs === null
                      ? 'no gateway contact yet'
                      : formatAge(
                          ageSeconds(serviceStatus.lastUpdateEpochMs, nowMs),
                        )
                  }
                  tone={
                    serviceStatus.lastUpdateEpochMs === null ? 'neutral' : 'accent'
                  }
                />
              </View>
            ) : null}
            {serviceError ? (
              <Text style={styles.errorText}>{serviceError}</Text>
            ) : null}
            <Text style={styles.noteText}>
              The service connects over WebSocket with a one-time ticket and
              falls back to REST polling. Android 15 limits dataSync
              foreground services to roughly 6 hours per day: when the budget
              is spent the system stops the service. It detects the timeout
              and schedules the WorkManager fallback BEFORE stopping, so the
              widget switches to 15-minute periodic refresh instead of
              showing fake-live data. Manufacturer battery managers may also
              stop background services — the status above always shows the
              truth.
            </Text>
          </>
        )}
      </View>

      {/* --------------------------------------- Background mode */}
      <SectionHeader title="Background mode" />
      <View style={[glassCard, styles.card]} testID="settings-background">
        <View style={styles.toggleRow}>
          <Text style={styles.toggleLabel}>WorkManager periodic refresh</Text>
          <Switch
            accessibilityLabel="Background mode"
            disabled={!nativeAvailable || backgroundBusy}
            value={backgroundMode}
            onValueChange={toggleBackgroundMode}
            trackColor={{ true: palette.accent.primary, false: palette.bg.elevated }}
            thumbColor={palette.text.primary}
            testID="settings-background-toggle"
          />
        </View>
        <Text style={styles.noteText}>
          Schedules a 15-minute periodic WorkManager job (the Android
          minimum) that refreshes the widget via REST even when the
          foreground service is stopped. It is network-constrained and
          re-schedules itself after reboot when enabled.
        </Text>
        {!nativeAvailable ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>
              Unavailable in this build — requires the native module.
            </Text>
          </View>
        ) : null}
      </View>

      {/* ------------------------------------------ Poll interval */}
      <SectionHeader title="In-app polling" />
      <View style={[glassCard, styles.card]} testID="settings-polling">
        <Text style={styles.noteText}>
          How often the app itself polls the gateway over REST (ADR-012: the
          app polls; the native service owns the WebSocket). Live screens
          recompute freshness from receipt time, so slower polling shows
          honest "delayed" labels rather than fake-live data.
        </Text>
        <View style={styles.optionRow} testID="settings-poll-options">
          {POLL_INTERVAL_OPTIONS.map((option) => (
            <TouchableOpacity
              key={option}
              accessibilityRole="button"
              accessibilityLabel={`Poll every ${option} seconds`}
              onPress={() => {
                setPollInterval(option);
              }}
              style={[
                styles.optionChip,
                pollIntervalSeconds === option ? styles.optionChipActive : null,
              ]}
            >
              <Text
                style={[
                  styles.optionLabel,
                  pollIntervalSeconds === option ? styles.optionLabelActive : null,
                ]}
              >
                {option}s
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <Text style={styles.footerNote}>
        Theme is dark-only by design. Diagnostics (gateway reachability, auth,
        native service, agent versions) live in More → Diagnostics.
      </Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  fieldLabel: {
    ...type.cardTitle,
  },
  input: {
    ...type.body,
    backgroundColor: palette.bg.elevated,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    borderRadius: radius.button,
    color: palette.text.primary,
    paddingHorizontal: spacing.lg,
    minHeight: layout.touchTarget,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  primaryButton: {
    backgroundColor: palette.accent.primary,
    borderRadius: radius.button,
    minHeight: layout.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  primaryButtonLabel: {
    ...type.body,
    color: palette.bg.base,
    fontWeight: '600',
  },
  secondaryButton: {
    backgroundColor: palette.bg.elevated,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    borderRadius: radius.button,
    minHeight: layout.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  secondaryButtonLabel: {
    ...type.body,
    color: palette.status.critical,
    fontWeight: '600',
  },
  successText: {
    ...type.caption,
    color: palette.status.healthy,
  },
  errorText: {
    ...type.caption,
    color: palette.status.critical,
  },
  noteText: {
    ...type.caption,
    lineHeight: 17,
  },
  notice: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: palette.border.subtle,
  },
  noticeText: {
    ...type.caption,
    lineHeight: 17,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: layout.touchTarget,
  },
  toggleLabel: {
    ...type.body,
    flex: 1,
  },
  statusChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  optionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  optionChip: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    minHeight: layout.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
  },
  optionChipActive: {
    borderColor: palette.accent.primary,
  },
  optionLabel: {
    ...type.body,
    color: palette.text.secondary,
    fontWeight: '600',
    fontSize: 14,
  },
  optionLabelActive: {
    color: palette.accent.primary,
  },
  footerNote: {
    ...type.caption,
    textAlign: 'center',
    paddingTop: spacing.sm,
  },
});
