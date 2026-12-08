import { describe, expect, it } from 'vitest';
import { formatAge, formatBytes, formatPercent, formatRate, formatTemp, formatUptime, parseTimestamp } from './format';
import { freshnessForAge, freshnessForNode, isNodeOnline, severityForPercent } from './status';
import { downsampleSeries, mergeNodeSamples } from './series';

describe('format', () => {
  it('renders unavailable metrics as n/a, never zero', () => {
    expect(formatPercent(null)).toBe('n/a');
    expect(formatRate(null)).toBe('n/a');
    expect(formatBytes(null)).toBe('n/a');
    expect(formatTemp(null)).toBe('n/a');
    expect(formatUptime(null)).toBe('n/a');
  });

  it('formats percentages, rates, bytes, temperature and uptime', () => {
    expect(formatPercent(23.46)).toBe('23.5%');
    expect(formatRate(102400)).toBe('100.0 KB/s');
    expect(formatBytes(1024 ** 3)).toBe('1.0 GB');
    expect(formatTemp(45.2)).toBe('45.2°C');
    expect(formatUptime(86_400 + 3600)).toBe('1d 1h');
    expect(formatAge(45)).toBe('45s ago');
  });

  it('parses ISO timestamps and rejects invalid values', () => {
    expect(parseTimestamp('2026-12-07T16:00:00Z')).toBe(Date.parse('2026-12-07T16:00:00Z'));
    expect(parseTimestamp('not-a-date')).toBeNull();
  });
});

describe('freshness', () => {
  it('never calls stale telemetry live', () => {
    expect(freshnessForAge(5, 'online')).toBe('live');
    expect(freshnessForAge(30, 'online')).toBe('delayed');
    expect(freshnessForAge(120, 'online')).toBe('stale');
    expect(freshnessForAge(5, 'offline')).toBe('offline');
    expect(freshnessForAge(null, 'unknown')).toBe('unknown');
  });

  it('extends age by elapsed time since the query', () => {
    const now = Date.now();
    expect(
      freshnessForNode({ status: 'online', age_seconds: 5, freshness: 'live' }, now - 20_000, now),
    ).toBe('delayed');
    expect(
      freshnessForNode({ status: 'online', age_seconds: 5, freshness: 'live' }, now - 90_000, now),
    ).toBe('stale');
    expect(
      freshnessForNode({ status: 'online', age_seconds: 5, freshness: 'stale' }, now, now),
    ).toBe('stale');
    expect(
      freshnessForNode(
        { status: 'online', age_seconds: null, freshness: 'live', last_telemetry_at: new Date(now - 120_000).toISOString() },
        now,
        now,
      ),
    ).toBe('stale');
  });

  it('counts delayed nodes as reachable but not stale ones', () => {
    expect(isNodeOnline({ status: 'delayed', freshness: 'delayed' })).toBe(true);
    expect(isNodeOnline({ status: 'online', freshness: 'stale' })).toBe(false);
    expect(isNodeOnline({ status: 'offline', freshness: 'stale' })).toBe(false);
  });

  it('maps percent severity', () => {
    expect(severityForPercent(10)).toBe('healthy');
    expect(severityForPercent(75)).toBe('warning');
    expect(severityForPercent(95)).toBe('critical');
    expect(severityForPercent(null)).toBe('unknown');
  });
});

describe('series aggregation', () => {
  it('preserves nulls while downsampling', () => {
    const points = Array.from({ length: 1000 }, (_, index) => ({
      t: index * 1000,
      v: index >= 500 && index < 520 ? null : index,
    }));
    const result = downsampleSeries(points, ['v'], 100);
    expect(result.length).toBeLessThanOrEqual(100);
    expect(result.some((point) => point.v === null)).toBe(true);
  });

  it('merges node samples into a shared time bucket', () => {
    const merged = mergeNodeSamples({
      'home-server': [{ t: 10_000, v: 10 }],
      'hp-laptop': [{ t: 11_000, v: 2 }],
    });
    expect(merged).toHaveLength(1);
    expect(merged[0]['home-server']).toBe(10);
    expect(merged[0]['hp-laptop']).toBe(2);
  });
});
