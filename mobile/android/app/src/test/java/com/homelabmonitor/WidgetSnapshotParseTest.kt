package com.homelabmonitor

import com.homelabmonitor.model.MonitorMessage
import com.homelabmonitor.model.MonitorMessages
import com.homelabmonitor.model.NodeStatus
import com.homelabmonitor.model.WidgetRenderState
import com.homelabmonitor.model.applyMonitorMessageToSnapshotJson
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.model.parseWidgetSnapshot
import com.homelabmonitor.network.GatewayClient
import com.homelabmonitor.network.GatewayValidationException
import com.homelabmonitor.storage.MonitoringRepository
import com.homelabmonitor.util.Iso8601
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * Snapshot parsing + payload validation + WS merge semantics, all pure JVM
 * (org.json only). Honesty policy under test: missing/invalid fields become
 * null — never fabricated values; malformed input yields an EMPTY widget
 * instead of garbage; invalid gateway payloads are REJECTED outright.
 */
class WidgetSnapshotParseTest {

    private val now = NOW_MS // 2026-12-06T16:30:00Z

    // -------------------------------------------------------------------------------------------------------------------------------------------------
    // Persisted snapshot parsing
    // -------------------------------------------------------------------------------------------------------------------------------------------------

    @Test
    fun `valid contract snapshot parses with all fields`() {
        val snapshot = parseWidgetSnapshot(FULL_SNAPSHOT)!!
        assertEquals(1, snapshot.schemaVersion)
        assertTrue(snapshot.gatewayReachable)
        assertEquals(1_796_574_600_000L, snapshot.gatewayLastContactEpochMs)
        assertEquals(2, snapshot.nodes.size)

        val home = snapshot.nodes.first { it.nodeId == "home-server" }
        assertEquals("home-server", home.hostname)
        assertEquals(NodeStatus.ONLINE, home.status)
        assertEquals(23.5, home.cpuPercent!!, 1e-9)
        assertEquals(51.2, home.memoryUsedPercent!!, 1e-9)
        assertEquals(45.2, home.temperatureCelsius!!, 1e-9)
        assertEquals(102400.0, home.rxBytesPerSecond!!, 1e-9)
        assertEquals(51200.0, home.txBytesPerSecond!!, 1e-9)
        assertEquals(864000L, home.uptimeSeconds)
        assertEquals("manager", home.dockerNodeRole)
        assertEquals(true, home.ollamaAvailable)
        assertEquals(now, home.receivedAtEpochMs)
    }

    @Test
    fun `missing numeric fields become null, never fabricated`() {
        val json = """
            {"schema_version":1,"gateway_reachable":true,
             "nodes":[{"node_id":"bare","received_at_epoch_ms":$now}]}
        """.trimIndent()
        val node = parseWidgetSnapshot(json)!!.nodes[0]
        assertNull(node.cpuPercent)
        assertNull(node.memoryUsedPercent)
        assertNull(node.temperatureCelsius)
        assertNull(node.rxBytesPerSecond)
        assertNull(node.txBytesPerSecond)
        assertNull(node.uptimeSeconds)
        assertNull(node.dockerNodeRole)
        assertNull(node.ollamaAvailable)
    }

    @Test
    fun `out-of-range percent and negative rate are demoted to null`() {
        val json = """
            {"schema_version":1,
             "nodes":[{"node_id":"bad","received_at_epoch_ms":$now,
                        "cpu_percent":150.0,"memory_used_percent":-1.0,
                        "rx_bytes_per_second":-5.0,"uptime_seconds":-1}]}
        """.trimIndent()
        val node = parseWidgetSnapshot(json)!!.nodes[0]
        assertNull(node.cpuPercent)
        assertNull(node.memoryUsedPercent)
        assertNull(node.rxBytesPerSecond)
        assertNull(node.uptimeSeconds)
    }

    @Test
    fun `bogus json yields null snapshot and empty widget state`() {
        val model = buildWidgetUiModel(
            snapshotJson = "{ this is not json",
            gatewayReachableKey = null,
            refreshing = false,
            nowMs = now,
        )
        assertEquals(WidgetRenderState.EMPTY, model.state)
        assertTrue(model.nodes.isEmpty())
        assertNull(model.lastUpdateEpochMs)
    }

    @Test
    fun `no snapshot plus unreachable gateway renders gateway state, not empty`() {
        val model = buildWidgetUiModel(
            snapshotJson = null,
            gatewayReachableKey = false,
            refreshing = false,
            nowMs = now,
        )
        assertEquals(WidgetRenderState.GATEWAY_UNREACHABLE, model.state)
        assertTrue(model.nodes.isEmpty())
        assertEquals(false, model.gatewayReachable)
    }

