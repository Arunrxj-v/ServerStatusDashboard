package com.homelabmonitor.worker

import android.content.Context
import android.util.Log
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.homelabmonitor.model.Freshness
import com.homelabmonitor.model.NodeStatus
import com.homelabmonitor.storage.WidgetDataStore
import com.homelabmonitor.widget.WidgetUpdater
import java.util.concurrent.TimeUnit

/**
 * Local-only freshness expiry for the machine widgets.
 *
 * Android home widgets are static RemoteViews; without a redraw a card that
 * was LIVE when telemetry stopped would keep that word forever. This worker
 * performs NO network request. It simply re-renders both widgets from the
 * persisted snapshot, which recomputes freshness from receipt time and turns
 * LIVE -> DELAYED -> STALE honestly.
 *
 * It reschedules itself only while at least one reachable node can still move
 * to a worse freshness bucket, then stops. WorkManager persists the request
 * across app-process death and reboots (subject to Doze/OS scheduling), so it
 * is a safety net behind the service/worker data path, never a polling loop.
 */
class WidgetFreshnessWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        return try {
            WidgetUpdater.go(applicationContext, scheduleFreshness = false)
            val nowMs = System.currentTimeMillis()
            val model = WidgetDataStore(applicationContext).readUiModel(nowMs)
            val needsAnotherCheck = model.gatewayReachable && model.nodes.any { node ->
                node.status != NodeStatus.OFFLINE &&
                    node.status != NodeStatus.UNKNOWN &&
                    node.freshness != Freshness.STALE
            }
            if (needsAnotherCheck) {
                schedule(applicationContext)
            }
            Result.success()
        } catch (e: Exception) {
            Log.w(TAG, "freshness refresh failed: ${e.javaClass.simpleName}")
            // Widgets keep their last valid RemoteViews; never crash the host.
            Result.success()
        }
    }

    companion object {
        private const val TAG = "HomelabFreshness"
        const val UNIQUE_NAME = "homelab-widget-freshness"
        private const val DELAY_MS = 65_000L

        /** One pending check; each data update replaces it, so it only fires after updates stop. */
        fun schedule(context: Context) {
            val request = OneTimeWorkRequestBuilder<WidgetFreshnessWorker>()
                .setInitialDelay(DELAY_MS, TimeUnit.MILLISECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                UNIQUE_NAME,
                ExistingWorkPolicy.REPLACE,
                request,
            )
        }
    }
}
