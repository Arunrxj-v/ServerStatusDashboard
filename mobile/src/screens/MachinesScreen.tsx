/**
 * MachinesScreen — thin node picker: live NodeCards linking to
 * MachineDetail. Counts toward the 8 contract screens as the
 * "machine picker" half of Machine details.
 */

import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { describeApiError } from '../api/client';
import { useNow } from '../hooks/useNow';
import { useOverview } from '../hooks/useOverview';
import type { MachinesScreenProps } from '../navigation';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FreshnessChip } from '../components/FreshnessChip';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { NodeCard } from '../components/NodeCard';
import { Screen } from '../components/Screen';
import { useSession } from '../state/session';
import { palette, spacing, type } from '../theme/tokens';

export function MachinesScreen(): React.JSX.Element {
  const navigation = useNavigation<MachinesScreenProps['navigation']>();
  const nowMs = useNow();
  const connected = useSession((state) => state.connected);
  const overview = useOverview();

  let body: React.ReactNode;
  if (!connected) {
    body = (
      <EmptyState
        title="No gateway connected"
        message="Connect to a gateway in Settings to see your machines."
        actionLabel="Open Settings"
        onAction={() => {
          navigation.navigate('More', { screen: 'Settings' });
        }}
        testID="machines-disconnected"
      />
    );
  } else if (overview.isPending && !overview.data) {
    body = <LoadingSkeleton rows={2} rowHeight={150} testID="machines-skeleton" />;
  } else if (overview.isError) {
    body = (
      <ErrorState
        message={describeApiError(overview.error)}
        onRetry={() => {
          void overview.refetch();
        }}
        testID="machines-error"
      />
    );
  } else {
    const nodes = overview.data?.nodes ?? [];
    body =
      nodes.length === 0 ? (
        <EmptyState
          title="No nodes registered"
          message="No agent has sent telemetry to the gateway yet."
          testID="machines-empty"
        />
      ) : (
        <>
          {nodes.map((node) => (
            <NodeCard
              key={node.node_id}
              node={node}
              nowMs={nowMs}
              onPress={() => {
                navigation.navigate('MachineDetail', { nodeId: node.node_id });
              }}
              testID={`machines-node-${node.node_id}`}
            />
          ))}
          <Text style={styles.hint}>
            Tap a machine for CPU cores, memory, storage, network, sensors,
            GPU, system and Docker detail.
          </Text>
        </>
      );
  }

  return (
    <Screen
      title="Machines"
      headerRight={
        connected ? (
          <FreshnessChip
            receivedAtMs={
              overview.dataUpdatedAt > 0 ? overview.dataUpdatedAt : null
            }
            nowMs={nowMs}
            testID="machines-chip"
          />
        ) : null
      }
    >
      {body}
    </Screen>
  );
}

const styles = StyleSheet.create({
  hint: {
    ...type.caption,
    color: palette.text.secondary,
    textAlign: 'center',
    paddingTop: spacing.sm,
  },
});
