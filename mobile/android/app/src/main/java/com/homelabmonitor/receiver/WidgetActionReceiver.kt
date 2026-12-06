package com.homelabmonitor.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.homelabmonitor.storage.WidgetDataStore
import com.homelabmonitor.widget.WidgetUpdater
import com.homelabmonitor.worker.MonitoringWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Receives the widget's manual-refresh action (sent via Glance's
 * `actionSendBroadcast<WidgetActionReceiver>()`).
 *
 * Flow: flip the transient `refreshing` flag, immediately re-render the widget
 * ("Refreshing…" footer), then schedule an expedited one-shot
 * [MonitoringWorker] which fetches /overview, persists it and clears the flag.
 * The receiver is `exported="false"` — only the app's own widget can target it.
 */
class WidgetActionReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "HomelabWidgetAction"
        const val ACTION_REFRESH = "com.homelabmonitor.action.WIDGET_REFRESH"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        // Glance's actionSendBroadcast targets the component without a custom
        // action string; accept null-action intents, log anything unexpected.
        if (intent?.action != null && intent.action != ACTION_REFRESH) {
            Log.w(TAG, "ignoring unexpected action: ${intent.action}")
            return
        }
        Log.i(TAG, "manual widget refresh requested")
        val pendingResult = goAsync()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        scope.launch {
            try {
                val store = WidgetDataStore(context)
                store.setRefreshing(true)
                WidgetUpdater.go(context)
                MonitoringWorker.scheduleOneShotNow(context)
            } catch (e: Exception) {
                Log.e(TAG, "manual refresh dispatch failed: ${e.javaClass.simpleName}")
                // Best effort: never leave the widget stuck at "Refreshing…".
                try {
                    WidgetDataStore(context).setRefreshing(false)
                    WidgetUpdater.go(context)
                } catch (e2: Exception) {
                    Log.e(TAG, "refreshing-flag cleanup failed: ${e2.javaClass.simpleName}")
                }
            } finally {
                pendingResult.finish()
                scope.cancel()
            }
        }
    }
}
