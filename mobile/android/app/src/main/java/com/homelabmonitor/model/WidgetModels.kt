package com.homelabmonitor.model

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * Pure, Android-free model of the widget data persisted in `WidgetDataStore`
 * (docs/contracts/android-bridge.md "Widget data model").
 *
 * Everything in this file is plain Kotlin + `org.json` so the JVM unit test
 * source set can exercise parsing, freshness recomputation and state
 * aggregation without any Android framework dependency.
 *
 * Honesty policy (docs/contracts/telemetry-v1.md): a metric the gateway does
 * not report is `null` — never `0`, never fabricated. Values that fail sanity
 * checks (percents outside 0..100, negative rates, non-finite numbers) are
 * demoted to `null` at parse time so the widget renders "n/a" instead of
 * garbage.
 */

/** Node statuses the gateway can expose to clients. Unknown wire values map to [UNKNOWN]. */
enum class NodeStatus(val wireName: String) {
    ONLINE("online"),
    DELAYED("delayed"),
    OFFLINE("offline"),
    DEGRADED("degraded"),
    UNKNOWN("unknown");

    companion object {
        fun fromWire(value: String?): NodeStatus =
            entries.firstOrNull { it.wireName.equals(value.orEmpty(), ignoreCase = true) } ?: UNKNOWN
    }
}

/** Freshness bucket, recomputed from receipt time at EVERY read (ADR-005). */
enum class Freshness(val wireName: String) {
    LIVE("live"),
    DELAYED("delayed"),
    STALE("stale"),
}

/** Freshness thresholds per docs/contracts/telemetry-v1.md: live <= 15 s, delayed <= 60 s. */
object FreshnessThresholds {
    const val LIVE_MS: Long = 15_000L
    const val DELAYED_MS: Long = 60_000L
}

/**
 * Semantic dot color token for a node row. Pure so tests can assert the
 * status -> color mapping without touching Android color resources.
 */
enum class DotToken { HEALTHY, WARNING, CRITICAL, NEUTRAL }

/** Top-level visual state of the widget, derived from persisted DataStore truth. */
enum class WidgetRenderState {
    /** No snapshot was ever persisted. */
    EMPTY,
    /** Data is fresh. */
    LIVE,
    /** Newest node receipt is between 15 s and 60 s old. */
    DELAYED,
    /** All knowledge is older than 60 s — amber "stale" label rendered. */
    STALE,
    /** Every known node is offline — red. */
    OFFLINE,
    /** We cannot reach the gateway right now — distinct banner (different from a node being offline). */
    GATEWAY_UNREACHABLE,
}

/** One machine row in the widget. Null fields are rendered as "n/a", never as fabricated values. */
data class NodeSnapshot(
    val nodeId: String,
    val hostname: String,
    val status: NodeStatus,
    /** Always recomputed from [receivedAtEpochMs] at read time — never trusted from persisted JSON. */
    val freshness: Freshness,
    val cpuPercent: Double?,
    val memoryUsedPercent: Double?,
    val temperatureCelsius: Double?,
    val rxBytesPerSecond: Double?,
    val txBytesPerSecond: Double?,
    val uptimeSeconds: Long?,
    /** Gateway receipt time of the last update for this node — the only clock we trust. */
    val receivedAtEpochMs: Long,
    val dockerNodeRole: String?,
    val ollamaAvailable: Boolean?,
)

/** Full persisted snapshot (the `snapshot_json` DataStore value). */
data class WidgetSnapshot(
    val schemaVersion: Int,
    val gatewayReachable: Boolean,
    val gatewayLastContactEpochMs: Long?,
    val nodes: List<NodeSnapshot>,
)

/** Everything the Glance layer needs to render one update, freshness already recomputed. */
data class WidgetUiModel(
    val state: WidgetRenderState,
    val refreshing: Boolean,
    val gatewayReachable: Boolean,
    val nodes: List<NodeSnapshot>,
    /** Receipt time of the newest node update, or the last gateway contact if no node is known. */
    val lastUpdateEpochMs: Long?,
    /**
     * True when a snapshot has EVER been persisted. This is distinct from
     * `nodes.isEmpty()`: a snapshot can legitimately contain nodes, none, or
     * not yet contain a particular machine. Per-machine widgets use it to
     * separate "no telemetry ever" from "this machine has not reported yet".
     */
    val hasSnapshot: Boolean = false,
)

const val WIDGET_SNAPSHOT_SCHEMA_VERSION = 1

/**
 * Computes the freshness bucket from the elapsed time since the gateway receipt
 * time. `age <= 15 s` is live, `age <= 60 s` is delayed, anything older is
 * stale. Negative age (device clock behind the gateway) is treated as live —
 * the safest honest bucket.
 */
