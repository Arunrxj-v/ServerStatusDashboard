/**
 * NodeCard — the overview machine card (visual continuity with the widget
 * design): StatusDot + hostname + status word, FreshnessChip, compact CPU/RAM
 * MetricCards, temperature, RX/TX throughput, uptime, Docker role tag,
 * Ollama badge. Null metrics render "n/a" — never zeros.
 */

import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import {
  formatPercent,
  formatRate,
  formatTemp,
  formatUptime,
  parseTimestamp,
} from '../domain/format';
import { severityColor, severityForPercent, statusColor } from '../domain/status';
import type { OverviewNode } from '../domain/types';
import { Chip } from './Chip';
import { FreshnessChip } from './FreshnessChip';
import { KeyValueRow } from './KeyValueRow';
import { MetricCard } from './MetricCard';
import { StatusDot } from './StatusDot';
import { Tag } from './Tag';
import { glassCard, layout, spacing, type } from '../theme/tokens';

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
        <StatusDot
          color={statusColor(node.status)}
          label={`Status ${node.status}`}
        />
        <View style={styles.titleColumn}>
          <Text style={styles.hostname} numberOfLines={1}>
            {node.hostname ?? node.node_id}
          </Text>
          <Text style={styles.statusWord}>{node.status}</Text>
        </View>
        <FreshnessChip receivedAtMs={receivedAtMs} nowMs={nowMs} />
      </View>

      <View style={styles.metricsRow}>
        <MetricCard
          title="CPU"
          value={formatPercent(node.cpu_percent)}
          unavailable={node.cpu_percent === null}
          status={cpuSeverity}
          statusColor={severityColor(cpuSeverity)}
          variant="compact"
          testID={`${testID ?? 'node-card'}-cpu`}
        />
        <MetricCard
          title="RAM"
          value={formatPercent(node.memory_used_percent)}
          unavailable={node.memory_used_percent === null}
          status={memSeverity}
          statusColor={severityColor(memSeverity)}
          variant="compact"
          testID={`${testID ?? 'node-card'}-ram`}
        />
      </View>

      <View style={styles.factsColumn}>
        <KeyValueRow
          label="Temperature"
          value={formatTemp(node.temperature_celsius)}
        />
        <KeyValueRow
          label="RX"
          value={formatRate(node.rx_bytes_per_second)}
        />
        <KeyValueRow
          label="TX"
          value={formatRate(node.tx_bytes_per_second)}
        />
        <KeyValueRow label="Uptime" value={formatUptime(node.uptime_seconds)} />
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
      >
        {card}
      </TouchableOpacity>
    );
  }
  return card;
}

const styles = StyleSheet.create({
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  titleColumn: {
    flex: 1,
    gap: 1,
  },
  hostname: {
    ...type.body,
    fontWeight: '600',
  },
  statusWord: {
    ...type.caption,
    textTransform: 'capitalize',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  factsColumn: {
    gap: spacing.xs,
  },
  badgesRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    flexWrap: 'wrap',
  },
});
