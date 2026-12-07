package com.homelabmonitor.util

import java.util.Locale

/**
 * Pure formatting helpers for the widget and the notification.
 *
 * Every function is Android-free (plain Kotlin, `Locale.ROOT` formatting) and
 * treats `null` / invalid inputs as "n/a" per the honesty policy — never as
 * fabricated values. JVM unit tests assert the exact strings.
 */
object Format {

    const val NOT_AVAILABLE: String = "n/a"

    /** 1258291.2 -> "1.2 MB/s", 102400 -> "100.0 KB/s", 950 -> "950 B/s", null -> "n/a". */
    fun bytesPerSecond(value: Double?): String {
        if (value == null || value.isNaN() || value.isInfinite() || value < 0.0) return NOT_AVAILABLE
        return when {
            value < 1024.0 -> String.format(Locale.ROOT, "%.0f B/s", value)
            value < 1024.0 * 1024.0 -> String.format(Locale.ROOT, "%.1f KB/s", value / 1024.0)
            value < 1024.0 * 1024.0 * 1024.0 ->
                String.format(Locale.ROOT, "%.1f MB/s", value / (1024.0 * 1024.0))
            else -> String.format(Locale.ROOT, "%.1f GB/s", value / (1024.0 * 1024.0 * 1024.0))
        }
    }

    /** 23.5 -> "23.5%"; null or out-of-range -> "n/a". */
    fun percent(value: Double?): String {
        if (value == null || value.isNaN() || value < 0.0 || value > 100.0) return NOT_AVAILABLE
        return String.format(Locale.ROOT, "%.1f%%", value)
    }

    /** 45.2 -> "45.2°C" (matches the React Native formatter); null -> "n/a". */
    fun temperatureCelsius(value: Double?): String {
        if (value == null || value.isNaN() || value.isInfinite()) return NOT_AVAILABLE
        return String.format(Locale.ROOT, "%.1f°C", value)
    }

    /** 864000 -> "10d 0h"; 3600 -> "1h 0m"; 59 -> "59s"; null -> "n/a". */
    fun uptime(seconds: Long?): String {
        if (seconds == null || seconds < 0L) return NOT_AVAILABLE
        return when {
            seconds < 60L -> "${seconds}s"
            seconds < 3600L -> "${seconds / 60L}m"
            seconds < 86400L -> String.format(Locale.ROOT, "%dh %dm", seconds / 3600, (seconds % 3600) / 60)
            else -> String.format(Locale.ROOT, "%dd %dh", seconds / 86400, (seconds % 86400) / 3600)
        }
    }

    /** Age of a receipt time: 125000 ms -> "2m ago"; < 5 s -> "just now"; null -> "unknown". */
    fun age(nowMs: Long, atMs: Long?): String {
        if (atMs == null || atMs <= 0L) return "unknown"
        val seconds = ((nowMs - atMs).coerceAtLeast(0L)) / 1000L
        return when {
            seconds < 5L -> "just now"
            seconds < 60L -> "${seconds}s ago"
            seconds < 3600L -> "${seconds / 60L}m ago"
            seconds < 86400L -> "${seconds / 3600L}h ago"
            else -> "${seconds / 86400L}d ago"
        }
    }
}
