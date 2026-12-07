/**
 * ProcessesScreen — machine selector, search, CPU/RAM sort, paginated rows.
 * The agent returns capped top lists (default 30) ordered server-side; the
 * domain helper enforces ordering locally. `collected_at` is shown honestly.
 */

import React, { useMemo, useState } from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { ListTree, MemoryStick, Search, Cpu } from 'lucide-react-native';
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
import { uniqueKeys } from '../domain/keys';
import { severityColor, severityForPercent } from '../domain/status';
import type { ProcessRecord } from '../domain/types';
import { useNow } from '../hooks/useNow';
import { useNodeProcesses } from '../hooks/useProcesses';
import { useNodes } from '../hooks/useNodes';
import type { ProcessesScreenProps } from '../navigation';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FreshnessChip } from '../components/FreshnessChip';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { Screen } from '../components/Screen';
import { SegmentedControl } from '../components/SegmentedControl';
import { useSession } from '../state/session';
import {
  glassCard,
  iconSize,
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
  const rowKeys = useMemo(
    () =>
      uniqueKeys(
        visibleRows,
        (record) => `${effectiveNodeId ?? 'node'}-${record.pid}`,
      ),
    [visibleRows, effectiveNodeId],
  );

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
    body = <LoadingSkeleton rows={3} testID="processes-skeleton" />;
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
        <View style={[glassCard, styles.scanCard]} testID="processes-scan-meta">
          <View style={styles.scanHeader}>
            <View style={styles.scanIcon}>
              <ListTree
                size={iconSize.md}
                color={palette.accent.primary}
                strokeWidth={2}
              />
            </View>
            <View style={styles.scanText}>
              <Text style={styles.scanTitle}>
                {summary?.total_processes === null ||
                summary?.total_processes === undefined
                  ? 'Process scan'
                  : `${summary.total_processes} processes on host`}
              </Text>
              <Text style={styles.scanNote}>
                Agent scan cadence is slower than telemetry; cached results are
                served between scans.
              </Text>
            </View>
            <FreshnessChip
              receivedAtMs={parseTimestamp(
                processes.data?.collected_at ?? summary?.collected_at ?? null,
              )}
              nowMs={nowMs}
              testID="processes-chip"
            />
          </View>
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
            <View style={styles.tableHeader}>
              <Text style={[styles.tableHeaderText, styles.nameColumn]}>
                Process
              </Text>
              <Text style={styles.tableHeaderText}>CPU</Text>
              <Text style={styles.tableHeaderText}>MEM</Text>
            </View>
            {visibleRows.map((record, index) => (
              <ProcessRow key={rowKeys[index]} record={record} />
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
                Showing {rows.length} reported
                {sourceList ? ` (agent sends top ${sourceList.length})` : ''}.
              </Text>
            )}
          </View>
        )}
      </>
    );
  }

  return (
    <Screen
      title="Processes"
      subtitle="Live process inventory from the selected machine"
    >
      {connected && nodes.length > 0 ? (
        <View style={styles.selectorRow} testID="processes-selector">
          {nodes.map((node) => {
            const selected = effectiveNodeId === node.node_id;
            return (
              <TouchableOpacity
                key={node.node_id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={`Select ${node.hostname ?? node.node_id}`}
                onPress={() => {
                  setSelectedNodeId(node.node_id);
                  setVisibleCount(PAGE_SIZE);
                }}
                style={[
                  styles.selectorChip,
                  selected ? styles.selectorChipActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.selectorLabel,
                    selected ? styles.selectorLabelActive : null,
                  ]}
                  numberOfLines={1}
                >
                  {node.hostname ?? node.node_id}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      ) : null}

      {connected ? (
        <>
          <View style={styles.searchRow}>
            <Search
              size={iconSize.sm}
              color={palette.text.muted}
              strokeWidth={2}
            />
            <TextInput
              accessibilityLabel="Search processes"
              placeholder="Search name or user"
              placeholderTextColor={palette.text.muted}
              value={query}
              onChangeText={(text) => {
                setQuery(text);
                setVisibleCount(PAGE_SIZE);
              }}
              style={styles.searchInput}
              testID="processes-search"
            />
          </View>
          <SegmentedControl<ProcessSortKey>
            options={[
              { value: 'cpu', label: 'CPU', icon: Cpu },
              { value: 'memory', label: 'Memory', icon: MemoryStick },
            ]}
            value={sortBy}
            onChange={(value) => {
              setSortBy(value);
              setVisibleCount(PAGE_SIZE);
            }}
            label="Sort processes"
            testID="processes-sort"
          />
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
          {record.num_threads === null
            ? 'threads n/a'
            : `${record.num_threads} thr`}
        </Text>
      </View>
      <Text
        style={[
          styles.processMetric,
          { color: severityColor(cpuSeverity) },
        ]}
      >
        {formatPercent(record.cpu_percent, 0)}
      </Text>
      <View style={styles.memColumn}>
        <Text
          style={[
            styles.processMetric,
            { color: severityColor(memSeverity) },
          ]}
        >
          {formatPercent(record.memory_percent, 0)}
        </Text>
        <Text style={styles.processRss}>
          {formatBytes(record.memory_rss_bytes)}
        </Text>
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
    backgroundColor: palette.bg.surface,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: palette.border.subtle,
    paddingHorizontal: spacing.md,
    minHeight: layout.touchTarget,
    justifyContent: 'center',
    flexGrow: 1,
  },
  selectorChipActive: {
    borderColor: palette.accent.primary,
    backgroundColor: palette.accent.soft,
  },
  selectorLabel: {
    ...type.bodyStrong,
    color: palette.text.secondary,
    fontSize: 13,
  },
  selectorLabelActive: {
    color: palette.accent.primary,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: palette.bg.surface,
    borderColor: palette.border.subtle,
    borderWidth: 1,
    borderRadius: radius.button,
    paddingHorizontal: spacing.md,
    minHeight: layout.touchTarget,
  },
  searchInput: {
    ...type.body,
    flex: 1,
    color: palette.text.primary,
    paddingVertical: 0,
  },
  scanCard: {
    padding: layout.cardPadding,
  },
  scanHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  scanIcon: {
    width: 34,
    height: 34,
    borderRadius: radius.inner,
    backgroundColor: palette.accent.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanText: {
    flex: 1,
    gap: 1,
  },
  scanTitle: {
    ...type.bodyStrong,
  },
  scanNote: {
    ...type.caption,
    fontSize: 11,
  },
  listCard: {
    padding: layout.cardPadding,
    gap: spacing.sm,
  },
  tableHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingBottom: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
  },
  tableHeaderText: {
    ...type.microLabel,
    fontSize: 9,
    width: 46,
    textAlign: 'right',
  },
  nameColumn: {
    flex: 1,
    width: undefined,
    textAlign: 'left',
  },
  processRow: {
    flexDirection: 'row',
    gap: spacing.md,
    alignItems: 'center',
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
  },
  processMainColumn: {
    flex: 1,
    gap: 1,
  },
  processName: {
    ...type.bodyStrong,
    fontSize: 13,
  },
  processMeta: {
    ...type.caption,
    fontSize: 10,
  },
  processMetric: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    width: 46,
    textAlign: 'right',
  },
  memColumn: {
    width: 62,
    alignItems: 'flex-end',
  },
  processRss: {
    ...type.caption,
    fontSize: 9,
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
    ...type.bodyStrong,
    color: palette.accent.primary,
    fontSize: 13,
  },
});
