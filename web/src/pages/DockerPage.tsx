import React, { useState } from 'react';
import { Activity, Boxes, Layers, Server } from 'lucide-react';
import {
  useDockerContainers,
  useDockerNodes,
  useDockerServices,
} from '../api/queries';
import type { DockerContainerRow, DockerServiceRow } from '../api/types';
import { ageSeconds, formatAge, formatBytes, formatCpuPercent, formatReplicas } from '../lib/format';
import { machineDisplayName } from '../lib/machines';
import { containerHealthTone, dockerStateTone, freshnessForAge, type FreshnessWord } from '../lib/status';
import { uniqueKeys } from '../lib/cn';
import {
  Badge,
  Card,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageHeader,
  SectionHeader,
} from '../components/ui';
import { cn } from '../lib/cn';
import { useNow } from '../hooks/useNow';

function NodeFilter({
  nodes,
  value,
  onChange,
}: {
  nodes: Array<{ node_id: string; hostname: string | null }>;
  value: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <label className="flex items-center gap-2 text-xs text-ink-secondary">
      Machine
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-10 rounded-button border border-line-subtle bg-bg-surface px-3 text-xs font-semibold text-ink-primary focus:outline-none focus:ring-2 focus:ring-accent"
      >
        <option value="all">All machines</option>
        {nodes.map((node) => (
          <option key={node.node_id} value={node.node_id}>
            {machineDisplayName(node.node_id, node.hostname)}
          </option>
        ))}
      </select>
    </label>
  );
}

function dockerFreshness(
  server: FreshnessWord | string | null,
  receivedAt: string | null,
  now: number,
): FreshnessWord {
  const derived = freshnessForAge(ageSeconds(receivedAt, now), 'online');
  const rank: Record<string, number> = { live: 0, delayed: 1, stale: 2, offline: 3, unknown: 4 };
  const serverWord = server === 'live' || server === 'delayed' || server === 'stale' ? server : 'unknown';
  return rank[serverWord] >= rank[derived] ? serverWord : derived;
}

function ServiceRow({ service, receivedAt, now }: { service: DockerServiceRow; receivedAt: string | null; now: number }): React.JSX.Element {
  return (
    <div className="border-b border-line-subtle py-3 last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink-primary">{service.name ?? 'service'}</p>
          <p className="truncate text-xs text-ink-secondary">
            {service.image ?? 'image n/a'}
            {service.mode ? ` · ${service.mode}` : ''}
          </p>
        </div>
        <Badge tone={service.degraded ? 'warning' : 'healthy'} dot>
          {formatReplicas(service.running_replicas, service.desired_replicas)} replicas
        </Badge>
      </div>
      <p className="mt-1 text-[11px] text-ink-muted">
        reported by {machineDisplayName(service.node_id, null)}
        {` · ${dockerFreshness(service.freshness, receivedAt, now)} · ${formatAge(ageSeconds(receivedAt, now))}`}
      </p>
    </div>
  );
}