    @Test
    fun `no snapshot plus reachable gateway renders the waiting empty state`() {
        val model = buildWidgetUiModel(
            snapshotJson = null,
            gatewayReachableKey = null,
            refreshing = false,
            nowMs = now,
        )
        assertEquals(WidgetRenderState.EMPTY, model.state)
        assertEquals(true, model.gatewayReachable)
    }

    @Test
    fun `schema version mismatch is rejected`() {
        val json = """{"schema_version":2,"nodes":[]}"""
        assertNull(parseWidgetSnapshot(json))
    }

    @Test
    fun `node without id or receipt time is skipped`() {
        val json = """
            {"schema_version":1,"nodes":[
              {"received_at_epoch_ms":$now},
              {"node_id":"no-time"},
              {"node_id":"ok","received_at_epoch_ms":$now}
            ]}
        """.trimIndent()
        val snapshot = parseWidgetSnapshot(json)!!
        assertEquals(1, snapshot.nodes.size)
        assertEquals("ok", snapshot.nodes[0].nodeId)
    }

    @Test
    fun `separate gateway_reachable key overrides the embedded value`() {
        val model = buildWidgetUiModel(FULL_SNAPSHOT, gatewayReachableKey = false, refreshing = false, nowMs = now)
        assertEquals(WidgetRenderState.GATEWAY_UNREACHABLE, model.state)
        // Data is retained under the banner, not erased.
        assertEquals(2, model.nodes.size)
    }

    @Test
    fun `absent gateway key falls back to the embedded value`() {
        val model = buildWidgetUiModel(FULL_SNAPSHOT, gatewayReachableKey = null, refreshing = false, nowMs = now)
        assertTrue(model.gatewayReachable)
        assertEquals(WidgetRenderState.LIVE, model.state)
    }

    // -------------------------------------------------------------------------------------------------------------------------------------------------
    // /overview validation + conversion into the persisted snapshot
    // -------------------------------------------------------------------------------------------------------------------------------------------------

    @Test
    fun `valid overview payload validates, converts and round-trips`() {
        val overview = GatewayClient.validateOverviewPayload(OVERVIEW_JSON)
        assertEquals(2, overview.nodes.size)

        val snapshotJson = MonitoringRepository.overviewToWidgetSnapshotJson(overview, now)
        val snapshot = parseWidgetSnapshot(snapshotJson)!!

        assertEquals(2, snapshot.nodes.size)
        val home = snapshot.nodes.first { it.nodeId == "home-server" }
        assertEquals("home-server", home.hostname)
        assertEquals(NodeStatus.ONLINE, home.status)
        assertEquals(23.5, home.cpuPercent!!, 1e-9)
        assertEquals(51.2, home.memoryUsedPercent!!, 1e-9)
        assertEquals("manager", home.dockerNodeRole)
        assertEquals(true, home.ollamaAvailable)
        assertEquals(now, home.receivedAtEpochMs) // last_telemetry_at -> received_at_epoch_ms

        // hp-laptop sends no temperature/docker/ollama: honest nulls, no fabrication.
        val laptop = snapshot.nodes.first { it.nodeId == "hp-laptop" }
        assertNull(laptop.temperatureCelsius)
        assertNull(laptop.dockerNodeRole)
        assertNull(laptop.ollamaAvailable)
        assertEquals(NodeStatus.DEGRADED, laptop.status)
    }

    @Test
    fun `overview node without last_telemetry_at falls back to the fetch time`() {
        val overview = GatewayClient.validateOverviewPayload(
            """{"nodes":[{"node_id":"ghost","status":"unknown"}]}""",
        )
        val snapshot = parseWidgetSnapshot(
            MonitoringRepository.overviewToWidgetSnapshotJson(overview, now),
        )!!
        assertEquals(now, snapshot.nodes[0].receivedAtEpochMs)
        assertEquals(NodeStatus.UNKNOWN, snapshot.nodes[0].status)
    }

    @Test
    fun `overview with out-of-range percent is rejected`() {
        try {
            GatewayClient.validateOverviewPayload(
                """{"nodes":[{"node_id":"x","cpu_percent":150.0}]}""",
            )
            fail("expected GatewayValidationException")
        } catch (e: GatewayValidationException) {
            assertTrue(e.message!!.contains("cpu_percent"))
        }
    }

