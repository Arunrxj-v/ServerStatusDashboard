package com.homelabmonitor.worker

import android.content.Context
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.homelabmonitor.network.GatewayAuthException
import com.homelabmonitor.network.GatewayClient
import com.homelabmonitor.network.GatewayClient.Companion.safeErrorMessage
import com.homelabmonitor.network.GatewayValidationException
import com.homelabmonitor.service.MonitoringNotification
import com.homelabmonitor.storage.ClientCredential
import com.homelabmonitor.storage.DEFAULT_POLL_INTERVAL_SECONDS
import com.homelabmonitor.storage.MonitoringRepository
import com.homelabmonitor.storage.TokenStore
import com.homelabmonitor.storage.WidgetDataStore
import com.homelabmonitor.widget.WidgetUpdater
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * WorkManager fallback (ADR-008): keeps the widget fed when the foreground
 * service is stopped (dataSync budget spent, user swipe, process death).
 *
 * Runs (a) periodically at >= 15-minute cadence while background mode is
 * enabled, and (b) as an expedited one-shot for manual refreshes from the
 * widget's Refresh button. If no configuration is persisted it completes as a
 * no-op success — an unconfigured app must never invent data.
 */
class MonitoringWorker(appContext: Context, params: WorkerParameters) :
    CoroutineWorker(appContext, params) {

    companion object {
        private const val TAG = "HomelabWorker"
        const val PERIODIC_WORK_NAME = "homelab_monitor_periodic"
        const val ONE_SHOT_WORK_NAME = "homelab_monitor_refresh_oneshot"
        private const val MIN_INTERVAL_MINUTES = 15

        /**
         * Schedules the unique periodic fallback (name
         * [PERIODIC_WORK_NAME], [ExistingPeriodicWorkPolicy] configurable —
         * KEEP by default so boot re-scheduling and time-outs never duplicate
         * or reset the chain; UPDATE lets `updateGatewayConfiguration` apply a
         * new interval to a live chain).
         */
        fun schedulePeriodic(
            context: Context,
            intervalMinutes: Int,
            policy: ExistingPeriodicWorkPolicy = ExistingPeriodicWorkPolicy.KEEP,
        ) {
            val intervalMinutesSafe = intervalMinutes.coerceAtLeast(MIN_INTERVAL_MINUTES)
            val request = PeriodicWorkRequestBuilder<MonitoringWorker>(intervalMinutesSafe.toLong(), TimeUnit.MINUTES)
                .setConstraints(networkConstraints())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC_WORK_NAME, policy, request)
        }

        /**
         * Expedited unique one-shot for the manual refresh action. The policy
         * constant is WorkManager 2.10's rename of the classic
         * RUN_AS_EXPEDITED_WORK_REQUEST: run expedited while quota lasts,
         * fall back to a regular work request (never drop the refresh).
         */
        fun scheduleOneShotNow(context: Context) {
            val request = OneTimeWorkRequestBuilder<MonitoringWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(networkConstraints())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 10, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(ONE_SHOT_WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }

        private fun networkConstraints(): Constraints =
            Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
    }

    override suspend fun doWork(): Result {
        val context = applicationContext
        val store = WidgetDataStore(context)
        val tokenStore = TokenStore(context)
        try {
            val gatewayUrl = store.readGatewayUrl()
            val credential = tokenStore.readCredentials()
            if (gatewayUrl == null || credential == null) {
                Log.i(TAG, "not configured; completing as no-op")
                store.setRefreshing(false)
                return Result.success()
            }

            fetchPersistAndRefresh(gatewayUrl, credential)
            MonitoringRepository.recordWorkmanagerUpdate(System.currentTimeMillis())
            return Result.success()
        } catch (e: GatewayAuthException) {
            val message = safeErrorMessage(e)
            Log.w(TAG, "auth failed; not retrying automatically: $message")
            MonitoringRepository.update { it.copy(lastError = message) }
            return Result.failure()
        } catch (e: GatewayValidationException) {
            // Never persist garbage; a retry would fetch the same garbage.
            val message = safeErrorMessage(e)
            Log.w(TAG, "gateway payload rejected: $message")
            MonitoringRepository.update { it.copy(lastError = message) }
            return Result.failure()
        } catch (e: IOException) {
            val message = safeErrorMessage(e)
            Log.w(TAG, "network failure; will retry: $message")
            MonitoringRepository.update { it.copy(lastError = message) }
            MonitoringRepository.markGatewayUnreachable(context)
            return Result.retry()
        } catch (e: Exception) {
            val message = safeErrorMessage(e)
            Log.e(TAG, "unexpected failure: $message")
            MonitoringRepository.update { it.copy(lastError = message) }
            return Result.failure()
        } finally {
            // Always clear the transient "Refreshing…" footer, success or not,
            // and re-render both machine widgets. On network/auth failure this
            // is what turns a stale cached card into an honest STALE/OFFLINE
            // state instead of leaving it visually frozen at "Refreshing…" or
            // at an old LIVE chip.
            try {
                store.setRefreshing(false)
                WidgetUpdater.go(applicationContext)
            } catch (e: Exception) {
                Log.w(TAG, "failed to clear refreshing flag: ${safeErrorMessage(e)}")
            }
        }
    }

    private suspend fun fetchPersistAndRefresh(gatewayUrl: String, credential: ClientCredential) {
        val client = GatewayClient(gatewayUrl)
        try {
            val overviewJson = client.fetchOverviewWithRetry(TokenStore(applicationContext), credential)
            val overview = GatewayClient.validateOverviewPayload(overviewJson)
            val nowMs = System.currentTimeMillis()
            MonitoringRepository.persistValidatedOverview(applicationContext, overview, nowMs)
            WidgetUpdater.go(applicationContext)
        } finally {
            client.dispose()
        }
    }

    /**
     * Expedited work on API < 31 runs as a foreground service, which needs a
     * notification. dataSync type on API 29+.
     */
    override suspend fun getForegroundInfo(): ForegroundInfo {
        val notification = MonitoringNotification.buildWorkerForeground(applicationContext)
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(
                MonitoringNotification.NOTIFICATION_ID + 1,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
        } else {
            ForegroundInfo(MonitoringNotification.NOTIFICATION_ID + 1, notification)
        }
    }
}
