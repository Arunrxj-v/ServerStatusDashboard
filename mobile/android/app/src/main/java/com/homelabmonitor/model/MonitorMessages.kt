package com.homelabmonitor.model

import com.homelabmonitor.util.Iso8601
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * Pure parsing and merge logic for the gateway WS monitor feed
 * (docs/contracts/api-v1.md "WebSocket"): `hello`, `status`, `snapshot` and
 * `alert` messages.
 *
 * Pure Kotlin + `org.json` so the JVM unit tests can exercise message
 * validation and the read-modify-write merge that the repository performs on
 * the persisted snapshot JSON.
 *
 * Honesty rules:
 * - a `snapshot` message without a parseable `received_at` is REJECTED (we
 *   never fabricate a receipt time);
 * - metric fields in a `snapshot` payload REPLACE the previous values
 *   wholesale, including explicit nulls — a sensor that disappears renders as
 *   "n/a" instead of showing a stale old value;
 * - `hello`/`status` entries carry no metrics and therefore only update
 *   status, hostname and receipt time, leaving previously known metrics alone.
 */
sealed interface MonitorMessage {
    /** Sent by the server on accept; carries the current [NodeStatusEntry] list. */
    data class Hello(val nodes: List<NodeStatusEntry>) : MonitorMessage

    /** Sent on status transitions; carries the current [NodeStatusEntry] list. */
    data class Status(val nodes: List<NodeStatusEntry>) : MonitorMessage

    /** One machine's fresh telemetry, pushed on every accepted POST. */
    data class Snapshot(
        val nodeId: String,
        val receivedAtEpochMs: Long,
        val status: NodeStatus,
        val metrics: NodeMetrics,
    ) : MonitorMessage

    /** Alert open/resolve. Logged by the service; the widget has no alert surface in v1. */
    data class Alert(val raw: String) : MonitorMessage
}

data class NodeStatusEntry(
    val nodeId: String,
    val hostname: String?,
    val status: NodeStatus,
    val lastTelemetryAtEpochMs: Long?,
)

data class NodeMetrics(
    val cpuPercent: Double?,
    val memoryUsedPercent: Double?,
    val temperatureCelsius: Double?,
    val rxBytesPerSecond: Double?,
    val txBytesPerSecond: Double?,
    val uptimeSeconds: Long?,
    val dockerNodeRole: String?,
    val ollamaAvailable: Boolean?,
)

object MonitorMessages {

    /**
     * Parses one WS text frame. Returns `null` for anything that fails
     * validation (malformed JSON, unknown type, snapshot without a receipt
     * timestamp). Callers log and drop the message — never persist garbage.
     */
    fun parse(raw: String?): MonitorMessage? {
        if (raw.isNullOrBlank()) return null
        val root = try {
            JSONObject(raw)
        } catch (e: JSONException) {
            return null
        }
        return when (root.optString("type")) {
            "hello" -> MonitorMessage.Hello(parseNodeStatuses(root))
            "status" -> MonitorMessage.Status(parseNodeStatuses(root))
            "snapshot" -> parseSnapshot(root)
            "alert" -> MonitorMessage.Alert(raw)
            else -> null
        }
    }

    private fun parseNodeStatuses(root: JSONObject): List<NodeStatusEntry> {
        val array: JSONArray = root.optJSONArray("nodes") ?: return emptyList()
        val entries = ArrayList<NodeStatusEntry>(array.length())
        for (i in 0 until array.length()) {
            val entry = array.optJSONObject(i) ?: continue
            val nodeId = entry.optString("node_id", "").trim()
            if (nodeId.isEmpty()) continue
            entries.add(
                NodeStatusEntry(
                    nodeId = nodeId,
                    hostname = entry.optStringOrNull("hostname"),
                    status = NodeStatus.fromWire(entry.optStringOrNull("status")),
                    lastTelemetryAtEpochMs = Iso8601.parseToEpochMs(entry.optStringOrNull("last_telemetry_at")),
                )
            )
        }
        return entries
    }

    private fun parseSnapshot(root: JSONObject): MonitorMessage.Snapshot? {
        val nodeId = root.optString("node_id", "").trim()
        if (nodeId.isEmpty()) return null
        // Receipt time is mandatory (ADR-005): without it freshness cannot be honest.
        val receivedAtMs = Iso8601.parseToEpochMs(root.optStringOrNull("received_at")) ?: return null
        val payload = root.optJSONObject("snapshot")
        val cpu = payload?.optJSONObject("cpu")
        val memory = payload?.optJSONObject("memory")
        val network = payload?.optJSONObject("network")
        val system = payload?.optJSONObject("system")
        val docker = payload?.optJSONObject("docker")
        val ollama = payload?.optJSONObject("ollama")
        return MonitorMessage.Snapshot(
            nodeId = nodeId,
            receivedAtEpochMs = receivedAtMs,
            status = NodeStatus.fromWire(root.optStringOrNull("status")),
            metrics = NodeMetrics(
                cpuPercent = cpu?.optPercent("usage_percent"),
                memoryUsedPercent = memory?.optPercent("used_percent"),
                temperatureCelsius = cpu?.optFinite("temperature_celsius"),
                rxBytesPerSecond = network?.optNonNegative("rx_bytes_per_second"),
                txBytesPerSecond = network?.optNonNegative("tx_bytes_per_second"),
                uptimeSeconds = system?.optNonNegativeLong("uptime_seconds"),
                dockerNodeRole = docker?.optStringOrNull("node_role"),
                ollamaAvailable = ollama?.optBooleanOrNull("available"),
            ),
        )
    }

