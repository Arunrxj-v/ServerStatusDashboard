/**
 * DiagnosticsScreen — on-demand checks with honest results:
 * gateway reachability (GET /api/v1/health, no auth), authentication
 * (a real authenticated GET /nodes call), native service status via the
 * bridge, agent + schema versions per node, and a truthful "Refresh widget
 * now" action. Last errors are displayed verbatim — never invented.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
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
} from '../native/MonitoringBridge';
import { getMobileTokenProvider, useSession } from '../state/session';
import type { MoreScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { Tag } from '../components/Tag';
import {
  glassCard,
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
      collected.push(...(await checkNodeInventory(getApi())));
      setResults(collected);
    } catch (error) {
      setRunError(
        error instanceof Error ? error.message : 'Diagnostics run failed.',
      );
    } finally {
      setRunning(false);
    }
  }, [gatewayUrl]);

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

  // Run once on mount; also read the native status for the error panel.
  useEffect(() => {
    void runChecks();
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

  return (
    <Screen
      title="Diagnostics"
      onBack={() => {
        navigation.goBack();
      }}
    >
      <View style={styles.actionRow}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Run diagnostics now"
          disabled={running}
          onPress={() => {
            void runChecks();
          }}
          style={[styles.primaryButton, running ? styles.buttonDisabled : null]}
          testID="diagnostics-run"
        >
          <Text style={styles.primaryButtonLabel}>
            {running ? 'Running…' : 'Run checks'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Refresh widget now"
          disabled={running || !connected}
          onPress={() => {
            void runRefreshWidget();
          }}
          style={[
            styles.secondaryButton,
            running || !connected ? styles.buttonDisabled : null,
          ]}
          testID="diagnostics-refresh-widget"
        >
          <Text style={styles.secondaryButtonLabel}>Refresh widget now</Text>
        </TouchableOpacity>
      </View>

      <SectionHeader title="Checks" />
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
              </View>
              <Text style={styles.resultDetail}>{result.detail}</Text>
            </View>
          ))}
          {running ? <Text style={styles.meta}>Running checks…</Text> : null}
          {runError ? <Text style={styles.errorText}>{runError}</Text> : null}
        </View>
      )}

      <SectionHeader title="Last errors" />
      <View style={[glassCard, styles.card]} testID="diagnostics-errors">
        <Text style={styles.meta}>
          Native service:{' '}
          {nativeStatus?.lastError ?? 'no error reported'}
        </Text>
        <Text style={styles.meta}>
          App session: {sessionError ?? 'no error reported'}
        </Text>
        {!nativeAvailable ? (
          <Chip label="native module not available" />
        ) : null}
      </View>

      <SectionHeader title="About" />
      <View style={[glassCard, styles.card]}>
        <Text style={styles.meta}>
          Reachability probes the unauthenticated /api/v1/health route. The
          auth check performs a real authenticated request, so "ok" means
          the stored credential and current token actually work. Agent and
          schema versions come from each node's latest snapshot.
        </Text>
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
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
  buttonDisabled: {
    opacity: 0.6,
  },
  primaryButtonLabel: {
    ...type.body,
    color: palette.bg.base,
    fontWeight: '600',
  },
  secondaryButtonLabel: {
    ...type.body,
    color: palette.accent.primary,
    fontWeight: '600',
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
    gap: spacing.md,
  },
  resultLabel: {
    ...type.body,
    fontWeight: '600',
    flex: 1,
  },
  resultDetail: {
    ...type.caption,
    lineHeight: 17,
  },
  meta: {
    ...type.caption,
    lineHeight: 17,
  },
  errorText: {
    ...type.caption,
    color: palette.status.critical,
  },
});
