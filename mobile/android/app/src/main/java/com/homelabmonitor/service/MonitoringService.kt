package com.homelabmonitor.service

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import androidx.lifecycle.LifecycleService
import com.homelabmonitor.model.MonitorMessage
import com.homelabmonitor.model.MonitorMessages
import com.homelabmonitor.model.MonitoringStatus
import com.homelabmonitor.model.ServiceState
import com.homelabmonitor.model.Transport
import com.homelabmonitor.network.GatewayClient
import com.homelabmonitor.network.GatewayClient.Companion.safeErrorMessage
import com.homelabmonitor.storage.ClientCredential
import com.homelabmonitor.storage.DEFAULT_POLL_INTERVAL_SECONDS
import com.homelabmonitor.storage.MonitoringRepository
import com.homelabmonitor.storage.TokenStore
import com.homelabmonitor.storage.WidgetDataStore
import com.homelabmonitor.widget.WidgetUpdater
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.coroutineContext
import kotlin.random.Random

/**
 * The honest, user-enabled foreground monitoring service (ADR-008).
 *
 * Started ONLY through the RN bridge (`startMonitoring`) — never at boot.
 * Pipeline: acquire token -> one-time WS ticket -> `wss://host/api/v1/ws/monitor`
 * -> validate each message -> persist via [MonitoringRepository] -> refresh the
 * widget. When the WS fails it reconnects with exponential backoff + jitter
 * (1 s base, 60 s cap) while a REST polling fallback keeps the widget fed at
 * the configured `pollIntervalSeconds`. When Android 15+ spends the dataSync
 * budget (`onTimeout`) it schedules the WorkManager fallback BEFORE stopping.
 * The persistent notification always tells the truth about the transport.
 */
class MonitoringService : LifecycleService() {

    companion object {
        private const val TAG = "HomelabService"
        private const val INITIAL_BACKOFF_MS = 1_000L
        private const val MAX_BACKOFF_MS = 60_000L
        private const val NOTIFICATION_THROTTLE_MS = 30_000L
        private const val MIN_POLL_INTERVAL_SECONDS = 15

        const val ACTION_START = "com.homelabmonitor.action.START_MONITORING"
        const val ACTION_STOP = "com.homelabmonitor.action.STOP_MONITORING"
        const val EXTRA_GATEWAY_URL = "gateway_url"
        const val EXTRA_CLIENT_ID = "client_id"
        const val EXTRA_CLIENT_SECRET = "client_secret"
        const val EXTRA_POLL_INTERVAL_SECONDS = "poll_interval_seconds"

        fun startIntent(
            context: Context,
            gatewayUrl: String,
            clientId: String,
            clientSecret: String,
            pollIntervalSeconds: Int,
        ): Intent = Intent(context, MonitoringService::class.java).apply {
            action = ACTION_START
            putExtra(EXTRA_GATEWAY_URL, gatewayUrl)
            putExtra(EXTRA_CLIENT_ID, clientId)
            putExtra(EXTRA_CLIENT_SECRET, clientSecret)
            putExtra(EXTRA_POLL_INTERVAL_SECONDS, pollIntervalSeconds.coerceAtLeast(MIN_POLL_INTERVAL_SECONDS))
        }

        fun stopIntent(context: Context): Intent =
            Intent(context, MonitoringService::class.java).apply { action = ACTION_STOP }
    }

    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var monitorJob: Job? = null
    private var pollJob: Job? = null
    private var client: GatewayClient? = null
    private var lastNotificationUpdateMs: Long = 0L
    @Volatile
    private var currentPollIntervalSeconds: Int = DEFAULT_POLL_INTERVAL_SECONDS

