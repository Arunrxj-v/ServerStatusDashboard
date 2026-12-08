import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  Bell,
  Cpu,
  MemoryStick,
  RefreshCw,
  Server,
  ShieldCheck,
  Thermometer,
  Wifi,
} from 'lucide-react';
import { api } from '../api/client';
import type { OverviewNode } from '../api/types';
import { useAlerts, useHealth, useOverview } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { formatAge, formatClock, formatPercent, formatRate, formatUptime, parseTimestamp } from '../lib/format';
import { downsampleSeries, mergeNetworkSamples, mergeNodeSamples, networkSeriesFromSamples, seriesFromSamples } from '../lib/series';
import { freshnessForNode, isNodeOnline } from '../lib/status';
import { machineDisplayName } from '../lib/machines';
import { AlertRow } from '../components/AlertRow';
import { MachineCard } from '../components/MachineCard';
import { MetricChart } from '../components/MetricChart';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  KeyValueRow,
  LoadingSkeleton,
  PageHeader,
  SectionHeader,
  StatusDot,
} from '../components/ui';

const NODE_COLORS = ['#7C9CFF', '#67E8F9'];
const CHART_MINUTES = 60;

function sortNodes(nodes: OverviewNode[]): OverviewNode[] {
  const order = ['home-server', 'hp-laptop'];
  return [...nodes].sort((a, b) => {
    const aIndex = order.indexOf(a.node_id);
    const bIndex = order.indexOf(b.node_id);
    if (aIndex === -1 && bIndex === -1) return a.node_id.localeCompare(b.node_id);
    if (aIndex === -1) return 1;
    if (bIndex === -1) return -1;
    return aIndex - bIndex;
  });
}

function StatTile({
  icon: Icon,
  label,
  value,
  caption,
  tone = 'neutral',
}: {
  icon: typeof Server;
  label: string;
  value: string;
  caption?: string;
  tone?: 'healthy' | 'warning' | 'critical' | 'neutral' | 'accent';
}): React.JSX.Element {
  const toneClass =
    tone === 'healthy'
      ? 'text-status-healthy'
      : tone === 'warning'
        ? 'text-status-warning'
        : tone === 'critical'
          ? 'text-status-critical'
          : tone === 'accent'
            ? 'text-accent'
            : 'text-ink-secondary';
  return (
    <Card className="p-4">
      <div className={`flex size-8 items-center justify-center rounded-inner bg-bg-elevated ${toneClass}`}>
        <Icon className="size-4" aria-hidden="true" />
      </div>
      <p className={`mt-3 text-2xl font-bold tracking-tight tabular-nums ${toneClass}`}>{value}</p>
      <p className="mt-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">{label}</p>
      {caption ? <p className="mt-1 truncate text-[11px] text-ink-muted">{caption}</p> : null}
    </Card>
  );
}

