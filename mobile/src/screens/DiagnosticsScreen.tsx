/**
 * DiagnosticsScreen — on-demand, honest checks: gateway reachability,
 * authenticated request, native service, widget configuration/sync and
 * per-node agent versions. Every result says exactly what was verified; no
 * success is fabricated.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Info,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wrench,
} from 'lucide-react-native';
import type { LucideIcon } from 'lucide-react-native';
import {
  checkAuthStatus,
  checkGatewayReachability,
  checkNativeService,
  checkNodeInventory,
  refreshWidgetNow,
  type DiagnosticResult,
} from '../api/diagnostics';
import { getApi } from '../api/context';
import {
  monitoringBridge,
  nativeAvailable,
  type MonitoringStatus,
  type WidgetConfig,
} from '../native/MonitoringBridge';
import { syncNativeConfiguration } from '../native/sync';
import * as auth from '../api/auth';
import { getMobileTokenProvider, useSession } from '../state/session';
import type { MoreScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { Tag } from '../components/Tag';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

export function DiagnosticsScreen(): React.JSX.Element {
  const navigation = useNavigation<MoreScreenProps<'Diagnostics'>['navigation']>();
  const connected = useSession((state) => state.connected);
  const gatewayUrl = useSession((state) => state.gatewayUrl);
  const sessionError = useSession((state) => state.sessionError);

  const [results, setResults] = useState<DiagnosticResult[]>([]);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [nativeStatus, setNativeStatus] = useState<MonitoringStatus | null>(null);
  const [widgetConfig, setWidgetConfig] = useState<WidgetConfig | null>(null);
  const [repairMessage, setRepairMessage] = useState<string | null>(null);

  const readWidgetConfig = useCallback(async () => {
    if (!nativeAvailable) {
      setWidgetConfig(null);
      return;
    }
    try {
      setWidgetConfig(await monitoringBridge.getWidgetConfiguration());
    } catch {
      setWidgetConfig(null);
    }
  }, []);

  const widgetCheck = useCallback((config: WidgetConfig | null): DiagnosticResult => {
    if (!nativeAvailable) {
      return {
        id: 'widget-sync',
        label: 'Widget sync',
        status: 'unknown',
        detail: 'Native module not available in this build.',
      };
    }
    const nativeUrl =
      typeof config?.gatewayUrl === 'string'
        ? config.gatewayUrl.trim().replace(/\/+$/, '')
        : null;
    const sessionUrl = gatewayUrl
      ? gatewayUrl.trim().replace(/\/+$/, '')
      : null;
    if (!config?.credentialsConfigured) {
      return {
        id: 'widget-sync',
        label: 'Widget sync',
        status: 'failed',
        detail:
          'No native credentials configured. Open Settings → Sync widget now.',
      };
    }
    if (nativeUrl && sessionUrl && nativeUrl !== sessionUrl) {
      return {
        id: 'widget-sync',
        label: 'Widget sync',
        status: 'failed',
        detail: `Native URL differs from the app session (${nativeUrl} vs ${sessionUrl}). Repair it in Settings.`,
      };
    }
    return {
      id: 'widget-sync',
      label: 'Widget sync',
      status: 'ok',
      detail: `Native URL matches; background worker ${
        config.backgroundModeEnabled ? 'enabled' : 'disabled'
      }.`,
    };
  }, [gatewayUrl]);

  const runChecks = useCallback(async () => {
    setRunning(true);
    setRunError(null);
    try {
      const provider = getMobileTokenProvider();
      const collected: DiagnosticResult[] = [];
      if (gatewayUrl) {
        collected.push(await checkGatewayReachability(gatewayUrl));
      } else {
        collected.push({
          id: 'gateway-reachability',
          label: 'Gateway reachability',
          status: 'unknown',
          detail: 'No gateway URL configured.',
        });
      }
      collected.push(
        await checkAuthStatus({
          api: getApi(),
          accessExpiryMs: provider?.getAccessExpiry() ?? null,
          hasCredentials: provider?.hasCredentials() ?? false,
        }),
      );
      collected.push(await checkNativeService());
      let config: WidgetConfig | null = null;
      if (nativeAvailable) {
        try {
          config = await monitoringBridge.getWidgetConfiguration();
          setWidgetConfig(config);
        } catch {
          config = null;
        }
      }
      collected.push(widgetCheck(config));
      collected.push(...(await checkNodeInventory(getApi())));
      setResults(collected);
    } catch (error) {
      setRunError(
        error instanceof Error ? error.message : 'Diagnostics run failed.',
      );
    } finally {
      setRunning(false);
    }
  }, [gatewayUrl, widgetCheck]);

  const runRefreshWidget = useCallback(async () => {
    setRunning(true);
    try {
      const result = await refreshWidgetNow();
      setResults((current) => [
        ...current.filter((item) => item.id !== 'refresh-widget'),
        result,
      ]);
    } finally {
      setRunning(false);
    }
  }, []);

  const runRepairWidget = useCallback(async () => {
    if (!nativeAvailable) {
      return;
    }
    setRunning(true);
    setRepairMessage(null);
    try {
      const stored = await auth.loadStoredSession();
      if (!stored) {
        setRepairMessage('No stored session — connect in Settings first.');
        return;
      }
      const sync = await syncNativeConfiguration(stored, { force: true });
      if (!sync.updated) {
        setRepairMessage(sync.reason ?? 'Native configuration was not updated.');
        return;
      }
      await monitoringBridge.refreshWidget();
      await readWidgetConfig();
      setRepairMessage(
        'Configuration repaired and a widget refresh was requested.',
      );
    } catch (error) {
      setRepairMessage(
        error instanceof Error ? error.message : 'Repair failed.',
      );
    } finally {
      setRunning(false);
    }
  }, [readWidgetConfig]);

  useEffect(() => {
    void runChecks();
    void readWidgetConfig();
    if (nativeAvailable) {
      monitoringBridge
        .getMonitoringStatus()
        .then(setNativeStatus)
        .catch(() => {
          setNativeStatus(null);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const nativeUrlMismatch =
    nativeAvailable &&
    gatewayUrl !== null &&
    typeof widgetConfig?.gatewayUrl === 'string' &&
    widgetConfig.gatewayUrl.trim().replace(/\/+$/, '') !==
      gatewayUrl.trim().replace(/\/+$/, '');

  return (
    <Screen
      title="Diagnostics"
      subtitle="Verify the gateway, auth and widget pipeline"
      onBack={() => {
        navigation.goBack();
      }}
    >
      <View style={styles.actionRow}>
        <ActionButton
          icon={ShieldCheck}
          label={running ? 'Running…' : 'Run checks'}
          primary
          disabled={running}
          onPress={() => {
            void runChecks();
          }}
          testID="diagnostics-run"
        />
        <ActionButton
          icon={RefreshCw}
          label="Refresh widget"
          disabled={running || !connected}
          onPress={() => {
            void runRefreshWidget();
          }}
          testID="diagnostics-refresh-widget"
        />
        <ActionButton
          icon={Wrench}
          label="Repair widget"
          disabled={running || !connected || !nativeAvailable}
          onPress={() => {
            void runRepairWidget();
          }}
          testID="diagnostics-repair-widget"
        />
      </View>

      <SectionHeader title="Checks" icon={Activity} />
      {results.length === 0 && !running ? (
        <Text style={styles.meta}>No results yet — run the checks above.</Text>
      ) : (
        <View style={[glassCard, styles.card]} testID="diagnostics-results">
          {results.map((result) => (
            <View key={result.id} style={styles.resultRow}>
              <View style={styles.resultHeaderRow}>
                <Tag
                  label={result.status}
                  severity={
                    result.status === 'ok'
                      ? 'healthy'
                      : result.status === 'failed'
                        ? 'critical'
                        : 'unknown'
                  }
                />
                <Text style={styles.resultLabel}>{result.label}</Text>
                {result.status === 'ok' ? (
                  <CheckCircle2
                    size={14}
                    color={palette.status.healthy}
                    strokeWidth={2}
                  />
                ) : result.status === 'failed' ? (
                  <AlertTriangle
                    size={14}
                    color={palette.status.critical}
                    strokeWidth={2}
                  />
                ) : null}
              </View>
              <Text style={styles.resultDetail}>{result.detail}</Text>
            </View>
          ))}
          {running ? <Text style={styles.meta}>Running checks…</Text> : null}
          {runError ? <Text style={styles.errorText}>{runError}</Text> : null}
        </View>
      )}

      <SectionHeader title="Widget pipeline" icon={Smartphone} />
      <View style={[glassCard, styles.card]} testID="diagnostics-widget">
        <View style={styles.kvRow}>
          <Text style={styles.kvLabel}>Native URL</Text>
          <Text style={styles.kvValue} numberOfLines={1}>
            {widgetConfig?.gatewayUrl ?? 'not configured'}
          </Text>
        </View>
        <View style={styles.kvRow}>
          <Text style={styles.kvLabel}>Credentials</Text>
          <Tag
            label={
              widgetConfig?.credentialsConfigured ? 'configured' : 'missing'
            }
            severity={
              widgetConfig?.credentialsConfigured ? 'healthy' : 'critical'
            }
          />
        </View>
        <View style={styles.kvRow}>
          <Text style={styles.kvLabel}>Background worker</Text>
          <Chip
            label={widgetConfig?.backgroundModeEnabled ? 'enabled' : 'disabled'}
            tone={widgetConfig?.backgroundModeEnabled ? 'accent' : 'neutral'}
          />
        </View>
        {nativeUrlMismatch ? (
          <Text style={styles.warningText}>
            The native service/widget URL differs from the app session. Use
            “Repair widget” or Settings → Sync widget now.
          </Text>
        ) : null}
        {repairMessage ? (
          <Text style={styles.meta}>{repairMessage}</Text>
        ) : null}
        <Text style={styles.meta}>
          The widget renders only validated overview snapshots persisted by the
          native layer; this screen never reads or displays credentials.
        </Text>
      </View>

      <SectionHeader title="Last errors" icon={AlertTriangle} />
      <View style={[glassCard, styles.card]} testID="diagnostics-errors">
        <Text style={styles.meta}>
          Native service: {nativeStatus?.lastError ?? 'no error reported'}
        </Text>
        <Text style={styles.meta}>
          App session: {sessionError ?? 'no error reported'}
        </Text>
        {!nativeAvailable ? <Chip label="native module not available" /> : null}
      </View>

      <SectionHeader title="About" icon={Info} />
      <View style={[glassCard, styles.card]}>
        <Text style={styles.meta}>
          Reachability probes the unauthenticated /api/v1/health route. The auth
          check performs a real authenticated request, so “ok” means the stored
          credential and current token actually work. Agent and schema versions
          come from each node's latest snapshot.
        </Text>
      </View>
    </Screen>
  );
}

function ActionButton({
  icon: IconComponent,
  label,
  primary = false,
  disabled,
  onPress,
  testID,
}: {
  icon: LucideIcon;
  label: string;
  primary?: boolean;
  disabled: boolean;
  onPress: () => void;
  testID: string;
}): React.JSX.Element {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={[
        primary ? styles.primaryButton : styles.secondaryButton,
        disabled ? styles.disabled : null,
      ]}
      testID={testID}
    >
      <IconComponent
        size={iconSize.sm}
        color={primary ? palette.bg.base : palette.accent.primary}
        strokeWidth={2}
      />
      <Text
        style={primary ? styles.primaryButtonLabel : styles.secondaryButtonLabel}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  actionRow: {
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
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    backgroundColor: palette.bg.surface,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    borderRadius: radius.button,
    minHeight: layout.touchTarget,
    paddingHorizontal: spacing.md,
  },
  disabled: {
    opacity: 0.5,
  },
  primaryButtonLabel: {
    ...type.bodyStrong,
    color: palette.bg.base,
    fontSize: 13,
  },
  secondaryButtonLabel: {
    ...type.bodyStrong,
    color: palette.accent.primary,
    fontSize: 13,
  },
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  resultRow: {
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
    paddingBottom: spacing.md,
  },
  resultHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  resultLabel: {
    ...type.bodyStrong,
    flex: 1,
  },
  resultDetail: {
    ...type.caption,
    lineHeight: 18,
  },
  kvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    minHeight: 24,
  },
  kvLabel: {
    ...type.caption,
  },
  kvValue: {
    ...type.bodyStrong,
    fontSize: 12,
    flex: 1,
    textAlign: 'right',
  },
  warningText: {
    ...type.caption,
    color: palette.status.warning,
  },
  meta: {
    ...type.caption,
    lineHeight: 18,
  },
  errorText: {
    ...type.caption,
    color: palette.status.critical,
  },
});
