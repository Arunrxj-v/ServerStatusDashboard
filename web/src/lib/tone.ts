import type { StatusTone } from './status';

export const toneText: Record<StatusTone, string> = {
  healthy: 'text-status-healthy',
  warning: 'text-status-warning',
  critical: 'text-status-critical',
  neutral: 'text-status-neutral',
  info: 'text-accent-secondary',
};

export const toneDot: Record<StatusTone, string> = {
  healthy: 'bg-status-healthy',
  warning: 'bg-status-warning',
  critical: 'bg-status-critical',
  neutral: 'bg-status-neutral',
  info: 'bg-accent-secondary',
};

export const toneWash: Record<StatusTone, string> = {
  healthy: 'bg-status-healthy/10 border-status-healthy/25',
  warning: 'bg-status-warning/10 border-status-warning/25',
  critical: 'bg-status-critical/10 border-status-critical/25',
  neutral: 'bg-status-neutral/10 border-status-neutral/20',
  info: 'bg-accent-secondary/10 border-accent-secondary/25',
};
