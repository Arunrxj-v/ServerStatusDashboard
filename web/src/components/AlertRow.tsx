import React from 'react';
import { Link } from 'react-router-dom';
import type { Alert } from '../api/types';
import { formatAge } from '../lib/format';
import { ageSeconds } from '../lib/format';
import { alertSeverityTone } from '../lib/status';
import { machineDisplayName } from '../lib/machines';
import { Badge } from './ui';
import { cn } from '../lib/cn';

function alertDetail(alert: Alert): string | null {
  const details = alert.details;
  if (!details) return null;
  const value = details.value;
  const threshold = details.threshold;
  if (typeof value === 'number' && typeof threshold === 'number') {
    return `${value.toFixed(1)} vs threshold ${threshold.toFixed(1)}`;
  }
  if (typeof details.mount_point === 'string') return details.mount_point;
  if (typeof details.label === 'string') return details.label;
  return null;
}

export function AlertRow({ alert, now }: { alert: Alert; now: number }): React.JSX.Element {
  const tone = alertSeverityTone(alert.severity);
  const openedAge = formatAge(ageSeconds(alert.opened_at, now));
  const resolvedAge = formatAge(ageSeconds(alert.resolved_at, now));
  const detail = alertDetail(alert);
  const rule = alert.rule.replaceAll('_', ' ');
  const machine = alert.node_id ? machineDisplayName(alert.node_id, null) : 'cluster';

  return (
    <div className="flex min-w-0 items-start gap-3 border-b border-line-subtle py-3 last:border-0">
      <span
        className={cn(
          'mt-1 size-2 shrink-0 rounded-full',
          tone === 'critical' ? 'bg-status-critical' : tone === 'warning' ? 'bg-status-warning' : 'bg-status-neutral',
        )}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={tone}>{alert.severity || 'unknown'}</Badge>
          <span className="truncate text-sm font-semibold text-ink-primary">{rule}</span>
          <span className="text-xs text-ink-secondary">· {machine}</span>
        </div>
        <p className="mt-1 text-xs text-ink-secondary">
          {alert.state === 'resolved' ? `Resolved ${resolvedAge} · opened ${openedAge}` : `Opened ${openedAge}`}
          {detail ? ` · ${detail}` : ''}
        </p>
      </div>
      {alert.node_id ? (
        <Link
          to={`/machines/${encodeURIComponent(alert.node_id)}`}
          className="shrink-0 text-xs font-semibold text-accent hover:underline"
        >
          Inspect
        </Link>
      ) : null}
    </div>
  );
}
