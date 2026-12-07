/**
 * DockerScreen — swarm nodes, services and containers (read-only). Node
 * availability and container health are independent facts; unavailable
 * Docker is a normal state, not an error.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Activity, Boxes, Layers, Server } from 'lucide-react-native';
import { describeApiError } from '../api/client';
import { formatBytes, formatPercent } from '../domain/format';
import { uniqueKeys } from '../domain/keys';
import {
  containerHealthTone,
  dockerStateTone,
} from '../domain/status';
import type {
  DockerContainerInfo,
  DockerServiceInfo,
  DockerSwarmNode,
} from '../domain/types';
import {
  useDockerContainers,
  useDockerNodes,
  useDockerServices,
} from '../hooks/useDocker';
import { useNow } from '../hooks/useNow';
import type { DockerScreenProps } from '../navigation';
import { Chip } from '../components/Chip';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FreshnessChip } from '../components/FreshnessChip';
import { KeyValueRow } from '../components/KeyValueRow';
import { LoadingSkeleton } from '../components/LoadingSkeleton';
import { Screen } from '../components/Screen';
import { SectionHeader } from '../components/SectionHeader';
import { SummaryTile } from '../components/SummaryTile';
import { Tag } from '../components/Tag';
import { useSession } from '../state/session';
import {
  glassCard,
  layout,
  palette,
  spacing,
  type,
} from '../theme/tokens';

export function DockerScreen(): React.JSX.Element {
  const navigation = useNavigation<DockerScreenProps['navigation']>();
  const nowMs = useNow(10_000);
  const connected = useSession((state) => state.connected);
  const nodesQuery = useDockerNodes();
  const servicesQuery = useDockerServices();
  const containersQuery = useDockerContainers();

  const swarmNodes = nodesQuery.data?.nodes ?? [];
  const services = servicesQuery.data?.services ?? [];
  const containers = containersQuery.data?.containers ?? [];

  const nodesPending = nodesQuery.isPending && !nodesQuery.data;
  const servicesPending = servicesQuery.isPending && !servicesQuery.data;
  const containersPending =
    containersQuery.isPending && !containersQuery.data;
  const servicesFailed = servicesQuery.isError;
  const containersFailed = containersQuery.isError;
  const loadingAny = nodesPending || servicesPending || containersPending;
  const errorAll =
    nodesQuery.isError && servicesQuery.isError && containersQuery.isError;
  const noData =
    swarmNodes.length === 0 &&
    services.length === 0 &&
    containers.length === 0;

  let body: React.ReactNode;
  if (!connected) {
    body = (
      <EmptyState
        title="No gateway connected"
        message="Connect to a gateway in Settings to inspect the swarm."
        actionLabel="Open Settings"
        onAction={() => {
          navigation.navigate('More', { screen: 'Settings' });
        }}
        testID="docker-disconnected"
      />
    );
  } else if (loadingAny) {
    body = <LoadingSkeleton rows={4} testID="docker-skeleton" />;
  } else if (errorAll) {
    body = (
      <ErrorState
        message={describeApiError(nodesQuery.error ?? servicesQuery.error)}
        onRetry={() => {
          void nodesQuery.refetch();
          void servicesQuery.refetch();
          void containersQuery.refetch();
        }}
        testID="docker-error"
      />
    );
  } else if (noData) {
    body = (
      <EmptyState
        title="No Docker data"
        message="No agent currently reports Docker. When the Docker socket is absent or unreadable the agent reports available: false — that is not an error. Install the agent with docker group access (or the socket proxy) to see the cluster here."
        testID="docker-empty"
      />
    );
  } else {
    const unhealthy = containers.filter(
      (container) =>
        container.health === 'unhealthy' || container.state === 'exited',
    ).length;
    body = (
      <>
        <View style={styles.summaryRow}>
          <SummaryTile
            icon={Server}
            label="Swarm nodes"
            value={String(swarmNodes.length)}
            tone="accent"
          />
          <SummaryTile
            icon={Layers}
            label="Services"
            value={String(services.length)}
            tone="accent"
          />
          <SummaryTile
            icon={Boxes}
            label="Containers"
            value={String(containers.length)}
            tone={unhealthy > 0 ? 'warning' : 'healthy'}
          />
          <SummaryTile
            icon={Activity}
            label="Unhealthy"
            value={String(unhealthy)}
            tone={unhealthy > 0 ? 'critical' : 'neutral'}
          />
        </View>
        <SwarmOverview nodes={swarmNodes} />
        <ServicesSection
          services={services}
          pending={servicesPending}
          error={servicesFailed}
          onRetry={() => {
            void servicesQuery.refetch();
          }}
        />
        <ContainersSection
          containers={containers}
          error={containersFailed}
          onRetry={() => {
            void containersQuery.refetch();
          }}
        />
      </>
    );
  }

  return (
    <Screen
      title="Docker"
      subtitle="Read-only Swarm and container inventory"
      headerRight={
        connected && containersQuery.dataUpdatedAt > 0 ? (
          <FreshnessChip
            receivedAtMs={containersQuery.dataUpdatedAt}
            nowMs={nowMs}
            testID="docker-chip"
          />
        ) : null
      }
    >
      {body}
    </Screen>
  );
}

function SwarmOverview({
  nodes,
}: {
  nodes: DockerSwarmNode[];
}): React.JSX.Element | null {
  if (nodes.length === 0) {
    return null;
  }
  const keys = uniqueKeys(
    nodes,
    (node) => node.node_id ?? node.hostname ?? 'node',
  );
  return (
    <View>
      <SectionHeader title="Swarm nodes" icon={Server} />
      <View style={[glassCard, styles.card]} testID="docker-swarm">
        {nodes.map((node, index) => (
          <View key={keys[index]} style={styles.nodeBlock}>
            <View style={styles.nodeTitleRow}>
              <Text style={styles.nodeTitle} numberOfLines={1}>
                {node.hostname ?? node.node_id ?? 'node'}
              </Text>
              {node.swarm_node_state ? (
                <Tag
                  label={node.swarm_node_state}
                  severity={
                    node.swarm_node_state === 'ready' ? 'healthy' : 'warning'
                  }
                />
              ) : null}
            </View>
            <View style={styles.badgesRow}>
              {node.node_role ? (
                <Tag
                  label={`role: ${node.node_role}`}
                  severity={
                    node.node_role === 'manager' ? 'healthy' : 'unknown'
                  }
                />
              ) : null}
              {node.node_availability ? (
                <Tag
                  label={`availability: ${node.node_availability}`}
                  severity={
                    node.node_availability === 'active'
                      ? 'healthy'
                      : 'warning'
                  }
                />
              ) : null}
              {node.manager_status ? (
                <Chip label={`manager: ${node.manager_status}`} tone="accent" />
              ) : null}
              {node.engine_version ? (
                <Chip label={`engine ${node.engine_version}`} />
              ) : null}
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

function ServicesSection({
  services,
  pending,
  error,
  onRetry,
}: {
  services: DockerServiceInfo[];
  pending: boolean;
  error: boolean;
  onRetry: () => void;
}): React.JSX.Element {
  const keys = uniqueKeys(
    services,
    (service) => service.id ?? service.name ?? 'service',
  );
  return (
    <View>
      <SectionHeader title="Services" icon={Layers} />
      {error ? (
        <ErrorState message="Could not load swarm services." onRetry={onRetry} />
      ) : pending ? (
        <LoadingSkeleton rows={2} rowHeight={48} />
      ) : services.length === 0 ? (
        <Text style={styles.meta}>
          No services reported (services are read from a swarm manager).
        </Text>
      ) : (
        <View style={[glassCard, styles.card]} testID="docker-services">
          {services.map((service, index) => {
            const desired = service.desired_replicas;
            const running = service.running_replicas;
            const mismatch =
              desired !== null && running !== null && running < desired;
            return (
              <View key={keys[index]} style={styles.nodeBlock}>
                <View style={styles.nodeTitleRow}>
                  <Text style={styles.nodeTitle} numberOfLines={1}>
                    {service.name ?? 'service'}
                  </Text>
                  <Tag
                    label={
                      desired === null || running === null
                        ? 'replicas n/a'
                        : `${running}/${desired} running`
                    }
                    severity={mismatch ? 'warning' : 'healthy'}
                  />
                </View>
                <Text style={styles.meta} numberOfLines={1}>
                  {service.image ?? 'image n/a'}
                  {service.mode ? ` · ${service.mode}` : ''}
                </Text>
                {mismatch ? (
                  <Text style={styles.warningNote}>
                    Running fewer replicas than desired — the cluster has not
                    converged (or the service is scaling down).
                  </Text>
                ) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

function ContainersSection({
  containers,
  error,
  onRetry,
}: {
  containers: DockerContainerInfo[];
  error: boolean;
  onRetry: () => void;
}): React.JSX.Element {
  if (error) {
    return (
      <View>
        <SectionHeader title="Containers" icon={Boxes} />
        <ErrorState message="Could not load containers." onRetry={onRetry} />
      </View>
    );
  }
  const groups = new Map<string, DockerContainerInfo[]>();
  for (const container of containers) {
    const key = container.node_id ?? 'unknown node';
    const list = groups.get(key) ?? [];
    list.push(container);
    groups.set(key, list);
  }
  return (
    <View>
      <SectionHeader title="Containers" icon={Boxes} />
      {containers.length === 0 ? (
        <Text style={styles.meta}>No containers reported.</Text>
      ) : (
        Array.from(groups.entries()).map(([nodeId, list]) => {
          const containerKeys = uniqueKeys(
            list,
            (container) => container.id ?? container.name ?? 'container',
          );
          return (
            <View key={nodeId} style={styles.containerGroup}>
              <Text style={styles.groupTitle}>{nodeId}</Text>
              <View
                style={[glassCard, styles.card]}
                testID={`docker-containers-${nodeD(nodeId)}`}
              >
                {list.map((container, index) => (
                  <ContainerRow
                    key={containerKeys[index]}
                    container={container}
                  />
                ))}
              </View>
            </View>
          );
        })
      )}
    </View>
  );
}

function nodeD(nodeId: string): string {
  return nodeId.replace(/[^a-z0-9._-]/gi, '-');
}

function ContainerRow({
  container,
}: {
  container: DockerContainerInfo;
}): React.JSX.Element {
  const stateTone = dockerStateTone(container.state);
  const healthTone = containerHealthTone(container.health);
  const cpu = container.cpu_percent;
  return (
    <View style={styles.nodeBlock}>
      <View style={styles.nodeTitleRow}>
        <Text style={styles.nodeTitle} numberOfLines={1}>
          {container.name ?? 'container'}
        </Text>
        <Tag label={container.state ?? 'state n/a'} severity={stateTone} />
      </View>
      <Text style={styles.meta} numberOfLines={1}>
        {container.image ?? 'image n/a'}
        {container.status ? ` · ${container.status}` : ''}
      </Text>
      <View style={styles.badgesRow}>
        {container.health ? (
          <Tag label={`health: ${container.health}`} severity={healthTone} />
        ) : null}
        {container.restart_count !== null && container.restart_count > 0 ? (
          <Tag
            label={`restarts: ${container.restart_count}`}
            severity={container.restart_count > 5 ? 'warning' : 'unknown'}
          />
        ) : null}
      </View>
      <KeyValueRow
        label="CPU / memory"
        value={
          cpu === null && container.memory_used_bytes === null
            ? null
            : `${formatPercent(cpu, 0)} / ${formatBytes(
                container.memory_used_bytes,
              )}`
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  summaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  card: {
    padding: layout.cardPadding,
    gap: spacing.md,
  },
  nodeBlock: {
    gap: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: palette.border.subtle,
    paddingBottom: spacing.md,
  },
  nodeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  nodeTitle: {
    ...type.bodyStrong,
    flex: 1,
  },
  badgesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  meta: {
    ...type.caption,
  },
  warningNote: {
    ...type.caption,
    color: palette.status.warning,
  },
  containerGroup: {
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  groupTitle: {
    ...type.cardTitle,
  },
});