function ContainerRow({ container, receivedAt, now }: { container: DockerContainerRow; receivedAt: string | null; now: number }): React.JSX.Element {
  const stateTone = dockerStateTone(container.state);
  const healthTone = containerHealthTone(container.health);
  return (
    <div className="border-b border-line-subtle py-3 last:border-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-ink-primary">{container.name ?? 'container'}</p>
          <p className="truncate text-xs text-ink-secondary">
            {container.image ?? 'image n/a'}
            {container.status ? ` · ${container.status}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {container.health ? <Badge tone={healthTone}>{container.health}</Badge> : null}
          <Badge tone={stateTone} dot>
            {container.state ?? 'state n/a'}
          </Badge>
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">
        <span>{machineDisplayName(container.node_id, null)}</span>
        <span>{dockerFreshness(container.freshness, receivedAt, now)} · {formatAge(ageSeconds(receivedAt, now))}</span>
        <span>CPU {formatCpuPercent(container.cpu_percent, 0)}</span>
        <span>RAM {formatBytes(container.memory_used_bytes)}</span>
        <span>restarts {container.restart_count ?? 'n/a'}</span>
      </div>
    </div>
  );
}

export function DockerPage(): React.JSX.Element {
  const nodesQuery = useDockerNodes();
  const servicesQuery = useDockerServices();
  const containersQuery = useDockerContainers();
  const now = useNow();
  const [nodeFilter, setNodeFilter] = useState('all');

  const nodes = nodesQuery.data?.nodes ?? [];
  const services = servicesQuery.data?.services ?? [];
  const containers = containersQuery.data?.containers ?? [];
  const receivedAt = containersQuery.data?.received_at ?? servicesQuery.data?.received_at ?? nodesQuery.data?.received_at ?? null;

  const filteredNodes =
    nodeFilter === 'all' ? nodes : nodes.filter((node) => node.node_id === nodeFilter);
  const filteredServices =
    nodeFilter === 'all' ? services : services.filter((service) => service.node_id === nodeFilter);
  const filteredContainers =
    nodeFilter === 'all'
      ? containers
      : containers.filter((container) => container.node_id === nodeFilter);
  const containerKeys = uniqueKeys(
    filteredContainers,
    (container) => container.id ?? container.name ?? 'container',
  );

  const loading =
    (nodesQuery.isPending && !nodesQuery.data) ||
    (servicesQuery.isPending && !servicesQuery.data) ||
    (containersQuery.isPending && !containersQuery.data);
  const failed = nodesQuery.isError && servicesQuery.isError && containersQuery.isError;
  const noData =
    !nodesQuery.isError &&
    !servicesQuery.isError &&
    !containersQuery.isError &&
    nodes.length === 0 &&
    services.length === 0 &&
    containers.length === 0;
  const unhealthy = filteredContainers.filter(
    (container) => container.health === 'unhealthy' || container.state === 'exited',
  ).length;

  return (
    <div>
      <PageHeader
        title="Docker"
        subtitle="Read-only Swarm and container inventory reported by the agents. No start, stop, restart or delete actions are exposed."
        actions={<NodeFilter nodes={nodes} value={nodeFilter} onChange={setNodeFilter} />}
      />

      <div className="mb-4 rounded-inner border border-line-subtle bg-bg-surface p-3 text-xs leading-5 text-ink-secondary">
        Docker availability is reported by each agent. A node without Docker access is a normal
        state, not an error. Node availability and container health are independent facts.
      </div>

      {loading ? (
        <LoadingSkeleton rows={5} />
      ) : failed ? (
        <ErrorState
          message={nodesQuery.error?.message ?? servicesQuery.error?.message ?? 'Docker data is unavailable.'}
          onRetry={() => {
            void nodesQuery.refetch();
            void servicesQuery.refetch();
            void containersQuery.refetch();
          }}
        />
      ) : noData ? (
        <EmptyState
          title="No Docker data"
          message="No agent currently reports Docker. Install the agent with Docker group access or a socket proxy to see containers here."
        />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card className="p-4">
              <Server className="size-4 text-accent" aria-hidden="true" />
              <p className="mt-3 text-2xl font-bold tabular-nums text-ink-primary">{nodes.length}</p>
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">Swarm nodes</p>
            </Card>
            <Card className="p-4">
              <Layers className="size-4 text-accent" aria-hidden="true" />
              <p className="mt-3 text-2xl font-bold tabular-nums text-ink-primary">{services.length}</p>
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">Services</p>
            </Card>
            <Card className="p-4">
              <Boxes className="size-4 text-accent" aria-hidden="true" />
              <p className="mt-3 text-2xl font-bold tabular-nums text-ink-primary">{containers.length}</p>
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">Containers</p>
            </Card>
            <Card className="p-4">
              <Activity className={cn('size-4', unhealthy > 0 ? 'text-status-critical' : 'text-status-healthy')} aria-hidden="true" />
              <p className={cn('mt-3 text-2xl font-bold tabular-nums', unhealthy > 0 ? 'text-status-critical' : 'text-status-healthy')}>
                {unhealthy}
              </p>
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-secondary">Unhealthy / exited</p>
            </Card>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Card className="p-4 sm:p-5">
              <SectionHeader title="Swarm nodes" icon={Server} />
              {nodesQuery.isError ? (
                <ErrorState message="Could not load swarm nodes." onRetry={() => void nodesQuery.refetch()} />
              ) : filteredNodes.length === 0 ? (
                <p className="text-sm text-ink-secondary">No swarm nodes reported for this filter.</p>
              ) : (
                filteredNodes.map((node) => (
                  <div key={node.node_id} className="border-b border-line-subtle py-3 last:border-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink-primary">
                          {machineDisplayName(node.node_id, node.hostname)}
                        </p>
                        <p className="truncate text-xs text-ink-secondary">
                          {node.engine_version ? `engine ${node.engine_version}` : 'engine n/a'}
                          {node.swarm_node_state ? ` · ${node.swarm_node_state}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge tone={node.available ? 'healthy' : 'neutral'} dot>
                          {node.available ? 'docker available' : 'unavailable'}
                        </Badge>
                        {node.node_role ? <Badge tone={node.node_role === 'manager' ? 'healthy' : 'neutral'}>{node.node_role}</Badge> : null}
                        {node.node_availability ? <Badge tone={node.node_availability === 'active' ? 'healthy' : 'warning'}>{node.node_availability}</Badge> : null}
                      </div>
                    </div>
                    <p className="mt-1 text-[11px] text-ink-muted">
                      {node.containers_running}/{node.containers_total} containers running
                      {node.manager_status ? ` · manager ${node.manager_status}` : ''}
                      {' · '}
                      {dockerFreshness(node.freshness, node.last_telemetry_at, now)} ·{' '}
                      {formatAge(ageSeconds(node.last_telemetry_at, now))}
                    </p>
                  </div>
                ))
              )}
            </Card>

            <Card className="p-4 sm:p-5">
              <SectionHeader title="Services" icon={Layers} />
              {servicesQuery.isError ? (
                <ErrorState message="Could not load swarm services." onRetry={() => void servicesQuery.refetch()} />
              ) : filteredServices.length === 0 ? (
                <p className="text-sm text-ink-secondary">
                  No services reported for this filter. Services are read from a swarm manager.
                </p>
              ) : (
                filteredServices.map((service) => (
                  <ServiceRow key={service.id} service={service} receivedAt={receivedAt} now={now} />
                ))
              )}
            </Card>
          </div>

          <Card className="p-4 sm:p-5">
            <SectionHeader title="Containers" icon={Boxes} right={<span className="text-[11px] text-ink-secondary">{filteredContainers.length} reported</span>} />
            {containersQuery.isError ? (
              <ErrorState message="Could not load containers." onRetry={() => void containersQuery.refetch()} />
            ) : filteredContainers.length === 0 ? (
              <p className="text-sm text-ink-secondary">No containers reported for this filter.</p>
            ) : (
              <div>
                {filteredContainers.map((container, index) => (
                  <ContainerRow key={containerKeys[index]} container={container} receivedAt={receivedAt} now={now} />
                ))}
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