    @Test
    fun `overview with negative rate is rejected`() {
        try {
            GatewayClient.validateOverviewPayload(
                """{"nodes":[{"node_id":"x","rx_bytes_per_second":-1.0}]}""",
            )
            fail("expected GatewayValidationException")
        } catch (expected: GatewayValidationException) {
            // rejected — never persisted
        }
    }

    @Test
    fun `overview with unparseable last_telemetry_at is rejected`() {
        try {
            GatewayClient.validateOverviewPayload(
                """{"nodes":[{"node_id":"x","last_telemetry_at":"yesterday-ish"}]}""",
            )
            fail("expected GatewayValidationException")
        } catch (expected: GatewayValidationException) {
            // rejected
        }
    }

    @Test
    fun `overview with missing node_id is rejected`() {
        try {
            GatewayClient.validateOverviewPayload("""{"nodes":[{"cpu_percent":5.0}]}""")
            fail("expected GatewayValidationException")
        } catch (expected: GatewayValidationException) {
            // rejected
        }
    }

    @Test
    fun `overview with unsupported schema_version is rejected`() {
        try {
            GatewayClient.validateOverviewPayload(
                """{"schema_version":2,"nodes":[{"node_id":"x"}]}""",
            )
            fail("expected GatewayValidationException")
        } catch (expected: GatewayValidationException) {
            // rejected
        }
    }

    @Test
    fun `malformed overview json is rejected`() {
        try {
            GatewayClient.validateOverviewPayload("<<<not-json")
            fail("expected GatewayValidationException")
        } catch (expected: GatewayValidationException) {
            // rejected
        }
    }

    // -------------------------------------------------------------------------------------------------------------------------------------------------
    // WS monitor messages
    // -------------------------------------------------------------------------------------------------------------------------------------------------

    @Test
    fun `snapshot message is parsed, merged and re-readable`() {
        val message = MonitorMessages.parse(SNAPSHOT_MESSAGE) as MonitorMessage.Snapshot
        assertEquals("home-server", message.nodeId)
        assertEquals(now, message.receivedAtEpochMs)
        assertEquals(NodeStatus.ONLINE, message.status)
        assertEquals(23.5, message.metrics.cpuPercent!!, 1e-9)

        val merged = applyMonitorMessageToSnapshotJson(null, message, now)
        val snapshot = parseWidgetSnapshot(merged)!!
        assertEquals(1, snapshot.nodes.size)
        assertEquals(45.2, snapshot.nodes[0].temperatureCelsius!!, 1e-9)
        assertEquals("manager", snapshot.nodes[0].dockerNodeRole)
    }

    @Test
    fun `status message updates status without touching known metrics`() {
        val afterSnapshot = applyMonitorMessageToSnapshotJson(null, MonitorMessages.parse(SNAPSHOT_MESSAGE)!!, now)
        val statusMessage = MonitorMessages.parse(
            """{"type":"status","nodes":[{"node_id":"home-server","status":"offline",
                "last_telemetry_at":"2026-12-06T16:31:00Z"}]}""",
        ) as MonitorMessage.Status

        val merged = applyMonitorMessageToSnapshotJson(afterSnapshot, statusMessage, now + 60_000L)
        val node = parseWidgetSnapshot(merged)!!.nodes[0]
        assertEquals(NodeStatus.OFFLINE, node.status)
        // Metrics from the earlier snapshot message are retained.
        assertEquals(23.5, node.cpuPercent!!, 1e-9)
        // Receipt time advanced to the status message's last_telemetry_at.
        assertEquals(now + 60_000L, node.receivedAtEpochMs)
    }

    @Test
    fun `snapshot message without received_at is rejected`() {
        val raw = """{"type":"snapshot","node_id":"home-server","status":"online","snapshot":{}}"""
        assertNull(MonitorMessages.parse(raw))
    }

    @Test
    fun `bogus and unknown-type messages are rejected`() {
        assertNull(MonitorMessages.parse("<<<"))
        assertNull(MonitorMessages.parse("""{"type":"mystery"}"""))
        assertNull(MonitorMessages.parse(null))
    }

    @Test
    fun `alert message parses but does not alter node data`() {
        val raw = """{"type":"alert","alert":{"id":1,"rule":"cpu","severity":"warn"}}"""
        val parsed = MonitorMessages.parse(raw)
        assertNotNull(parsed)
        val message = parsed as MonitorMessage.Alert
        val merged = applyMonitorMessageToSnapshotJson(FULL_SNAPSHOT, message, now)
        assertEquals(2, parseWidgetSnapshot(merged)!!.nodes.size)
    }

