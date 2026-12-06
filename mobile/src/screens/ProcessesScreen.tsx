/**
 * ProcessesScreen — machine selector, search field, CPU/RAM segmented sort,
 * paginated rows (pid, name, user, state, threads, cpu, mem). The agent
 * returns capped top lists (default 30) ordered server-side; we still
 * enforce the ordering locally (domain/processes.ts) so the visible order
 * is always correct. `collected_at` is shown honestly: the agent refreshes
 * the scan on a slower cadence and serves cached results between scans.
 */

import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { describeApiError } from '../api/client';
import {
  formatBytes,
  formatPercent,
  parseTimestamp,
} from '../domain/format';
import {
  filterAndSortProcesses,
  type ProcessSortKey,
} from '../domain/processes';
import { severityColor, severityForPercent } from '../domain/status';
import type { ProcessRecord } from '../domain/types';
import { useNow } from '../hooks/useNow';
import { useNodeProcesses } from '../hooks/useProcesses';
import { useNodes } from '../hooks/useNodes';
import type { ProcessesScreenProps } from '../navigation';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FreshnessChip } from '../components/FreshnessChip';
import { KeyValueRow } from '../components/KeyValueRow';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { Screen } from '../components/Screen';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
  radius,
  spacing,
  type,
} from '../theme/tokens';

const PAGE_SIZE = 15;

