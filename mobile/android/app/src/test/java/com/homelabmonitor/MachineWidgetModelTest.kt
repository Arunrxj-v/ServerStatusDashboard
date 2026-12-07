package com.homelabmonitor

import com.homelabmonitor.model.WidgetUiModel
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.widget.MachineWidgetCatalog
import com.homelabmonitor.widget.MachineWidgetState
import com.homelabmonitor.widget.buildMachineWidgetModel
import com.homelabmonitor.widget.dotTokenFor
import com.homelabmonitor.model.DotToken
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Per-machine widget projection tests.
 *
 * These are the isolation guarantees for the two independently addable
 * widgets: the Home Server projection may only ever expose `home-server`, the
 * HP Laptop projection only `hp-laptop`, and no stale/offline/gateway state may
 * be reported as LIVE.
 */
class MachineWidgetModelTest {

    private val now = 1_796_627_800_000L

    private fun nodeJson(
        nodeId: String,
        hostname: String,
        status: String,
        receivedAt: Long,
        cpu: Double? = 12.5,
        ram: Double? = 40.0,
    ): String {
        val cpuValue = cpu?.toString() ?: "null"
        val ramValue = ram?.toString() ?: "null"
        return """
            {"node_id":"$nodeId","hostname":"$hostname","status":"$status",
             "received_at_epoch_ms":$receivedAt,"cpu_percent":$cpuValue,
             "memory_used_percent":$ramValue,"temperature_celsius":48.5,
             "rx_bytes_per_second":1200.0,"tx_bytes_per_second":300.0,
             "uptime_seconds":3600,"docker_node_role":"worker",
             "ollama_available":false}
        """.trimIndent()
    }

    private fun snapshotJson(vararg nodes: String): String {
        val body = nodes.joinToString(",")
        return """
            {"schema_version":1,"gateway_reachable":true,
             "gateway_last_contact_epoch_ms":$now,
             "nodes":[$body]}
        """.trimIndent()
    }

    private fun uiModel(
        snapshotJson: String?,
        gatewayReachable: Boolean? = null,
    ): WidgetUiModel = buildWidgetUiModel(
        snapshotJson = snapshotJson,
        gatewayReachableKey = gatewayReachable,
        refreshing = false,
        nowMs = now,
    )

    @Test
    fun `catalog binds exactly the two gateway node ids`() {
        assertEquals("home-server", MachineWidgetCatalog.HOME_SERVER.nodeId)
        assertEquals("hp-laptop", MachineWidgetCatalog.HP_LAPTOP.nodeId)
        assertEquals(2, MachineWidgetCatalog.ALL.size)
        assertEquals(
            MachineWidgetCatalog.HOME_SERVER,
            MachineWidgetCatalog.forNodeId("home-server"),
        )
        assertNull(MachineWidgetCatalog.forNodeId("arunhplap"))
    }

    @Test
    fun `home server widget selects only home server`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "online", now - 2_000),
                    nodeJson("hp-laptop", "arunhplap", "online", now - 1_000),
                ),
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.LIVE, model.state)
        assertNotNull(model.node)
        assertEquals("home-server", model.node?.nodeId)
        assertEquals("server", model.node?.hostname)
        assertEquals(12.5, model.node?.cpuPercent ?: 0.0, 0.001)
    }

    @Test
    fun `hp laptop widget selects only hp laptop`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "online", now - 1_000),
                    nodeJson("hp-laptop", "arunhplap", "online", now - 3_000, cpu = 0.4),
                ),
            ),
            MachineWidgetCatalog.HP_LAPTOP,
        )
        assertEquals(MachineWidgetState.LIVE, model.state)
        assertNotNull(model.node)
        assertEquals("hp-laptop", model.node?.nodeId)
        assertEquals("arunhplap", model.node?.hostname)
        assertEquals(0.4, model.node?.cpuPercent ?: 0.0, 0.001)
    }

    @Test
    fun `last update is the selected node receipt not another node`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "online", now - 9_000),
                    nodeJson("hp-laptop", "arunhplap", "online", now - 1_000),
                ),
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(now - 9_000, model.lastUpdateEpochMs)
    }

    @Test
    fun `no snapshot ever is EMPTY and never live`() {
        val model = buildMachineWidgetModel(
            uiModel(null),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.EMPTY, model.state)
        assertNull(model.node)
        assertFalse(model.isLive)
    }

    @Test
    fun `no snapshot and unreachable gateway is gateway state`() {
        val model = buildMachineWidgetModel(
            uiModel(null, gatewayReachable = false),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.GATEWAY_UNREACHABLE, model.state)
        assertFalse(model.gatewayReachable)
        assertFalse(model.isLive)
    }

    @Test
    fun `snapshot without the selected node is UNKNOWN`() {
        val model = buildMachineWidgetModel(
            uiModel(snapshotJson(nodeJson("hp-laptop", "arunhplap", "online", now - 1_000))),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.UNKNOWN, model.state)
        assertNull(model.node)
    }

    @Test
    fun `online but stale telemetry is STALE not LIVE`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "online", now - 120_000),
                ),
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.STALE, model.state)
        assertFalse(model.isLive)
        assertEquals(DotToken.WARNING, dotTokenFor(model.state))
    }

    @Test
    fun `online delayed telemetry is DELAYED not LIVE`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "online", now - 30_000),
                ),
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.DELAYED, model.state)
        assertFalse(model.isLive)
    }

    @Test
    fun `stale degraded status still reports STALE`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "degraded", now - 120_000),
                ),
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.STALE, model.state)
        assertFalse(model.isLive)
    }

    @Test
    fun `offline node is OFFLINE even with a fresh receipt`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("hp-laptop", "arunhplap", "offline", now - 1_000),
                ),
            ),
            MachineWidgetCatalog.HP_LAPTOP,
        )
        assertEquals(MachineWidgetState.OFFLINE, model.state)
        assertFalse(model.isLive)
        assertNotNull(model.node)
    }

    @Test
    fun `unknown node status is UNKNOWN not LIVE`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "mystery", now - 1_000),
                ),
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.UNKNOWN, model.state)
        assertFalse(model.isLive)
    }

    @Test
    fun `gateway unreachable retains cached node metrics and timestamp`() {
        val model = buildMachineWidgetModel(
            uiModel(
                snapshotJson(
                    nodeJson("home-server", "server", "online", now - 5_000),
                ),
                gatewayReachable = false,
            ),
            MachineWidgetCatalog.HOME_SERVER,
        )
        assertEquals(MachineWidgetState.GATEWAY_UNREACHABLE, model.state)
        assertFalse(model.isLive)
        assertEquals("home-server", model.node?.nodeId)
        assertEquals(12.5, model.node?.cpuPercent ?: 0.0, 0.001)
        assertEquals(now - 5_000, model.lastUpdateEpochMs)
        assertEquals(DotToken.CRITICAL, dotTokenFor(model.state))
    }

    @Test
    fun `state labels distinguish stale offline and gateway`() {
        assertEquals("LIVE", MachineWidgetState.LIVE.chipLabel)
        assertEquals("STALE", MachineWidgetState.STALE.chipLabel)
        assertEquals("OFFLINE", MachineWidgetState.OFFLINE.chipLabel)
        assertEquals("UNKNOWN", MachineWidgetState.UNKNOWN.chipLabel)
        assertEquals("GATEWAY", MachineWidgetState.GATEWAY_UNREACHABLE.chipLabel)
        assertTrue(MachineWidgetState.LIVE.statusWord == "Online")
    }
}
