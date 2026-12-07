/**
 * OverviewScreen — the infrastructure command centre: brand + overall health,
 * online/offline/alert summary, gateway connection, both machine cards, swarm
 * strip and open-alert preview. Everything is live REST data with honest
 * freshness; null metrics are "n/a".
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import {
  Activity,
  Bell,
  Server,
  ServerOff,
  Wifi,
} from 'lucide-react-native';
import { describeApiError } from '../api/client';
import {
  ageSeconds,
  formatAge,
  parseTimestamp,
} from '../domain/format';
import { alertSeverityColor } from '../domain/status';
import type { Alert, OverviewNode } from '../domain/types';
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
import { SummaryTile } from '../components/SummaryTile';
import { Tag } from '../components/Tag';
import { useSession } from '../state/session';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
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
      <EmptyState
        title="No gateway connected"
        message="Add your gateway URL and client credential in Settings. The Homelab Monitor credential is created on the gateway host with the admin CLI."
        actionLabel="Open Settings"
        onAction={openSettings}
        testID="overview-onboarding"
      />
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
        <CommandHero
          nodes={data.nodes}
          openAlerts={alertsQuery.data?.alerts.length ?? 0}
          receivedAtMs={overview.dataUpdatedAt}
          nowMs={nowMs}
        />
        <SummaryRow nodes={data.nodes} openAlerts={alertsQuery.data?.alerts.length ?? 0} />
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
      {sessionError ? (
        <SessionErrorBanner
          message={sessionError}
          onOpenSettings={openSettings}
        />
      ) : null}
      {body}
    </Screen>
  );
}

// ---------------------------------------------------------------------------
// Command centre hero
// ---------------------------------------------------------------------------

function CommandHero({
  nodes,
  openAlerts,
  receivedAtMs,
  nowMs,
}: {
  nodes: OverviewNode[];
  openAlerts: number;
  receivedAtMs: number;
  nowMs: number;
}): React.JSX.Element {
  const online = nodes.filter(isOnline).length;
  const total = nodes.length;
  const anyOffline = nodes.some((node) => node.status === 'offline');
  const severity =
    total === 0
      ? 'unknown'
      : online === 0
        ? 'critical'
        : anyOffline || openAlerts > 0
          ? 'warning'
          : 'healthy';
  const statusWord =
    severity === 'healthy'
      ? 'All systems operational'
      : severity === 'critical'
        ? 'Infrastructure unavailable'
        : severity === 'warning'
          ? 'Attention needed'
          : 'Waiting for data';

  return (
    <View style={[glassCard, styles.hero]} testID="overview-hero">
      <View style={styles.heroTop}>
        <View style={styles.brandMark}>
          <Activity
            size={iconSize.lg}
            color={palette.accent.primary}
            strokeWidth={2}
          />
        </View>
        <View style={styles.heroTitleBlock}>
          <Text style={styles.heroEyebrow}>HOMELAB MONITOR</Text>
          <Text style={styles.heroTitle}>Infrastructure</Text>
        </View>
        <Tag
          label={
            severity === 'healthy'
              ? 'healthy'
              : severity === 'critical'
                ? 'critical'
                : severity === 'warning'
                  ? 'degraded'
                  : 'unknown'
          }
          severity={
            severity === 'healthy'
              ? 'healthy'
              : severity === 'critical'
                ? 'critical'
                : severity === 'warning'
                  ? 'warning'
                  : 'unknown'
          }
        />
      </View>
      <Text style={styles.heroStatus}>{statusWord}</Text>
      <View style={styles.heroMetaRow}>
        <Text style={styles.heroMeta}>
          {online}/{total} machines online
        </Text>
        <Text style={styles.heroMetaDot}>·</Text>
        <Text style={styles.heroMeta}>
          {openAlerts} open alert{openAlerts === 1 ? '' : 's'}
        </Text>
        <Text style={styles.heroMetaDot}>·</Text>
        <FreshnessChip receivedAtMs={receivedAtMs} nowMs={nowMs} />
      </View>
    </View>
  );
}

function SummaryRow({
  nodes,
  openAlerts,
}: {
  nodes: OverviewNode[];
  openAlerts: number;
}): React.JSX.Element {
  const online = nodes.filter(isOnline).length;
  const offline = nodes.filter((node) => node.status === 'offline').length;
  return (
    <View style={styles.summaryRow}>
      <SummaryTile
        icon={Server}
        label="Machines"
        value={String(nodes.length)}
        tone="accent"
      />
      <SummaryTile
        icon={Wifi}
        label="Online"
        value={String(online)}
        tone={online === nodes.length && nodes.length > 0 ? 'healthy' : 'warning'}
      />
      <SummaryTile
        icon={ServerOff}
        label="Offline"
        value={String(offline)}
        tone={offline > 0 ? 'critical' : 'neutral'}
      />
      <SummaryTile
        icon={Bell}
        label="Alerts"
        value={String(openAlerts)}
        tone={openAlerts > 0 ? 'warning' : 'healthy'}
      />
    </View>
  );
}

function isOnline(node: OverviewNode): boolean {
  return (
    (node.status === 'online' || node.status === 'degraded') &&
    node.freshness !== 'stale'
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
        <View style={styles.gatewayIcon}>
          <Wifi
            size={iconSize.md}
            color={
              reachable ? palette.status.healthy : palette.status.critical
            }
            strokeWidth={2}
          />
        </View>
        <View style={styles.gatewayText}>
          <Text style={styles.gatewayLabel}>
            {reachable ? 'Gateway reachable' : 'Gateway unreachable'}
          </Text>
          {gatewayUrl ? (
            <Text style={styles.gatewayUrl} numberOfLines={1}>
              {gatewayUrl}
            </Text>
          ) : null}
        </View>
        <FreshnessChip receivedAtMs={receivedAtMs} nowMs={nowMs} />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Docker cluster strip
// ---------------------------------------------------------------------------

function ClusterStrip({
  data,
}: {
  data: NonNullable<ReturnType<typeof useOverview>['data']>;
}): React.JSX.Element {
  const cluster = data.cluster;
  const swarmActive = cluster.swarm === true;
  const nodeCount = cluster.node_count ?? data.nodes.length;
  const ready = cluster.nodes_ready;
  const allReady = ready !== null && ready >= nodeCount;

  return (
    <View>
      <SectionHeader title="Docker Swarm" icon={Activity} />
      <View style={styles.stripRow}>
        {!swarmActive ? (
          <Chip
            label={cluster.swarm === false ? 'No swarm reported' : 'Swarm unknown'}
          />
        ) : (
          <>
            <Chip
              label={`Swarm · ${nodeCount} node${nodeCount === 1 ? '' : 's'}`}
              tone="accent"
            />
            <Chip
              label={`${cluster.manager_count ?? 0} manager${
                (cluster.manager_count ?? 0) === 1 ? '' : 's'
              }`}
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
// Ollama badge
// ---------------------------------------------------------------------------

function OllamaBadge({
  data,
}: {
  data: NonNullable<ReturnType<typeof useOverview>['data']>;
}): React.JSX.Element | null {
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
        icon={Bell}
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
      <StatusDot
        color={alertSeverityColor(alert.severity)}
        label={`Severity ${alert.severity ?? 'unknown'}`}
        size={8}
      />
      <View style={styles.alertTextColumn}>
        <Text style={styles.alertRule} numberOfLines={1}>
          {alert.rule}
        </Text>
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
  hero: {
    padding: layout.cardPadding,
    gap: spacing.sm,
    overflow: 'hidden',
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  brandMark: {
    width: 40,
    height: 40,
    borderRadius: radius.inner,
    backgroundColor: palette.accent.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitleBlock: {
    flex: 1,
    gap: 1,
  },
  heroEyebrow: {
    ...type.eyebrow,
    fontSize: 9,
  },
  heroTitle: {
    ...type.bodyStrong,
    fontSize: 18,
    letterSpacing: -0.2,
  },
  heroStatus: {
    ...type.body,
    color: palette.text.secondary,
  },
  heroMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  heroMeta: {
    ...type.caption,
    fontSize: 11,
  },
  heroMetaDot: {
    ...type.caption,
    color: palette.text.muted,
  },
  summaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  gatewayCard: {
    padding: layout.cardPadding,
  },
  gatewayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  gatewayIcon: {
    width: 32,
    height: 32,
    borderRadius: radius.chip,
    backgroundColor: palette.bg.elevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gatewayText: {
    flex: 1,
    gap: 1,
  },
  gatewayLabel: {
    ...type.bodyStrong,
    fontSize: 14,
  },
  gatewayUrl: {
    ...type.caption,
    fontSize: 11,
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
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  alertTextColumn: {
    flex: 1,
    gap: 2,
  },
  alertRule: {
    ...type.bodyStrong,
    flex: 1,
  },
  meta: {
    ...type.caption,
  },
  viewAll: {
    ...type.bodyStrong,
    color: palette.accent.primary,
    fontSize: 13,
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
