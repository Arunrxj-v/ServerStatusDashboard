import React, { useState } from 'react';
import { Bell, CheckCircle2, ListFilter, RefreshCw } from 'lucide-react';
import { useAlerts } from '../api/queries';
import { useNow } from '../hooks/useNow';
import { AlertRow } from '../components/AlertRow';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingSkeleton,
  PageHeader,
  SectionHeader,
  SegmentedControl,
} from '../components/ui';

export function AlertsPage(): React.JSX.Element {
  const now = useNow();
  const [state, setState] = useState<'open' | 'all'>('open');
  const alerts = useAlerts(state);
  const rows = alerts.data?.alerts ?? [];
  const loading = alerts.isPending && !alerts.data;
  const open = rows.filter((alert) => alert.state === 'open').length;
  const resolved = rows.filter((alert) => alert.state === 'resolved').length;

  return (
    <div>
      <PageHeader
        title="Alerts"
        subtitle="Gateway-side rules evaluated on accepted telemetry. The API is read-only; no acknowledgement or resolution action is exposed."
        actions={
          <Button size="sm" onClick={() => void alerts.refetch()}>
            <RefreshCw className="size-3.5" aria-hidden="true" />
            Refresh
          </Button>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SegmentedControl
          options={[
            { value: 'open', label: 'Open' },
            { value: 'all', label: 'All' },
          ]}
          value={state}
          onChange={setState}
          label="Alert filter"
        />
        <span className="inline-flex items-center gap-1.5 rounded-chip border border-line-subtle bg-bg-surface px-2 py-1 text-[10px] font-semibold text-ink-secondary">
          <Bell className="size-3" aria-hidden="true" />
          {loading ? '…' : `${open} open`}
        </span>
        {state === 'all' ? (
          <span className="inline-flex items-center gap-1.5 rounded-chip border border-line-subtle bg-bg-surface px-2 py-1 text-[10px] font-semibold text-ink-secondary">
            <CheckCircle2 className="size-3" aria-hidden="true" />
            {loading ? '…' : `${resolved} resolved`}
          </span>
        ) : null}
      </div>

      {alerts.isPending && !alerts.data ? (
        <LoadingSkeleton rows={4} />
      ) : alerts.isError ? (
        <ErrorState message={alerts.error.message} onRetry={() => void alerts.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={state === 'open' ? CheckCircle2 : ListFilter}
          title={state === 'open' ? 'No open alerts' : 'No alerts recorded'}
          message={
            state === 'open'
              ? 'All clear. The gateway evaluates alert rules on every accepted telemetry payload.'
              : 'No alert has fired yet. Rules are evaluated gateway-side.'
          }
        />
      ) : (
        <Card className="p-4 sm:p-5">
          <SectionHeader title={state === 'open' ? 'Open alerts' : 'All alerts'} icon={Bell} />
          {rows.map((alert) => (
            <AlertRow key={alert.id} alert={alert} now={now} />
          ))}
        </Card>
      )}
    </div>
  );
}
