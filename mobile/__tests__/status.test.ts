/**
 * Freshness/severity boundaries — the exact contract thresholds:
 * live <= 15 s, delayed <= 60 s, stale beyond; plus status colors and
 * Docker tone mapping.
 */

import {
  DELAYED_MAX_AGE_MS,
  LIVE_MAX_AGE_MS,
  freshnessFromReceipt,
  statusColor,
  severityForPercent,
  severityColor,
  dockerStateTone,
  containerHealthTone,
  alertSeverityColor,
} from '../src/domain/status';
import { palette } from '../src/theme/tokens';

describe('freshnessFromReceipt (ADR-005: receipt clock only)', () => {
  const now = 1_000_000_000;

  it('is live at exactly 15s', () => {
    expect(freshnessFromReceipt(now - LIVE_MAX_AGE_MS, now)).toBe('live');
  });

  it('is delayed just past 15s', () => {
    expect(freshnessFromReceipt(now - LIVE_MAX_AGE_MS - 1, now)).toBe('delayed');
  });

  it('is delayed at exactly 60s', () => {
    expect(freshnessFromReceipt(now - DELAYED_MAX_AGE_MS, now)).toBe('delayed');
  });

  it('is stale just past 60s', () => {
    expect(freshnessFromReceipt(now - DELAYED_MAX_AGE_MS - 1, now)).toBe('stale');
  });

  it('is live for a receipt slightly in the future (clock skew clamped)', () => {
    expect(freshnessFromReceipt(now + 5_000, now)).toBe('live');
  });

  it('is live for age 0', () => {
    expect(freshnessFromReceipt(now, now)).toBe('live');
  });

  it('is unknown for a null receipt (no data yet)', () => {
    expect(freshnessFromReceipt(null, now)).toBe('unknown');
  });

  it('is unknown for a non-finite receipt', () => {
    expect(freshnessFromReceipt(Number.NaN, now)).toBe('unknown');
  });
});

describe('statusColor', () => {
  it('maps online to healthy, offline to critical, unknown to secondary', () => {
    expect(statusColor('online')).toBe(palette.status.healthy);
    expect(statusColor('degraded')).toBe(palette.status.warning);
    expect(statusColor('delayed')).toBe(palette.status.warning);
    expect(statusColor('offline')).toBe(palette.status.critical);
    expect(statusColor('unknown')).toBe(palette.text.secondary);
  });
});

describe('severityForPercent (70/90 thresholds)', () => {
  it('treats null as unknown — never healthy, never 0', () => {
    expect(severityForPercent(null)).toBe('unknown');
    expect(severityForPercent(Number.NaN)).toBe('unknown');
  });

  it('is healthy below 70', () => {
    expect(severityForPercent(0)).toBe('healthy');
    expect(severityForPercent(69.9)).toBe('healthy');
  });

  it('is warning at 70 and above (below 90)', () => {
    expect(severityForPercent(70)).toBe('warning');
    expect(severityForPercent(89.9)).toBe('warning');
  });

  it('is critical at 90 and above', () => {
    expect(severityForPercent(90)).toBe('critical');
    expect(severityForPercent(100)).toBe('critical');
  });

  it('severityColor covers every severity', () => {
    expect(severityColor('healthy')).toBe(palette.status.healthy);
    expect(severityColor('warning')).toBe(palette.status.warning);
    expect(severityColor('critical')).toBe(palette.status.critical);
    expect(severityColor('unknown')).toBe(palette.text.secondary);
  });
});

describe('docker + alert tones', () => {
  it('running containers are healthy; dead are not critical lies', () => {
    expect(dockerStateTone('running')).toBe('healthy');
    expect(dockerStateTone('restarting')).toBe('warning');
    expect(dockerStateTone('exited')).toBe('unknown');
    expect(dockerStateTone(null)).toBe('unknown');
  });

  it('container health maps to honest tones', () => {
    expect(containerHealthTone('healthy')).toBe('healthy');
    expect(containerHealthTone('starting')).toBe('warning');
    expect(containerHealthTone('unhealthy')).toBe('critical');
    expect(containerHealthTone(null)).toBe('unknown');
  });

  it('unknown alert severities render neutral, never red', () => {
    expect(alertSeverityColor('critical')).toBe(palette.status.critical);
    expect(alertSeverityColor('warning')).toBe(palette.status.warning);
    expect(alertSeverityColor('info')).toBe(palette.text.secondary);
    expect(alertSeverityColor(null)).toBe(palette.text.secondary);
  });
});
