/**
 * Formatter contract: null-input -> "n/a" everywhere; binary byte scaling;
 * uptime/age bucketing; timestamp parsing across ISO/epoch forms.
 */

import {
  ageSeconds,
  formatAge,
  formatBytes,
  formatMhz,
  formatPercent,
  formatRate,
  formatRpm,
  formatTemp,
  formatUptime,
  parseTimestamp,
} from '../src/domain/format';
import { filterAndSortProcesses } from '../src/domain/processes';

describe('formatBytes (binary scaling)', () => {
  it('returns "n/a" for null/undefined/invalid', () => {
    expect(formatBytes(null)).toBe('n/a');
    expect(formatBytes(undefined)).toBe('n/a');
    expect(formatBytes(Number.NaN)).toBe('n/a');
    expect(formatBytes(-1)).toBe('n/a');
  });

  it('renders small byte counts exactly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
  });

  it('uses binary (1024) steps with one decimal', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB');
    expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.5 GB');
    expect(formatBytes(2 * 1024 ** 4)).toBe('2.0 TB');
  });
});

describe('formatRate (bytes per second)', () => {
  it('null -> "n/a"', () => {
    expect(formatRate(null)).toBe('n/a');
  });

  it('1.2 MiB/s renders as "1.2 MB/s"', () => {
    expect(formatRate(1.2 * 1024 * 1024)).toBe('1.2 MB/s');
  });

  it('sub-KB rates keep byte precision', () => {
    expect(formatRate(800)).toBe('800 B/s');
  });
});

describe('formatPercent', () => {
  it('null -> "n/a"', () => {
    expect(formatPercent(null)).toBe('n/a');
  });

  it('renders one decimal by default and clamps to [0, 100]', () => {
    expect(formatPercent(23.456)).toBe('23.5%');
    expect(formatPercent(0)).toBe('0.0%');
    expect(formatPercent(120)).toBe('100.0%');
    expect(formatPercent(-5)).toBe('0.0%');
  });

  it('supports compact fraction digits (per-core grids)', () => {
    expect(formatPercent(87.4, 0)).toBe('87%');
  });
});

describe('formatUptime', () => {
  it('null -> "n/a"', () => {
    expect(formatUptime(null)).toBe('n/a');
  });

  it('renders the contract example "10d 4h"', () => {
    expect(formatUptime(10 * 86_400 + 4 * 3_600)).toBe('10d 4h');
  });

  it('buckets minutes, hours and seconds', () => {
    expect(formatUptime(45)).toBe('45s');
    expect(formatUptime(61)).toBe('1m');
    expect(formatUptime(4 * 3_600 + 12 * 60)).toBe('4h 12m');
  });
});

describe('formatAge', () => {
  it('null -> "n/a"', () => {
    expect(formatAge(null)).toBe('n/a');
  });

  it('renders "updated 3m ago"', () => {
    expect(formatAge(3 * 60)).toBe('updated 3m ago');
  });

  it('buckets seconds, hours and days', () => {
    expect(formatAge(12)).toBe('updated 12s ago');
    expect(formatAge(2 * 3_600)).toBe('updated 2h ago');
    expect(formatAge(5 * 86_400)).toBe('updated 5d ago');
    expect(formatAge(-3)).toBe('updated 0s ago');
  });
});

describe('formatTemp / formatRpm / formatMhz', () => {
  it('null -> "n/a"', () => {
    expect(formatTemp(null)).toBe('n/a');
    expect(formatRpm(undefined)).toBe('n/a');
    expect(formatMhz(null)).toBe('n/a');
  });

  it('renders values with their units', () => {
    expect(formatTemp(45.21)).toBe('45.2°C');
    expect(formatRpm(1240.4)).toBe('1240 rpm');
    expect(formatMhz(3400.2)).toBe('3400 MHz');
  });
});

describe('parseTimestamp', () => {
  it('parses ISO-8601 strings', () => {
    expect(parseTimestamp('2026-12-06T16:30:00Z')).toBe(
      Date.parse('2026-12-06T16:30:00Z'),
    );
  });

  it('parses epoch milliseconds and seconds', () => {
    expect(parseTimestamp(1_764_000_000_000)).toBe(1_764_000_000_000);
    expect(parseTimestamp(1_764_000_000)).toBe(1_764_000_000_000);
  });

  it('returns null for garbage', () => {
    expect(parseTimestamp('not a date')).toBeNull();
    expect(parseTimestamp(null)).toBeNull();
    expect(parseTimestamp(Number.NaN)).toBeNull();
    expect(parseTimestamp(0)).toBeNull();
  });
});

describe('ageSeconds', () => {
  it('computes a clamped, non-negative age', () => {
    expect(ageSeconds(1_000, 61_000)).toBe(60);
    expect(ageSeconds(2_000, 1_000)).toBe(0);
    expect(ageSeconds(null, 1_000)).toBeNull();
  });
});

describe('processes filter/sort (domain/processes.ts)', () => {
  const records = [
    {
      pid: 1,
      name: 'node_exporter',
      username: 'nodeuser',
      cpu_percent: 2,
      memory_percent: 1,
      memory_rss_bytes: 100,
      status: 'S',
      num_threads: 4,
      create_time: null,
    },
    {
      pid: 2,
      name: 'postgres',
      username: 'postgres',
      cpu_percent: 10,
      memory_percent: 40,
      memory_rss_bytes: 200,
      status: 'S',
      num_threads: 12,
      create_time: null,
    },
    {
      pid: 3,
      name: 'ollama',
      username: 'ollama',
      cpu_percent: 75,
      memory_percent: 20,
      memory_rss_bytes: 300,
      status: 'R',
      num_threads: 8,
      create_time: null,
    },
  ];

  it('sorts by cpu descending even when the server order was wrong', () => {
    const shuffled = [records[1], records[0], records[2]];
    const sorted = filterAndSortProcesses(shuffled, {
      query: '',
      sortBy: 'cpu',
    });
    expect(sorted.map((r) => r.pid)).toEqual([3, 2, 1]);
  });

  it('sorts by memory descending', () => {
    const sorted = filterAndSortProcesses(records, {
      query: '',
      sortBy: 'memory',
    });
    expect(sorted.map((r) => r.pid)).toEqual([2, 3, 1]);
  });

  it('filters by name and user, case-insensitively', () => {
    const byName = filterAndSortProcesses(records, {
      query: 'POST',
      sortBy: 'cpu',
    });
    expect(byName.map((r) => r.pid)).toEqual([2]);

    const byUser = filterAndSortProcesses(records, {
      query: 'ollama',
      sortBy: 'cpu',
    });
    expect(byUser.map((r) => r.pid)).toEqual([3]);
  });

  it('treats null cpu as lowest, never as 0', () => {
    const withNull = [
      { ...records[0], cpu_percent: null },
      records[1],
    ];
    const sorted = filterAndSortProcesses(withNull, {
      query: '',
      sortBy: 'cpu',
    });
    expect(sorted[0].pid).toBe(2);
  });

  it('returns [] for null input', () => {
    expect(filterAndSortProcesses(null, { query: '', sortBy: 'cpu' })).toEqual(
      [],
    );
  });
});
