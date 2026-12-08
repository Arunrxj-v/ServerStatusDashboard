import type { FreshnessValue, MetricSeverity, NodeStatusValue } from '../api/types';
import { ageSeconds } from './format';

export const FRESHNESS_LIVE_SECONDS = 15;
export const FRESHNESS_DELAYED_SECONDS = 60;

export type StatusTone = 'healthy' | 'warning' | 'critical' | 'neutral' | 'info';
export type FreshnessWord = 'live' | 'delayed' | 'stale' | 'offline' | 'unknown';

export function severityForPercent(value: number | null | undefined): MetricSeverity {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'unknown';
  if (value < 70) return 'healthy';
  if (value < 90) return 'warning';
  return 'critical';
}

export function severityTone(value: number | null | undefined): StatusTone {
  const severity = severityForPercent(value);
  return severity === 'unknown' ? 'neutral' : severity;
}

export function statusTone(status: NodeStatusValue): StatusTone {
  switch (status) {
    case 'online':
      return 'healthy';
    case 'delayed':
    case 'degraded':
      return 'warning';
    case 'offline':
      return 'critical';
    default:
      return 'neutral';
  }
}

export function freshnessTone(freshness: FreshnessWord): StatusTone {
  switch (freshness) {
    case 'live':
      return 'healthy';
    case 'delayed':
    case 'stale':
      return 'warning';
    case 'offline':
      return 'critical';
    default:
      return 'neutral';
  }
}

export function freshnessForAge(
  age: number | null,
  status: NodeStatusValue | null | undefined,
): FreshnessWord {
  if (status === 'offline') return 'offline';
  if (status === 'unknown' || age === null || !Number.isFinite(age)) return 'unknown';
  if (age <= FRESHNESS_LIVE_SECONDS) return 'live';
  if (age <= FRESHNESS_DELAYED_SECONDS) return 'delayed';
  return 'stale';
}

/**
 * Extends the gateway's age_seconds by the time elapsed since the query was
 * received. This prevents a LIVE label from freezing when updates stop.
 */
export function freshnessForNode(
  node: {
    status: NodeStatusValue;
    age_seconds: number | null;
    freshness: FreshnessValue | null;
    last_telemetry_at?: string | null;
  },
  fetchedAtMs: number,
  nowMs: number,
): FreshnessWord {
  if (node.status === 'offline') return 'offline';
  const elapsed = Math.max(0, (nowMs - fetchedAtMs) / 1000);
  const age =
    node.age_seconds !== null && Number.isFinite(node.age_seconds)
      ? node.age_seconds + elapsed
      : ageSeconds(node.last_telemetry_at ?? null, nowMs);
  const derived = freshnessForAge(age, node.status);
  const server: FreshnessWord =
    node.freshness === 'live'
      ? 'live'
      : node.freshness === 'delayed'
        ? 'delayed'
        : node.freshness === 'stale'
          ? 'stale'
          : 'unknown';
  // Take the WORSE of server truth and locally aged truth. A stale server
  // response can never be upgraded to live by a small age value.
  const rank: Record<FreshnessWord, number> = {
    live: 0,
    delayed: 1,
    stale: 2,
    offline: 3,
    unknown: 4,
  };
  return rank[derived] >= rank[server] ? derived : server;
}

export function isNodeOnline(node: {
  status: NodeStatusValue;
  freshness: FreshnessValue | FreshnessWord | null;
}): boolean {
  // A delayed node is still reachable; freshness is rendered separately and
  // stale/offline/unknown telemetry is always excluded.
  return (
    (node.status === 'online' || node.status === 'delayed' || node.status === 'degraded') &&
    node.freshness !== 'stale' &&
    node.freshness !== 'offline' &&
    node.freshness !== 'unknown'
  );
}

export function alertSeverityTone(severity: string | null): StatusTone {
  switch ((severity || '').toLowerCase()) {
    case 'critical':
    case 'error':
      return 'critical';
    case 'warning':
    case 'warn':
      return 'warning';
    case 'info':
      return 'info';
    default:
      return 'neutral';
  }
}

export function dockerStateTone(state: string | null): StatusTone {
  switch ((state || '').toLowerCase()) {
    case 'running':
      return 'healthy';
    case 'exited':
    case 'dead':
      return 'critical';
    case 'restarting':
    case 'paused':
    case 'created':
      return 'warning';
    default:
      return 'neutral';
  }
}

export function containerHealthTone(health: string | null): StatusTone {
  switch ((health || '').toLowerCase()) {
    case 'healthy':
      return 'healthy';
    case 'unhealthy':
      return 'critical';
    case 'starting':
      return 'warning';
    default:
      return 'neutral';
  }
}
