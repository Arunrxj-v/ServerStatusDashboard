import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { AlertTriangle, ChevronRight, Inbox, Loader2 } from 'lucide-react';
import { cn } from '../lib/cn';
import type { FreshnessWord, StatusTone } from '../lib/status';
import { toneDot, toneText, toneWash } from '../lib/tone';

export function Card({
  className,
  children,
  as: Tag = 'section',
}: {
  className?: string;
  children: React.ReactNode;
  as?: 'section' | 'div' | 'article';
}): React.JSX.Element {
  return (
    <Tag
      className={cn(
        'rounded-card border border-line-subtle bg-bg-surface shadow-card',
        className,
      )}
    >
      {children}
    </Tag>
  );
}

export function StatusDot({
  tone,
  pulse = false,
  label,
}: {
  tone: StatusTone;
  pulse?: boolean;
  label?: string;
}): React.JSX.Element {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      className={cn('inline-block size-2 rounded-full', toneDot[tone], pulse && 'animate-pulse-soft')}
    />
  );
}

export function Badge({
  children,
  tone = 'neutral',
  dot = false,
  className,
}: {
  children: React.ReactNode;
  tone?: StatusTone;
  dot?: boolean;
  className?: string;
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-chip border px-2 py-1 text-[10px] font-bold uppercase tracking-[0.08em]',
        toneWash[tone],
        toneText[tone],
        className,
      )}
    >
      {dot ? <StatusDot tone={tone} /> : null}
      {children}
    </span>
  );
}

export function FreshnessChip({
  word,
  age,
  tone,
}: {
  word: FreshnessWord;
  age: string;
  tone: StatusTone;
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-chip border px-2 py-1 text-[10px] font-bold uppercase tracking-[0.08em]',
        toneWash[tone],
        toneText[tone],
      )}
      title={`${word} data, ${age}`}
    >
      <StatusDot tone={tone} pulse={word === 'live'} />
      <span>{word}</span>
      <span className="font-medium normal-case tracking-normal text-ink-secondary">{age}</span>
    </span>
  );
}

export function ProgressBar({
  percent,
  tone,
  label,
  className,
}: {
  percent: number | null;
  tone: StatusTone;
  label: string;
  className?: string;
}): React.JSX.Element {
  const available = percent !== null && Number.isFinite(percent);
  const width = available ? Math.min(100, Math.max(0, percent)) : 0;
  return (
    <div
      className={cn('h-1.5 overflow-hidden rounded-full bg-bg-elevated', className)}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={available ? Math.round(percent) : undefined}
    >
      <div
        className={cn('h-full rounded-full transition-[width] duration-300', toneDot[tone])}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

export function MetricCard({
  title,
  value,
  unit,
  icon: Icon,
  percent,
  tone = 'neutral',
  caption,
  className,
}: {
  title: string;
  value: string;
  unit?: string;
  icon?: LucideIcon;
  percent?: number | null;
  tone?: StatusTone;
  caption?: string;
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'min-w-0 rounded-inner border border-line-subtle bg-bg-surface p-4',
        className,
      )}
    >
      <div className="flex items-center gap-2 text-ink-secondary">
        {Icon ? <Icon className="size-4 shrink-0" aria-hidden="true" /> : null}
        <span className="truncate text-[10px] font-bold uppercase tracking-[0.12em]">{title}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span className={cn('truncate text-[26px] font-bold leading-none tracking-tight tabular-nums', toneText[tone])}>
          {value}
        </span>
        {unit ? <span className="text-xs text-ink-secondary">{unit}</span> : null}
      </div>
      {percent !== undefined ? (
        <ProgressBar percent={percent} tone={tone} label={`${title} ${value}`} className="mt-3" />
      ) : null}
      {caption ? <p className="mt-2 truncate text-xs text-ink-secondary">{caption}</p> : null}
    </div>
  );
}

export function KeyValueRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}): React.JSX.Element {
  return (
    <div className="flex min-h-7 items-start justify-between gap-4 border-b border-line-subtle py-1.5 last:border-0">
      <span className="text-xs text-ink-secondary">{label}</span>
      <span className={cn('max-w-[62%] break-words text-right text-xs font-semibold text-ink-primary', mono && 'font-mono')}>
        {value === null || value === undefined || value === '' ? 'n/a' : value}
      </span>
    </div>
  );
}