export function OverviewPage(): React.JSX.Element {
  const now = useNow();
  const overview = useOverview();
  const health = useHealth();
  const alerts = useAlerts('open');

  const nodes = useMemo(() => sortNodes(overview.data?.nodes ?? []), [overview.data?.nodes]);
  const nodeIds = nodes.map((node) => node.node_id);
  const fetchedAt = overview.dataUpdatedAt || now;

  const cpuQueries = useQueries({
    queries: nodeIds.map((nodeId) => ({
      queryKey: ['history', 'cpu', nodeId, CHART_MINUTES],
      queryFn: () => api.getHistoryCpu(nodeId, CHART_MINUTES),
      staleTime: 30_000,
      refetchInterval: 60_000,
    })),
  });
  const memoryQueries = useQueries({
    queries: nodeIds.map((nodeId) => ({
      queryKey: ['history', 'memory', nodeId, CHART_MINUTES],
      queryFn: () => api.getHistoryMemory(nodeId, CHART_MINUTES),
      staleTime: 30_000,
      refetchInterval: 60_000,
    })),
  });
  const networkQueries = useQueries({
    queries: nodeIds.map((nodeId) => ({
      queryKey: ['history', 'network', nodeId, CHART_MINUTES],
      queryFn: () => api.getHistoryNetwork(nodeId, CHART_MINUTES),
      staleTime: 30_000,
      refetchInterval: 60_000,
    })),
  });

  const cpuData = useMemo(
    () =>
      mergeNodeSamples(
        Object.fromEntries(
          nodeIds.map((nodeId, index) => [
            nodeId,
            downsampleSeries(seriesFromSamples(cpuQueries[index]?.data?.samples ?? []), ['v']),
          ]),
        ),
      ),
    [cpuQueries, nodeIds],
  );
  const memoryData = useMemo(
    () =>
      mergeNodeSamples(
        Object.fromEntries(
          nodeIds.map((nodeId, index) => [
            nodeId,
            downsampleSeries(seriesFromSamples(memoryQueries[index]?.data?.samples ?? []), ['v']),
          ]),
        ),
      ),
    [memoryQueries, nodeIds],
  );
  const networkData = useMemo(
    () =>
      mergeNetworkSamples(
        Object.fromEntries(
          nodeIds.map((nodeId, index) => [
            nodeId,
            downsampleSeries(networkSeriesFromSamples(networkQueries[index]?.data?.samples ?? []), ['rx', 'tx']),
          ]),
        ),
      ),
    [networkQueries, nodeIds],
  );

  if (overview.isPending && !overview.data) {
    return (
      <div>
        <PageHeader title="Overview" subtitle="Loading the infrastructure command centre…" />
        <div className="grid gap-4 md:grid-cols-2">
          <LoadingSkeleton rows={4} />
          <LoadingSkeleton rows={4} />
        </div>
      </div>
    );
  }

  if (overview.isError) {
    return (
      <div>
        <PageHeader title="Overview" subtitle="Live infrastructure command centre" />
        <ErrorState
          message={overview.error.message}
          onRetry={() => {
            void overview.refetch();
          }}
        />
      </div>
    );
  }

  if (!overview.data) {
    return (
      <div>
        <PageHeader title="Overview" />
        <EmptyState title="No overview data" message="The gateway returned no overview payload." />
      </div>
    );
  }

  const effectiveNodes = nodes.map((node) => ({
    node,
    freshness: freshnessForNode(node, fetchedAt, now),
  }));
  const online = effectiveNodes.filter(({ node, freshness }) =>
    isNodeOnline({ status: node.status, freshness }),
  ).length;
  const offline = effectiveNodes.filter(
    ({ node, freshness }) => freshness === 'offline' || node.status === 'offline',
  ).length;
  const delayed = effectiveNodes.filter(
    ({ node, freshness }) => freshness === 'delayed' || (node.status === 'delayed' && freshness !== 'stale'),
  ).length;
  const allLive =
    nodes.length > 0 &&
    effectiveNodes.every(({ node, freshness }) => node.status === 'online' && freshness === 'live');
  const alertsPending = alerts.isPending;
  const alertsFailed = alerts.isError;
  const openAlerts = alertsPending || alertsFailed ? null : (alerts.data?.alerts.length ?? 0);
  const gatewayUp = !health.isError && Boolean(health.data);
  const gatewayPending = health.isPending;
  const overallTone =
    gatewayPending
      ? 'neutral'
      : !gatewayUp || (nodes.length > 0 && offline === nodes.length)
        ? 'critical'
        : nodes.length === 0
          ? 'neutral'
          : offline > 0 || delayed > 0 || alertsFailed || (openAlerts ?? 0) > 0 || !allLive
            ? 'warning'
            : 'healthy';
  const overallWord =
    gatewayPending
      ? 'Checking gateway'
      : overallTone === 'healthy'
        ? 'All systems operational'
        : overallTone === 'critical'
          ? gatewayUp
            ? 'Infrastructure unavailable'
            : 'Gateway unreachable'
          : overallTone === 'warning'
            ? 'Attention needed'
            : 'Waiting for telemetry';
  const lastSync = formatClock(overview.data.gateway_time);
  const latestTelemetry = nodes
    .map((node) => parseTimestamp(node.last_telemetry_at))
    .filter((value): value is number => value !== null)
    .sort((a, b) => b - a)[0];

  const chartsLoading =
    cpuQueries.some((query) => query.isPending) ||
    memoryQueries.some((query) => query.isPending) ||
    networkQueries.some((query) => query.isPending);
  const chartsError =
    cpuQueries.find((query) => query.isError)?.error?.message ||
    memoryQueries.find((query) => query.isError)?.error?.message ||
    networkQueries.find((query) => query.isError)?.error?.message ||
    null;
  const retryCharts = () => {
    for (const query of [...cpuQueries, ...memoryQueries, ...networkQueries]) {
      if (query.isError) void query.refetch();
    }
  };

  const chartSeries = nodeIds.map((nodeId, index) => ({
    key: nodeId,
    label: machineDisplayName(nodeId, nodes.find((node) => node.node_id === nodeId)?.hostname),
    color: NODE_COLORS[index % NODE_COLORS.length],
  }));

  return (
    <div>
      <PageHeader
        title="Overview"
        subtitle="Live command centre for both monitored machines."
        eyebrow="Infrastructure"
        actions={
          <Button
            size="sm"
            onClick={() => {
              void overview.refetch();
              void alerts.refetch();
              void health.refetch();
            }}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      <Card className="relative overflow-hidden p-5 sm:p-6">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(80%_120%_at_0%_0%,rgba(124,156,255,0.12),transparent_60%)]"
        />
        <div className="relative flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4">
            <div className="flex size-12 shrink-0 items-center justify-center rounded-inner bg-accent-soft text-accent">
              <Activity className="size-6" aria-hidden="true" />
            </div>
            <div>
              <p className="text-eyebrow font-bold uppercase text-accent">Homelab Monitor</p>
              <h2 className="mt-0.5 text-xl font-bold tracking-tight text-ink-primary">Infrastructure</h2>
              <p className="mt-1 text-sm text-ink-secondary">{overallWord}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={overallTone} dot>
              {overallTone === 'healthy' ? 'healthy' : overallTone === 'critical' ? 'critical' : overallTone === 'warning' ? 'degraded' : 'unknown'}
            </Badge>
            <Badge tone={gatewayPending ? 'neutral' : gatewayUp ? 'healthy' : 'critical'} dot>
              gateway {gatewayPending ? 'checking' : gatewayUp ? 'reachable' : 'unreachable'}
            </Badge>
            <span className="rounded-chip border border-line-subtle bg-bg-base/60 px-2 py-1 text-[10px] font-semibold text-ink-secondary">
              synced {lastSync}
            </span>
          </div>
        </div>
        <div className="relative mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line-subtle pt-4 text-xs text-ink-secondary">
          <span>
            <strong className="text-ink-primary">{online}</strong>/{nodes.length} machines online
            {delayed > 0 ? <span className="text-status-warning"> · {delayed} delayed</span> : null}
          </span>
          <span className="text-ink-muted">·</span>
          <span>
            {alertsPending ? (
              <span className="text-ink-secondary">alerts checking</span>
            ) : openAlerts === null ? (
              <span className="text-status-warning">alerts unavailable</span>
            ) : (
              <>
                <strong className={openAlerts > 0 ? 'text-status-warning' : 'text-ink-primary'}>{openAlerts}</strong>{' '}
                open alert{openAlerts === 1 ? '' : 's'}
              </>
            )}
          </span>
          <span className="text-ink-muted">·</span>
          <span>
            latest telemetry{' '}
            <strong className="text-ink-primary">
              {latestTelemetry ? formatAge(Math.max(0, (now - latestTelemetry) / 1000)) : 'unknown'}
            </strong>
          </span>
        </div>
      </Card>

      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile icon={Server} label="Machines" value={String(nodes.length)} tone="accent" />
        <StatTile
          icon={Wifi}
          label="Online"
          value={String(online)}
          tone={online === nodes.length && nodes.length > 0 ? 'healthy' : 'warning'}
        />
        <StatTile icon={ShieldCheck} label="Offline" value={String(offline)} tone={offline > 0 ? 'critical' : 'neutral'} />
        <StatTile
          icon={Bell}
          label="Open alerts"
          value={alertsPending ? '…' : openAlerts === null ? 'n/a' : String(openAlerts)}
          tone={alertsPending || openAlerts === null ? 'neutral' : openAlerts > 0 ? 'warning' : 'healthy'}
        />
      </div>

      <section className="mt-7" aria-labelledby="machines-heading">
        <SectionHeader
          title="Machines"
          icon={Server}
          right={<span className="text-[11px] text-ink-secondary">Click a card for full telemetry</span>}
        />
        <h2 id="machines-heading" className="sr-only">
          Monitored machines
        </h2>
        {nodes.length === 0 ? (
          <EmptyState
            title="No nodes registered"
            message="The gateway has not received telemetry from any agent yet."
          />
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {nodes.map((node) => (
              <MachineCard key={node.node_id} node={node} fetchedAt={fetchedAt} now={now} />
            ))}
          </div>
        )}
      </section>

      <div className="mt-7 grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <section aria-labelledby="trends-heading">
          <SectionHeader
            title="Resource trends"
            icon={Activity}
            right={<span className="text-[11px] text-ink-secondary">last hour · 10 s samples</span>}
          />
          <h2 id="trends-heading" className="sr-only">
            Resource trends
          </h2>
          <div className="space-y-4">
            <Card className="p-4 sm:p-5">
              <div className="mb-2 flex items-center gap-2">
                <Cpu className="size-4 text-ink-muted" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">CPU utilization</h3>
              </div>
              {chartsLoading ? (
                <LoadingSkeleton rows={2} />
              ) : chartsError ? (
                <ErrorState message={chartsError} onRetry={retryCharts} />
              ) : (
                <MetricChart
                  data={cpuData}
                  series={chartSeries}
                  rangeMinutes={CHART_MINUTES}
                  yDomain={[0, 100]}
                  formatY={(value) => `${Math.round(value)}%`}
                  formatValue={(value) => formatPercent(value)}
                  title="CPU utilization for both machines"
                  icon={Cpu}
                />
              )}
            </Card>
            <Card className="p-4 sm:p-5">
              <div className="mb-2 flex items-center gap-2">
                <MemoryStick className="size-4 text-ink-muted" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">Memory pressure</h3>
              </div>
              {chartsLoading ? (
                <LoadingSkeleton rows={2} />
              ) : chartsError ? (
                <ErrorState message={chartsError} onRetry={retryCharts} />
              ) : (
                <MetricChart
                  data={memoryData}
                  series={chartSeries}
                  rangeMinutes={CHART_MINUTES}
                  yDomain={[0, 100]}
                  formatY={(value) => `${Math.round(value)}%`}
                  formatValue={(value) => formatPercent(value)}
                  title="Memory pressure for both machines"
                  icon={MemoryStick}
                />
              )}
            </Card>
            <Card className="p-4 sm:p-5">
              <div className="mb-2 flex items-center gap-2">
                <ArrowDownToLine className="size-4 text-ink-muted" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">Network throughput</h3>
              </div>
              {chartsLoading ? (
                <LoadingSkeleton rows={2} />
              ) : chartsError ? (
                <ErrorState message={chartsError} onRetry={retryCharts} />
              ) : (
                <MetricChart
                  data={networkData}
                  series={nodeIds.flatMap((nodeId, index) => [
                    {
                      key: `${nodeId}-rx`,
                      label: `${machineDisplayName(nodeId, null)} RX`,
                      color: NODE_COLORS[index % NODE_COLORS.length],
                    },
                    {
                      key: `${nodeId}-tx`,
                      label: `${machineDisplayName(nodeId, null)} TX`,
                      color: index === 0 ? '#34D399' : '#FBBF24',
                    },
                  ])}
                  rangeMinutes={CHART_MINUTES}
                  formatY={(value) => formatRate(value)}
                  formatValue={(value) => formatRate(value)}
                  title="Network throughput for both machines"
                  icon={ArrowUpFromLine}
                />
              )}
            </Card>
            <Card className="p-4 sm:p-5">
              <div className="mb-2 flex items-center gap-2">
                <Thermometer className="size-4 text-ink-muted" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">Temperature history</h3>
              </div>
              <div className="rounded-inner border border-dashed border-line-subtle p-4 text-sm leading-6 text-ink-secondary">
                The gateway does not expose temperature history. Current readings are shown on each
                machine card and detail page; no trend is invented here.
              </div>
            </Card>
          </div>
        </section>

        <aside className="space-y-4">
          <Card className="p-4 sm:p-5">
            <SectionHeader title="Infrastructure health" icon={ShieldCheck} />
            <div className="space-y-1">
              <KeyValueRow
                label="Gateway"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <StatusDot tone={gatewayUp ? 'healthy' : 'critical'} />
                    {gatewayUp ? 'reachable' : 'unreachable'}
                  </span>
                }
              />
              <KeyValueRow label="Gateway uptime" value={health.data ? formatUptime(health.data.uptime_seconds) : 'n/a'} />
              <KeyValueRow label="Agents registered" value={String(nodes.length)} />
              <KeyValueRow label="Last sync" value={lastSync} />
              <KeyValueRow
                label="Latest heartbeat"
                value={latestTelemetry ? formatAge(Math.max(0, (now - latestTelemetry) / 1000)) : 'n/a'}
              />
              <KeyValueRow
                label="Active alerts"
                value={alertsPending ? 'checking' : openAlerts === null ? 'unavailable' : String(openAlerts)}
              />
            </div>
            <p className="mt-3 text-[11px] leading-5 text-ink-muted">
              Freshness is computed from gateway receipt time. Stale telemetry is never labelled live.
            </p>
          </Card>

          <Card className="p-4 sm:p-5">
            <SectionHeader
              title="Open alerts"
              icon={Bell}
              right={
                <Link to="/alerts" className="text-xs font-semibold text-accent hover:underline">
                  View all
                </Link>
              }
            />
            {alerts.isPending ? (
              <LoadingSkeleton rows={2} />
            ) : alerts.isError ? (
              <p className="text-sm text-ink-secondary">Alerts are unavailable right now.</p>
            ) : (alerts.data?.alerts.length ?? 0) === 0 ? (
              <p className="text-sm text-ink-secondary">No open alerts.</p>
            ) : (
              <div>
                {alerts.data?.alerts.slice(0, 4).map((alert) => (
                  <AlertRow key={alert.id} alert={alert} now={now} />
                ))}
              </div>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