    // -------------------------------------------------------------------------------------------------------------------------------------------------
    // ISO-8601 receipt timestamps
    // -------------------------------------------------------------------------------------------------------------------------------------------------

    @Test
    fun `iso8601 parses UTC instants and offsets`() {
        assertEquals(0L, Iso8601.parseToEpochMs("1970-01-01T00:00:00Z"))
        assertEquals(1_704_067_200_000L, Iso8601.parseToEpochMs("2024-01-01T00:00:00Z"))
        assertEquals(now, Iso8601.parseToEpochMs("2026-12-06T16:30:00Z"))
        assertEquals(now, Iso8601.parseToEpochMs("2026-12-06T17:30:00+01:00"))
        assertEquals(now, Iso8601.parseToEpochMs("2026-12-06T11:30:00-0500"))
        assertEquals(now + 250L, Iso8601.parseToEpochMs("2026-12-06T16:30:00.250Z"))
    }

    @Test
    fun `iso8601 rejects unparseable values`() {
        assertNull(Iso8601.parseToEpochMs(null))
        assertNull(Iso8601.parseToEpochMs(""))
        assertNull(Iso8601.parseToEpochMs("not-a-date"))
        assertNull(Iso8601.parseToEpochMs("2026-12-06T16:30:00")) // missing zone designator
        assertNull(Iso8601.parseToEpochMs("2026-02-30T00:00:00Z")) // impossible day
        assertNull(Iso8601.parseToEpochMs("2026-13-01T00:00:00Z")) // impossible month
        assertNull(Iso8601.parseToEpochMs("2026-12-06T25:00:00Z")) // impossible hour
    }

    private companion object {
        private val FULL_SNAPSHOT = """
            {
              "schema_version": 1,
              "gateway_reachable": true,
              "gateway_last_contact_epoch_ms": $NOW_MS,
              "nodes": [
                {
                  "node_id": "home-server",
                  "hostname": "home-server",
                  "status": "online",
                  "freshness": "live",
                  "cpu_percent": 23.5,
                  "memory_used_percent": 51.2,
                  "temperature_celsius": 45.2,
                  "rx_bytes_per_second": 102400.0,
                  "tx_bytes_per_second": 51200.0,
                  "uptime_seconds": 864000,
                  "received_at_epoch_ms": $NOW_MS,
                  "docker_node_role": "manager",
                  "ollama_available": true
                },
                {
                  "node_id": "hp-laptop",
                  "hostname": "hp-laptop",
                  "status": "online",
                  "cpu_percent": 12.1,
                  "memory_used_percent": 48.6,
                  "received_at_epoch_ms": $NOW_MS
                }
              ]
            }
        """.trimIndent()

        private val OVERVIEW_JSON = """
            {
              "gateway_time": "2026-12-06T16:30:00Z",
              "cluster": {"swarm": true, "manager_count": 1, "node_count": 2, "nodes_ready": 2},
              "nodes": [
                {
                  "node_id": "home-server",
                  "hostname": "home-server",
                  "status": "online",
                  "freshness": "live",
                  "last_telemetry_at": "2026-12-06T16:30:00Z",
                  "cpu_percent": 23.5,
                  "memory_used_percent": 51.2,
                  "temperature_celsius": 45.2,
                  "rx_bytes_per_second": 102400.0,
                  "tx_bytes_per_second": 51200.0,
                  "uptime_seconds": 864000,
                  "docker_node_role": "manager",
                  "ollama_available": true
                },
                {
                  "node_id": "hp-laptop",
                  "hostname": "hp-laptop",
                  "status": "degraded",
                  "freshness": "live",
                  "last_telemetry_at": "2026-12-06T16:29:50Z",
                  "cpu_percent": 80.0,
                  "memory_used_percent": 70.0
                }
              ]
            }
        """.trimIndent()

        private val SNAPSHOT_MESSAGE = """
            {
              "type": "snapshot",
              "received_at": "2026-12-06T16:30:00Z",
              "node_id": "home-server",
              "status": "online",
              "snapshot": {
                "schema_version": 1,
                "cpu": {"usage_percent": 23.5, "temperature_celsius": 45.2},
                "memory": {"used_percent": 51.2},
                "network": {"rx_bytes_per_second": 102400.0, "tx_bytes_per_second": 51200.0},
                "system": {"uptime_seconds": 864000},
                "docker": {"node_role": "manager"},
                "ollama": {"available": true}
              }
            }
        """.trimIndent()
    }
}

private const val NOW_MS = 1_796_574_600_000L