fun freshnessFor(nowMs: Long, receivedAtEpochMs: Long): Freshness {
    val ageMs = nowMs - receivedAtEpochMs
    if (ageMs <= FreshnessThresholds.LIVE_MS) return Freshness.LIVE
    if (ageMs <= FreshnessThresholds.DELAYED_MS) return Freshness.DELAYED
    return Freshness.STALE
}

/**
 * Maps a node status plus its recomputed freshness onto the dot color:
 * online+live = healthy green; delayed/degraded = amber; stale online data is
 * amber (never green); offline = critical red; unknown = neutral gray.
 */
fun dotTokenFor(status: NodeStatus, freshness: Freshness): DotToken = when (status) {
    NodeStatus.OFFLINE -> DotToken.CRITICAL
    NodeStatus.UNKNOWN -> DotToken.NEUTRAL
    NodeStatus.DEGRADED -> DotToken.WARNING
    NodeStatus.DELAYED -> DotToken.WARNING
    NodeStatus.ONLINE -> when (freshness) {
        Freshness.LIVE -> DotToken.HEALTHY
        Freshness.DELAYED -> DotToken.WARNING
        Freshness.STALE -> DotToken.WARNING
    }
}

private enum class NodeLevel { LIVE, DELAYED, OFFLINE, STALE }

private fun levelOf(node: NodeSnapshot): NodeLevel = when (node.status) {
    NodeStatus.OFFLINE -> NodeLevel.OFFLINE
    NodeStatus.UNKNOWN -> NodeLevel.DELAYED // never-seen nodes are "delayed", not "live"
    NodeStatus.ONLINE, NodeStatus.DELAYED, NodeStatus.DEGRADED -> when (node.freshness) {
        Freshness.LIVE -> NodeLevel.LIVE
        Freshness.DELAYED -> NodeLevel.DELAYED
        Freshness.STALE -> NodeLevel.STALE
    }
}

/**
 * Aggregates per-node truth into the widget-level render state. Expects node
 * freshness to be already recomputed for "now".
 */
fun widgetRenderState(gatewayReachable: Boolean, nodes: List<NodeSnapshot>): WidgetRenderState {
    if (!gatewayReachable) return WidgetRenderState.GATEWAY_UNREACHABLE
    if (nodes.isEmpty()) return WidgetRenderState.EMPTY
    val levels = nodes.map(::levelOf)
    return when {
        levels.all { it == NodeLevel.OFFLINE } -> WidgetRenderState.OFFLINE
        levels.any { it == NodeLevel.STALE } -> WidgetRenderState.STALE
        levels.any { it == NodeLevel.OFFLINE } -> WidgetRenderState.OFFLINE
        levels.any { it == NodeLevel.DELAYED } -> WidgetRenderState.DELAYED
        else -> WidgetRenderState.LIVE
    }
}

// -------------------------------------------------------------------------------------------------------------------------------------------------
// JSON helpers (lenient, honest: missing/invalid fields become null)
// -------------------------------------------------------------------------------------------------------------------------------------------------

private fun JSONObject.optFiniteDouble(key: String): Double? {
    if (!has(key) || isNull(key)) return null
    val value = optDouble(key, Double.NaN)
    return if (value.isNaN() || value.isInfinite()) null else value
}

private fun JSONObject.optPercent(key: String): Double? =
    optFiniteDouble(key)?.takeIf { it in 0.0..100.0 }

private fun JSONObject.optNonNegativeDouble(key: String): Double? =
    optFiniteDouble(key)?.takeIf { it >= 0.0 }

private fun JSONObject.optNonNegativeLong(key: String): Long? {
    if (!has(key) || isNull(key)) return null
    val value = optLong(key, Long.MIN_VALUE)
    return if (value >= 0L) value else null
}

internal fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotBlank() } else null

internal fun JSONObject.optBooleanOrNull(key: String): Boolean? =
    if (has(key) && !isNull(key)) optBoolean(key) else null

/**
 * Parses the persisted `snapshot_json` into a [WidgetSnapshot].
 *
 * - `null` / blank / malformed JSON -> `null` (widget renders the EMPTY state).
 * - Wrong `schema_version` -> `null` (never render data we do not understand).
 * - Node entries missing `node_id` or `received_at_epoch_ms` are skipped —
 *   without a receipt time no honest freshness can be computed.
 * - Numeric fields out of range become `null` ("n/a"), never clamped values.
 */
