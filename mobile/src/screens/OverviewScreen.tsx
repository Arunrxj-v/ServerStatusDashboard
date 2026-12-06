/**
 * OverviewScreen — the dashboard: gateway status header (FreshnessChip +
 * reachable state), both machines' NodeCards, Docker cluster strip, Ollama
 * badge when any node reports it, open-alerts preview. Onboarding banner
 * (not a blocker) when no gateway connection is stored.
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { describeApiError } from '../api/client';
import {
  ageSeconds,
  formatAge,
  parseTimestamp,
} from '../domain/format';
import { alertSeverityColor } from '../domain/status';
import type { Alert } from '../domain/types';
import { useNow } from '../hooks/useNow';
import { useAlerts } from '../hooks/useAlerts';
import { useOverview } from '../hooks/useOverview';
import type { OverviewScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FreshnessChip } from '../components/FreshnessChip';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { NodeCard } from '../components/NodeCard';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { StatusDot } from '../components/StatusDot';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
  spacing,
  type,
} from '../theme/tokens';

const MAX_ALERT_PREVIEW = 3;

export function OverviewScreen(): React.JSX.Element {
  const navigation = useNavigation<OverviewScreenProps['navigation']>();
  const nowMs = useNow();

  const connected = useSession((state) => state.connected);
  const gatewayUrl = useSession((state) => state.gatewayUrl);
  const sessionError = useSession((state) => state.sessionError);

  const overview = useOverview();
  const alertsQuery = useAlerts('open');

  const openSettings = () => {
    navigation.navigate('More', { screen: 'Settings' });
  };
  const openAlerts = () => {
    navigation.navigate('More', { screen: 'Alerts' });
  };

  const headerChip = connected ? (
    <FreshnessChip
      receivedAtMs={overview.dataUpdatedAt > 0 ? overview.dataUpdatedAt : null}
      nowMs={nowMs}
      testID="overview-gateway-chip"
    />
  ) : null;

  let body: React.ReactNode;

  if (!connected) {
    body = (
      <>
        <EmptyState
          title="No gateway connected"
          message="Add your gateway URL and client credential in Settings. The Homelab Monitor credential is created on the gateway host with the admin CLI."
          actionLabel="Open Settings"
          onAction={openSettings}
          testID="overview-onboarding"
        />
      </>
    );
  } else if (overview.isPending && !overview.data) {
    body = <LoadingSkeleton rows={4} testID="overview-skeleton" />;
  } else if (overview.isError) {
    body = (
      <ErrorState
        message={describeApiError(overview.error)}
        onRetry={() => {
          void overview.refetch();
        }}
        testID="overview-error"
      />
    );
  } else {
    const data = overview.data;
    body = data ? (
      <>
        <GatewayHeader
          reachable={!overview.isError}
          gatewayUrl={gatewayUrl}
          receivedAtMs={overview.dataUpdatedAt}
          nowMs={nowMs}
        />
        {data.nodes.length === 0 ? (
          <EmptyState
            title="No nodes registered"
            message="No agent has sent telemetry to the gateway yet. Nodes appear here within seconds of their first payload."
            testID="overview-empty-nodes"
          />
        ) : (
          data.nodes.map((node) => (
            <NodeCard
              key={node.node_id}
              node={node}
              nowMs={nowMs}
              onPress={() => {
                navigation.navigate('MachineDetail', { nodeId: node.node_id });
              }}
              testID={`overview-node-${node.node_id}`}
            />
          ))
        )}
        <ClusterStrip data={data} />
        <OllamaBadge data={data} />
        <AlertsPreview
          alerts={alertsQuery.data?.alerts ?? []}
          pending={alertsQuery.isPending && connected}
          failed={alertsQuery.isError}
          nowMs={nowMs}
          onViewAll={openAlerts}
        />
      </>
    ) : null;
  }

  return (
    <Screen title="Overview" headerRight={headerChip}>
      {sessionError ? <SessionErrorBanner message={sessionError} onOpenSettings={openSettings} /> : null}
      {body}
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// Gateway header
// ---------------------------------------------------------------------------

function GatewayHeader({
  reachable,
  gatewayUrl,
  receivedAtMs,
  nowMs,
}: {
  reachable: boolean;
  gatewayUrl: string | null;
  receivedAtMs: number;
  nowMs: number;
}): React.JSX.Element {
  return (
    <View style={[glassCard, styles.gatewayCard]} testID="overview-gateway-header">
      <View style={styles.gatewayRow}>
        <StatusDot
          color={reachable ? palette.status.healthy : palette.status.critical}
          label={reachable ? 'Gateway reachable' : 'Gateway unreachable'}
        />
        <Text style={styles.gatewayLabel}>
          {reachable ? 'Gateway reachable' : 'Gateway unreachable'}
        </Text>
        <FreshnessChip receivedAtMs={receivedAtMs} nowMs={nowMs} />
      </View>
      {gatewayUrl ? (
        <Text style={styles.gatewayUrl} numberOfLines={1}>
          {gatewayUrl}
        </Text>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Docker cluster strip
// ---------------------------------------------------------------------------

function ClusterStrip({ data }: { data: NonNullable<ReturnType<typeof useOverview>['data']> }): React.JSX.Element {
  const cluster = data.cluster;
  const swarmActive = cluster.swarm === true;
  const nodeCount = cluster.node_count ?? data.nodes.length;
  const ready = cluster.nodes_ready;
  const allReady = ready !== null && ready >= nodeCount;

  return (
    <View>
      <SectionHeader title="Docker Swarm" />
      <View style={styles.stripRow}>
        {!swarmActive ? (
          <Chip
            label={cluster.swarm === false ? 'No swarm reported' : 'Swarm unknown'}
          />
        ) : (
          <>
            <Chip label={`Swarm · ${nodeCount} node${nodeCount === 1 ? '' : 's'}`} tone="accent" />
            <Chip
              label={`${cluster.manager_count ?? 0} manager${(cluster.manager_count ?? 0) === 1 ? '' : 's'}`}
            />
            {ready !== null ? (
              <Chip
                label={`Ready ${ready}/${nodeCount}`}
                tone={allReady ? 'healthy' : 'warning'}
              />
            ) : null}
          </>
        )}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Ollama badge (only when a node actually reports it)
// ---------------------------------------------------------------------------

function OllamaBadge({ data }: { data: NonNullable<ReturnType<typeof useOverview>['data']> }): React.JSX.Element | null {
  const hosts = data.nodes.filter((node) => node.ollama_available === true);
  if (hosts.length === 0) {
    return null;
  }
  return (
    <View style={styles.stripRow}>
      {hosts.map((node) => (
        <Chip
          key={node.node_id}
          label={`Ollama · ${node.hostname ?? node.node_id}`}
          tone="accent"
        />
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Alerts preview
// ---------------------------------------------------------------------------

function AlertsPreview({
  alerts,
  pending,
  failed,
  nowMs,
  onViewAll,
}: {
  alerts: Alert[];
  pending: boolean;
  failed: boolean;
  nowMs: number;
  onViewAll: () => void;
}): React.JSX.Element {
  const visible = alerts.slice(0, MAX_ALERT_PREVIEW);
  return (
    <View>
      <SectionHeader
        title="Open alerts"
        right={
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="View all alerts"
            onPress={onViewAll}
          >
            <Text style={styles.viewAll}>View all</Text>
          </TouchableOpacity>
        }
      />
      {pending ? (
        <LoadingSkeleton rows={1} rowHeight={44} />
      ) : failed ? (
        <Text style={styles.meta}>Alerts are unavailable right now.</Text>
      ) : visible.length === 0 ? (
        <Text style={styles.meta}>No open alerts.</Text>
      ) : (
        <View style={[glassCard, styles.alertsCard]}>
          {visible.map((alert) => (
            <AlertRow key={alert.id} alert={alert} nowMs={nowMs} />
          ))}
        </View>
      )}
    </View>
  );
}

export function AlertRow({
  alert,
  nowMs,
}: {
  alert: Alert;
  nowMs: number;
}): React.JSX.Element {
  const openedAtMs = parseTimestamp(alert.opened_at);
  const age = ageSeconds(openedAtMs, nowMs);
  return (
    <View style={styles.alertRow}>
      <View style={styles.alertTextColumn}>
        <View style={styles.alertTitleRow}>
          <StatusDot
            color={alertSeverityColor(alert.severity)}
            label={`Severity ${alert.severity ?? 'unknown'}`}
            size={8}
          />
          <Text style={styles.alertRule} numberOfLines={1}>
            {alert.rule}
          </Text>
        </View>
        <Text style={styles.meta}>
          {alert.node_id ?? 'cluster'} · {formatAge(age)}
          {alert.details ? ` · ${alert.details}` : ''}
        </Text>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Session error banner
// ---------------------------------------------------------------------------

function SessionErrorBanner({
  message,
  onOpenSettings,
}: {
  message: string;
  onOpenSettings: () => void;
}): React.JSX.Element {
  return (
    <View style={[glassCard, styles.banner]} testID="overview-session-error">
      <Text style={styles.bannerText}>{message}</Text>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel="Open Settings"
        onPress={onOpenSettings}
      >
        <Text style={styles.viewAll}>Open Settings</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  gatewayCard: {
    padding: layout.cardPadding,
    gap: spacing.sm,
  },
  gatewayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  gatewayLabel: {
    ...type.body,
    fontWeight: '600',
    flex: 1,
  },
  gatewayUrl: {
    ...type.caption,
  },
  stripRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  alertsCard: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  alertRow: {
    gap: spacing.xs,
  },
  alertTextColumn: {
    flex: 1,
    gap: 2,
  },
  alertTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  alertRule: {
    ...type.body,
    fontWeight: '600',
    flex: 1,
  },
  meta: {
    ...type.caption,
  },
  viewAll: {
    ...type.body,
    color: palette.accent.primary,
    fontWeight: '600',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    padding: layout.cardPadding,
    borderColor: palette.status.warning,
    borderWidth: 1,
  },
  bannerText: {
    ...type.body,
    color: palette.status.warning,
    flex: 1,
    fontSize: 13,
  },
});
