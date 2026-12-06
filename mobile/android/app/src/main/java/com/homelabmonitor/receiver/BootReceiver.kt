package com.homelabmonitor.receiver

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.homelabmonitor.storage.DEFAULT_POLL_INTERVAL_SECONDS
import com.homelabmonitor.storage.WidgetDataStore
import com.homelabmonitor.worker.MonitoringWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Boot receiver (docs/contracts/android-bridge.md "Boot").
 *
 * NEVER starts the foreground service — monitoring is user-enabled only and
 * survives a reboot solely through the WorkManager fallback. When the user had
 * background mode enabled (`background_mode_user_enabled` in the widget
 * DataStore) it re-schedules the periodic worker; otherwise it is a logged
 * no-op.
 */
class BootReceiver : BroadcastReceiver() {

    companion object {
        private const val TAG = "HomelabBoot"
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) {
            Log.w(TAG, "ignoring unexpected action: ${intent?.action}")
            return
        }
        val pendingResult = goAsync()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        scope.launch {
            try {
                val store = WidgetDataStore(context)
                if (store.readBackgroundModeUserEnabled()) {
                    val intervalSeconds = store.readPollIntervalSeconds() ?: DEFAULT_POLL_INTERVAL_SECONDS
                    val intervalMinutes = (intervalSeconds / 60).coerceAtLeast(15)
                    MonitoringWorker.schedulePeriodic(context, intervalMinutes)
                    Log.i(TAG, "background mode re-enabled after boot (every $intervalMinutes min)")
                } else {
                    Log.i(TAG, "background mode not enabled; boot is a no-op")
                }
            } catch (e: Exception) {
                Log.e(TAG, "boot re-scheduling failed: ${e.javaClass.simpleName}")
            } finally {
                pendingResult.finish()
                scope.cancel()
            }
        }
    }
}