    private fun JSONObject.optFinite(key: String): Double? =
        if (has(key) && !isNull(key)) {
            val value = optDouble(key, Double.NaN)
            if (value.isNaN() || value.isInfinite()) null else value
        } else {
            null
        }

    private fun JSONObject.optPercent(key: String): Double? =
        optFinite(key)?.takeIf { it in 0.0..100.0 }

    private fun JSONObject.optNonNegative(key: String): Double? =
        optFinite(key)?.takeIf { it >= 0.0 }

    private fun JSONObject.optNonNegativeLong(key: String): Long? {
        if (!has(key) || isNull(key)) return null
        val value = optLong(key, Long.MIN_VALUE)
        return if (value >= 0L) value else null
    }
}

/**
 * Applies one parsed monitor message to the persisted snapshot JSON and returns
 * the new snapshot JSON. This is a PURE function (the repository wraps it in a
 * mutex-guarded DataStore read-modify-write) so merges are unit-testable.
 *
 * `hello`/`status` upsert status + hostname + receipt time of the listed nodes;
 * `snapshot` replaces the node entry wholesale; `alert` only refreshes the
 * gateway-contact fields. The snapshot always comes out with
 * `gateway_reachable = true` — receiving a WS message IS proof of contact.
 */
fun applyMonitorMessageToSnapshotJson(
    currentJson: String?,
    message: MonitorMessage,
    nowMs: Long,
): String {
    val root = try {
        currentJson?.let { JSONObject(it) }
    } catch (e: JSONException) {
        null
    } ?: JSONObject()
    root.put("schema_version", WIDGET_SNAPSHOT_SCHEMA_VERSION)
    root.put("gateway_reachable", true)
    root.put("gateway_last_contact_epoch_ms", nowMs)
    val nodesArray: JSONArray = root.optJSONArray("nodes") ?: JSONArray().also { root.put("nodes", it) }

    when (message) {
        is MonitorMessage.Hello -> upsertStatusEntries(nodesArray, message.nodes, nowMs)
        is MonitorMessage.Status -> upsertStatusEntries(nodesArray, message.nodes, nowMs)

        is MonitorMessage.Snapshot -> {
            val index = indexOfNode(nodesArray, message.nodeId)
            val previous = if (index >= 0) nodesArray.optJSONObject(index) else null
            val node = JSONObject()
                .put("node_id", message.nodeId)
                .put("hostname", previous?.optStringOrNull("hostname") ?: message.nodeId)
                .put("status", message.status.wireName)
                .put("received_at_epoch_ms", message.receivedAtEpochMs)
                .put("freshness", freshnessFor(nowMs, message.receivedAtEpochMs).wireName)
            message.metrics.cpuPercent?.let { node.put("cpu_percent", it) }
            message.metrics.memoryUsedPercent?.let { node.put("memory_used_percent", it) }
            message.metrics.temperatureCelsius?.let { node.put("temperature_celsius", it) }
            message.metrics.rxBytesPerSecond?.let { node.put("rx_bytes_per_second", it) }
            message.metrics.txBytesPerSecond?.let { node.put("tx_bytes_per_second", it) }
            message.metrics.uptimeSeconds?.let { node.put("uptime_seconds", it) }
            message.metrics.dockerNodeRole?.let { node.put("docker_node_role", it) }
            message.metrics.ollamaAvailable?.let { node.put("ollama_available", it) }
            if (index >= 0) nodesArray.put(index, node) else nodesArray.put(node)
        }

        is MonitorMessage.Alert -> {
            // No widget surface for alerts in v1; only the gateway-contact fields change.
        }
    }
    return root.toString()
}

private fun upsertStatusEntries(nodesArray: JSONArray, entries: List<NodeStatusEntry>, nowMs: Long) {
    for (entry in entries) {
        val index = indexOfNode(nodesArray, entry.nodeId)
        if (index >= 0) {
            val node = nodesArray.optJSONObject(index) ?: continue
            node.put("status", entry.status.wireName)
            entry.hostname?.let { node.put("hostname", it) }
            val receivedAt = entry.lastTelemetryAtEpochMs
                ?: node.optNonNegativeLongOrNull("received_at_epoch_ms")
                ?: nowMs
            node.put("received_at_epoch_ms", receivedAt)
            node.put("freshness", freshnessFor(nowMs, receivedAt).wireName)
        } else {
            val receivedAt = entry.lastTelemetryAtEpochMs ?: nowMs
            nodesArray.put(
                JSONObject()
                    .put("node_id", entry.nodeId)
                    .put("hostname", entry.hostname ?: entry.nodeId)
                    .put("status", entry.status.wireName)
                    .put("received_at_epoch_ms", receivedAt)
                    .put("freshness", freshnessFor(nowMs, receivedAt).wireName)
            )
        }
    }
}

private fun indexOfNode(nodesArray: JSONArray, nodeId: String): Int {
    for (i in 0 until nodesArray.length()) {
        val node = nodesArray.optJSONObject(i) ?: continue
        if (node.optString("node_id", "") == nodeId) return i
    }
    return -1
}

private fun JSONObject.optNonNegativeLongOrNull(key: String): Long? =
    if (has(key) && !isNull(key)) {
        val value = optLong(key, Long.MIN_VALUE)
        if (value >= 0L) value else null
    } else {
        null
    }
