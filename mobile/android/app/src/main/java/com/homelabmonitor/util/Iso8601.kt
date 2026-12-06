package com.homelabmonitor.util

/**
 * Hand-rolled ISO-8601 UTC timestamp parser.
 *
 * Why not `java.time`: the app's `minSdk` is 24 and the RN template does not
 * enable core-library desugaring, so `java.time.Instant` would crash on API
 * 24/25 devices. This parser is pure Kotlin and covers exactly the shape the
 * gateway emits (`2026-12-06T16:30:00Z`, optional fractional seconds, optional
 * numeric `+HH:MM`/`-HHMM` offsets). Unparseable input returns `null` —
 * callers treat that as invalid data, never as "now".
 */
object Iso8601 {

    fun parseToEpochMs(value: String?): Long? {
        if (value == null) return null
        val s = value.trim()
        // "YYYY-MM-DDTHH:MM:SS" is 19 chars; at least one zone character must follow.
        if (s.length < 20) return null

        val year = digits(s, 0, 4) ?: return null
        if (s[4] != '-') return null
        val month = digits(s, 5, 2) ?: return null
        if (s[7] != '-') return null
        val day = digits(s, 8, 2) ?: return null
        val separator = s[10]
        if (separator != 'T' && separator != 't' && separator != ' ') return null
        val hour = digits(s, 11, 2) ?: return null
        if (s[13] != ':') return null
        val minute = digits(s, 14, 2) ?: return null
        if (s[16] != ':') return null
        val second = digits(s, 17, 2) ?: return null

        if (month !in 1..12) return null
        if (day !in 1..daysInMonth(year, month)) return null
        if (hour > 23 || minute > 59 || second > 60) return null // 60 = leap second

        var index = 19
        var fractionMs = 0L
        if (index < s.length && (s[index] == '.' || s[index] == ',')) {
            index++
            val start = index
            while (index < s.length && s[index] in '0'..'9') {
                if (index - start < 3) {
                    val scale = when (index - start) {
                        0 -> 100L
                        1 -> 10L
                        else -> 1L
                    }
                    fractionMs += (s[index] - '0') * scale
                }
                index++
            }
            if (index == start) return null // '.' with no digits
        }

        val offsetMs: Long = when {
            index < s.length && (s[index] == 'Z' || s[index] == 'z') -> {
                if (index + 1 != s.length) return null
                0L
            }
            index < s.length && (s[index] == '+' || s[index] == '-') -> {
                val sign = if (s[index] == '-') -1L else 1L
                index++
                val offsetHours = digits(s, index, 2) ?: return null
                index += 2
                if (index < s.length && s[index] == ':') index++
                val offsetMinutes = when {
                    index == s.length -> 0
                    index + 2 == s.length -> digits(s, index, 2) ?: return null
                    else -> return null
                }
                if (offsetHours > 23 || offsetMinutes > 59) return null
                sign * (offsetHours * 3_600L + offsetMinutes * 60L) * 1_000L
            }
            else -> return null // the contract requires an explicit zone designator
        }

        val days = epochDaysFromCivil(year, month, day)
        val totalMs = (days * 86_400L + hour * 3_600L + minute * 60L + second) * 1_000L + fractionMs
        return totalMs - offsetMs
    }

    private fun digits(s: String, from: Int, count: Int): Int? {
        if (from < 0 || from + count > s.length) return null
        var value = 0
        for (i in from until from + count) {
            val c = s[i]
            if (c !in '0'..'9') return null
            value = value * 10 + (c - '0')
        }
        return value
    }

    private fun daysInMonth(year: Int, month: Int): Int = when (month) {
        1, 3, 5, 7, 8, 10, 12 -> 31
        4, 6, 9, 11 -> 30
        2 -> if (isLeapYear(year)) 29 else 28
        else -> 0
    }

    private fun isLeapYear(year: Int): Boolean =
        (year % 4 == 0 && year % 100 != 0) || year % 400 == 0

    /** Howard Hinnant's `days_from_civil` algorithm: days since 1970-01-01. */
    private fun epochDaysFromCivil(year: Int, month: Int, day: Int): Long {
        val y = if (month <= 2) year - 1 else year
        val era = (if (y >= 0) y else y - 399) / 400
        val yoe = y - era * 400 // [0, 399]
        val mp = (month + 9) % 12 // Mar = 0 .. Feb = 11
        val doy = (153 * mp + 2) / 5 + day - 1 // [0, 365]
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy // [0, 146096]
        return era * 146_097L + doe - 719_468L
    }
}
