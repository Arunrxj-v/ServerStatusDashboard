/**
 * Pure display formatters. Every function accepts null/undefined (the
 * contract's "unavailable") and renders it honestly as "n/a" — never 0,
 * never a fabricated value.
 *
 * Units: binary (1024-based) byte scaling, labeled KB/MB/GB/TB per the
 * design system ("GB", "MB/s" metric units).
 */

const UNAVAILABLE = 'n/a';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

function scaleBytes(bytes: number): { value: number; unit: string } {
  let value = bytes;
  let unitIndex = 0;
  while (Math.abs(value) >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return { value, unit: BYTE_UNITS[unitIndex] };
}

/** Binary byte formatting: 1536 → "1.5 KB", null → "n/a". */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return UNAVAILABLE;
  }
  if (bytes < 0) {
    return UNAVAILABLE;
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const { value, unit } = scaleBytes(bytes);
  return `${value.toFixed(1)} ${unit}`;
}

/** Byte rate formatting: 1.2 MiB/s → "1.2 MB/s", null → "n/a". */
export function formatRate(
  bytesPerSecond: number | null | undefined,
): string {
  if (
    bytesPerSecond === null ||
    bytesPerSecond === undefined ||
    !Number.isFinite(bytesPerSecond)
  ) {
    return UNAVAILABLE;
  }
  if (bytesPerSecond < 0) {
    return UNAVAILABLE;
  }
  if (bytesPerSecond < 1024) {
    return `${Math.round(bytesPerSecond)} B/s`;
  }
  const { value, unit } = scaleBytes(bytesPerSecond);
  return `${value.toFixed(1)} ${unit}/s`;
}

/** Percent formatting: 23.45 → "23.5%", null → "n/a". */
export function formatPercent(
  percent: number | null | undefined,
  fractionDigits = 1,
): string {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) {
    return UNAVAILABLE;
  }
  const clamped = Math.min(100, Math.max(0, percent));
  return `${clamped.toFixed(fractionDigits)}%`;
}

/**
 * Uptime formatting: 864000 + 14400 → "10d 4h"; under an hour shows minutes,
 * under a minute shows seconds. null → "n/a".
 */
export function formatUptime(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return UNAVAILABLE;
  }
  if (seconds < 0) {
    return UNAVAILABLE;
  }
  const total = Math.floor(seconds);
  if (total < 60) {
    return `${total}s`;
  }
  const minutes = Math.floor(total / 60);
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours}h ${minutes % 60}m`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

/**
 * Age formatting for receipt timestamps: "updated 3m ago". Buckets s/m/h/d.
 * null → "n/a" (per the null-input contract; callers layer friendlier
 * wording like "no data yet" on top when they have it).
 */
export function formatAge(ageSeconds: number | null | undefined): string {
  if (ageSeconds === null || ageSeconds === undefined || !Number.isFinite(ageSeconds)) {
    return UNAVAILABLE;
  }
  const age = Math.max(0, Math.floor(ageSeconds));
  if (age < 60) {
    return `updated ${age}s ago`;
  }
  if (age < 3600) {
    return `updated ${Math.floor(age / 60)}m ago`;
  }
  if (age < 86_400) {
    return `updated ${Math.floor(age / 3600)}h ago`;
  }
  return `updated ${Math.floor(age / 86_400)}d ago`;
}

/** Temperature formatting: 45.21 → "45.2°C", null → "n/a". */
export function formatTemp(celsius: number | null | undefined): string {
  if (celsius === null || celsius === undefined || !Number.isFinite(celsius)) {
    return UNAVAILABLE;
  }
  return `${celsius.toFixed(1)}°C`;
}

/** Fan speed: 1240 → "1240 rpm", null → "n/a". */
export function formatRpm(rpm: number | null | undefined): string {
  if (rpm === null || rpm === undefined || !Number.isFinite(rpm)) {
    return UNAVAILABLE;
  }
  return `${Math.round(rpm)} rpm`;
}

/** Frequency: 3400 → "3400 MHz", null → "n/a". */
export function formatMhz(mhz: number | null | undefined): string {
  if (mhz === null || mhz === undefined || !Number.isFinite(mhz)) {
    return UNAVAILABLE;
  }
  return `${Math.round(mhz)} MHz`;
}

/**
 * Parse a timestamp that may be an ISO-8601 UTC string, epoch seconds, or
 * epoch milliseconds → epoch ms, or null when unparsable. History samples
 * (`{t, v}`) use this; ISO strings are the API norm.
 */
export function parseTimestamp(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) {
      return null;
    }
    // Heuristic: below 1e12 the number is (almost certainly) epoch seconds.
    return value < 1e12 ? value * 1000 : value;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Age in seconds between a receipt epoch (ms) and now — clamped at 0. */
export function ageSeconds(
  receivedAtMs: number | null,
  nowMs: number,
): number | null {
  if (receivedAtMs === null || !Number.isFinite(receivedAtMs)) {
    return null;
  }
  return Math.max(0, (nowMs - receivedAtMs) / 1000);
}
