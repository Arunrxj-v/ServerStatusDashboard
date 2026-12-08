import React, { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Activity, Cpu, MemoryStick, Network, Server } from 'lucide-react';
import { api } from '../api/client';
import { useCpuHistory, useMemoryHistory, useNetworkHistory, useNodes } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { formatPercent, formatRate } from '../lib/format';
import { machineDisplayName } from '../lib/machines';
import { downsampleSeries, mergeNodeSamples, networkSeriesFromSamples, seriesFromSamples } from '../lib/series';
import { MetricChart } from '../components/MetricChart';
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageHeader,
  SectionHeader,
  SegmentedControl,
} from '../components/ui';

const RANGES = [
  { value: '60', label: '1h' },
  { value: '360', label: '6h' },
  { value: '1440', label: '24h' },
  { value: '10080', label: '7d' },
] as const;

function NodeCharts({ nodeId, minutes }: { nodeId: string; minutes: number }): React.JSX.Element {
  const cpu = useCpuHistory(nodeId, minutes);
  const memory = useMemoryHistory(nodeId, minutes);
  const network = useNetworkHistory(nodeId, minutes);
  const actualMinutes = cpu.data?.minutes ?? minutes;

  return (
    <Card className="p-4 sm:p-5">
      <SectionHeader title={machineDisplayName(nodeId, null)} icon={Server} />
      <div className="space-y-5">
        <div>
          <div className="mb-2 flex items-center gap-2">
            <Cpu className="size-4 text-ink-muted" aria-hidden="true" />
            <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">CPU</h3>
          </div>
          {cpu.isPending ? (
            <LoadingSkeleton rows={2} />
          ) : cpu.isError ? (
            <ErrorState message={cpu.error.message} onRetry={() => void cpu.refetch()} />
          ) : (
            <MetricChart
              data={downsampleSeries(seriesFromSamples(cpu.data?.samples ?? []), ['v'])}
              series={[{ key: 'v', label: 'CPU %', color: '#7C9CFF' }]}
              rangeMinutes={actualMinutes}
              yDomain={[0, 100]}
              formatY={(value) => `${Math.round(value)}%`}
              formatValue={(value) => formatPercent(value)}
              title={`${nodeId} CPU history`}
            />
          )}
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2">
            <MemoryStick className="size-4 text-ink-muted" aria-hidden="true" />
            <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">Memory</h3>
          </div>
          {memory.isPending ? (
            <LoadingSkeleton rows={2} />
          ) : memory.isError ? (
            <ErrorState message={memory.error.message} onRetry={() => void memory.refetch()} />
          ) : (
            <MetricChart
              data={downsampleSeries(seriesFromSamples(memory.data?.samples ?? []), ['v'])}
              series={[{ key: 'v', label: 'RAM %', color: '#34D399' }]}
              rangeMinutes={actualMinutes}
              yDomain={[0, 100]}
              formatY={(value) => `${Math.round(value)}%`}
              formatValue={(value) => formatPercent(value)}
              title={`${nodeId} memory history`}
            />
          )}
        </div>
        <div>
          <div className="mb-2 flex items-center gap-2">
            <Network className="size-4 text-ink-muted" aria-hidden="true" />
            <h3 className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">Network</h3>
          </div>
          {network.isPending ? (
            <LoadingSkeleton rows={2} />
          ) : network.isError ? (
            <ErrorState message={network.error.message} onRetry={() => void network.refetch()} />
          ) : (
            <MetricChart
              data={downsampleSeries(networkSeriesFromSamples(network.data?.samples ?? []), ['rx', 'tx'])}
              series={[
                { key: 'rx', label: 'RX', color: '#7C9CFF' },
                { key: 'tx', label: 'TX', color: '#34D399' },
              ]}
              rangeMinutes={actualMinutes}
              formatY={(value) => formatRate(value)}
              formatValue={(value) => formatRate(value)}
              title={`${nodeId} network history`}
            />
          )}
        </div>
      </div>
    </Card>
  );
}

