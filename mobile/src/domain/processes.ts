/**
 * Pure process-list helpers for the Processes screen.
 *
 * The agent returns capped top lists (default 30, ordered by cpu or memory
 * server-side). We still enforce the requested ordering locally — a sorted
 * guarantee the UI can rely on — and apply the user's search filter.
 */

import type { ProcessRecord } from './types';

export type ProcessSortKey = 'cpu' | 'memory';

export interface ProcessFilter {
  /** Case-insensitive substring match against name and user. */
  query: string;
  sortBy: ProcessSortKey;
}

function recordScore(record: ProcessRecord, sortBy: ProcessSortKey): number {
  const value =
    sortBy === 'cpu' ? record.cpu_percent : record.memory_percent;
  // Unavailable metrics sort last, never as 0.
  return value === null || value === undefined || !Number.isFinite(value)
    ? Number.NEGATIVE_INFINITY
    : value;
}

function matchesQuery(record: ProcessRecord, query: string): boolean {
  if (query.length === 0) {
    return true;
  }
  const needle = query.toLowerCase();
  const name = record.name?.toLowerCase() ?? '';
  const user = record.username?.toLowerCase() ?? '';
  return name.includes(needle) || user.includes(needle);
}

/** Filter + locally (re-)sort a server-returned top list, descending. */
export function filterAndSortProcesses(
  records: ProcessRecord[] | null | undefined,
  filter: ProcessFilter,
): ProcessRecord[] {
  if (!records) {
    return [];
  }
  const query = filter.query.trim();
  return records
    .filter((record) => matchesQuery(record, query))
    .slice()
    .sort((a, b) => recordScore(b, filter.sortBy) - recordScore(a, filter.sortBy));
}
