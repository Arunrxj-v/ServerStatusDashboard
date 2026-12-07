/**
 * AlertsScreen — open/all filter with severity paired to a word, rule, node
 * and opened/resolved times.
 */

import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Bell, CheckCircle2, ListFilter } from 'lucide-react-native';
import { describeApiError } from '../api/client';
import { ageSeconds, formatAge, parseTimestamp } from '../domain/format';
import type { Alert } from '../domain/types';
import { useAlerts } from '../hooks/useAlerts';
import { useNow } from '../hooks/useNow';
import type { MoreScreenProps } from '../navigation';
import { AlertRow } from './OverviewScreen';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { Screen } from '../components/Screen';
import { SegmentedControl } from '../components/SegmentedControl';
import { SummaryTile } from '../components/SummaryTile';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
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
  const resolvedCount = rows.filter((alert) => alert.state === 'resolved').length;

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
        <View style={styles.summaryRow}>
          <SummaryTile
            icon={Bell}
            label="Open"
            value={String(openCount)}
            tone={openCount > 0 ? 'warning' : 'healthy'}
          />
          <SummaryTile
            icon={CheckCircle2}
            label="Resolved"
            value={String(resolvedCount)}
            tone="neutral"
          />
          <SummaryTile
            icon={ListFilter}
            label="Shown"
            value={String(rows.length)}
            tone="accent"
          />
        </View>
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
      subtitle="Gateway-side rules evaluated on accepted telemetry"
      onBack={() => {
        navigation.goBack();
      }}
    >
      {connected ? (
        <SegmentedControl<Filter>
          options={[
            { value: 'open', label: 'Open' },
            { value: 'all', label: 'All' },
          ]}
          value={filter}
          onChange={setFilter}
          label="Alert filter"
          testID="alerts-filter"
        />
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
  summaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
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
    fontSize: 11,
  },
});
