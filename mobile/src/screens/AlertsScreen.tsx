/**
 * AlertsScreen — open/all filter; rows pair the severity color with the
 * severity word (never color-only), rule, node, opened/resolved times.
 */

import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { describeApiError } from '../api/client';
import { ageSeconds, formatAge, parseTimestamp } from '../domain/format';
import { alertSeverityColor } from '../domain/status';
import type { Alert } from '../domain/types';
import { useAlerts } from '../hooks/useAlerts';
import { useNow } from '../hooks/useNow';
import type { MoreScreenProps } from '../navigation';
import { AlertRow } from './OverviewScreen';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { Screen } from '../components/Screen';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

type Filter = 'open' | 'all';

export function AlertsScreen(): React.JSX.Element {
  const navigation = useNavigation<MoreScreenProps<'Alerts'>['navigation']>();
  const nowMs = useNow(10_000);
  const connected = useSession((state) => state.connected);
  const [filter, setFilter] = useState<Filter>('open');
  const alerts = useAlerts(filter);

  const rows = alerts.data?.alerts ?? [];
  const openCount = rows.filter((alert) => alert.state !== 'resolved').length;

  let body: React.ReactNode;
  if (!connected) {
    body = (
      <EmptyState
        title="No gateway connected"
        message="Connect to a gateway in Settings to see alerts."
        actionLabel="Open Settings"
        onAction={() => {
          navigation.navigate('More', { screen: 'Settings' });
        }}
        testID="alerts-disconnected"
      />
    );
  } else if (alerts.isPending && !alerts.data) {
    body = <LoadingSkeleton rows={4} testID="alerts-skeleton" />;
  } else if (alerts.isError) {
    body = (
      <ErrorState
        message={describeApiError(alerts.error)}
        onRetry={() => {
          void alerts.refetch();
        }}
        testID="alerts-error"
      />
    );
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        title={filter === 'open' ? 'No open alerts' : 'No alerts recorded'}
        message={
          filter === 'open'
            ? 'All clear. The gateway evaluates alert rules on every accepted telemetry payload.'
            : 'No alert has fired yet. Rules are evaluated gateway-side.'
        }
        testID="alerts-empty"
      />
    );
  } else {
    body = (
      <>
        {filter === 'open' ? (
          <Text style={styles.countNote}>
            {openCount} open alert{openCount === 1 ? '' : 's'}
          </Text>
        ) : null}
        <View style={[glassCard, styles.card]} testID="alerts-list">
          {rows.map((alert) => (
            <View key={alert.id} style={styles.alertBlock}>
              <AlertRow alert={alert} nowMs={nowMs} />
              <ResolvedNote alert={alert} />
            </View>
          ))}
        </View>
      </>
    );
  }

  return (
    <Screen
      title="Alerts"
      onBack={() => {
        navigation.goBack();
      }}
    >
      {connected ? (
        <View style={styles.filterRow} testID="alerts-filter">
          {(['open', 'all'] as const).map((value) => (
            <TouchableOpacity
              key={value}
              accessibilityRole="button"
              accessibilityLabel={`${value === 'open' ? 'Open' : 'All'} alerts`}
              onPress={() => {
                setFilter(value);
              }}
              style={[
                styles.filterOption,
                filter === value ? styles.filterOptionActive : null,
              ]}
            >
              <Text
                style={[
                  styles.filterLabel,
                  filter === value ? styles.filterLabelActive : null,
                ]}
              >
                {value === 'open' ? 'Open' : 'All'}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}
      {body}
    </Screen>
  );
}

function ResolvedNote({ alert }: { alert: Alert }): React.JSX.Element | null {
  if (alert.state !== 'resolved') {
    return null;
  }
  const resolvedAtMs = parseTimestamp(alert.resolved_at);
  return (
    <Text style={styles.resolvedNote}>
      Resolved{' '}
      {resolvedAtMs === null
        ? 'at an unknown time'
        : formatAge(ageSeconds(resolvedAtMs, Date.now()))}
      .
    </Text>
  );
}

const styles = StyleSheet.create({
  filterRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  filterOption: {
    flex: 1,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    minHeight: layout.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterOptionActive: {
    borderColor: palette.accent.primary,
  },
  filterLabel: {
    ...type.body,
    color: palette.text.secondary,
    fontWeight: '600',
    fontSize: 14,
  },
  filterLabelActive: {
    color: palette.accent.primary,
  },
  countNote: {
    ...type.caption,
  },
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  alertBlock: {
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
    paddingBottom: spacing.md,
  },
  resolvedNote: {
    ...type.caption,
    color: palette.status.healthy,
  },
});
