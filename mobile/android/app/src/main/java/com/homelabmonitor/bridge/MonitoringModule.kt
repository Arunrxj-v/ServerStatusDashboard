package com.homelabmonitor.bridge

import android.content.Context
import android.util.Log
import androidx.core.content.ContextCompat
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.WorkManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.ReadableType
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.homelabmonitor.deeplink.MachineDeepLinks
import com.homelabmonitor.model.MonitoringStatus
import com.homelabmonitor.model.ServiceState
import com.homelabmonitor.model.Transport
import com.homelabmonitor.network.GatewayClient
import com.homelabmonitor.network.GatewayValidationException
import com.homelabmonitor.service.MonitoringService
import com.homelabmonitor.storage.ClientCredential
import com.homelabmonitor.storage.DEFAULT_POLL_INTERVAL_SECONDS
import com.homelabmonitor.storage.MonitoringRepository
import com.homelabmonitor.storage.TokenStore
import com.homelabmonitor.storage.WidgetDataStore
import com.homelabmonitor.widget.WidgetUpdater
import com.homelabmonitor.worker.MonitoringWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Validation failure of a MonitoringConfig; surfaces to JS as a rejected promise. */
class BridgeValidationException(message: String) : Exception(message)

/** Parsed + validated MonitoringConfig from JS. */
data class MonitoringBridgeConfig(
    val gatewayUrl: String,
    val clientId: String,
    val clientSecret: String,
    val pollIntervalSeconds: Int,
)

/**
 * The typed React Native bridge, exposed to JS as `HomelabMonitor` and
 * implementing EXACTLY docs/contracts/android-bridge.md:
 *
 * `startMonitoring(config)`, `stopMonitoring()`, `getMonitoringStatus()`,
 * `refreshWidget()`, `getWidgetConfiguration()`,
 * `updateGatewayConfiguration(config)`, plus a `monitoring-status` event
 * emitted on every state change (register/unregister with the standard
 * addListener/removeListeners emitter conventions).
 *
 * Threading: every ReactMethod body launches on Dispatchers.IO — no work on
 * the main thread, no network on main ever. Secrets are validated, encrypted
 * via Android Keystore ([TokenStore]) and handed to the service as intent
 * extras; the widget never sees them and they are never logged.
 */
class MonitoringModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val appContext: Context = reactContext.applicationContext ?: reactContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    init {
        // Relay every distinct repository state change to JS.
        scope.launch {
            MonitoringRepository.status.collect { status -> emitStatusEvent(status) }
        }
    }

    override fun getName(): String = NAME

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Bridge surface
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    /**
     * Validates the config, persists it (URL + poll interval in plain
     * DataStore, credential encrypted), starts the foreground service and
     * resolves once the service reports started (running / reconnecting /
     * workmanager). Rejects on invalid config or start timeout.
     */
    @ReactMethod
    fun startMonitoring(config: ReadableMap, promise: Promise) {
        val parsed = try {
            parseConfig(config)
        } catch (e: BridgeValidationException) {
            promise.reject(CODE_CONFIG, e.message, e)
            return
        }
        scope.launch {
            try {
                WidgetDataStore(appContext).writeConfig(parsed.gatewayUrl, parsed.pollIntervalSeconds)
                TokenStore(appContext).saveCredentials(ClientCredential(parsed.clientId, parsed.clientSecret))
                // The user's monitoring intent: reboots re-enable the worker
                // fallback (never the FGS — that is user-gesture only).
                WidgetDataStore(appContext).setBackgroundModeUserEnabled(true)

                MonitoringRepository.update {
                    it.copy(
                        running = true,
                        serviceState = ServiceState.STARTING,
                        transport = Transport.NONE,
                        lastError = null,
                    )
                }
                ContextCompat.startForegroundService(
                    appContext,
                    MonitoringService.startIntent(
                        appContext,
                        parsed.gatewayUrl,
                        parsed.clientId,
                        parsed.clientSecret,
                        parsed.pollIntervalSeconds,
                    ),
                )
                awaitServiceStarted()
                // Keep the 15-minute WorkManager fallback warm even while the
                // FGS owns the live pipeline: if the service dies or spends its
                // dataSync budget, the widget still refreshes.
                MonitoringWorker.schedulePeriodic(
                    appContext,
                    (parsed.pollIntervalSeconds / 60).coerceAtLeast(15),
                    ExistingPeriodicWorkPolicy.KEEP,
                )
                promise.resolve(null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_START, safeMessage(e), e)
            }
        }
    }

    /**
     * Stops the pipeline honestly: repository state goes to `stopped`, the
     * service receives the stop intent (falling back to `stopService` if the
     * app happens to be backgrounded), and the periodic worker + background
     * flag are cleared.
     */
    @ReactMethod
    fun stopMonitoring(promise: Promise) {
        scope.launch {
            try {
                MonitoringRepository.update {
                    it.copy(
                        running = false,
                        serviceState = ServiceState.STOPPED,
                        transport = Transport.NONE,
                        lastError = null,
                    )
                }
                val stopIntent = MonitoringService.stopIntent(appContext)
                try {
                    appContext.startService(stopIntent)
                } catch (e: IllegalStateException) {
                    // App in background: the direct start is not allowed — stop by component instead.
                    Log.w(TAG, "startService restricted; using stopService fallback")
                    appContext.stopService(stopIntent)
                }
                try {
                    WorkManager.getInstance(appContext).cancelUniqueWork(MonitoringWorker.PERIODIC_WORK_NAME)
                } catch (e: Exception) {
                    Log.w(TAG, "failed to cancel periodic work: ${safeMessage(e)}")
                }
                WidgetDataStore(appContext).setBackgroundModeUserEnabled(false)
                promise.resolve(null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_STOP, safeMessage(e), e)
            }
        }
    }

    /**
     * Accepts a validated /overview payload from the React Native data layer and
     * persists it for the widget. This is deliberately independent of the
     * foreground service: the dashboard's successful polling must be able to
     * feed the widget even if the native service has a stale config or is
     * stopped. The payload is validated with the SAME GatewayClient validator
     * used by the service/worker, so only real gateway data is persisted.
     */
    @ReactMethod
    fun pushWidgetOverview(overviewJson: String, promise: Promise) {
        scope.launch {
            try {
                MonitoringRepository.persistOverviewRaw(
                    appContext,
                    overviewJson,
                    System.currentTimeMillis(),
                )
                WidgetUpdater.go(appContext)
                promise.resolve(null)
            } catch (e: GatewayValidationException) {
                promise.reject(CODE_OVERVIEW, safeMessage(e), e)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_OVERVIEW, safeMessage(e), e)
            }
        }
    }

    /**
     * Enables/disables the WorkManager fallback WITHOUT touching the foreground
     * service. This is the honest "background refresh" control: periodic work
     * (15-minute system minimum) refreshes the widget from persisted encrypted
     * credentials. A foreground service remains a separate, user-enabled
     * choice.
     */
    @ReactMethod
    fun setBackgroundMode(enabled: Boolean, promise: Promise) {
        scope.launch {
            try {
                val store = WidgetDataStore(appContext)
                if (enabled && !TokenStore(appContext).hasCredentials()) {
                    promise.reject(
                        CODE_BACKGROUND,
                        "Connect to the gateway first; background refresh needs stored credentials.",
                    )
                    return@launch
                }
                store.setBackgroundModeUserEnabled(enabled)
                if (enabled) {
                    val seconds = store.readPollIntervalSeconds() ?: DEFAULT_POLL_INTERVAL_SECONDS
                    MonitoringWorker.schedulePeriodic(
                        appContext,
                        (seconds / 60).coerceAtLeast(15),
                        ExistingPeriodicWorkPolicy.UPDATE,
                    )
                    MonitoringWorker.scheduleOneShotNow(appContext)
                } else {
                    WorkManager.getInstance(appContext)
                        .cancelUniqueWork(MonitoringWorker.PERIODIC_WORK_NAME)
                    WorkManager.getInstance(appContext)
                        .cancelUniqueWork(MonitoringWorker.ONE_SHOT_WORK_NAME)
                }
                promise.resolve(null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_BACKGROUND, safeMessage(e), e)
            }
        }
    }

    /**
     * The RN data layer observed a failed gateway request. Flip the widget's
     * gateway reachability flag without touching the last valid snapshot, so
     * the widget can honestly show "gateway unreachable" while retaining the
     * last known metrics. The flag is set back to true by any successful
     * overview push or native fetch.
     */
    @ReactMethod
    fun markWidgetGatewayUnreachable(promise: Promise) {
        scope.launch {
            try {
                MonitoringRepository.markGatewayUnreachable(appContext)
                WidgetUpdater.go(appContext)
                promise.resolve(null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_OVERVIEW, safeMessage(e), e)
            }
        }
    }

    /** Promise of the current MonitoringStatus (running, serviceState, transport, lastUpdateEpochMs, lastError). */
    @ReactMethod
    fun getMonitoringStatus(promise: Promise) {
        scope.launch { promise.resolve(statusToMap(MonitoringRepository.status.value)) }
    }

    /**
     * Returns and clears a machine deep link that arrived while the app was
     * already running (`singleTask` + `onNewIntent`). Cold-start links are
     * handled by React Navigation's Linking initial-URL path. The value is a
     * node ID only — never a URL, credential or token.
     */
    @ReactMethod
    fun consumePendingMachineDeepLink(promise: Promise) {
        try {
            promise.resolve(MachineDeepLinks.consume())
        } catch (e: Exception) {
            promise.reject(CODE_DEEPLINK, safeMessage(e), e)
        }
    }

    /** One-shot fetch + widget refresh — same path as the widget's Refresh button. */
    @ReactMethod
    fun refreshWidget(promise: Promise) {
        scope.launch {
            try {
                WidgetDataStore(appContext).setRefreshing(true)
                WidgetUpdater.go(appContext)
                MonitoringWorker.scheduleOneShotNow(appContext)
                promise.resolve(null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_REFRESH, safeMessage(e), e)
            }
        }
    }

    /**
     * Promise of the persisted widget configuration. Never contains secrets:
     * `{ gatewayUrl, pollIntervalSeconds, backgroundModeEnabled, credentialsConfigured,
     * monitoringRunning, serviceState, transport }`.
     */
    @ReactMethod
    fun getWidgetConfiguration(promise: Promise) {
        scope.launch {
            try {
                val store = WidgetDataStore(appContext)
                val tokenStore = TokenStore(appContext)
                val status = MonitoringRepository.status.value
                val map = Arguments.createMap()
                map.putString("gatewayUrl", store.readGatewayUrl())
                map.putInt("pollIntervalSeconds", store.readPollIntervalSeconds() ?: DEFAULT_POLL_INTERVAL_SECONDS)
                map.putBoolean("backgroundModeEnabled", store.readBackgroundModeUserEnabled())
                map.putBoolean("credentialsConfigured", tokenStore.hasCredentials())
                map.putBoolean("monitoringRunning", status.running)
                map.putString("serviceState", status.serviceState.wireName)
                map.putString("transport", status.transport.wireName)
                promise.resolve(map)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_CONFIG, safeMessage(e), e)
            }
        }
    }

    /**
     * Hot reconfigure: persists the new config; if the pipeline is live it
     * restarts the service with the new extras, if the WorkManager fallback
     * owns the pipeline it reschedules with UPDATE policy; a stopped pipeline
     * just stores the config for the next start.
     */
    @ReactMethod
    fun updateGatewayConfiguration(config: ReadableMap, promise: Promise) {
        val parsed = try {
            parseConfig(config)
        } catch (e: BridgeValidationException) {
            promise.reject(CODE_CONFIG, e.message, e)
            return
        }
        scope.launch {
            try {
                val store = WidgetDataStore(appContext)
                store.writeConfig(parsed.gatewayUrl, parsed.pollIntervalSeconds)
                TokenStore(appContext).saveCredentials(ClientCredential(parsed.clientId, parsed.clientSecret))
                TokenStore(appContext).clearTokens()
                // Repair/reschedule the fallback with the new connection even if
                // the foreground service is currently stopped. This is the path
                // that heals drift after the user edits the gateway URL.
                if (store.readBackgroundModeUserEnabled()) {
                    MonitoringWorker.schedulePeriodic(
                        appContext,
                        (parsed.pollIntervalSeconds / 60).coerceAtLeast(15),
                        ExistingPeriodicWorkPolicy.UPDATE,
                    )
                }

                val before = MonitoringRepository.status.value
                when {
                    before.running && before.serviceState != ServiceState.WORKMANAGER -> {
                        MonitoringRepository.update {
                            it.copy(serviceState = ServiceState.STARTING, transport = Transport.NONE, lastError = null)
                        }
                        ContextCompat.startForegroundService(
                            appContext,
                            MonitoringService.startIntent(
                                appContext,
                                parsed.gatewayUrl,
                                parsed.clientId,
                                parsed.clientSecret,
                                parsed.pollIntervalSeconds,
                            ),
                        )
                        awaitServiceStarted()
                    }

                    before.serviceState == ServiceState.WORKMANAGER -> {
                        MonitoringWorker.schedulePeriodic(
                            appContext,
                            (parsed.pollIntervalSeconds / 60).coerceAtLeast(15),
                            ExistingPeriodicWorkPolicy.UPDATE,
                        )
                        MonitoringWorker.scheduleOneShotNow(appContext)
                    }

                    else -> Log.i(TAG, "pipeline stopped; configuration stored for next start")
                }
                promise.resolve(null)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                promise.reject(CODE_UPDATE, safeMessage(e), e)
            }
        }
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Event emitter conventions (required by RN NativeEventEmitter)
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    @ReactMethod
    fun addListener(eventName: String) {
        // Event emission is push-based via monitoring-status; no per-listener bookkeeping needed.
        Log.d(TAG, "JS listener added for $eventName")
    }

    @ReactMethod
    fun removeListeners(count: Int) {
        Log.d(TAG, "JS removed $count listeners")
    }

    override fun invalidate() {
        scope.cancel()
        super.invalidate()
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    private fun emitStatusEvent(status: MonitoringStatus) {
        try {
            if (!reactApplicationContext.hasActiveReactInstance()) return
            reactApplicationContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(EVENT_STATUS, statusToMap(status))
        } catch (e: IllegalStateException) {
            Log.d(TAG, "react instance gone while emitting status: ${e.javaClass.simpleName}")
        }
    }

    private fun statusToMap(status: MonitoringStatus): WritableMap {
        val map = Arguments.createMap()
        map.putBoolean("running", status.running)
        map.putString("serviceState", status.serviceState.wireName)
        map.putString("transport", status.transport.wireName)
        if (status.lastUpdateEpochMs != null) {
            map.putDouble("lastUpdateEpochMs", status.lastUpdateEpochMs.toDouble())
        } else {
            map.putNull("lastUpdateEpochMs")
        }
        if (status.lastError != null) {
            map.putString("lastError", status.lastError)
        } else {
            map.putNull("lastError")
        }
        return map
    }

    /**
     * Resolves when the service reports an out-of-starting state; rejects on a
     * 15 s timeout so JS never hangs on a dead service.
     */
    private suspend fun awaitServiceStarted() {
        val confirmed = withTimeoutOrNull(SERVICE_START_TIMEOUT_MS) {
            MonitoringRepository.status.first { status ->
                status.serviceState != ServiceState.IDLE &&
                    status.serviceState != ServiceState.STARTING &&
                    status.serviceState != ServiceState.STOPPED
            }
        }
        if (confirmed == null) {
            throw BridgeValidationException("service did not report started within ${SERVICE_START_TIMEOUT_MS / 1000} s")
        }
    }

    /** Validates a MonitoringConfig exactly per docs/contracts/android-bridge.md. */
    private fun parseConfig(config: ReadableMap): MonitoringBridgeConfig {
        // hasKey/isNull first: getType() throws NoSuchKeyException for absent keys.
        if (!config.hasKey("gatewayUrl") ||
            config.isNull("gatewayUrl") ||
            config.getType("gatewayUrl") != ReadableType.String
        ) {
            throw BridgeValidationException("gatewayUrl must be a string")
        }
        val gatewayUrl = config.getString("gatewayUrl")?.trim().orEmpty()
        if (gatewayUrl.isEmpty()) throw BridgeValidationException("gatewayUrl must not be empty")
        if (!gatewayUrl.startsWith("https://") && !gatewayUrl.startsWith("http://")) {
            throw BridgeValidationException("gatewayUrl must be an http(s) URL")
        }
        if (gatewayUrl.startsWith("http://")) {
            Log.w(TAG, "gatewayUrl uses plain http; TLS via tailscale serve is recommended (ADR-011)")
        }

        if (!config.hasKey("clientId") ||
            config.isNull("clientId") ||
            config.getType("clientId") != ReadableType.String
        ) {
            throw BridgeValidationException("clientId must be a string")
        }
        val clientId = config.getString("clientId")?.trim().orEmpty()
        if (clientId.isEmpty()) throw BridgeValidationException("clientId must not be empty")

        if (!config.hasKey("clientSecret") ||
            config.isNull("clientSecret") ||
            config.getType("clientSecret") != ReadableType.String
        ) {
            throw BridgeValidationException("clientSecret must be a string")
        }
        // Secrets are compared, never trimmed: whitespace may be meaningful.
        val clientSecret = config.getString("clientSecret").orEmpty()
        if (clientSecret.isEmpty()) throw BridgeValidationException("clientSecret must not be empty")

        val pollIntervalSeconds =
            if (config.hasKey("pollIntervalSeconds") && !config.isNull("pollIntervalSeconds")) {
                if (config.getType("pollIntervalSeconds") != ReadableType.Number) {
                    throw BridgeValidationException("pollIntervalSeconds must be a number")
                }
                config.getDouble("pollIntervalSeconds").toInt().coerceAtLeast(MIN_POLL_INTERVAL_SECONDS)
            } else {
                DEFAULT_POLL_INTERVAL_SECONDS
            }
        return MonitoringBridgeConfig(gatewayUrl, clientId, clientSecret, pollIntervalSeconds)
    }

    private fun safeMessage(e: Exception): String =
        e.message?.let { GatewayClient.redactForLog(it) } ?: e.javaClass.simpleName

    companion object {
        const val NAME = "HomelabMonitor"
        const val EVENT_STATUS = "monitoring-status"

        private const val TAG = "HomelabBridge"
        private const val SERVICE_START_TIMEOUT_MS = 15_000L
        private const val MIN_POLL_INTERVAL_SECONDS = 15

        private const val CODE_CONFIG = "E_CONFIG_VALIDATION"
        private const val CODE_START = "E_START_MONITORING"
        private const val CODE_STOP = "E_STOP_MONITORING"
        private const val CODE_REFRESH = "E_REFRESH_WIDGET"
        private const val CODE_UPDATE = "E_UPDATE_GATEWAY"
        private const val CODE_OVERVIEW = "E_WIDGET_OVERVIEW"
        private const val CODE_BACKGROUND = "E_BACKGROUND_MODE"
        private const val CODE_DEEPLINK = "E_MACHINE_DEEPLINK"
    }
}
