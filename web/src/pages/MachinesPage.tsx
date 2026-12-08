import React from 'react';
import { Server } from 'lucide-react';
import { useOverview } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { MachineCard } from '../components/MachineCard';
import { EmptyState, ErrorState, LoadingSkeleton, PageHeader, SectionHeader } from '../components/ui';
import { machineDisplayName } from '../lib/machines';

export function MachinesPage(): React.JSX.Element {
  const now = useNow();
  const overview = useOverview();

  if (overview.isPending && !overview.data) {
    return (
      <div>
        <PageHeader title="Machines" subtitle="Both monitored machines" />
        <LoadingSkeleton rows={4} />
      </div>
    );
  }
  if (overview.isError) {
    return (
      <div>
        <PageHeader title="Machines" />
        <ErrorState
          message={overview.error.message}
          onRetry={() => {
            void overview.refetch();
          }}
        />
      </div>
    );
  }

  const nodes = overview.data?.nodes ?? [];
  return (
    <div>
      <PageHeader
        title="Machines"
        subtitle="Live node inventory from the existing gateway. Select a machine for CPU cores, memory, storage, network, sensors, GPU, processes and Docker detail."
      />
      <SectionHeader
        title={`${nodes.length} monitored machine${nodes.length === 1 ? '' : 's'}`}
        icon={Server}
      />
      {nodes.length === 0 ? (
        <EmptyState
          title="No nodes registered"
          message="No agent has sent telemetry to the gateway yet."
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {nodes.map((node) => (
            <MachineCard
              key={node.node_id}
              node={node}
              fetchedAt={overview.dataUpdatedAt || now}
              now={now}
            />
          ))}
        </div>
      )}
      <p className="mt-4 text-xs leading-5 text-ink-muted">
        Display names are derived from the configured node IDs ({nodes.map((node) => machineDisplayName(node.node_id, node.hostname)).join(', ') || 'none'}).
        Telemetry is never merged between nodes.
      </p>
    </div>
  );
}