export function SectionHeader({
  title,
  icon: Icon,
  right,
  className,
}: {
  title: string;
  icon?: LucideIcon;
  right?: React.ReactNode;
  className?: string;
}): React.JSX.Element {
  return (
    <div className={cn('mb-3 flex min-h-7 items-center justify-between gap-3', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {Icon ? <Icon className="size-4 text-ink-muted" aria-hidden="true" /> : null}
        <h2 className="truncate text-[11px] font-bold uppercase tracking-[0.14em] text-ink-secondary">
          {title}
        </h2>
      </div>
      {right ? <div className="flex items-center gap-2">{right}</div> : null}
    </div>
  );
}

export function Button({
  children,
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
}): React.JSX.Element {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-button border font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-bg-base disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'min-h-9 px-3 text-xs' : 'min-h-11 px-4 text-sm',
        variant === 'primary' &&
          'border-accent bg-accent text-bg-base hover:bg-[#93adff]',
        variant === 'secondary' &&
          'border-line-subtle bg-bg-elevated text-ink-primary hover:border-line-strong hover:bg-bg-overlay',
        variant === 'ghost' &&
          'border-transparent bg-transparent text-ink-secondary hover:bg-bg-elevated hover:text-ink-primary',
        variant === 'danger' &&
          'border-status-critical/30 bg-status-critical/10 text-status-critical hover:bg-status-critical/15',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function IconButton({
  icon: Icon,
  label,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  icon: LucideIcon;
  label: string;
}): React.JSX.Element {
  return (
    <button
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex size-11 items-center justify-center rounded-button border border-line-subtle bg-bg-elevated text-ink-secondary transition-colors hover:border-line-strong hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        className,
      )}
      {...props}
    >
      <Icon className="size-4" aria-hidden="true" />
    </button>
  );
}

export function PageHeader({
  title,
  subtitle,
  eyebrow,
  actions,
}: {
  title: string;
  subtitle?: string;
  eyebrow?: string;
  actions?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-1 text-eyebrow font-bold uppercase text-accent">{eyebrow}</p>
        ) : null}
        <h1 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-[28px]">{title}</h1>
        {subtitle ? <p className="mt-1 max-w-3xl text-sm text-ink-secondary">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function EmptyState({
  title,
  message,
  icon: Icon = Inbox,
  action,
}: {
  title: string;
  message?: string;
  icon?: LucideIcon;
  action?: React.ReactNode;
}): React.JSX.Element {
  return (
    <Card className="flex flex-col items-start gap-3 p-5">
      <div className="flex size-9 items-center justify-center rounded-inner bg-bg-elevated text-ink-secondary">
        <Icon className="size-5" aria-hidden="true" />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-ink-primary">{title}</h3>
        {message ? <p className="mt-1 text-sm leading-6 text-ink-secondary">{message}</p> : null}
      </div>
      {action}
    </Card>
  );
}

export function ErrorState({
  message,
  onRetry,
  title = 'Could not load data',
}: {
  message: string;
  onRetry?: () => void;
  title?: string;
}): React.JSX.Element {
  return (
    <Card className="flex flex-col items-start gap-3 p-5">
      <div className="flex size-9 items-center justify-center rounded-inner bg-status-critical/10 text-status-critical">
        <AlertTriangle className="size-5" aria-hidden="true" />
      </div>
      <div>
        <h3 className="text-sm font-semibold text-status-critical">{title}</h3>
        <p className="mt-1 text-sm leading-6 text-ink-secondary">{message}</p>
      </div>
      {onRetry ? (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </Card>
  );
}

export function LoadingSkeleton({
  rows = 3,
  className,
}: {
  rows?: number;
  className?: string;
}): React.JSX.Element {
  return (
    <Card className={cn('animate-pulse space-y-3 p-5', className)} aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="h-12 rounded-inner bg-bg-elevated" />
      ))}
    </Card>
  );
}

export function InlineSpinner({ label = 'Loading' }: { label?: string }): React.JSX.Element {
  return (
    <span className="inline-flex items-center gap-2 text-xs text-ink-secondary">
      <Loader2 className="size-4 animate-spin" aria-hidden="true" />
      {label}
    </span>
  );
}

export function LinkArrow({ className }: { className?: string }): React.JSX.Element {
  return <ChevronRight className={cn('size-4 text-ink-muted', className)} aria-hidden="true" />;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  label: string;
}): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex flex-wrap gap-1 rounded-button border border-line-subtle bg-bg-surface p-1"
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            aria-pressed={selected}
            onClick={() => onChange(option.value)}
            className={cn(
              'min-h-9 rounded-[9px] px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
              selected
                ? 'bg-accent-soft text-accent'
                : 'text-ink-secondary hover:bg-bg-elevated hover:text-ink-primary',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
