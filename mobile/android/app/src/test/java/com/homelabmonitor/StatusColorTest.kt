package com.homelabmonitor

import com.homelabmonitor.model.DotToken
import com.homelabmonitor.model.Freshness
import com.homelabmonitor.model.NodeSnapshot
import com.homelabmonitor.model.NodeStatus
import com.homelabmonitor.model.WidgetRenderState
import com.homelabmonitor.model.dotTokenFor
import com.homelabmonitor.model.widgetRenderState
import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Status -> color mapping (design tokens in docs/contracts/android-bridge.md):
 * online+live = healthy green; delayed/degraded/stale = warning amber;
 * offline = critical red; unknown = neutral gray. Plus the widget-level
 * state aggregation rules (distinct gateway_unreachable, red only-offline,
 * amber stale, live otherwise).
 */
class StatusColorTest {

    // -------------------------------------------------------------------------------------------------------------------------------------------------
    // Per-node dot tokens
    // -------------------------------------------------------------------------------------------------------------------------------------------------

    @Test
    fun `online and live is healthy green`() {
        assertEquals(DotToken.HEALTHY, dotTokenFor(NodeStatus.ONLINE, Freshness.LIVE))
    }

    @Test
    fun `online but stale or delayed is amber, never green`() {
        assertEquals(DotToken.WARNING, dotTokenFor(NodeStatus.ONLINE, Freshness.DELAYED))
        assertEquals(DotToken.WARNING, dotTokenFor(NodeStatus.ONLINE, Freshness.STALE))
    }

    @Test
    fun `offline is critical red regardless of freshness`() {
        assertEquals(DotToken.CRITICAL, dotTokenFor(NodeStatus.OFFLINE, Freshness.LIVE))
        assertEquals(DotToken.CRITICAL, dotTokenFor(NodeStatus.OFFLINE, Freshness.DELAYED))
        assertEquals(DotToken.CRITICAL, dotTokenFor(NodeStatus.OFFLINE, Freshness.STALE))
    }

    @Test
    fun `degraded and delayed are warning amber`() {
        assertEquals(DotToken.WARNING, dotTokenFor(NodeStatus.DEGRADED, Freshness.LIVE))
        assertEquals(DotToken.WARNING, dotTokenFor(NodeStatus.DEGRADED, Freshness.STALE))
        assertEquals(DotToken.WARNING, dotTokenFor(NodeStatus.DELAYED, Freshness.LIVE))
    }

    @Test
    fun `unknown is neutral gray`() {
        assertEquals(DotToken.NEUTRAL, dotTokenFor(NodeStatus.UNKNOWN, Freshness.LIVE))
        assertEquals(DotToken.NEUTRAL, dotTokenFor(NodeStatus.UNKNOWN, Freshness.STALE))
    }

    // -------------------------------------------------------------------------------------------------------------------------------------------------
    // Widget-level state aggregation
    // -------------------------------------------------------------------------------------------------------------------------------------------------

    @Test
    fun `all nodes live is live`() {
        val state = widgetRenderState(gatewayReachable = true, nodes = listOf(node("a", NodeStatus.ONLINE, Freshness.LIVE), node("b", NodeStatus.ONLINE, Freshness.LIVE)))
        assertEquals(WidgetRenderState.LIVE, state)
    }

    @Test
    fun `empty node list is empty`() {
        assertEquals(WidgetRenderState.EMPTY, widgetRenderState(true, emptyList()))
    }

    @Test
    fun `any stale node makes the whole widget stale`() {
        val state = widgetRenderState(
            true,
            listOf(node("a", NodeStatus.ONLINE, Freshness.LIVE), node("b", NodeStatus.ONLINE, Freshness.STALE)),
        )
        assertEquals(WidgetRenderState.STALE, state)
    }

    @Test
    fun `all nodes offline is red offline`() {
        val state = widgetRenderState(
            true,
            listOf(node("a", NodeStatus.OFFLINE, Freshness.STALE), node("b", NodeStatus.OFFLINE, Freshness.STALE)),
        )
        assertEquals(WidgetRenderState.OFFLINE, state)
    }

    @Test
    fun `one offline node among live ones is offline overall`() {
        val state = widgetRenderState(
            true,
            listOf(node("a", NodeStatus.ONLINE, Freshness.LIVE), node("b", NodeStatus.OFFLINE, Freshness.STALE)),
        )
        assertEquals(WidgetRenderState.OFFLINE, state)
    }

    @Test
    fun `delayed freshness is delayed overall`() {
        val state = widgetRenderState(
            true,
            listOf(node("a", NodeStatus.ONLINE, Freshness.LIVE), node("b", NodeStatus.ONLINE, Freshness.DELAYED)),
        )
        assertEquals(WidgetRenderState.DELAYED, state)
    }

    @Test
    fun `unknown node never claims live`() {
        val state = widgetRenderState(
            true,
            listOf(node("a", NodeStatus.ONLINE, Freshness.LIVE), node("b", NodeStatus.UNKNOWN, Freshness.LIVE)),
        )
        assertEquals(WidgetRenderState.DELAYED, state)
    }

    @Test
    fun `gateway unreachable is its own state, distinct from node offline`() {
        val state = widgetRenderState(
            gatewayReachable = false,
            nodes = listOf(node("a", NodeStatus.ONLINE, Freshness.LIVE)),
        )
        assertEquals(WidgetRenderState.GATEWAY_UNREACHABLE, state)
    }

    private fun node(id: String, status: NodeStatus, freshness: Freshness): NodeSnapshot =
        NodeSnapshot(
            nodeId = id,
            hostname = id,
            status = status,
            freshness = freshness,
            cpuPercent = null,
            memoryUsedPercent = null,
            temperatureCelsius = null,
            rxBytesPerSecond = null,
            txBytesPerSecond = null,
            uptimeSeconds = null,
            receivedAtEpochMs = 1_796_574_600_000L,
            dockerNodeRole = null,
            ollamaAvailable = null,
        )
}
