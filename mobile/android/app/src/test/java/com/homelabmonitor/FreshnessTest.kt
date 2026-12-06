package com.homelabmonitor

import com.homelabmonitor.model.Freshness
import com.homelabmonitor.model.FreshnessThresholds
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.model.freshnessFor
import com.homelabmonitor.model.parseWidgetSnapshot
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Freshness boundary math (docs/contracts/telemetry-v1.md): live <= 15 s,
 * delayed <= 60 s, stale beyond — including the EXACT edges — plus the honest
 * recomputation property: freshness is derived from received_at at every
 * read, never from the persisted value.
 */
class FreshnessTest {

    private val now = 1_796_574_600_000L // 2026-12-06T16:30:00Z

    @Test
    fun `age zero is live`() {
        assertEquals(Freshness.LIVE, freshnessFor(now, now))
    }

    @Test
    fun `exactly 15 seconds is live`() {
        assertEquals(Freshness.LIVE, freshnessFor(now, now - FreshnessThresholds.LIVE_MS))
    }

    @Test
    fun `one millisecond past 15 seconds is delayed`() {
        assertEquals(Freshness.DELAYED, freshnessFor(now, now - FreshnessThresholds.LIVE_MS - 1))
    }

    @Test
    fun `exactly 60 seconds is delayed`() {
        assertEquals(Freshness.DELAYED, freshnessFor(now, now - FreshnessThresholds.DELAYED_MS))
    }

    @Test
    fun `one millisecond past 60 seconds is stale`() {
        assertEquals(Freshness.STALE, freshnessFor(now, now - FreshnessThresholds.DELAYED_MS - 1))
    }

    @Test
    fun `hours old is stale`() {
        assertEquals(Freshness.STALE, freshnessFor(now, now - 3 * 3_600_000L))
    }

    @Test
    fun `negative age from clock skew is treated as live`() {
        assertEquals(Freshness.LIVE, freshnessFor(now, now + 5_000L))
    }

    @Test
    fun `freshness is recomputed at read time even when the persisted value claims live`() {
        // A snapshot written when the data was fresh, with the persisted
        // "freshness" field still claiming live. A dead updater must NOT make
        // this render as live.
        val receivedAt = now - 70_000L
        val json = """
            {
              "schema_version": 1,
              "gateway_reachable": true,
              "gateway_last_contact_epoch_ms": $receivedAt,
              "nodes": [
                {
                  "node_id": "home-server",
                  "hostname": "home-server",
                  "status": "online",
                  "freshness": "live",
                  "cpu_percent": 23.5,
                  "memory_used_percent": 51.2,
                  "received_at_epoch_ms": $receivedAt
                }
              ]
            }
        """.trimIndent()

        // Sanity: the persisted JSON itself parses.
        assertEquals(Freshness.LIVE, parseWidgetSnapshot(json)!!.nodes[0].freshness)

        // Rendered 70 s later the truth is stale, regardless of the stored label.
        val model = buildWidgetUiModel(json, gatewayReachableKey = null, refreshing = false, nowMs = now)
        assertEquals(Freshness.STALE, model.nodes[0].freshness)
        assertEquals(com.homelabmonitor.model.WidgetRenderState.STALE, model.state)
    }

    @Test
    fun `freshness boundary via render at exactly 60 seconds stays delayed`() {
        val receivedAt = now - 60_000L
        val json = nodeSnapshotJson(receivedAt)
        val model = buildWidgetUiModel(json, gatewayReachableKey = null, refreshing = false, nowMs = now)
        assertEquals(Freshness.DELAYED, model.nodes[0].freshness)
        assertEquals(com.homelabmonitor.model.WidgetRenderState.DELAYED, model.state)
    }

    @Test
    fun `freshness boundary via render one ms past 60 seconds turns stale`() {
        val receivedAt = now - 60_001L
        val json = nodeSnapshotJson(receivedAt)
        val model = buildWidgetUiModel(json, gatewayReachableKey = null, refreshing = false, nowMs = now)
        assertEquals(Freshness.STALE, model.nodes[0].freshness)
        assertEquals(com.homelabmonitor.model.WidgetRenderState.STALE, model.state)
    }

    private fun nodeSnapshotJson(receivedAt: Long): String = """
        {
          "schema_version": 1,
          "gateway_reachable": true,
          "gateway_last_contact_epoch_ms": $receivedAt,
          "nodes": [
            {
              "node_id": "home-server",
              "status": "online",
              "received_at_epoch_ms": $receivedAt
            }
          ]
        }
    """.trimIndent()
}
