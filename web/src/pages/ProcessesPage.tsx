import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ListTree, Search } from 'lucide-react';
import { useNodeProcesses, useNodes } from '../api/queries';
import { useNow } from '../hooks/useNow';
import type { ProcessRecord } from '../api/types';
import { ageSeconds, formatBytes, formatCpuPercent, formatPercent, formatAge } from '../lib/format';
import { machineDisplayName } from '../lib/machines';
import { uniqueKeys } from '../lib/cn';
import { severityTone } from '../lib/status';
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  FreshnessChip,
  LoadingSkeleton,
  PageHeader,
  SegmentedControl,
} from '../components/ui';
import { cn } from '../lib/cn';
import { toneText } from '../lib/tone';

const PAGE_SIZE = 20;

function ProcessTable({ records }: { records: ProcessRecord[] }): React.JSX.Element {
  const keys = uniqueKeys(records, (record) => `${record.pid}-${record.name ?? ''}`);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[680px] text-left text-xs">
        <thead>
          <tr className="border-b border-line-subtle text-[10px] uppercase tracking-[0.1em] text-ink-muted">
            <th className="py-2 pr-3 font-semibold">PID</th>
            <th className="py-2 pr-3 font-semibold">Process</th>
            <th className="py-2 pr-3 font-semibold">User</th>
            <th className="py-2 pr-3 font-semibold">State</th>
            <th className="py-2 pr-3 text-right font-semibold">Threads</th>
            <th className="py-2 pr-3 text-right font-semibold">CPU</th>
            <th className="py-2 pr-3 text-right font-semibold">Memory</th>
            <th className="py-2 text-right font-semibold">RSS</th>
          </tr>
        </thead>
        <tbody>
          {records.map((record, index) => (
            <tr key={keys[index]} className="border-b border-line-subtle last:border-0">
              <td className="py-2 pr-3 font-mono text-ink-secondary">{record.pid}</td>
              <td className="max-w-[220px] truncate py-2 pr-3 font-semibold text-ink-primary">
                {record.name ?? 'unknown'}
              </td>
              <td className="max-w-[120px] truncate py-2 pr-3 text-ink-secondary">{record.username ?? 'n/a'}</td>
              <td className="py-2 pr-3 text-ink-secondary">{record.status ?? 'n/a'}</td>
              <td className="py-2 pr-3 text-right tabular-nums text-ink-secondary">
                {record.num_threads ?? 'n/a'}
              </td>
              <td className={cn('py-2 pr-3 text-right font-semibold tabular-nums', toneText[severityTone(record.cpu_percent)])}>
                {formatCpuPercent(record.cpu_percent, 0)}
              </td>
              <td className={cn('py-2 pr-3 text-right font-semibold tabular-nums', toneText[severityTone(record.memory_percent)])}>
                {formatPercent(record.memory_percent, 0)}
              </td>
              <td className="py-2 text-right tabular-nums text-ink-secondary">
                {formatBytes(record.memory_rss_bytes)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ProcessesPage(): React.JSX.Element {
  const now = useNow();
  const [searchParams, setSearchParams] = useSearchParams();
  const nodesQuery = useNodes();
  const nodes = nodesQuery.data?.nodes ?? [];
  const queryNode = searchParams.get('node');
  const [selectedNode, setSelectedNode] = useState<string | null>(queryNode);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'cpu' | 'memory'>('cpu');
  const [visible, setVisible] = useState(PAGE_SIZE);

  const effectiveNode =
    selectedNode && nodes.some((node) => node.node_id === selectedNode)
      ? selectedNode
      : nodes[0]?.node_id ?? null;

  useEffect(() => {
    if (effectiveNode && effectiveNode !== selectedNode) setSelectedNode(effectiveNode);
  }, [effectiveNode, selectedNode]);

  const processes = useNodeProcesses(effectiveNode);
  const summary = processes.data?.process_summary ?? null;
  const source = sort === 'cpu' ? summary?.top_cpu : summary?.top_memory;

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = (source ?? []).filter((record) => {
      if (!term) return true;
      return (
        (record.name ?? '').toLowerCase().includes(term) ||
        (record.username ?? '').toLowerCase().includes(term) ||
        String(record.pid).includes(term)
      );
    });
    return [...list].sort((a, b) => {
      const left = sort === 'cpu' ? a.cpu_percent : a.memory_percent;
      const right = sort === 'cpu' ? b.cpu_percent : b.memory_percent;
      return (right ?? -1) - (left ?? -1);
    });
  }, [search, sort, source]);

  useEffect(() => {
    setVisible(PAGE_SIZE);
  }, [effectiveNode, search, sort]);

  const visibleRows = rows.slice(0, visible);
  const collectedAge = ageSeconds(processes.data?.collected_at ?? null, now);

  return (
    <div>
      <PageHeader
        title="Processes"
        subtitle="Top process lists reported by the selected agent. The agent caps each list (default 30); the dashboard does not terminate processes."
        actions={
          <FreshnessChip
            word={collectedAge === null ? 'unknown' : collectedAge <= 15 ? 'live' : collectedAge <= 60 ? 'delayed' : 'stale'}
            age={formatAge(collectedAge)}
            tone={collectedAge === null ? 'neutral' : collectedAge <= 15 ? 'healthy' : 'warning'}
          />
        }
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          {nodes.map((node) => {
            const selected = node.node_id === effectiveNode;
            return (
              <button
                key={node.node_id}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setSelectedNode(node.node_id);
                  setSearchParams({ node: node.node_id }, { replace: true });
                }}
                className={cn(
                  'min-h-10 rounded-button border px-3 text-xs font-semibold transition-colors',
                  selected
                    ? 'border-accent bg-accent-soft text-accent'
                    : 'border-line-subtle bg-bg-surface text-ink-secondary hover:border-line-strong hover:text-ink-primary',
                )}
              >
                {machineDisplayName(node.node_id, node.hostname)}
              </button>
            );
          })}
          <div className="ml-auto flex items-center gap-2">
            <label className="relative flex min-h-10 min-w-[220px] items-center gap-2 rounded-button border border-line-subtle bg-bg-base px-3">
              <Search className="size-4 text-ink-muted" aria-hidden="true" />
              <span className="sr-only">Search processes</span>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search name, user or PID"
                className="w-full bg-transparent text-xs text-ink-primary placeholder:text-ink-muted focus:outline-none"
              />
            </label>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <SegmentedControl
            options={[
              { value: 'cpu', label: 'CPU' },
              { value: 'memory', label: 'Memory' },
            ]}
            value={sort}
            onChange={(value) => setSort(value)}
            label="Sort processes"
          />
          <Badge tone="neutral">
            {summary?.total_processes === null || summary?.total_processes === undefined
              ? 'process count n/a'
              : `${summary.total_processes} processes on host`}
          </Badge>
          {processes.data?.collected_at ? (
            <span className="text-[11px] text-ink-muted">collected {formatAge(collectedAge)}</span>
          ) : null}
        </div>
      </Card>

      <div className="mt-4">
        {nodesQuery.isPending && !nodesQuery.data ? (
          <LoadingSkeleton rows={4} />
        ) : nodes.length === 0 ? (
          <EmptyState title="No nodes registered" message="No agent has reported telemetry yet." />
        ) : processes.isPending && !processes.data ? (
          <LoadingSkeleton rows={4} />
        ) : processes.isError ? (
          <ErrorState message={processes.error.message} onRetry={() => void processes.refetch()} />
        ) : visibleRows.length === 0 ? (
          <EmptyState
            title={search ? 'No matching processes' : 'No process data'}
            message={
              search
                ? `Nothing matches “${search}” in this top list.`
                : 'This node has not reported a process scan yet.'
            }
          />
        ) : (
          <Card className="p-4 sm:p-5">
            <div className="mb-3 flex items-center gap-2">
              <ListTree className="size-4 text-ink-muted" aria-hidden="true" />
              <span className="text-xs font-bold uppercase tracking-[0.12em] text-ink-secondary">
                {sort === 'cpu' ? 'Top CPU' : 'Top memory'} · {rows.length} shown
              </span>
            </div>
            <ProcessTable records={visibleRows} />
            {visible < rows.length ? (
              <button
                type="button"
                onClick={() => setVisible((value) => value + PAGE_SIZE)}
                className="mt-4 min-h-11 w-full rounded-button border border-line-subtle bg-bg-elevated text-xs font-semibold text-accent hover:border-line-strong"
              >
                Show more ({visible} of {rows.length})
              </button>
            ) : (
              <p className="mt-3 text-[11px] text-ink-muted">
                Showing all {rows.length} reported processes. The agent sends only its capped top list.
              </p>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
