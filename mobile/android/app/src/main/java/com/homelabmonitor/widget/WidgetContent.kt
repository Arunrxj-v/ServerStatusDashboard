package com.homelabmonitor.widget

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.Button
import androidx.glance.ButtonDefaults
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalSize
import androidx.glance.action.actionStartActivity
import androidx.glance.appwidget.action.actionSendBroadcast
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.homelabmonitor.MainActivity
import com.homelabmonitor.R
import com.homelabmonitor.model.DotToken
import com.homelabmonitor.model.NodeSnapshot
import com.homelabmonitor.model.WidgetRenderState
import com.homelabmonitor.model.WidgetUiModel
import com.homelabmonitor.model.dotTokenFor
import com.homelabmonitor.receiver.WidgetActionReceiver
import com.homelabmonitor.util.Format

/**
 * Glance rendering for [HomelabWidget]. Only Glance-supported remote-view-safe
 * primitives are used (Text, Row, Column, Box-free surfaces via background,
 * Spacer, Image, Button + Action callbacks).
 *
 * Every surface is an OPAQUE dark color from the design tokens, so the widget
 * stays legible on any launcher wallpaper. The palette mirrors
 * `res/values/colors.xml` exactly (single source of truth: the contract's
 * design tokens; the resource file backs the pre-Glance loading layout and any
 * future RemoteViews surface).
 */
internal object HomelabPalette {
    val Background = Color(0xFF0B1020)
    val Surface = Color(0xFF171F35)
    val Secondary = Color(0xFF202B43)
    val Accent = Color(0xFF7C9CFF)
    val Healthy = Color(0xFF34D399)
    val Warning = Color(0xFFFBBF24)
    val Critical = Color(0xFFFB7185)
    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xFF9AA8C2)

    fun dotRes(token: DotToken): Int = when (token) {
        DotToken.HEALTHY -> R.drawable.dot_healthy
        DotToken.WARNING -> R.drawable.dot_warning
        DotToken.CRITICAL -> R.drawable.dot_critical
        DotToken.NEUTRAL -> R.drawable.dot_neutral
    }

    fun color(token: DotToken): Color = when (token) {
        DotToken.HEALTHY -> Healthy
        DotToken.WARNING -> Warning
        DotToken.CRITICAL -> Critical
        DotToken.NEUTRAL -> TextSecondary
    }
}

/** Layout density bucket chosen from the responsive size set. */
internal enum class WidgetBucket { SMALL, MEDIUM, LARGE }

/**
 * Root composable. Rendered from [WidgetUiModel] DataStore truth only — this
 * is a real AppWidget, never a simulated in-app screen.
 */
@Composable
internal fun WidgetContent(model: WidgetUiModel) {
    val bucket = bucketFor(LocalSize.current)
    Column(
        modifier = GlanceModifier.fillMaxSize().background(ColorProvider(HomelabPalette.Background)).padding(10.dp),
    ) {
        when (model.state) {
            WidgetRenderState.EMPTY -> EmptyContent(model)
            else -> {
                HeaderRow(model)
                if (model.state == WidgetRenderState.GATEWAY_UNREACHABLE) {
                    GatewayUnreachableBanner()
                    Spacer(GlanceModifier.height(4.dp))
                }
                NodeRows(model, bucket)
                Spacer(GlanceModifier.height(2.dp))
                FooterRow(model)
            }
        }
    }
}

/**
 * Maps the responsive bucket LocalSize onto a layout density. Exact matches
 * cover the normal path; the width fallback keeps rendering sane if a launcher
 * reports an unexpected size.
 */
@Composable
private fun bucketFor(size: DpSize): WidgetBucket = when {
    size == HomelabWidget.SMALL_SIZE || size.width < 220.dp -> WidgetBucket.SMALL
    size == HomelabWidget.MEDIUM_SIZE || size.width < 300.dp -> WidgetBucket.MEDIUM
    else -> WidgetBucket.LARGE
}

