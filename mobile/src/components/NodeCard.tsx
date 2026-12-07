/**
 * NodeCard — the overview machine card. Compact but information-dense:
 * identity/status, CPU + RAM with bars, temperature/network/uptime facts,
 * Docker role and Ollama badge. Null metrics render "n/a", never zeros.
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  Clock3,
  Cpu,
  MemoryStick,
  Server,
  Thermometer,
} from 'lucide-react-native';
import {
  formatPercent,
  formatRate,
  formatTemp,
  formatUptime,
  parseTimestamp,
} from '../domain/format';
import {
  severityColor,
  severityForPercent,
  statusColor,
} from '../domain/status';
import type { OverviewNode } from '../domain/types';
import { Chip } from './Chip';
import { FreshnessChip } from './FreshnessChip';
import { MetricCard } from './MetricCard';
import { StatusDot } from './StatusDot';
import { Tag } from './Tag';
import {
  glassCard,
  iconSize,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

export interface NodeCardProps {
  node: OverviewNode;
  nowMs: number;
  onPress?: () => void;
  testID?: string;
}

export function NodeCard({
  node,
  nowMs,
  onPress,
  testID,
}: NodeCardProps): React.JSX.Element {
  const receivedAtMs = parseTimestamp(node.last_telemetry_at);
  const cpuSeverity = severityForPercent(node.cpu_percent);
  const memSeverity = severityForPercent(node.memory_used_percent);

  const card = (
    <View style={[glassCard, styles.card]} testID={testID}>
      <View style={styles.headerRow}>
        <View style={styles.iconWrap}>
          <Server
            size={iconSize.md}
            color={palette.accent.primary}
            strokeWidth={1.8}
          />
        </View>
        <View style={styles.titleColumn}>
          <Text style={styles.hostname} numberOfLines={1}>
            {node.hostname ?? node.node_id}
          </Text>
          <View style={styles.statusRow}>
            <StatusDot
              color={statusColor(node.status)}
              label={`Status ${node.status}`}
              size={7}
            />
            <Text style={styles.statusWord}>{node.status}</Text>
          </View>
        </View>
        <FreshnessChip receivedAtMs={receivedAtMs} nowMs={nowMs} />
        {onPress ? (
          <ChevronRight
            size={iconSize.sm}
            color={palette.text.muted}
            strokeWidth={2}
          />
        ) : null}
      </View>

      <View style={styles.metricsRow}>
        <MetricCard
          title="CPU"
          value={formatPercent(node.cpu_percent)}
          unavailable={node.cpu_percent === null}
          variant="compact"
          icon={Cpu}
          percent={node.cpu_percent}
          valueColor={severityColor(cpuSeverity)}
          testID={`${testID ?? 'node-card'}-cpu`}
        />
        <MetricCard
          title="RAM"
          value={formatPercent(node.memory_used_percent)}
          unavailable={node.memory_used_percent === null}
          variant="compact"
          icon={MemoryStick}
          percent={node.memory_used_percent}
          valueColor={severityColor(memSeverity)}
          testID={`${testID ?? 'node-card'}-ram`}
        />
      </View>

      <View style={styles.factsGrid}>
        <Fact
          icon={Thermometer}
          label="Temperature"
          value={formatTemp(node.temperature_celsius)}
        />
        <Fact
          icon={Clock3}
          label="Uptime"
          value={formatUptime(node.uptime_seconds)}
        />
        <Fact
          icon={ArrowDownToLine}
          label="RX"
          value={formatRate(node.rx_bytes_per_second)}
        />
        <Fact
          icon={ArrowUpFromLine}
          label="TX"
          value={formatRate(node.tx_bytes_per_second)}
        />
      </View>

      <View style={styles.badgesRow}>
        {node.docker_node_role ? (
          <Tag label={`docker ${node.docker_node_role}`} />
        ) : null}
        {node.ollama_available ? <Chip label="Ollama" tone="accent" /> : null}
      </View>
    </View>
  );

  if (onPress) {
    return (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`Open details for ${node.hostname ?? node.node_id}`}
        onPress={onPress}
        activeOpacity={0.85}
      >
        {card}
      </TouchableOpacity>
    );
  }
  return card;
}

function Fact({
  icon: IconComponent,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
}): React.JSX.Element {
  return (
    <View style={styles.fact}>
      <IconComponent
        size={iconSize.sm}
        color={palette.text.muted}
        strokeWidth={1.8}
      />
      <View style={styles.factText}>
        <Text style={styles.factLabel} numberOfLines={1}>
          {label}
        </Text>
        <Text style={styles.factValue} numberOfLines={1}>
          {value}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: radius.inner,
    backgroundColor: palette.accent.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleColumn: {
    flex: 1,
    gap: 2,
  },
  hostname: {
    ...type.bodyStrong,
    fontSize: 16,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  statusWord: {
    ...type.caption,
    fontSize: 11,
    textTransform: 'capitalize',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  factsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  fact: {
    width: '48%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: palette.bg.base,
    borderRadius: radius.inner,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  factText: {
    flex: 1,
    gap: 0,
  },
  factLabel: {
    ...type.microLabel,
    fontSize: 9,
  },
  factValue: {
    ...type.bodyStrong,
    fontSize: 12,
    color: palette.text.primary,
  },
  badgesRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    flexWrap: 'wrap',
    minHeight: 1,
  },
});
