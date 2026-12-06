package com.homelabmonitor

import com.homelabmonitor.util.Format
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Human-readable formatting for the widget and notification. Exact strings
 * asserted; `null`/invalid inputs must render "n/a", never a fabricated value.
 */
class RateFormatTest {

    @Test
    fun `bytes per second renders with binary units`() {
        assertEquals("950 B/s", Format.bytesPerSecond(950.0))
        assertEquals("100.0 KB/s", Format.bytesPerSecond(102400.0))
        assertEquals("50.0 KB/s", Format.bytesPerSecond(51200.0))
        assertEquals("1.2 MB/s", Format.bytesPerSecond(1.2 * 1024 * 1024))
        assertEquals("3.5 GB/s", Format.bytesPerSecond(3.5 * 1024 * 1024 * 1024))
    }

    @Test
    fun `zero traffic is a real measurement, not n-a`() {
        assertEquals("0 B/s", Format.bytesPerSecond(0.0))
    }

    @Test
    fun `unavailable or invalid rates render n-a`() {
        assertEquals("n/a", Format.bytesPerSecond(null))
        assertEquals("n/a", Format.bytesPerSecond(-1.0))
    }

    @Test
    fun `percent renders one decimal`() {
        assertEquals("23.5%", Format.percent(23.5))
        assertEquals("0.0%", Format.percent(0.0))
        assertEquals("100.0%", Format.percent(100.0))
    }

    @Test
    fun `percent out of range or missing renders n-a`() {
        assertEquals("n/a", Format.percent(null))
        assertEquals("n/a", Format.percent(-0.5))
        assertEquals("n/a", Format.percent(100.5))
    }

    @Test
    fun `temperature renders with unit`() {
        assertEquals("45.2 °C", Format.temperatureCelsius(45.2))
        assertEquals("n/a", Format.temperatureCelsius(null))
    }

    @Test
    fun `uptime picks a compact unit tier`() {
        assertEquals("59s", Format.uptime(59L))
        assertEquals("58m", Format.uptime(3_480L))
        assertEquals("1h 0m", Format.uptime(3_600L))
        assertEquals("10d 0h", Format.uptime(864_000L))
        assertEquals("n/a", Format.uptime(null))
        assertEquals("n/a", Format.uptime(-1L))
    }

    @Test
    fun `age renders compact relative ages`() {
        val now = 1_796_574_600_000L
        assertEquals("just now", Format.age(now, now - 3_000L))
        assertEquals("45s ago", Format.age(now, now - 45_000L))
        assertEquals("1m ago", Format.age(now, now - 90_000L))
        assertEquals("2m ago", Format.age(now, now - 125_000L))
        assertEquals("2h ago", Format.age(now, now - 2 * 3_600_000L))
        assertEquals("2d ago", Format.age(now, now - 2 * 86_400_000L))
    }

    @Test
    fun `unknown age and clock skew render honestly`() {
        val now = 1_796_574_600_000L
        assertEquals("unknown", Format.age(now, null))
        // Device clock behind the gateway: clamp, never a negative age.
        assertEquals("just now", Format.age(now, now + 5_000L))
    }
}