@Composable
private fun EmptyContent(model: WidgetUiModel) {
    Column(
        modifier = GlanceModifier.fillMaxSize(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "Homelab",
            style = TextStyle(color = ColorProvider(HomelabPalette.TextPrimary), fontWeight = FontWeight.Bold, fontSize = 14.sp),
        )
        Spacer(GlanceModifier.height(2.dp))
        Text(
            text = if (model.refreshing) "Refreshing…" else "waiting for first update",
            style = TextStyle(color = ColorProvider(HomelabPalette.TextSecondary), fontSize = 11.sp),
        )
        Spacer(GlanceModifier.height(6.dp))
        RefreshButton()
    }
}

/**
 * Title (tap-to-open the app) plus the truthful state chip. The header is a
 * Glance Button because Glance has no clickable modifier — it is the widget's
 * tap-to-open affordance launching the RN MainActivity.
 */
@Composable
private fun HeaderRow(model: WidgetUiModel) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Button(
            text = "Homelab",
            onClick = actionStartActivity<MainActivity>(),
            colors = ButtonDefaults.buttonColors(
                backgroundColor = ColorProvider(HomelabPalette.Secondary),
                contentColor = ColorProvider(HomelabPalette.TextPrimary),
            ),
            style = TextStyle(color = ColorProvider(HomelabPalette.TextPrimary), fontWeight = FontWeight.Bold, fontSize = 13.sp),
        )
        Spacer(GlanceModifier.defaultWeight())
        StateChip(model.state)
    }
}

/** Explicit, colored one-word state label (amber "stale", red "offline", …). */
@Composable
private fun StateChip(state: WidgetRenderState) {
    val (label, color) = when (state) {
        WidgetRenderState.LIVE -> "live" to HomelabPalette.Healthy
        WidgetRenderState.DELAYED -> "delayed" to HomelabPalette.Warning
        WidgetRenderState.STALE -> "stale" to HomelabPalette.Warning
        WidgetRenderState.OFFLINE -> "offline" to HomelabPalette.Critical
        WidgetRenderState.GATEWAY_UNREACHABLE -> "unreachable" to HomelabPalette.Critical
        WidgetRenderState.EMPTY -> return
    }
    Text(
        text = label,
        style = TextStyle(color = ColorProvider(color), fontWeight = FontWeight.Bold, fontSize = 11.sp),
    )
}

/**
 * Distinct banner for a lost GATEWAY connection — deliberately different from
 * a single node being offline (which only tints that node's dot red).
 */
@Composable
private fun GatewayUnreachableBanner() {
    Row(
        modifier = GlanceModifier.fillMaxWidth().background(ColorProvider(HomelabPalette.Secondary)).padding(6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = "gateway unreachable — showing last known data",
            style = TextStyle(color = ColorProvider(HomelabPalette.Critical), fontSize = 11.sp),
        )
    }
}

@Composable
private fun NodeRows(model: WidgetUiModel, bucket: WidgetBucket) {
    if (model.nodes.isEmpty()) {
        Text(
            text = "no machines reported yet",
            style = TextStyle(color = ColorProvider(HomelabPalette.TextSecondary), fontSize = 11.sp),
        )
        return
    }
    for (node in model.nodes) {
        NodeRow(node, bucket)
        Spacer(GlanceModifier.height(3.dp))
    }
}

/**
 * One machine row on an opaque surface card:
 * dot + hostname + CPU% + RAM% (+ temperature and down/up throughput on
 * medium+, + uptime/Docker role/Ollama/per-machine age on large).
 * Every unavailable metric renders "n/a", never a fabricated number.
 */