    override fun onCreate() {
        super.onCreate()
        MonitoringNotification.ensureChannel(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        super.onStartCommand(intent, flags, startId)

        when (intent?.action) {
            ACTION_STOP -> {
                stopMonitoring("stop action")
                return START_NOT_STICKY
            }

            else -> {
                val url = intent?.getStringExtra(EXTRA_GATEWAY_URL)
                val clientId = intent?.getStringExtra(EXTRA_CLIENT_ID)
                val clientSecret = intent?.getStringExtra(EXTRA_CLIENT_SECRET)
                val pollSeconds =
                    intent?.getIntExtra(EXTRA_POLL_INTERVAL_SECONDS, DEFAULT_POLL_INTERVAL_SECONDS)
                        ?: DEFAULT_POLL_INTERVAL_SECONDS

                if (url.isNullOrBlank() || clientId.isNullOrBlank() || clientSecret.isNullOrBlank()) {
                    // START_STICKY restart delivers a null intent: recover the
                    // persisted configuration, or stop honestly if there is none.
                    recoverConfigAndStart()
                } else {
                    beginSession(url, clientId, clientSecret, pollSeconds)
                }
                return START_STICKY
            }
        }
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Session control
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    private fun recoverConfigAndStart() {
        serviceScope.launch {
            val store = WidgetDataStore(applicationContext)
            val tokenStore = TokenStore(applicationContext)
            val url = store.readGatewayUrl()
            val credential = tokenStore.readCredentials()
            val pollSeconds = store.readPollIntervalSeconds() ?: DEFAULT_POLL_INTERVAL_SECONDS
            if (url == null || credential == null) {
                Log.e(TAG, "service restarted without configuration; stopping")
                MonitoringRepository.update {
                    it.copy(
                        running = false,
                        serviceState = ServiceState.STOPPED,
                        transport = Transport.NONE,
                        lastError = "service restarted without configuration",
                    )
                }
                stopForegroundAndSelf()
            } else {
                Log.i(TAG, "service restarted from persisted configuration")
                beginSession(url, credential.clientId, credential.clientSecret, pollSeconds)
            }
        }
    }

    /** Promotes to foreground (within the 5 s window) then (re)starts the monitor loop. */
    private fun beginSession(
        gatewayUrl: String,
        clientId: String,
        clientSecret: String,
        pollIntervalSeconds: Int,
    ) {
        currentPollIntervalSeconds = pollIntervalSeconds.coerceAtLeast(MIN_POLL_INTERVAL_SECONDS)
        MonitoringNotification.startForeground(this, MonitoringNotification.startingText(this))
        stopPollingFallback()
        monitorJob?.cancel()
        client?.dispose()
        monitorJob = serviceScope.launch {
            runMonitorLoop(gatewayUrl, ClientCredential(clientId, clientSecret))
        }
    }

    private suspend fun runMonitorLoop(gatewayUrl: String, credential: ClientCredential) {
        val tokenStore = TokenStore(applicationContext)
        val store = WidgetDataStore(applicationContext)
        val gateway = GatewayClient(gatewayUrl)
        client = gateway

        MonitoringRepository.update {
            it.copy(
                running = true,
                serviceState = ServiceState.STARTING,
                transport = Transport.NONE,
                lastError = null,
            )
        }
        postNotification(MonitoringNotification.startingText(this), force = true)

        var backoffMs = INITIAL_BACKOFF_MS
        try {
            while (coroutineContext.isActive) {
                try {
                    val accessToken = gateway.ensureValidAccessToken(tokenStore, credential)
                    val ticket = gateway.getWsTicket(accessToken)
                    val sessionFailed = openSession(gateway, tokenStore, credential, ticket)

                    if (sessionFailed) {
                        MonitoringRepository.update {
                            it.copy(
                                serviceState = ServiceState.RECONNECTING,
                                transport = Transport.NONE,
                                lastError = "gateway unreachable: last WS session failed",
                            )
                        }
                        MonitoringRepository.markGatewayUnreachable(applicationContext)
                        WidgetUpdater.go(applicationContext)
                    } else {
                        // Clean close: the immediate polling fallback re-verifies contact.
                        MonitoringRepository.update {
                            it.copy(serviceState = ServiceState.RECONNECTING, transport = Transport.NONE)
                        }
                    }
                    postNotification(MonitoringNotification.reconnectingText(this), force = true)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val message = safeErrorMessage(e)
                    Log.w(TAG, "monitor session error: $message")
                    MonitoringRepository.update {
                        it.copy(
                            serviceState = ServiceState.RECONNECTING,
                            transport = Transport.NONE,
                            lastError = message,
                        )
                    }
                    MonitoringRepository.markGatewayUnreachable(applicationContext)
                    WidgetUpdater.go(applicationContext)
                    postNotification(MonitoringNotification.reconnectingText(this), force = true)
                }

                // Keep the widget alive while the WS is down.
                startPollingFallback(gateway, tokenStore, credential)

                backoffMs = nextBackoff(backoffMs)
                delay(backoffMs)
            }
        } finally {
            stopPollingFallback()
            gateway.dispose()
            if (client === gateway) client = null
        }
    }

    /**
     * Opens the WS session and suspends until it ends. Returns true when the
     * session FAILED (transport error — the caller marks the gateway
     * unreachable); false after a clean server close, in which case the
     * polling fallback re-verifies contact immediately.
     */
    private suspend fun openSession(
        gateway: GatewayClient,
        tokenStore: TokenStore,
        credential: ClientCredential,
        ticket: String,
    ): Boolean {
        val sessionError = AtomicReference<Throwable?>(null)
        gateway.openMonitorSocket(
            ticket = ticket,
            onOpen = {
                stopPollingFallback()
                MonitoringRepository.update {
                    it.copy(
                        running = true,
                        serviceState = ServiceState.RUNNING,
                        transport = Transport.WEBSOCKET,
                        lastError = null,
                    )
                }
                postNotification(MonitoringNotification.liveText(this, MonitoringRepository.status.value.lastUpdateEpochMs), force = true)
                // api-v1 has no WS history replay: pull the full picture once.
                serviceScope.launch { fetchAndPersistOverview(gateway, tokenStore, credential) }
            },
            onMessage = { raw ->
                serviceScope.launch { handleMonitorMessage(raw) }
            },
            onSessionEnded = { error ->
                if (error != null) {
                    Log.w(TAG, "ws session failed: ${safeErrorMessage(error)}")
                } else {
                    Log.i(TAG, "ws session closed cleanly")
                }
                sessionError.set(error)
            },
        )
        return sessionError.get() != null
    }

    private suspend fun handleMonitorMessage(raw: String) {
        try {
            val message = MonitorMessages.parse(raw)
            if (message == null) {
                Log.w(TAG, "dropping invalid monitor message")
                return
            }
            if (message is MonitorMessage.Alert) {
                Log.i(TAG, "gateway alert received (no widget alert surface in v1)")
                return
            }
            val nowMs = System.currentTimeMillis()
            MonitoringRepository.applyMonitorMessage(applicationContext, message, nowMs)
            WidgetUpdater.go(applicationContext)
            postNotification(
                MonitoringNotification.liveText(this, MonitoringRepository.status.value.lastUpdateEpochMs),
                force = false,
            )
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "failed to apply monitor message: ${safeErrorMessage(e)}")
        }
    }

    /** Fetch + validate + persist one /overview; throws to the caller's catch. */
    private suspend fun fetchAndPersistOverview(gateway: GatewayClient, tokenStore: TokenStore, credential: ClientCredential) {
        val overviewJson = gateway.fetchOverviewWithRetry(tokenStore, credential)
        val overview = GatewayClient.validateOverviewPayload(overviewJson)
        val nowMs = System.currentTimeMillis()
        MonitoringRepository.persistValidatedOverview(applicationContext, overview, nowMs)
        WidgetUpdater.go(applicationContext)
        postNotification(
            MonitoringNotification.liveText(this, MonitoringRepository.status.value.lastUpdateEpochMs),
            force = false,
        )
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // REST polling fallback
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    /**
     * Polls /overview at the configured interval while the WS is down. The
     * first fetch happens immediately so the widget never waits a whole
     * interval for fresh truth. Reused across reconnect cycles.
     */
    private fun startPollingFallback(gateway: GatewayClient, tokenStore: TokenStore, credential: ClientCredential) {
        if (pollJob?.isActive == true) return
        val intervalMinutes = currentPollIntervalSeconds / 60
        postNotification(MonitoringNotification.fallbackText(this, intervalMinutes), force = true)
        MonitoringRepository.update { it.copy(transport = Transport.POLLING) }
        pollJob = serviceScope.launch {
            while (isActive) {
                try {
                    fetchAndPersistOverview(gateway, tokenStore, credential)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    val message = safeErrorMessage(e)
                    Log.w(TAG, "polling fetch failed: $message")
                    MonitoringRepository.update { it.copy(lastError = message) }
                    MonitoringRepository.markGatewayUnreachable(applicationContext)
                    WidgetUpdater.go(applicationContext)
                }
                delay(currentPollIntervalSeconds * 1_000L)
            }
        }
    }

    private fun stopPollingFallback() {
        pollJob?.cancel()
        pollJob = null
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Shutdown paths
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    /** Graceful stop: user action, notification swipe, or explicit stop intent. */
    private fun stopMonitoring(reason: String) {
        Log.i(TAG, "stopping monitoring ($reason)")
        stopPollingFallback()
        monitorJob?.cancel()
        monitorJob = null
        client?.dispose()
        client = null
        MonitoringRepository.update {
            it.copy(
                running = false,
                serviceState = ServiceState.STOPPED,
                transport = Transport.NONE,
                lastError = null,
            )
        }
        stopForegroundAndSelf()
    }

    private fun stopForegroundAndSelf() {
        // STOP_FOREGROUND_REMOVE exists since API 24 (our minSdk).
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /**
     * Android 14+: swiping the notification (or the app task) must stop the
     * service and report `stopped` through the status bridge.
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        Log.i(TAG, "task removed (notification swiped); stopping")
        stopMonitoring("notification swiped away")
        super.onTaskRemoved(rootIntent)
    }

    /**
     * Android 15+ dataSync budget exhausted. Schedules the WorkManager
     * fallback BEFORE the system stops us, then stops cleanly with the honest
     * `workmanager` state.
     */
    override fun onTimeout(startId: Int) {
        handleDataSyncTimeout()
        super.onTimeout(startId)
    }

    /** Android 16+ variant carrying the foreground service type as well. */
    override fun onTimeout(startId: Int, foregroundServiceType: Int) {
        handleDataSyncTimeout()
        super.onTimeout(startId, foregroundServiceType)
    }

    private fun handleDataSyncTimeout() {
        Log.w(TAG, "dataSync budget exhausted; scheduling WorkManager fallback and stopping")
        try {
            com.homelabmonitor.worker.MonitoringWorker.schedulePeriodic(
                this,
                currentPollIntervalSeconds / 60,
            )
        } catch (e: Exception) {
            Log.e(TAG, "failed to schedule WorkManager fallback: ${safeErrorMessage(e)}")
        }
        MonitoringRepository.update {
            it.copy(
                running = true,
                serviceState = ServiceState.WORKMANAGER,
                transport = Transport.WORKMANAGER,
                lastError = "foreground service dataSync budget exhausted — WorkManager fallback active",
            )
        }
        stopForegroundAndSelf()
    }

    override fun onDestroy() {
        // Honest final state when the system destroys us without a stop action.
        val status: MonitoringStatus = MonitoringRepository.status.value
        if (status.running && status.serviceState != ServiceState.WORKMANAGER) {
            MonitoringRepository.update {
                it.copy(running = false, serviceState = ServiceState.STOPPED, transport = Transport.NONE)
            }
        }
        serviceScope.cancel()
        super.onDestroy()
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    private fun nextBackoff(previousMs: Long): Long {
        val doubled = (previousMs * 2).coerceAtMost(MAX_BACKOFF_MS)
        val jitter = (doubled * 0.2 * Random.nextDouble()).toLong()
        return (doubled + jitter).coerceAtMost(MAX_BACKOFF_MS)
    }

    /** Notification updates are throttled for data ticks and forced on state transitions. */
    private fun postNotification(text: String, force: Boolean) {
        val now = SystemClock.elapsedRealtime()
        if (!force && now - lastNotificationUpdateMs < NOTIFICATION_THROTTLE_MS) return
        lastNotificationUpdateMs = now
        MonitoringNotification.post(this, text)
    }
}
