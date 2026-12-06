package com.homelabmonitor.storage

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.model.WidgetUiModel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private val Context.homelabWidgetDataStore by preferencesDataStore(name = "homelab_widget")

/** Default WorkManager/polling fallback cadence in seconds (15-minute system minimum). */
const val DEFAULT_POLL_INTERVAL_SECONDS = 900

/**
 * The widget's source of truth (docs/contracts/android-bridge.md "Widget data
 * model"). Survives app-process death; the Glance widget renders exclusively
 * from it.
 *
 * Keys (exact names per the contract):
 * - `snapshot_json` — the full node-snapshot JSON;
 * - `gateway_reachable` — separate liveness flag the monitoring loop flips on
 *   every WS/REST failure WITHOUT rewriting the snapshot (so the last known
 *   data is retained under the "gateway unreachable" banner);
 * - `gateway_last_contact_ms` — epoch of the last SUCCESSFUL gateway contact
 *   (never updated by failure paths).
 *
 * Plus non-secret configuration (`gateway_url`, `poll_interval_seconds`), the
 * user's background-mode intent (`background_mode_user_enabled`, read by
 * [com.homelabmonitor.receiver.BootReceiver]) and a transient `refreshing`
 * flag rendering the "Refreshing…" footer while a manual refresh is in flight.
 *
 * All snapshot writes go through one process-wide [Mutex] because both the
 * foreground service and the WorkManager fallback can produce updates
 * concurrently.
 */
class WidgetDataStore(private val context: Context) {

    companion object {
        val SNAPSHOT_JSON = stringPreferencesKey("snapshot_json")
        val GATEWAY_REACHABLE = booleanPreferencesKey("gateway_reachable")
        val GATEWAY_LAST_CONTACT_MS = longPreferencesKey("gateway_last_contact_ms")
        val REFRESHING = booleanPreferencesKey("refreshing")
        val GATEWAY_URL = stringPreferencesKey("gateway_url")
        val POLL_INTERVAL_SECONDS = intPreferencesKey("poll_interval_seconds")
        val BACKGROUND_MODE_USER_ENABLED = booleanPreferencesKey("background_mode_user_enabled")

        /** Serializes read-modify-write snapshot cycles across all instances. */
        private val snapshotMutex = Mutex()
    }

    /**
     * Everything the Glance widget needs for one render. Freshness and state
     * are recomputed inside against `nowMs` (ADR-005: honest staleness even
     * when the updater died).
     */
    suspend fun readUiModel(nowMs: Long): WidgetUiModel {
        val prefs = context.homelabWidgetDataStore.data.first()
        return buildWidgetUiModel(
            snapshotJson = prefs[SNAPSHOT_JSON],
            gatewayReachableKey = prefs[GATEWAY_REACHABLE],
            refreshing = prefs[REFRESHING] ?: false,
            nowMs = nowMs,
        )
    }

    /** Overwrites the whole snapshot (used after a validated /overview fetch). */
    suspend fun writeSnapshotJson(json: String) {
        snapshotMutex.withLock {
            context.homelabWidgetDataStore.edit { it[SNAPSHOT_JSON] = json }
        }
    }

    /**
     * Mutex-guarded read-modify-write over `snapshot_json` — used by the WS
     * monitor feed which updates one node at a time while retaining the rest.
     */
    suspend fun mutateSnapshotJson(transform: (String?) -> String) {
        snapshotMutex.withLock {
            val current = context.homelabWidgetDataStore.data.first()[SNAPSHOT_JSON]
            context.homelabWidgetDataStore.edit { it[SNAPSHOT_JSON] = transform(current) }
        }
    }

    /** Marks successful contact: flag up + last-contact stamp. */
    suspend fun markGatewayReachable(nowMs: Long) {
        context.homelabWidgetDataStore.edit { prefs ->
            prefs[GATEWAY_REACHABLE] = true
            prefs[GATEWAY_LAST_CONTACT_MS] = nowMs
        }
    }

    /** Marks lost contact. Deliberately does NOT touch the last-contact stamp. */
    suspend fun markGatewayUnreachable() {
        context.homelabWidgetDataStore.edit { it[GATEWAY_REACHABLE] = false }
    }

    /** True when a manual refresh is in flight (widget shows "Refreshing…"). */
    suspend fun setRefreshing(value: Boolean) {
        context.homelabWidgetDataStore.edit { it[REFRESHING] = value }
    }

    /** Persists the NON-secret parts of the monitoring configuration. */
    suspend fun writeConfig(gatewayUrl: String, pollIntervalSeconds: Int) {
        context.homelabWidgetDataStore.edit { prefs ->
            prefs[GATEWAY_URL] = gatewayUrl
            prefs[POLL_INTERVAL_SECONDS] = pollIntervalSeconds
        }
    }

    suspend fun readGatewayUrl(): String? =
        context.homelabWidgetDataStore.data.first()[GATEWAY_URL]

    suspend fun readPollIntervalSeconds(): Int? =
        context.homelabWidgetDataStore.data.first()[POLL_INTERVAL_SECONDS]

    /** The user's standing intent to keep monitoring in the background (survives reboots). */
    suspend fun setBackgroundModeUserEnabled(value: Boolean) {
        context.homelabWidgetDataStore.edit { it[BACKGROUND_MODE_USER_ENABLED] = value }
    }

    suspend fun readBackgroundModeUserEnabled(): Boolean =
        context.homelabWidgetDataStore.data.first()[BACKGROUND_MODE_USER_ENABLED] ?: false
}
