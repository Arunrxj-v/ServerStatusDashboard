package com.homelabmonitor.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import com.homelabmonitor.MainActivity
import com.homelabmonitor.R
import com.homelabmonitor.util.Format

/**
 * Builds and posts the monitoring foreground-service notification
 * (channel `homelab_monitoring`, IMPORTANCE_LOW).
 *
 * Honesty requirement (ADR-008): the content text always reflects the true
 * transport state — "Live — updated Xs ago" / "Reconnecting to gateway…" /
 * "Fallback: updating every N min". A "Stop" action hands control back to the
 * user. POST_NOTIFICATIONS-safe: the foreground service starts regardless of
 * the permission; if the permission is missing on 13+ the notification simply
 * does not display, and posting an update is skipped instead of crashing.
 */
object MonitoringNotification {

    const val CHANNEL_ID = "homelab_monitoring"
    const val NOTIFICATION_ID = 1001

    private const val TAG = "HomelabNotification"
    private const val REQUEST_CODE_STOP = 1
    private const val REQUEST_CODE_OPEN = 2

    /** Creates the channel exactly once; safe to call on every service start. */
    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            ?: run {
                Log.w(TAG, "NotificationManager unavailable; channel not created")
                return
            }
        val channel = NotificationChannel(
            CHANNEL_ID,
            context.getString(R.string.notif_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply { description = context.getString(R.string.notif_channel_description) }
        manager.createNotificationChannel(channel)
    }

    /** The initial "starting" content text. */
    fun startingText(context: Context): String = context.getString(R.string.notif_state_starting)

    /** The truthful live text with the age of the last successful contact. */
    fun liveText(context: Context, lastUpdateEpochMs: Long?): String =
        context.getString(R.string.notif_state_live, Format.age(System.currentTimeMillis(), lastUpdateEpochMs))

    /** The reconnecting text. */
    fun reconnectingText(context: Context): String = context.getString(R.string.notif_state_reconnecting)

    /** The REST/WorkManager fallback text, e.g. "Fallback: updating every 15 min". */
    fun fallbackText(context: Context, intervalMinutes: Int): String =
        context.getString(R.string.notif_state_fallback, intervalMinutes)

    /** Builds the ongoing foreground notification with the Stop action. */
    fun build(context: Context, contentText: String): Notification {
        val stopPendingIntent = PendingIntent.getService(
            context,
            REQUEST_CODE_STOP,
            MonitoringService.stopIntent(context),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val openPendingIntent = PendingIntent.getActivity(
            context,
            REQUEST_CODE_OPEN,
            Intent(context, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(context.getString(R.string.notif_title))
            .setContentText(contentText)
            .setContentIntent(openPendingIntent)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(0, context.getString(R.string.notif_action_stop), stopPendingIntent)
            .build()
    }

    /** Notification for the expedited one-shot worker's pre-31 foreground fallback. */
    fun buildWorkerForeground(context: Context): Notification =
        NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(context.getString(R.string.notif_title))
            .setContentText(context.getString(R.string.notif_worker_refreshing))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .build()

    /**
     * Updates the posted foreground notification. No-op without
     * POST_NOTIFICATIONS on 13+ (the foreground service itself keeps running —
     * its notification is simply hidden by the system).
     */
    fun post(context: Context, contentText: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        try {
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            manager.notify(NOTIFICATION_ID, build(context, contentText))
        } catch (e: SecurityException) {
            Log.w(TAG, "notification update skipped: ${e.javaClass.simpleName}")
        } catch (e: Exception) {
            Log.w(TAG, "notification update failed: ${e.javaClass.simpleName}")
        }
    }

    /**
     * Promotes the service to the foreground with the dataSync type
     * (API 29+ three-arg call, pre-29 two-arg call).
     */
    fun startForeground(service: MonitoringService, contentText: String) {
        val notification = build(service, contentText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            service.startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            service.startForeground(NOTIFICATION_ID, notification)
        }
    }
}
