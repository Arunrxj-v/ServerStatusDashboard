import { useId } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Activity } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatAxisTime } from '../lib/format';

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
}

export interface ChartPoint {
  t: number;
  [key: string]: number | null;
}

export function MetricChart({
  data,
  series,
  rangeMinutes,
  height = 220,
  yDomain,
  formatY,
  formatValue,
  emptyMessage = 'No historical samples were returned for this range.',
  icon: Icon = Activity,
  title,
}: {
  data: ChartPoint[];
  series: ChartSeries[];
  rangeMinutes: number;
  height?: number;
  yDomain?: [number, number];
  formatY?: (value: number) => string;
  formatValue?: (value: number, key: string) => string;
  emptyMessage?: string;
  icon?: LucideIcon;
  title?: string;
}): React.JSX.Element {
  const gradientId = useId().replace(/:/g, '');
  const hasData = data.length > 0 && data.some((point) => series.some((item) => point[item.key] !== null));
  if (!hasData) {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-inner border border-dashed border-line-subtle px-4 text-center">
        <Icon className="size-5 text-ink-muted" aria-hidden="true" />
        <p className="text-sm text-ink-secondary">{emptyMessage}</p>
      </div>
    );
  }

  const summary = series
    .map((item) => {
      const values = data
        .map((point) => point[item.key])
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      if (values.length === 0) return `${item.label}: no samples`;
      return `${item.label}: latest ${formatValue ? formatValue(values[values.length - 1], item.key) : values[values.length - 1].toFixed(1)}, minimum ${formatValue ? formatValue(Math.min(...values), item.key) : Math.min(...values).toFixed(1)}, maximum ${formatValue ? formatValue(Math.max(...values), item.key) : Math.max(...values).toFixed(1)}`;
    })
    .join('; ');

  return (
    <div className="w-full">
      <p className="sr-only">{summary}</p>
      <div role="img" aria-label={title || 'Time series chart'}>
        <ResponsiveContainer width="100%" height={height}>
        <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <defs>
            {series.map((item) => (
              <linearGradient key={item.key} id={`fill-${gradientId}-${item.key}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={item.color} stopOpacity={0.22} />
                <stop offset="100%" stopColor={item.color} stopOpacity={0.01} />
              </linearGradient>
            ))}
          </defs>
          <CartesianGrid stroke="rgba(148,163,184,0.12)" strokeDasharray="3 4" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            domain={['dataMin', 'dataMax']}
            tickFormatter={(value: number) => formatAxisTime(value, rangeMinutes)}
            stroke="#64748B"
            tick={{ fill: '#64748B', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            minTickGap={36}
          />
          <YAxis
            domain={yDomain}
            tickFormatter={formatY}
            stroke="#64748B"
            tick={{ fill: '#64748B', fontSize: 11 }}
            tickLine={false}
            axisLine={false}
            width={52}
          />
          <Tooltip
            contentStyle={{
              background: '#0D1422',
              border: '1px solid rgba(148,163,184,0.22)',
              borderRadius: 12,
              color: '#F8FAFC',
              fontSize: 12,
            }}
            labelStyle={{ color: '#93A1B8', marginBottom: 4 }}
            labelFormatter={(value) => new Date(Number(value)).toLocaleString()}
            formatter={(value, name) => {
              if (typeof value !== 'number' || !Number.isFinite(value)) return ['n/a', String(name)];
              return [formatValue ? formatValue(value, String(name)) : value.toFixed(1), String(name)];
            }}
          />
          {series.length > 1 ? (
            <Legend
              verticalAlign="top"
              align="right"
              iconType="circle"
              iconSize={7}
              wrapperStyle={{ color: '#93A1B8', fontSize: 11, paddingBottom: 8 }}
            />
          ) : null}
          {series.map((item) => (
            <Area
              key={item.key}
              type="monotone"
              dataKey={item.key}
              name={item.label}
              stroke={item.color}
              strokeWidth={1.8}
              fill={`url(#fill-${gradientId}-${item.key})`}
              fillOpacity={1}
              connectNulls={false}
              dot={false}
              activeDot={{ r: 3, strokeWidth: 0 }}
              isAnimationActive={false}
            />
          ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
