/**
 * Pure status/freshness/severity logic. No React, no I/O — fully unit-tested.
 *
 * ADR-005: freshness derives from the gateway's receipt clock ONLY. Clients
 * recompute freshness locally from the receipt epoch at render time so stale
 * data is never presented as live even when updates stop.
 */

import { palette } from '../theme/tokens';
import type { FreshnessValue, MetricSeverityValue, NodeStatusValue } from './types';

/** Freshness buckets (mandatory, from the telemetry contract). */
export const LIVE_MAX_AGE_MS = 15_000;
export const DELAYED_MAX_AGE_MS = 60_000;

export type FreshnessBucket = FreshnessValue | 'unknown';

export type MetricSeverity = MetricSeverityValue | 'unknown';

/**
 * Bucket a receipt timestamp against `now`.
 *
 * live ≤ 15 s, delayed ≤ 60 s, stale beyond. A receipt in the future (clock
 * skew between phone and gateway) is clamped to age 0 → live, because the
 * gateway's receipt time is the only trusted clock and we never render
 * "negative age" data as suspicious when it is, in fact, fresh.
 */
export function freshnessFromReceipt(
  receivedAtMs: number | null,
  nowMs: number,
): FreshnessBucket {
  if (receivedAtMs === null || !Number.isFinite(receivedAtMs)) {
    return 'unknown';
  }
  const ageMs = Math.max(0, nowMs - receivedAtMs);
  if (ageMs <= LIVE_MAX_AGE_MS) {
    return 'live';
  }
  if (ageMs <= DELAYED_MAX_AGE_MS) {
    return 'delayed';
  }
  return 'stale';
}

/**
 * Map a freshness bucket to its display color. Warning covers both
 * "delayed" and "stale" per the design-system palette; the two are always
 * distinguished by their word + honest age text.
 */
export function freshnessColor(freshness: FreshnessBucket): string {
  switch (freshness) {
    case 'live':
      return palette.status.healthy;
    case 'delayed':
    case 'stale':
      return palette.status.warning;
    default:
      return palette.text.secondary;
  }
}

/** Color for a node status word. Status is never color-only — pair with word. */
export function statusColor(status: NodeStatusValue): string {
  switch (status) {
    case 'online':
      return palette.status.healthy;
    case 'delayed':
    case 'degraded':
      return palette.status.warning;
    case 'offline':
      return palette.status.critical;
    default:
      return palette.text.secondary;
  }
}

/**
 * Severity for a utilization percentage: < 70 healthy, < 90 warning,
 * >= 90 critical. Null (unavailable) is explicitly NOT a value — it maps to
 * "unknown" and must never be treated as 0/healthy.
 */
export function severityForPercent(value: number | null): MetricSeverity {
  if (value === null || !Number.isFinite(value)) {
    return 'unknown';
  }
  if (value < 70) {
    return 'healthy';
  }
  if (value < 90) {
    return 'warning';
  }
  return 'critical';
}

export function severityColor(severity: MetricSeverity): string {
  switch (severity) {
    case 'healthy':
      return palette.status.healthy;
    case 'warning':
      return palette.status.warning;
    case 'critical':
      return palette.status.critical;
    default:
      return palette.text.secondary;
  }
}

/** Alert severity → color; unknown severities render neutral, never red. */
export function alertSeverityColor(severity: string | null): string {
  switch (severity) {
    case 'critical':
      return palette.status.critical;
    case 'warning':
      return palette.status.warning;
    default:
      return palette.text.secondary;
  }
}

/** Map a Docker container state word to a display tone (pure). */
export function dockerStateTone(state: string | null): MetricSeverity {
  switch (state) {
    case 'running':
      return 'healthy';
    case 'restarting':
    case 'paused':
    case 'removing':
      return 'warning';
    case 'dead':
    case 'exited':
    case 'created':
      return 'unknown';
    default:
      return 'unknown';
  }
}

/** Map a Docker container health word to a display tone (pure). */
export function containerHealthTone(health: string | null): MetricSeverity {
  switch (health) {
    case 'healthy':
      return 'healthy';
    case 'starting':
      return 'warning';
    case 'unhealthy':
      return 'critical';
    default:
      return 'unknown';
  }
}

/** True when a node's own report says it is degraded (errors + fresh data). */
export function isNodeDegraded(
  status: NodeStatusValue,
  collectionErrors: number | null,
): boolean {
  return status === 'degraded' || (status === 'online' && (collectionErrors ?? 0) > 0);
}