export function ProcessesScreen(): React.JSX.Element {
  const navigation = useNavigation<ProcessesScreenProps['navigation']>();
  const nowMs = useNow(10_000);
  const connected = useSession((state) => state.connected);
  const nodesQuery = useNodes();

  const nodes = nodesQuery.data?.nodes ?? [];
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const effectiveNodeId =
    selectedNodeId ?? (nodes.length > 0 ? nodes[0].node_id : null);

  const processes = useNodeProcesses(effectiveNodeId ?? '');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<ProcessSortKey>('cpu');
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  const summary = processes.data?.process_summary ?? null;
  const sourceList = sortBy === 'cpu' ? summary?.top_cpu : summary?.top_memory;

  const rows = useMemo(
    () => filterAndSortProcesses(sourceList, { query, sortBy }),
    [sourceList, query, sortBy],
  );

  const visibleRows = rows.slice(0, visibleCount);

  let body: React.ReactNode;
  if (!connected) {
    body = (
      <EmptyState
        title="No gateway connected"
        message="Connect to a gateway in Settings to browse processes."
        actionLabel="Open Settings"
        onAction={() => {
          navigation.navigate('More', { screen: 'Settings' });
        }}
        testID="processes-disconnected"
      />
    );
  } else if (nodes.length === 0 && !nodesQuery.data) {
    body = <LoadingSkeleton rows={4} testID="processes-skeleton" />;
  } else if (effectiveNodeId === null) {
    body = (
      <EmptyState
        title="No nodes registered"
        message="No agent has sent telemetry to the gateway yet."
        testID="processes-empty-nodes"
      />
    );
  } else if (processes.isPending && !processes.data) {
    body = <LoadingSkeleton rows={5} testID="processes-skeleton" />;
  } else if (processes.isError) {
    body = (
      <ErrorState
        message={describeApiError(processes.error)}
        onRetry={() => {
          void processes.refetch();
        }}
        testID="processes-error"
      />
    );
  } else {
    body = (
      <>
        <View style={styles.scanMetaCard} testID="processes-scan-meta">
          <KeyValueRow
            label="Processes on host"
            value={
              summary?.total_processes === null || summary?.total_processes === undefined
                ? null
                : String(summary.total_processes)
            }
          />
          <FreshnessChip
            receivedAtMs={parseTimestamp(
              processes.data?.collected_at ?? summary?.collected_at ?? null,
            )}
            nowMs={nowMs}
            testID="processes-chip"
          />
          <Text style={styles.scanNote}>
            The agent refreshes the process scan on a slower cadence and serves
            the cached result between scans.
          </Text>
        </View>

        {visibleRows.length === 0 ? (
          <EmptyState
            title={query ? 'No processes match your search' : 'No process data'}
            message={
              query
                ? `Nothing matches "${query}" in this top list. The agent reports only the top processes.`
                : 'This node has not reported a process scan yet.'
            }
            testID="processes-empty"
          />
        ) : (
          <View style={[glassCard, styles.listCard]} testID="processes-list">
            {visibleRows.map((record) => (
              <ProcessRow key={`${record.pid}-${record.name ?? ''}`} record={record} />
            ))}
            {visibleCount < rows.length ? (
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="Show more processes"
                onPress={() => {
                  setVisibleCount((count) => count + PAGE_SIZE);
                }}
                style={styles.showMore}
              >
                <Text style={styles.showMoreLabel}>
                  Show more ({visibleCount} of {rows.length})
                </Text>
              </TouchableOpacity>
            ) : (
              <Text style={styles.scanNote}>
                Showing {rows.length} of {rows.length} reported
                {sourceList ? ` (agent sends top ${sourceList.length})` : ''}.
              </Text>
            )}
          </View>
        )}
      </>
    );
  }

  return (
    <Screen title="Processes">
      {connected && nodes.length > 0 ? (
        <View style={styles.selectorRow} testID="processes-selector">
          {nodes.map((node) => (
            <TouchableOpacity
              key={node.node_id}
              accessibilityRole="button"
              accessibilityLabel={`Select ${node.hostname ?? node.node_id}`}
              onPress={() => {
                setSelectedNodeId(node.node_id);
                setVisibleCount(PAGE_SIZE);
              }}
              style={[
                styles.selectorChip,
                effectiveNodeId === node.node_id ? styles.selectorChipActive : null,
              ]}
            >
              <Text
                style={[
                  styles.selectorLabel,
                  effectiveNodeId === node.node_id
                    ? styles.selectorLabelActive
                    : null,
                ]}
                numberOfLines={1}
              >
                {node.hostname ?? node.node_id}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      {connected ? (
        <>
          <TextInput
            accessibilityLabel="Search processes"
            placeholder="Search name or user"
            placeholderTextColor={palette.text.secondary}
            value={query}
            onChangeText={(text) => {
              setQuery(text);
              setVisibleCount(PAGE_SIZE);
            }}
            style={styles.searchInput}
            testID="processes-search"
          />
          <View style={styles.sortRow} testID="processes-sort">
            {(['cpu', 'memory'] as const).map((key) => (
              <TouchableOpacity
                key={key}
                accessibilityRole="button"
                accessibilityLabel={`Sort by ${key === 'cpu' ? 'CPU' : 'RAM'}`}
                onPress={() => {
                  setSortBy(key);
                  setVisibleCount(PAGE_SIZE);
                }}
                style={[
                  styles.sortOption,
                  sortBy === key ? styles.sortOptionActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.sortLabel,
                    sortBy === key ? styles.sortLabelActive : null,
                  ]}
                >
                  {key === 'cpu' ? 'Sort by CPU' : 'Sort by RAM'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </>
      ) : null}

      {body}
    </Screen>
  );
}

function ProcessRow({ record }: { record: ProcessRecord }): React.JSX.Element {
  const cpuSeverity = severityForPercent(record.cpu_percent);
  const memSeverity = severityForPercent(record.memory_percent);
  return (
    <View style={styles.processRow} testID={`process-row-${record.pid}`}>
      <View style={styles.processMainColumn}>
        <Text style={styles.processName} numberOfLines={1}>
          {record.name ?? 'unknown'}
        </Text>
        <Text style={styles.processMeta} numberOfLines={1}>
          pid {record.pid} · {record.username ?? 'user n/a'} ·{' '}
          {record.status ?? 'state n/a'} ·{' '}
          {record.num_threads === null ? 'threads n/a' : `${record.num_threads} thr`}
        </Text>
      </View>
      <View style={styles.processMetricColumn}>
        <Text style={[styles.processMetric, { color: severityColor(cpuSeverity) }]}>
          {formatPercent(record.cpu_percent, 0)}
        </Text>
        <Text style={[styles.processMetric, { color: severityColor(memSeverity) }]}>
          {formatPercent(record.memory_percent, 0)}
        </Text>
        <Text style={styles.processRss}>{formatBytes(record.memory_rss_bytes)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({

  selectorRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  selectorChip: {
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.chip,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    paddingHorizontal: spacing.md,
    minHeight: layout.touchTarget,
    justifyContent: 'center',
  },
  selectorChipActive: {
    borderColor: palette.accent.primary,
  },
  selectorLabel: {
    ...type.body,
    color: palette.text.secondary,
    fontSize: 13,
  },
  selectorLabelActive: {
    color: palette.accent.primary,
    fontWeight: '600',
  },
  searchInput: {
    ...type.body,
    backgroundColor: palette.bg.elevated,
    borderColor: palette.border.subtle,
    borderWidth: 1,
    borderRadius: radius.button,
    paddingHorizontal: spacing.lg,
    minHeight: layout.touchTarget,
    color: palette.text.primary,
  },
  sortRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  sortOption: {
    flex: 1,
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    minHeight: layout.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sortOptionActive: {
    borderColor: palette.accent.primary,
  },
  sortLabel: {
    ...type.caption,
    color: palette.text.secondary,
    fontWeight: '600',
  },
  sortLabelActive: {
    color: palette.accent.primary,
  },
  scanMetaCard: {
    ...glassCard,
    padding: layout.cardPadding,
    gap: spacing.sm,
  },
  scanNote: {
    ...type.caption,
  },
  listCard: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  processRow: {
    flexDirection: 'row',
    gap: spacing.md,
    alignItems: 'center',
  },
  processMainColumn: {
    flex: 1,
    gap: 2,
  },
  processName: {
    ...type.body,
    fontWeight: '600',
    fontSize: 14,
  },
  processMeta: {
    ...type.caption,
  },
  processMetricColumn: {
    alignItems: 'flex-end',
    gap: 1,
  },
  processMetric: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  processRss: {
    ...type.caption,
    fontVariant: ['tabular-nums'],
  },
  showMore: {
    minHeight: layout.touchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: palette.bg.elevated,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
  },
  showMoreLabel: {
    ...type.body,
    color: palette.accent.primary,
    fontWeight: '600',
  },
});

