package com.homelabmonitor.model

/**
 * The monitoring pipeline state surfaced to the RN bridge
 * (docs/contracts/android-bridge.md `MonitoringStatus`).
 *
 * `running` means "the user's monitoring intent is active", i.e. the pipeline
 * is in one of starting / running / reconnecting / workmanager. It is `false`
 * only for idle (never started) and stopped (explicitly stopped by the user or
 * the notification swipe).
 */
data class MonitoringStatus(
    val running: Boolean,
    val serviceState: ServiceState,
    val transport: Transport,
    /** Epoch ms of the last SUCCESSFUL gateway contact; null when never contacted. */
    val lastUpdateEpochMs: Long?,
    /** Last human-readable error (redacted, never contains tokens or secrets); null when healthy. */
    val lastError: String?,
) {
    companion object {
        fun initial(): MonitoringStatus = MonitoringStatus(
            running = false,
            serviceState = ServiceState.IDLE,
            transport = Transport.NONE,
            lastUpdateEpochMs = null,
            lastError = null,
        )
    }
}

/** Lifecycle of the native monitoring pipeline, wire-named per the bridge contract. */
enum class ServiceState(val wireName: String) {
    IDLE("idle"),
    STARTING("starting"),
    RUNNING("running"),
    RECONNECTING("reconnecting"),
    WORKMANAGER("workmanager"),
    STOPPED("stopped"),
}

/** Which transport last delivered data into the widget DataStore. */
enum class Transport(val wireName: String) {
    WEBSOCKET("websocket"),
    POLLING("polling"),
    WORKMANAGER("workmanager"),
    NONE("none"),
}
