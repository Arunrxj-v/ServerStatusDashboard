package com.homelabmonitor.widget

import android.content.BroadcastReceiver
import android.content.Context
import android.util.Log
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.updateAll
import com.homelabmonitor.model.WidgetUiModel
import com.homelabmonitor.model.buildWidgetUiModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Single funnel for "the widget needs a re-render NOW".
 *
 * Called by the monitoring service on every accepted WS message, by the
 * polling fallback, and by the manual-refresh receiver. [go] is a suspend
 * function; broadcast callers use [goAsync] to keep their `goAsync` window
 * open while the refresh runs. The static [renderModelFromSnapshot] exists for
 * JVM tests of the parse/render pipeline without any Android dependency.
 */
object WidgetUpdater {

    private const val TAG = "HomelabWidget"

    /** Re-renders every placed instance from current DataStore truth. */
    suspend fun go(context: Context) {
        try {
            HomelabWidget().updateAll(context)
        } catch (e: Exception) {
            Log.w(TAG, "widget refresh failed: ${e.javaClass.simpleName}: ${e.message?.take(120)}")
        }
    }

    /**
     * goAsync-safe wrapper for BroadcastReceivers: refreshes the widget on IO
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
}
