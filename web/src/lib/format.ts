export const UNAVAILABLE = 'n/a';

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (!isFiniteNumber(value)) return UNAVAILABLE;
  const clamped = Math.min(100, Math.max(0, value));
  return `${clamped.toFixed(digits)}%`;
}

/**
 * htop-style process/container CPU can exceed 100% (one full core = 100%).
 * Do not clamp these values; only utilization metrics defined as 0..100 use
 * formatPercent.
 */
export function formatCpuPercent(value: number | null | undefined, digits = 0): string {
  if (!isFiniteNumber(value) || value < 0) return UNAVAILABLE;
  return `${value.toFixed(digits)}%`;
}

export function formatRate(value: number | null | undefined): string {
  if (!isFiniteNumber(value) || value < 0) return UNAVAILABLE;
  if (value < 1024) return `${Math.round(value)} B/s`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB/s`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB/s`;
  return `${(value / 1024 ** 3).toFixed(1)} GB/s`;
}

export function formatBytes(value: number | null | undefined): string {
  if (!isFiniteNumber(value) || value < 0) return UNAVAILABLE;
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MB`;
  if (value < 1024 ** 4) return `${(value / 1024 ** 3).toFixed(1)} GB`;
  return `${(value / 1024 ** 4).toFixed(1)} TB`;
}

export function formatTemp(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return UNAVAILABLE;
  return `${value.toFixed(1)}°C`;
}

export function formatUptime(seconds: number | null | undefined): string {
  if (!isFiniteNumber(seconds) || seconds < 0) return UNAVAILABLE;
  const total = Math.floor(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function formatAge(seconds: number | null | undefined): string {
  if (!isFiniteNumber(seconds) || seconds < 0) return 'unknown';
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${Math.floor(seconds)}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
}

export function parseTimestamp(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? (value < 1e12 ? value * 1000 : value) : null;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export function ageSeconds(timestamp: string | number | null | undefined, nowMs: number): number | null {
  const parsed = parseTimestamp(timestamp);
  if (parsed === null) return null;
  return Math.max(0, (nowMs - parsed) / 1000);
}

export function formatDateTime(value: string | number | null | undefined): string {
  const parsed = parseTimestamp(value);
  if (parsed === null) return UNAVAILABLE;
  return new Date(parsed).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatClock(value: string | number | null | undefined): string {
  const parsed = parseTimestamp(value);
  if (parsed === null) return UNAVAILABLE;
  return new Date(parsed).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatAxisTime(value: number, rangeMinutes: number): string {
  const date = new Date(value);
  if (rangeMinutes >= 2880) {
    return date.toLocaleDateString(undefined, { month: 'short', day: '2-digit' });
  }
  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function formatMhz(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return UNAVAILABLE;
  return `${Math.round(value)} MHz`;
}

export function formatRpm(value: number | null | undefined): string {
  if (!isFiniteNumber(value)) return UNAVAILABLE;
  return `${Math.round(value)} rpm`;
}

export function formatReplicas(running: number | null, desired: number | null): string {
  if (running === null && desired === null) return UNAVAILABLE;
  return `${running ?? '?'} / ${desired ?? '?'}`;
}

export function formatLabel(value: string | null | undefined, fallback = UNAVAILABLE): string {
  return value && value.trim() ? value : fallback;
}
