package com.homelabmonitor.widget

import com.homelabmonitor.model.DotToken
import com.homelabmonitor.model.Freshness
import com.homelabmonitor.model.NodeSnapshot
import com.homelabmonitor.model.NodeStatus
import com.homelabmonitor.model.WidgetUiModel

/**
 * Pure per-machine projection of the shared widget snapshot.
 *
 * A widget type is permanently bound to exactly one [MachineWidgetSpec]. The
 * shared DataStore still holds telemetry for the whole homelab (that is what
 * the service and the React Native bridge write), but this projection returns
 * ONLY the node selected by the spec — a Home Server widget can never render
 * HP Laptop data even when both nodes are present.
 *
 * State is derived honestly from node status + freshness recomputed at read
 * time:
 * - no snapshot ever + reachable gateway -> [MachineWidgetState.EMPTY]
 * - no snapshot ever + unreachable gateway -> [MachineWidgetState.GATEWAY_UNREACHABLE]
 * - snapshot exists but this node is absent -> [MachineWidgetState.UNKNOWN]
 * - node offline -> [MachineWidgetState.OFFLINE]
 * - online node with stale receipt -> [MachineWidgetState.STALE] (never LIVE)
 * - gateway unreachable -> [MachineWidgetState.GATEWAY_UNREACHABLE] while
 *   retaining the node's last known metrics.
 */
enum class MachineWidgetState(
    /** Short word rendered in the header freshness chip. */
    val chipLabel: String,
    /** Human status word rendered next to the header status dot. */
    val statusWord: String,
) {
    EMPTY("WAITING", "Waiting for data"),
    LIVE("LIVE", "Online"),
    DELAYED("DELAYED", "Delayed"),
    STALE("STALE", "Stale"),
    OFFLINE("OFFLINE", "Offline"),
    DEGRADED("DEGRADED", "Degraded"),
    UNKNOWN("UNKNOWN", "Unknown"),
    GATEWAY_UNREACHABLE("GATEWAY", "Last known"),
}

/** Stable identity of one of the two launcher-installable widget types. */
data class MachineWidgetSpec(
    val nodeId: String,
    val displayName: String,
)

/**
 * The two widget types. The node IDs are contract values from the gateway —
 * never user input, never configurable, and never inferred from hostnames
 * (the HP laptop's hostname is `arunhplap`, not `hp-laptop`).
 */
object MachineWidgetCatalog {
    const val HOME_SERVER_NODE_ID = "home-server"
    const val HP_LAPTOP_NODE_ID = "hp-laptop"

    val HOME_SERVER = MachineWidgetSpec(
        nodeId = HOME_SERVER_NODE_ID,
        displayName = "Home Server",
    )
    val HP_LAPTOP = MachineWidgetSpec(
        nodeId = HP_LAPTOP_NODE_ID,
        displayName = "HP Laptop",
    )

    val ALL: List<MachineWidgetSpec> = listOf(HOME_SERVER, HP_LAPTOP)

    fun forNodeId(nodeId: String): MachineWidgetSpec? =
        ALL.firstOrNull { it.nodeId == nodeId }
}

/** A single machine rendered by a single widget instance. */
data class MachineWidgetModel(
    val spec: MachineWidgetSpec,
    val node: NodeSnapshot?,
    val state: MachineWidgetState,
    val refreshing: Boolean,
    val gatewayReachable: Boolean,
    /** Receipt time of this machine's last telemetry, or the last gateway contact. */
    val lastUpdateEpochMs: Long?,
) {
    val nodeId: String get() = spec.nodeId

    /** Display name configured on the widget type (stable even with no data). */
    val displayName: String get() = spec.displayName

    /** Machine hostname when telemetry exists; display name before first contact. */
    val hostname: String get() = node?.hostname ?: spec.displayName

    val isLive: Boolean get() = state == MachineWidgetState.LIVE
}

/**
 * Projects the shared snapshot onto one fixed machine. Only the node whose
 * `node_id` equals [spec]'s ID is ever returned.
 */
fun buildMachineWidgetModel(
    ui: WidgetUiModel,
    spec: MachineWidgetSpec,
): MachineWidgetModel {
    val node = ui.nodes.firstOrNull { it.nodeId == spec.nodeId }
    val state = when {
        !ui.hasSnapshot && !ui.gatewayReachable -> MachineWidgetState.GATEWAY_UNREACHABLE
        !ui.hasSnapshot -> MachineWidgetState.EMPTY
        !ui.gatewayReachable -> MachineWidgetState.GATEWAY_UNREACHABLE
        node == null -> MachineWidgetState.UNKNOWN
        node.status == NodeStatus.OFFLINE -> MachineWidgetState.OFFLINE
        node.status == NodeStatus.UNKNOWN -> MachineWidgetState.UNKNOWN
        // Freshness wins over a stale status label: aged telemetry must say
        // STALE even if the last status word was "degraded" or "delayed".
        node.freshness == Freshness.STALE -> MachineWidgetState.STALE
        node.freshness == Freshness.DELAYED -> MachineWidgetState.DELAYED
        node.status == NodeStatus.DEGRADED -> MachineWidgetState.DEGRADED
        node.status == NodeStatus.DELAYED -> MachineWidgetState.DELAYED
        else -> MachineWidgetState.LIVE
    }
    return MachineWidgetModel(
        spec = spec,
        node = node,
        state = state,
        refreshing = ui.refreshing,
        gatewayReachable = ui.gatewayReachable,
        lastUpdateEpochMs = node?.receivedAtEpochMs ?: ui.lastUpdateEpochMs,
    )
}

/** Dot color token for a machine-level state. Only LIVE is healthy/green. */
fun dotTokenFor(state: MachineWidgetState): DotToken = when (state) {
    MachineWidgetState.LIVE -> DotToken.HEALTHY
    MachineWidgetState.DELAYED,
    MachineWidgetState.STALE,
    MachineWidgetState.DEGRADED,
    -> DotToken.WARNING
    MachineWidgetState.OFFLINE,
    MachineWidgetState.GATEWAY_UNREACHABLE,
    -> DotToken.CRITICAL
    MachineWidgetState.EMPTY,
    MachineWidgetState.UNKNOWN,
    -> DotToken.NEUTRAL
}