@Composable
private fun NodeRow(node: NodeSnapshot, bucket: WidgetBucket) {
    val dotToken = dotTokenFor(node.status, node.freshness)
    Column(
        modifier = GlanceModifier.fillMaxWidth().background(ColorProvider(HomelabPalette.Surface)).padding(7.dp),
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Image(
                provider = ImageProvider(HomelabPalette.dotRes(dotToken)),
                contentDescription = node.status.wireName,
                modifier = GlanceModifier.size(9.dp),
            )
            Spacer(GlanceModifier.width(6.dp))
            Text(
                text = node.hostname,
                style = TextStyle(color = ColorProvider(HomelabPalette.TextPrimary), fontWeight = FontWeight.Bold, fontSize = 12.sp),
                modifier = GlanceModifier.defaultWeight(),
            )
            Metric("CPU", Format.percent(node.cpuPercent))
            Spacer(GlanceModifier.width(7.dp))
            Metric("RAM", Format.percent(node.memoryUsedPercent))
        }
        if (bucket != WidgetBucket.SMALL) {
            Spacer(GlanceModifier.height(3.dp))
            Row(modifier = GlanceModifier.fillMaxWidth()) {
                DetailText(Format.temperatureCelsius(node.temperatureCelsius))
                Spacer(GlanceModifier.width(7.dp))
                DetailText("↓ ${Format.bytesPerSecond(node.rxBytesPerSecond)}")
                Spacer(GlanceModifier.width(7.dp))
                DetailText("↑ ${Format.bytesPerSecond(node.txBytesPerSecond)}")
            }
        }
        if (bucket == WidgetBucket.LARGE) {
            Spacer(GlanceModifier.height(3.dp))
            Row(modifier = GlanceModifier.fillMaxWidth()) {
                DetailText("up ${Format.uptime(node.uptimeSeconds)}")
                node.dockerNodeRole?.let { role ->
                    Spacer(GlanceModifier.width(7.dp))
                    DetailText(role)
                }
                if (node.ollamaAvailable == true) {
                    Spacer(GlanceModifier.width(7.dp))
                    DetailText("ollama", color = HomelabPalette.Healthy)
                }
                Spacer(GlanceModifier.defaultWeight())
                DetailText(Format.age(System.currentTimeMillis(), node.receivedAtEpochMs))
            }
        }
    }
}

/** Label + value pair: "CPU" secondary, value emphasized in primary white. */
@Composable
private fun Metric(label: String, value: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(text = label, style = TextStyle(color = ColorProvider(HomelabPalette.TextSecondary), fontSize = 10.sp))
        Spacer(GlanceModifier.width(2.dp))
        Text(
            text = value,
            style = TextStyle(color = ColorProvider(HomelabPalette.TextPrimary), fontWeight = FontWeight.Bold, fontSize = 12.sp),
        )
    }
}

@Composable
private fun DetailText(text: String, color: Color = HomelabPalette.TextSecondary) {
    Text(text = text, style = TextStyle(color = ColorProvider(color), fontSize = 11.sp))
}

/**
 * Footer: the honest recency line plus the manual Refresh button (expedited
 * one-shot worker through [WidgetActionReceiver]).
 */
@Composable
private fun FooterRow(model: WidgetUiModel) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val nowMs = System.currentTimeMillis()
        val (text, color) = when {
            model.refreshing -> "Refreshing…" to HomelabPalette.Accent
            model.state == WidgetRenderState.GATEWAY_UNREACHABLE ->
                "gateway unreachable · updated ${Format.age(nowMs, model.lastUpdateEpochMs)}" to HomelabPalette.Critical
            model.state == WidgetRenderState.STALE ->
                "stale — updated ${Format.age(nowMs, model.lastUpdateEpochMs)}" to HomelabPalette.Warning
            model.state == WidgetRenderState.OFFLINE ->
                "offline — updated ${Format.age(nowMs, model.lastUpdateEpochMs)}" to HomelabPalette.Critical
            else -> "updated ${Format.age(nowMs, model.lastUpdateEpochMs)}" to HomelabPalette.TextSecondary
        }
        Text(text = text, style = TextStyle(color = ColorProvider(color), fontSize = 11.sp))
        Spacer(GlanceModifier.defaultWeight())
        RefreshButton()
    }
}

@Composable
private fun RefreshButton() {
    Button(
        text = "Refresh",
        onClick = actionSendBroadcast<WidgetActionReceiver>(),
        colors = ButtonDefaults.buttonColors(
            backgroundColor = ColorProvider(HomelabPalette.Secondary),
            contentColor = ColorProvider(HomelabPalette.Accent),
        ),
        style = TextStyle(color = ColorProvider(HomelabPalette.Accent), fontSize = 11.sp),
    )
}
