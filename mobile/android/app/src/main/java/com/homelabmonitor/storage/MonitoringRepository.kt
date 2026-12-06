package com.homelabmonitor.storage

import android.content.Context
import com.homelabmonitor.model.MonitorMessage
import com.homelabmonitor.model.MonitoringStatus
import com.homelabmonitor.model.ServiceState
import com.homelabmonitor.model.Transport
import com.homelabmonitor.model.WIDGET_SNAPSHOT_SCHEMA_VERSION
import com.homelabmonitor.model.applyMonitorMessageToSnapshotJson
import com.homelabmonitor.model.freshnessFor
import com.homelabmonitor.network.GatewayClient
import com.homelabmonitor.network.GatewayValidationException
import com.homelabmonitor.network.ValidatedOverview
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONArray
import org.json.JSONObject

/**
 * In-process hub for the monitoring pipeline state, plus the persistence
 * adapter between validated gateway payloads and the widget DataStore.
 *
 * Who writes what:
 * - [MonitoringService][com.homelabmonitor.service.MonitoringService] applies
 *   validated WS messages and /overview fetches here;
 * - [MonitoringWorker][com.homelabmonitor.worker.MonitoringWorker] applies
 *   its /overview fetches here;
 * - the RN bridge reads the [status] flow and relays it to JS as the
 *   `monitoring-status` event and `getMonitoringStatus()` results.
 *
 * All JSON conversion is pure (see [overviewToWidgetSnapshotJson] and
 * [com.homelabmonitor.model.applyMonitorMessageToSnapshotJson]) so it is
 * covered by JVM unit tests; this object only adds DataStore I/O and the
 * in-memory status flow. `running` reflects the user's monitoring intent: it
 * stays true while the WorkManager fallback owns the pipeline.
 */
object MonitoringRepository {

    private val _status = MutableStateFlow(MonitoringStatus.initial())
    val status: StateFlow<MonitoringStatus> = _status.asStateFlow()

    /** Atomic state transition; distinct values only (data-class equality). */
    fun update(transform: (MonitoringStatus) -> MonitoringStatus) {
        _status.update(transform)
    }

    /** Persists a validated /overview payload and stamps successful gateway contact. */
    suspend fun persistValidatedOverview(context: Context, overview: ValidatedOverview, nowMs: Long) {
        val store = WidgetDataStore(context)
        store.writeSnapshotJson(overviewToWidgetSnapshotJson(overview, nowMs))
        store.markGatewayReachable(nowMs)
        store.setRefreshing(false)
        update {
            it.copy(lastUpdateEpochMs = nowMs, lastError = null)
        }
    }

    /** Validates raw /overview JSON, then persists it. Throws [GatewayValidationException] on garbage. */
    suspend fun persistOverviewRaw(context: Context, overviewJson: String, nowMs: Long): ValidatedOverview {
        val overview = GatewayClient.validateOverviewPayload(overviewJson)
        persistValidatedOverview(context, overview, nowMs)
        return overview
    }

    /** Applies one validated WS monitor message (mutex-guarded read-modify-write). */
    suspend fun applyMonitorMessage(context: Context, message: MonitorMessage, nowMs: Long) {
        val store = WidgetDataStore(context)
        store.mutateSnapshotJson { current ->
            applyMonitorMessageToSnapshotJson(current, message, nowMs)
        }
        store.markGatewayReachable(nowMs)
        store.setRefreshing(false)
        update {
            it.copy(lastUpdateEpochMs = nowMs, lastError = null)
        }
    }

    /** Flips the reachability flag down; the snapshot itself is retained. */
    suspend fun markGatewayUnreachable(context: Context) {
        WidgetDataStore(context).markGatewayUnreachable()
    }

    /** Records a successful gateway contact from a non-WS path (e.g. worker). */
    suspend fun markGatewayReachable(context: Context, nowMs: Long) {
        val store = WidgetDataStore(context)
        store.markGatewayReachable(nowMs)
        update { it.copy(lastUpdateEpochMs = nowMs) }
    }

    /**
     * Called after every successful WorkManager update. Only takes ownership
     * of the service state when no foreground service is running — otherwise
     * it just refreshes the last-update stamp.
     */
    fun recordWorkmanagerUpdate(nowMs: Long) {
        update { current ->
            when (current.serviceState) {
                ServiceState.IDLE, ServiceState.STOPPED, ServiceState.WORKMANAGER -> current.copy(
                    running = true,
                    serviceState = ServiceState.WORKMANAGER,
                    transport = Transport.WORKMANAGER,
                    lastUpdateEpochMs = nowMs,
                    lastError = null,
                )
                else -> current.copy(lastUpdateEpochMs = nowMs, lastError = null)
            }
        }
    }

    /**
     * Pure conversion of a validated /overview payload into the persisted
     * widget-snapshot JSON per docs/contracts/android-bridge.md.
     *
     * Honesty note: a node the gateway has never heard from has no
     * `last_telemetry_at`; its `received_at_epoch_ms` falls back to the fetch
     * time — the receipt time of the STATUS, not of telemetry. The row still
     * renders its true status (offline/unknown), so nothing is presented as
     * live that is not.
     */
    fun overviewToWidgetSnapshotJson(overview: ValidatedOverview, nowMs: Long): String {
        val nodesArray = JSONArray()
        for (node in overview.nodes) {
            val receivedAt = node.lastTelemetryAtEpochMs ?: nowMs
            val entry = JSONObject()
                .put("node_id", node.nodeId)
                .put("hostname", node.hostname)
                .put("status", node.status.wireName)
                .put("received_at_epoch_ms", receivedAt)
                .put("freshness", freshnessFor(nowMs, receivedAt).wireName)
            node.cpuPercent?.let { entry.put("cpu_percent", it) }
            node.memoryUsedPercent?.let { entry.put("memory_used_percent", it) }
            node.temperatureCelsius?.let { entry.put("temperature_celsius", it) }
            node.rxBytesPerSecond?.let { entry.put("rx_bytes_per_second", it) }
            node.txBytesPerSecond?.let { entry.put("tx_bytes_per_second", it) }
            node.uptimeSeconds?.let { entry.put("uptime_seconds", it) }
            node.dockerNodeRole?.let { entry.put("docker_node_role", it) }
            node.ollamaAvailable?.let { entry.put("ollama_available", it) }
            nodesArray.put(entry)
        }
        val root = JSONObject()
            .put("schema_version", WIDGET_SNAPSHOT_SCHEMA_VERSION)
            .put("gateway_reachable", true)
            .put("gateway_last_contact_epoch_ms", nowMs)
            .put("nodes", nodesArray)
        return root.toString()
    }
}
