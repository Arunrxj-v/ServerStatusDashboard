/**
 * SettingsScreen — gateway connection (real Save & Test token exchange),
 * monitoring service, WorkManager background mode, widget sync/repair,
 * polling cadence and about. Secrets are never displayed back; they stay in
 * the Android Keystore-backed Keychain and the native encrypted store.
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
import {
  Activity,
  BatteryCharging,
  Info,
  Palette,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react-native';
import appPackage from '../../package.json';
import * as auth from '../api/auth';
import {
  monitoringBridge,
  nativeAvailable,
  type MonitoringConfig,
  type MonitoringStatus,
  type WidgetConfig,
} from '../native/MonitoringBridge';
import { syncNativeConfiguration } from '../native/sync';
import { ageSeconds, formatAge } from '../domain/format';
import { useNow } from '../hooks/useNow';
import type { MoreScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { SegmentedControl } from '../components/SegmentedControl';
import { Tag } from '../components/Tag';
import { connectGateway, disconnectGateway, useSession } from '../state/session';
import {
  POLL_INTERVAL_OPTIONS,
  useSettings,
  type PollIntervalSeconds,
} from '../state/settings';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

const WORKMANAGER_CADENCE_SECONDS = 900;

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

  const [serviceStatus, setServiceStatus] =
    useState<MonitoringStatus | null>(null);
  const [serviceBusy, setServiceBusy] = useState(false);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [widgetConfig, setWidgetConfig] = useState<WidgetConfig | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const refreshWidgetConfig = useCallback(async () => {
    if (!nativeAvailable) {
      setWidgetConfig(null);
      return;
    }
    try {
      const config = await monitoringBridge.getWidgetConfiguration();
      setWidgetConfig(config);
      if (typeof config.backgroundModeEnabled === 'boolean') {
        setBackgroundMode(config.backgroundModeEnabled);
      }
    } catch {
      // Keep the last known config; the sync card stays honest.
    }
  }, [setBackgroundMode]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const stored = await auth.loadStoredSession();
        if (!cancelled && stored) {
          setFormUrl((current) =>
            current.length === 0 ? stored.gatewayUrl : current,
          );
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
    void refreshWidgetConfig();
    const id = setInterval(() => {
      tick();
      void refreshWidgetConfig();
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [refreshWidgetConfig]);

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
      await refreshWidgetConfig();
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : 'Could not verify the credential against the gateway.',
      );
    } finally {
      setTesting(false);
    }
  }, [formUrl, formClientId, formClientSecret, refreshWidgetConfig]);

  const runDisconnect = useCallback(async () => {
    await disconnectGateway();
    setFormMessage('Disconnected — stored credentials were removed.');
    setFormError(null);
    setFormClientId('');
    setFormClientSecret('');
    setBackgroundMode(false);
    setServiceEnabledIntent(false);
    await refreshWidgetConfig();
  }, [
    refreshWidgetConfig,
    setBackgroundMode,
    setServiceEnabledIntent,
  ]);

  const requestNotificationPermission =
    useCallback(async (): Promise<boolean> => {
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
        // Fall through to validation.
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
      setBackgroundMode(true);
      if (!permissionGranted) {
        setServiceError(
          'Notifications permission was denied — the service runs, but Android may hide its status notification.',
        );
      }
      await refreshWidgetConfig();
    } catch (error) {
      setServiceError(
        error instanceof Error ? error.message : 'Could not start the service.',
      );
      setServiceEnabledIntent(false);
    } finally {
      setServiceBusy(false);
    }
  }, [
    buildMonitoringConfig,
    connected,
    requestNotificationPermission,
    setBackgroundMode,
    setServiceEnabledIntent,
    refreshWidgetConfig,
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
      setBackgroundMode(false);
      await refreshWidgetConfig();
    } catch (error) {
      setServiceError(
        error instanceof Error ? error.message : 'Could not stop the service.',
      );
    } finally {
      setServiceBusy(false);
    }
  }, [
    refreshWidgetConfig,
    setBackgroundMode,
    setServiceEnabledIntent,
  ]);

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
      if (!nativeAvailable) {
        return;
      }
      setBackgroundBusy(true);
      setServiceError(null);
      void (async () => {
        try {
          await monitoringBridge.setBackgroundMode(enabled);
          setBackgroundMode(enabled);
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
    [setBackgroundMode],
  );

  const runSyncWidget = useCallback(async () => {
    if (!nativeAvailable) {
      return;
    }
    setSyncBusy(true);
    setSyncMessage(null);
    try {
      const stored = await auth.loadStoredSession();
      if (!stored) {
        setSyncMessage('Connect to the gateway first.');
        return;
      }
      const result = await syncNativeConfiguration(stored, { force: true });
      if (!result.updated) {
        setSyncMessage(result.reason ?? 'Native configuration was not updated.');
        return;
      }
      await monitoringBridge.refreshWidget();
      await refreshWidgetConfig();
      setSyncMessage(
        'Widget sync requested. The native worker will refresh within a few seconds.',
      );
    } catch (error) {
      setSyncMessage(
        error instanceof Error ? error.message : 'Widget sync failed.',
      );
    } finally {
      setSyncBusy(false);
    }
  }, [refreshWidgetConfig]);

  const nativeUrlMismatch =
    nativeAvailable &&
    connected &&
    gatewayUrl !== null &&
    typeof widgetConfig?.gatewayUrl === 'string' &&
    widgetConfig.gatewayUrl.trim().replace(/\/+$/, '') !==
      gatewayUrl.trim().replace(/\/+$/, '');

  return (
    <Screen
      title="Settings"
      eyebrow="PREFERENCES"
      subtitle="Connection, native monitoring and widget behaviour"
      onBack={() => {
        navigation.goBack();
      }}
    >
      <SectionHeader
        title="Gateway"
        icon={Wifi}
        right={
          <Tag
            label={connected ? 'connected' : 'not connected'}
            severity={connected ? 'healthy' : 'unknown'}
          />
        }
      />
      <View style={[glassCard, styles.card]} testID="settings-connection">
        <Field label="Gateway URL">
          <TextInput
            accessibilityLabel="Gateway URL"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://server.tailnet.ts.net:8445"
            placeholderTextColor={palette.text.muted}
            value={formUrl}
            onChangeText={setFormUrl}
            style={styles.input}
            testID="settings-gateway-url"
          />
        </Field>
        <Field label="Client ID">
          <TextInput
            accessibilityLabel="Client ID"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="client-…"
            placeholderTextColor={palette.text.muted}
            value={formClientId}
            onChangeText={setFormClientId}
            style={styles.input}
            testID="settings-client-id"
          />
        </Field>
        <Field label="Client secret">
          <TextInput
            accessibilityLabel="Client secret"
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            placeholder="stored only in the Keystore-backed Keychain"
            placeholderTextColor={palette.text.muted}
            value={formClientSecret}
            onChangeText={setFormClientSecret}
            style={styles.input}
            testID="settings-client-secret"
          />
        </Field>
        <View style={styles.buttonRow}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Save and test connection"
            disabled={testing}
            onPress={() => {
              void runSaveAndTest();
            }}
            style={[styles.primaryButton, testing ? styles.disabled : null]}
            testID="settings-save-test"
          >
            <ShieldCheck
              size={iconSize.sm}
              color={palette.bg.base}
              strokeWidth={2}
            />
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
              <Text style={styles.dangerLabel}>Disconnect</Text>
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
          Save &amp; Test exchanges the credential against the real gateway. The
          secret is stored only in the Android Keystore-backed Keychain; access
          and refresh tokens rotate automatically.
        </Text>
      </View>

      <SectionHeader title="Monitoring service" icon={Activity} />
      <View style={[glassCard, styles.card]} testID="settings-service">
        <ToggleRow
          label="Foreground service"
          description="WebSocket live updates with a persistent notification. Android 15 limits dataSync services to roughly 6 hours per day; the service schedules WorkManager before stopping."
          value={
            nativeAvailable
              ? serviceEnabledIntent || (serviceStatus?.running ?? false)
              : false
          }
          disabled={!nativeAvailable || serviceBusy}
          onValueChange={toggleService}
          testID="settings-service-toggle"
        />
        {!nativeAvailable ? (
          <Notice text="The native monitoring module is not available in this JS-only build. REST screens keep working; the widget/service require the native APK." />
        ) : (
          <>
            {serviceStatus ? (
              <View style={styles.chipRow}>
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
                    serviceStatus.lastUpdateEpochMs === null
                      ? 'neutral'
                      : 'accent'
                  }
                />
              </View>
            ) : null}
            {serviceError ? (
              <Text style={styles.errorText}>{serviceError}</Text>
            ) : null}
          </>
        )}
      </View>

      <SectionHeader title="Widget refresh" icon={RefreshCw} />
      <View style={[glassCard, styles.card]} testID="settings-widget-sync">
        <View style={styles.widgetRows}>
          <KeyValue label="Native URL" value={widgetConfig?.gatewayUrl ?? 'not configured'} />
          <KeyValue
            label="Credentials"
            value={widgetConfig?.credentialsConfigured ? 'configured' : 'missing'}
          />
          <KeyValue
            label="Background worker"
            value={widgetConfig?.backgroundModeEnabled ? 'enabled' : 'disabled'}
          />
        </View>
        {nativeUrlMismatch ? (
          <Notice
            tone="warning"
            text="The native service/widget is using a different gateway URL than this session. Tap “Sync widget now” to repair it."
          />
        ) : null}
        <View style={styles.buttonRow}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="Sync widget now"
            disabled={!nativeAvailable || syncBusy || !connected}
            onPress={() => {
              void runSyncWidget();
            }}
            style={[
              styles.primaryButton,
              !nativeAvailable || syncBusy || !connected ? styles.disabled : null,
            ]}
            testID="settings-sync-widget"
          >
            <RefreshCw
              size={iconSize.sm}
              color={palette.bg.base}
              strokeWidth={2}
            />
            <Text style={styles.primaryButtonLabel}>
              {syncBusy ? 'Syncing…' : 'Sync widget now'}
            </Text>
          </TouchableOpacity>
        </View>
        {syncMessage ? (
          <Text style={styles.noteText}>{syncMessage}</Text>
        ) : null}
        <Text style={styles.noteText}>
          The React Native dashboard pushes each validated overview to the
          widget, and the native service/worker do the same in the background.
          Manual refresh uses the WorkManager one-shot path.
        </Text>
      </View>

      <SectionHeader title="Background mode" icon={BatteryCharging} />
      <View style={[glassCard, styles.card]} testID="settings-background">
        <ToggleRow
          label="WorkManager periodic refresh"
          description="15-minute system minimum, network-constrained, re-scheduled after reboot when enabled. It keeps the widget fresh when the foreground service is stopped."
          value={backgroundMode}
          disabled={!nativeAvailable || backgroundBusy || !connected}
          onValueChange={toggleBackgroundMode}
          testID="settings-background-toggle"
        />
      </View>

      <SectionHeader title="In-app polling" icon={Smartphone} />
      <View style={[glassCard, styles.card]} testID="settings-polling">
        <SegmentedControl<PollIntervalSeconds>
          options={POLL_INTERVAL_OPTIONS.map((option) => ({
            value: option,
            label: `${option}s`,
          }))}
          value={pollIntervalSeconds}
          onChange={setPollInterval}
          label="In-app polling interval"
          testID="settings-poll-options"
        />
        <Text style={styles.noteText}>
          Polling drives the dashboard's REST freshness. The native service
          owns the WebSocket; the widget recomputes freshness from receipt time
          so slower polling shows an honest “delayed” label, never fake-live.
        </Text>
      </View>

      <SectionHeader title="Appearance" icon={Palette} />
      <View style={[glassCard, styles.card]} testID="settings-appearance">
        <View style={styles.aboutRow}>
          <Text style={styles.aboutLabel}>App theme</Text>
          <Tag label="dark console" severity="healthy" />
        </View>
        <Text style={styles.noteText}>
          Homelab Monitor is dark-first by design. The home-screen widget
          follows the launcher's light/dark mode and keeps opaque surfaces for
          legibility on any wallpaper.
        </Text>
      </View>

      <SectionHeader title="About" icon={Info} />
      <View style={[glassCard, styles.card]} testID="settings-about">
        <KeyValue label="App version" value={appPackage.version} />
        <KeyValue
          label="Native module"
          value={nativeAvailable ? 'available' : 'not in this build'}
        />
        <KeyValue
          label="Widget interval"
          value={
            widgetConfig?.pollIntervalSeconds === undefined
              ? '—'
              : `${widgetConfig.pollIntervalSeconds}s`
          }
        />
        <Text style={styles.noteText}>
          Diagnostics for gateway reachability, authentication, native service
          and agent versions live in More → Diagnostics. Credentials and tokens
          are never displayed.
        </Text>
      </View>
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// Small presentational helpers (all accessible, all design-token based)
// ---------------------------------------------------------------------------

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      {children}
    </View>
  );
}

function ToggleRow({
  label,
  description,
  value,
  disabled,
  onValueChange,
  testID,
}: {
  label: string;
  description: string;
  value: boolean;
  disabled: boolean;
  onValueChange: (value: boolean) => void;
  testID?: string;
}): React.JSX.Element {
  return (
    <View style={styles.toggleBlock}>
      <View style={styles.toggleRow}>
        <Text style={styles.toggleLabel}>{label}</Text>
        <Switch
          accessibilityLabel={label}
          disabled={disabled}
          value={value}
          onValueChange={onValueChange}
          trackColor={{ true: palette.accent.primary, false: palette.bg.elevated }}
          thumbColor={palette.text.primary}
          testID={testID}
        />
      </View>
      <Text style={styles.noteText}>{description}</Text>
    </View>
  );
}

function Notice({
  text,
  tone = 'neutral',
}: {
  text: string;
  tone?: 'neutral' | 'warning';
}): React.JSX.Element {
  return (
    <View
      style={[
        styles.notice,
        tone === 'warning' ? styles.noticeWarning : null,
      ]}
    >
      <Text
        style={[
          styles.noticeText,
          tone === 'warning' ? styles.noticeWarningText : null,
        ]}
      >
        {text}
      </Text>
    </View>
  );
}

function KeyValue({
  label,
  value,
}: {
  label: string;
  value: string;
}): React.JSX.Element {
  return (
    <View style={styles.aboutRow}>
      <Text style={styles.aboutLabel}>{label}</Text>
      <Text style={styles.aboutValue} numberOfLines={1}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  field: {
    gap: spacing.xs,
  },
  fieldLabel: {
    ...type.microLabel,
  },
  input: {
    ...type.body,
    backgroundColor: palette.bg.elevated,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    borderRadius: radius.button,
    color: palette.text.primary,
    paddingHorizontal: spacing.md,
    minHeight: layout.touchTarget,
  },
  buttonRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: palette.accent.primary,
    borderRadius: radius.button,
    minHeight: layout.touchTarget,
    paddingHorizontal: spacing.lg,
  },
  primaryButtonLabel: {
    ...type.bodyStrong,
    color: palette.bg.base,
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
  dangerLabel: {
    ...type.bodyStrong,
    color: palette.status.critical,
  },
  disabled: {
    opacity: 0.5,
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
    lineHeight: 18,
  },
  toggleBlock: {
    gap: spacing.xs,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: layout.touchTarget,
  },
  toggleLabel: {
    ...type.bodyStrong,
    flex: 1,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  widgetRows: {
    gap: spacing.sm,
  },
  aboutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 24,
  },
  aboutLabel: {
    ...type.caption,
    color: palette.text.secondary,
  },
  aboutValue: {
    ...type.bodyStrong,
    fontSize: 13,
    flex: 1,
    textAlign: 'right',
  },
  notice: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: palette.border.subtle,
  },
  noticeWarning: {
    borderColor: `${palette.status.warning}66`,
    backgroundColor: 'rgba(251,191,36,0.08)',
  },
  noticeText: {
    ...type.caption,
    lineHeight: 18,
  },
  noticeWarningText: {
    color: palette.status.warning,
  },
});
