import React from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  Clock3,
  Cpu,
  MemoryStick,
  Monitor,
  Server,
  Thermometer,
} from 'lucide-react';
import type { OverviewNode } from '../api/types';
import { ageSeconds, formatAge, formatPercent, formatRate, formatTemp, formatUptime } from '../lib/format';
import { freshnessForNode, freshnessTone, severityTone, statusTone } from '../lib/status';
import { machineDisplayName, machineHostname } from '../lib/machines';
import { Badge, FreshnessChip, MetricCard, StatusDot } from './ui';
import { cn } from '../lib/cn';
import { toneText } from '../lib/tone';

function Fact({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Thermometer;
  label: string;
  value: string;
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-inner border border-line-subtle bg-bg-base px-3 py-2">
      <Icon className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[9px] font-bold uppercase tracking-[0.1em] text-ink-secondary">{label}</p>
        <p className="truncate text-xs font-semibold text-ink-primary">{value}</p>
      </div>
    </div>
  );
}

export function MachineCard({
  node,
  fetchedAt,
  now,
}: {
  node: OverviewNode;
  fetchedAt: number;
  now: number;
}): React.JSX.Element {
  const displayName = machineDisplayName(node.node_id, node.hostname);
  const hostname = machineHostname(node.node_id, node.hostname);
  const freshness = freshnessForNode(node, fetchedAt, now);
  const fTone = freshnessTone(freshness);
  const sTone =
    freshness === 'offline'
      ? 'critical'
      : freshness === 'stale'
        ? 'warning'
        : statusTone(node.status);
  const elapsedAge =
    node.age_seconds !== null
      ? node.age_seconds + Math.max(0, now - fetchedAt) / 1000
      : ageSeconds(node.last_telemetry_at, now);
  const age = formatAge(elapsedAge);
  const effectiveStatus = freshness === 'offline' ? 'offline' : freshness === 'stale' ? 'stale' : node.status;
  const statusWord = effectiveStatus === 'online' ? 'Online' : effectiveStatus;
  const gpuSummary =
    node.gpu_count > 0
      ? [
          node.gpu_model ?? 'GPU',
          formatPercent(node.gpu_utilization_percent),
          formatTemp(node.gpu_temperature_celsius),
        ].join(' · ')
      : null;

  return (
    <Link
      to={`/machines/${encodeURIComponent(node.node_id)}`}
      className="group block rounded-card border border-line-subtle bg-bg-surface p-4 shadow-card transition-colors hover:border-line-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:p-5"
    >
      <div className="flex items-center gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-inner bg-accent-soft text-accent">
          <Server className="size-5" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-bold tracking-tight text-ink-primary">{displayName}</h3>
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
            <StatusDot
              tone={sTone}
              label={`Status ${effectiveStatus}`}
              pulse={effectiveStatus === 'online' && freshness === 'live'}
            />
            <span className="truncate text-[11px] capitalize text-ink-secondary">
              {statusWord} · {hostname}
            </span>
          </div>
        </div>
        <FreshnessChip word={freshness} age={age} tone={fTone} />
        <ChevronRight
          className="size-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <MetricCard
          title="CPU"
          value={formatPercent(node.cpu_percent)}
          icon={Cpu}
          percent={node.cpu_percent}
          tone={severityTone(node.cpu_percent)}
        />
        <MetricCard
          title="RAM"
          value={formatPercent(node.memory_used_percent)}
          icon={MemoryStick}
          percent={node.memory_used_percent}
          tone={severityTone(node.memory_used_percent)}
        />
      </div>

      {gpuSummary ? (
        <div className="mt-2.5">
          <Fact icon={Monitor} label="GPU" value={gpuSummary} />
        </div>
      ) : null}

      <div className="mt-2.5 grid grid-cols-2 gap-2.5">
        <Fact icon={Thermometer} label="Temperature" value={formatTemp(node.temperature_celsius)} />
        <Fact icon={Clock3} label="Uptime" value={formatUptime(node.uptime_seconds)} />
        <Fact icon={ArrowDownToLine} label="RX" value={formatRate(node.rx_bytes_per_second)} />
        <Fact icon={ArrowUpFromLine} label="TX" value={formatRate(node.tx_bytes_per_second)} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {node.docker_node_role ? (
          <Badge tone="neutral" dot>
            docker {node.docker_node_role}
          </Badge>
        ) : null}
        {node.ollama_available ? <Badge tone="info">Ollama</Badge> : null}
        <span className={cn('ml-auto text-[10px] font-semibold', toneText[fTone])}>
          updated {age}
        </span>
      </div>
    </Link>
  );
}