fun parseWidgetSnapshot(json: String?): WidgetSnapshot? {
    if (json.isNullOrBlank()) return null
    val root = try {
        JSONObject(json)
    } catch (e: JSONException) {
        return null
    }
    if (root.optInt("schema_version", WIDGET_SNAPSHOT_SCHEMA_VERSION) != WIDGET_SNAPSHOT_SCHEMA_VERSION) {
        return null
    }
    val gatewayReachable = root.optBoolean("gateway_reachable", true)
    val lastContactMs =
        if (root.has("gateway_last_contact_epoch_ms") && !root.isNull("gateway_last_contact_epoch_ms")) {
            root.optLong("gateway_last_contact_epoch_ms")
        } else {
            null
        }
    val nodesArray: JSONArray = root.optJSONArray("nodes") ?: JSONArray()
    val nodes = ArrayList<NodeSnapshot>(nodesArray.length())
    for (i in 0 until nodesArray.length()) {
        val entry = nodesArray.optJSONObject(i) ?: continue
        val nodeId = entry.optString("node_id", "").trim()
        if (nodeId.isEmpty()) continue
        if (!entry.has("received_at_epoch_ms") || entry.isNull("received_at_epoch_ms")) continue
        val receivedAt = entry.optLong("received_at_epoch_ms")
        if (receivedAt <= 0L) continue
        nodes.add(
            NodeSnapshot(
                nodeId = nodeId,
                hostname = entry.optStringOrNull("hostname") ?: nodeId,
                status = NodeStatus.fromWire(entry.optStringOrNull("status")),
                // Recomputed by buildWidgetUiModel at read time; parsed value kept informational.
                freshness = freshnessFromWireOrNull(entry.optStringOrNull("freshness")),
                cpuPercent = entry.optPercent("cpu_percent"),
                memoryUsedPercent = entry.optPercent("memory_used_percent"),
                temperatureCelsius = entry.optFiniteDouble("temperature_celsius"),
                rxBytesPerSecond = entry.optNonNegativeDouble("rx_bytes_per_second"),
                txBytesPerSecond = entry.optNonNegativeDouble("tx_bytes_per_second"),
                uptimeSeconds = entry.optNonNegativeLong("uptime_seconds"),
                receivedAtEpochMs = receivedAt,
                dockerNodeRole = entry.optStringOrNull("docker_node_role"),
                ollamaAvailable = entry.optBooleanOrNull("ollama_available"),
            )
        )
    }
    return WidgetSnapshot(
        schemaVersion = WIDGET_SNAPSHOT_SCHEMA_VERSION,
        gatewayReachable = gatewayReachable,
        gatewayLastContactEpochMs = lastContactMs,
        nodes = nodes,
    )
}

private fun freshnessFromWireOrNull(value: String?): Freshness =
    Freshness.entries.firstOrNull { it.wireName.equals(value.orEmpty(), ignoreCase = true) } ?: Freshness.STALE

/**
 * The single entry point the widget layer uses to turn persisted DataStore
 * values into a renderable model. `gatewayReachableKey` is the separate
 * `gateway_reachable` preference (authoritative when present, because the
 * monitoring loop updates it on every WS/REST failure without rewriting the
 * snapshot); when it has never been written we fall back to the value embedded
 * in the snapshot JSON itself.
 *
 * Freshness and the render state are recomputed from `nowMs` at every call so a
 * dead service can never render fake-live data.
 */
fun buildWidgetUiModel(
    snapshotJson: String?,
    gatewayReachableKey: Boolean?,
    refreshing: Boolean,
    nowMs: Long,
): WidgetUiModel {
    val snapshot = parseWidgetSnapshot(snapshotJson)
        ?: return WidgetUiModel(
            // No snapshot has EVER been persisted. The reachability flag is
            // still meaningful: an unreachable gateway must look different from
            // a healthy gateway that simply has not delivered telemetry yet.
            state = if (gatewayReachableKey == false) {
                WidgetRenderState.GATEWAY_UNREACHABLE
            } else {
                WidgetRenderState.EMPTY
            },
            refreshing = refreshing,
            gatewayReachable = gatewayReachableKey ?: true,
            nodes = emptyList(),
            lastUpdateEpochMs = null,
            hasSnapshot = false,
        )
    val nodes = snapshot.nodes.map { it.copy(freshness = freshnessFor(nowMs, it.receivedAtEpochMs)) }
    val reachable = gatewayReachableKey ?: snapshot.gatewayReachable
    val lastUpdate = nodes.maxOfOrNull { it.receivedAtEpochMs } ?: snapshot.gatewayLastContactEpochMs
    return WidgetUiModel(
        state = widgetRenderState(reachable, nodes),
        refreshing = refreshing,
        gatewayReachable = reachable,
        nodes = nodes,
        lastUpdateEpochMs = lastUpdate,
        hasSnapshot = true,
    )
}
