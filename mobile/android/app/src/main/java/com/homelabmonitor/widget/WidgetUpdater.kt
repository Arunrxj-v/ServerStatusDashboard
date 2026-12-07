package com.homelabmonitor.widget

import android.content.BroadcastReceiver
import android.content.Context
import android.os.SystemClock
import android.util.Log
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.updateAll
import com.homelabmonitor.model.WidgetUiModel
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.worker.WidgetFreshnessWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Single funnel for "the widgets need a re-render NOW".
 *
 * Both fixed widget types read the same persisted snapshot but project it onto
 * their own machine, so every data change refreshes both. Each type is updated
 * independently: a failure rendering one never prevents the other from
 * updating. Called by the monitoring service on every accepted WS message, by
 * the polling fallback/worker, by boot/refresh receivers and by the manual
 * refresh action.
 */
object WidgetUpdater {

    private const val TAG = "HomelabWidget"
    private const val FRESHNESS_SCHEDULE_THROTTLE_MS = 20_000L

    private var lastFreshnessScheduleAt = 0L

    /**
     * Re-renders every placed instance of both machine widgets.
     *
     * [scheduleFreshness] is false only when called by [WidgetFreshnessWorker]
     * itself, which decides whether another local-only check is needed. Every
     * data path leaves one pending freshness check behind, so an idle widget
     * eventually renders STALE instead of a frozen LIVE chip.
     */
    suspend fun go(context: Context, scheduleFreshness: Boolean = true) {
        updateWidget(context, HomeServerWidget())
        updateWidget(context, HpLaptopWidget())
        if (scheduleFreshness) {
            scheduleFreshnessCheck(context)
        }
    }

    private fun scheduleFreshnessCheck(context: Context) {
        val now = SystemClock.elapsedRealtime()
        synchronized(this) {
            if (now - lastFreshnessScheduleAt < FRESHNESS_SCHEDULE_THROTTLE_MS) {
                return
            }
            lastFreshnessScheduleAt = now
        }
        try {
            WidgetFreshnessWorker.schedule(context)
        } catch (e: Exception) {
            Log.w(TAG, "freshness scheduling failed: ${e.javaClass.simpleName}")
        }
    }

    private suspend fun updateWidget(context: Context, widget: GlanceAppWidget) {
        try {
            widget.updateAll(context)
        } catch (e: Exception) {
            Log.w(
                TAG,
                "${widget.javaClass.simpleName} refresh failed: " +
                    "${e.javaClass.simpleName}: ${e.message?.take(120)}",
            )
        }
    }

    /**
     * goAsync-safe wrapper for BroadcastReceivers: refreshes the widgets on IO
     * and finishes the pending result afterwards (never leaks the 10 s window).
     */
    fun goAsync(context: Context, pendingResult: BroadcastReceiver.PendingResult) {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        scope.launch {
            try {
                go(context)
            } finally {
                pendingResult.finish()
                scope.cancel()
            }
        }
    }

    /** Static parse/render of a DataStore snapshot for testability (pure, no Android). */
    fun renderModelFromSnapshot(
        snapshotJson: String?,
        gatewayReachable: Boolean?,
        refreshing: Boolean,
        nowMs: Long,
    ): WidgetUiModel = buildWidgetUiModel(snapshotJson, gatewayReachable, refreshing, nowMs)

    /** Pure per-machine projection used by JVM tests and by the widget facade. */
    fun renderMachineModelFromSnapshot(
        snapshotJson: String?,
        gatewayReachable: Boolean?,
        refreshing: Boolean,
        nowMs: Long,
        spec: MachineWidgetSpec,
    ): MachineWidgetModel = buildMachineWidgetModel(
        buildWidgetUiModel(snapshotJson, gatewayReachable, refreshing, nowMs),
        spec,
    )
}