export function AnalyticsPage(): React.JSX.Element {
  const now = useNow();
  const [minutes, setMinutes] = useState(60);
  const nodesQuery = useNodes();
  const nodes = nodesQuery.data?.nodes ?? [];
  const nodeIds = nodes.map((node) => node.node_id);

  const comparison = useQueries({
    queries: nodeIds.map((nodeId) => ({
      queryKey: ['history', 'cpu', nodeId, minutes],
      queryFn: () => api.getHistoryCpu(nodeId, minutes),
      staleTime: 30_000,
      refetchInterval: 60_000,
    })),
  });

  const comparisonData = useMemo(
    () =>
      mergeNodeSamples(
        Object.fromEntries(
          nodeIds.map((nodeId, index) => [
            nodeId,
            downsampleSeries(seriesFromSamples(comparison[index]?.data?.samples ?? []), ['v']),
          ]),
        ),
      ),
    [comparison, nodeIds],
  );
  const actualMinutes = comparison.find((query) => query.data)?.data?.minutes ?? minutes;

  if (nodesQuery.isPending && !nodesQuery.data) {
    return (
      <div>
        <PageHeader title="Analytics" subtitle="Historical telemetry from the gateway" />
        <LoadingSkeleton rows={5} />
      </div>
    );
  }
  if (nodesQuery.isError) {
    return (
      <div>
        <PageHeader title="Analytics" />
        <ErrorState message={nodesQuery.error.message} onRetry={() => void nodesQuery.refetch()} />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Analytics"
        subtitle="Real historical telemetry only. The gateway stores 10-second samples and retains up to 30 days."
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          options={RANGES}
          value={String(minutes) as (typeof RANGES)[number]['value']}
          onChange={(value) => setMinutes(Number(value))}
          label="History range"
        />
        <span className="text-xs text-ink-secondary">
          Gateway returned {actualMinutes} minute{actualMinutes === 1 ? '' : 's'}
        </span>
      </div>
      {minutes === 10080 ? (
        <div className="mb-4 rounded-inner border border-status-warning/25 bg-status-warning/10 p-3 text-xs leading-5 text-status-warning">
          A 7-day request may be clamped by the gateway to its configured maximum (default 4320
          minutes / 3 days). The chart only draws samples actually returned.
        </div>
      ) : null}
      <div className="mb-4 rounded-inner border border-line-subtle bg-bg-surface p-3 text-xs leading-5 text-ink-secondary">
        Temperature and storage history are not exposed by the gateway API. Current values live on
        each machine detail page; no missing series is replaced with zero.
      </div>

      {nodes.length === 0 ? (
        <EmptyState title="No nodes registered" message="History appears after the first agent telemetry." />
      ) : (
        <div className="space-y-4">
          <Card className="p-4 sm:p-5">
            <SectionHeader title="CPU comparison" icon={Activity} />
            {comparison.some((query) => query.isPending) ? (
              <LoadingSkeleton rows={2} />
            ) : comparison.some((query) => query.isError) ? (
              <ErrorState
                message={comparison.find((query) => query.isError)?.error?.message ?? 'History is unavailable.'}
                onRetry={() => {
                  for (const query of comparison) void query.refetch();
                }}
              />
            ) : (
              <MetricChart
                data={comparisonData}
                series={nodeIds.map((nodeId, index) => ({
                  key: nodeId,
                  label: machineDisplayName(nodeId, null),
                  color: index === 0 ? '#7C9CFF' : '#67E8F9',
                }))}
                rangeMinutes={actualMinutes}
                yDomain={[0, 100]}
                formatY={(value) => `${Math.round(value)}%`}
                formatValue={(value) => formatPercent(value)}
                title="CPU comparison"
              />
            )}
          </Card>
          <div className="grid gap-4 xl:grid-cols-2">
            {nodeIds.map((nodeId) => (
              <NodeCharts key={nodeId} nodeId={nodeId} minutes={minutes} />
            ))}
          </div>
        </div>
      )}
      <p className="mt-4 text-[11px] text-ink-muted">
        Freshness is evaluated at {new Date(now).toLocaleTimeString()}. Charts never treat null
        samples as zero.
      </p>
    </div>
  );
}
