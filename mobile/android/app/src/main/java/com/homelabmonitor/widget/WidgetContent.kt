package com.homelabmonitor.widget

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.LinearProgressIndicator
import androidx.glance.appwidget.action.actionSendBroadcast
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.layout.wrapContentHeight
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import com.homelabmonitor.MainActivity
import com.homelabmonitor.R
import com.homelabmonitor.model.DotToken
import com.homelabmonitor.model.NodeSnapshot
import com.homelabmonitor.receiver.WidgetActionReceiver
import com.homelabmonitor.util.Format

/**
 * Single-machine home-screen card, visually reproducing the React Native
 * `NodeCard` from the Overview screen with the app's dark design tokens.
 *
 * Honesty contract:
 * - only [MachineWidgetModel.node] is ever rendered (never another node);
 * - the green dot / LIVE word appear only for [MachineWidgetState.LIVE];
 * - stale, delayed, offline, unknown and gateway-unreachable data keep the
 *   last valid metrics but change the state chip and footer;
 * - `null` metrics render "n/a" and an empty track, never a fabricated 0%.
 */
private object WidgetPalette {
    val accent = Color(0xFF7C9CFF)
    val healthy = Color(0xFF34D399)
    val warning = Color(0xFFFBBF24)
    val critical = Color(0xFFFB7185)
    val textPrimary = Color(0xFFF8FAFC)
    val textSecondary = Color(0xFF93A1B8)
    val track = Color(0xFF141D2E)
}

/**
 * Density presets. NARROW is the 2x2-cell layout: header, inline CPU/RAM and
 * footer only. COMPACT adds stacked CPU/RAM cards. MEDIUM/LARGE add the full
 * 2x2 temperature/uptime/RX/TX grid, matching the app's machine card.
 */
private enum class WidgetBucket(
    val outerPadding: Dp,
    val headerIcon: Dp,
    val headerGlyph: Dp,
    val headerTitle: TextUnit,
    val headerStatus: TextUnit,
    val headerGap: Dp,
    val sectionGap: Dp,
    val metricPadding: Dp,
    val metricTitle: TextUnit,
    val metricValue: TextUnit,
    val metricIcon: Dp,
    val metricBar: Dp,
    val inlineMetrics: Boolean,
    val showFacts: Boolean,
    val showHeaderChip: Boolean,
    val factPaddingH: Dp,
    val factPaddingV: Dp,
    val factIcon: Dp,
    val factLabel: TextUnit,
    val factValue: TextUnit,
    val footerText: TextUnit,
    val footerGap: Dp,
    val footerTopGap: Dp,
) {
    NARROW(
        outerPadding = 8.dp,
        headerIcon = 26.dp,
        headerGlyph = 14.dp,
        headerTitle = 12.sp,
        headerStatus = 9.sp,
        headerGap = 6.dp,
        sectionGap = 5.dp,
        metricPadding = 5.dp,
        metricTitle = 8.sp,
        metricValue = 13.sp,
        metricIcon = 10.dp,
        metricBar = 3.dp,
        inlineMetrics = true,
        showFacts = false,
        showHeaderChip = false,
        factPaddingH = 4.dp,
        factPaddingV = 3.dp,
        factIcon = 11.dp,
        factLabel = 7.sp,
        factValue = 9.sp,
        footerText = 8.sp,
        footerGap = 2.dp,
        footerTopGap = 8.dp,
    ),
    COMPACT(
        outerPadding = 10.dp,
        headerIcon = 30.dp,
        headerGlyph = 16.dp,
        headerTitle = 13.sp,
        headerStatus = 10.sp,
        headerGap = 7.dp,
        sectionGap = 7.dp,
        metricPadding = 7.dp,
        metricTitle = 9.sp,
        metricValue = 17.sp,
        metricIcon = 14.dp,
        metricBar = 4.dp,
        inlineMetrics = false,
        showFacts = false,
        showHeaderChip = true,
        factPaddingH = 4.dp,
        factPaddingV = 4.dp,
        factIcon = 13.dp,
        factLabel = 8.sp,
        factValue = 10.sp,
        footerText = 9.sp,
        footerGap = 3.dp,
        footerTopGap = 10.dp,
    ),
    MEDIUM(
        outerPadding = 9.dp,
        headerIcon = 30.dp,
        headerGlyph = 16.dp,
        headerTitle = 14.sp,
        headerStatus = 10.sp,
        headerGap = 7.dp,
        sectionGap = 6.dp,
        metricPadding = 6.dp,
        metricTitle = 9.sp,
        metricValue = 18.sp,
        metricIcon = 14.dp,
        metricBar = 4.dp,
        inlineMetrics = false,
        showFacts = true,
        showHeaderChip = true,
        factPaddingH = 6.dp,
        factPaddingV = 3.dp,
        factIcon = 15.dp,
        factLabel = 8.sp,
        factValue = 11.sp,
        footerText = 9.sp,
        footerGap = 3.dp,
        footerTopGap = 10.dp,
    ),
    LARGE(
        outerPadding = 16.dp,
        headerIcon = 34.dp,
        headerGlyph = 18.dp,
        headerTitle = 16.sp,
        headerStatus = 11.sp,
        headerGap = 8.dp,
        sectionGap = 12.dp,
        metricPadding = 9.dp,
        metricTitle = 10.sp,
        metricValue = 19.sp,
        metricIcon = 16.dp,
        metricBar = 5.dp,
        inlineMetrics = false,
        showFacts = true,
        showHeaderChip = true,
        factPaddingH = 8.dp,
        factPaddingV = 6.dp,
        factIcon = 16.dp,
        factLabel = 9.sp,
        factValue = 12.sp,
        footerText = 10.sp,
        footerGap = 4.dp,
        footerTopGap = 14.dp,
    ),
}

private fun bucketFor(size: DpSize): WidgetBucket = when {
    size.width < 220.dp || size.height < 140.dp -> WidgetBucket.NARROW
    size.height < 190.dp -> WidgetBucket.COMPACT
    size.height < 250.dp -> WidgetBucket.MEDIUM
    else -> WidgetBucket.LARGE
}

@Composable
internal fun MachineWidgetContent(model: MachineWidgetModel) {
    val bucket = bucketFor(LocalSize.current)
    val openIntent = machineDetailIntent(LocalContext.current, model.nodeId)

    Column(
        modifier = GlanceModifier
            .fillMaxWidth()
            // Wrap the machine card naturally: the RemoteViews must not
            // distribute content across the full launcher cell. Extra room
            // stays outside the card instead of between its sections.
            .wrapContentHeight()
            .background(ImageProvider(R.drawable.widget_card_bg))
            .clickable(actionStartActivity(openIntent))
            .padding(bucket.outerPadding),
    ) {
        when {
            model.state == MachineWidgetState.EMPTY -> EmptyCard(model, bucket)
            model.state == MachineWidgetState.GATEWAY_UNREACHABLE && model.node == null ->
                GatewayEmptyCard(model, bucket)
            model.node == null -> WaitingCard(model, bucket)
            else -> FullCard(model, bucket)
        }
    }
}

// ---------------------------------------------------------------------------
// Full machine card
// ---------------------------------------------------------------------------

@Composable
private fun ColumnScope.FullCard(model: MachineWidgetModel, bucket: WidgetBucket) {
    Header(model, bucket)
    Spacer(GlanceModifier.height(bucket.sectionGap))

    val node = model.node ?: return
    MetricsRow(node, bucket)

    if (bucket.showFacts) {
        Spacer(GlanceModifier.height(bucket.sectionGap))
        FactsGrid(node, bucket)
    }

    // Header -> metrics -> temperature/uptime -> RX/TX -> footer, grouped
    // top-to-bottom with explicit gaps. No weighted vertical spacers.
    Spacer(GlanceModifier.height(bucket.footerTopGap))
    Footer(model, bucket)
}

@Composable
private fun Header(model: MachineWidgetModel, bucket: WidgetBucket) {
    val stateColor = stateColor(model.state)
    Row(
        modifier = GlanceModifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = GlanceModifier
                .size(bucket.headerIcon)
                .background(ImageProvider(R.drawable.widget_icon_container_bg)),
            contentAlignment = Alignment.Center,
        ) {
            Image(
                provider = ImageProvider(R.drawable.ic_widget_server),
                contentDescription = null,
                modifier = GlanceModifier.size(bucket.headerGlyph),
            )
        }
        Spacer(GlanceModifier.width(bucket.headerGap))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                text = model.displayName,
                style = TextStyle(
                    color = ColorProvider(WidgetPalette.textPrimary),
                    fontWeight = FontWeight.Bold,
                    fontSize = bucket.headerTitle,
                ),
                maxLines = 1,
            )
            Spacer(GlanceModifier.height(1.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Image(
                    provider = ImageProvider(dotResourceFor(model.state)),
                    contentDescription = null,
                    modifier = GlanceModifier.size(6.dp),
                )
                Spacer(GlanceModifier.width(4.dp))
                Text(
                    text = if (model.node != null) {
                        "${model.state.statusWord} · ${model.hostname}"
                    } else {
                        model.state.statusWord
                    },
                    style = TextStyle(
                        color = ColorProvider(WidgetPalette.textSecondary),
                        fontSize = bucket.headerStatus,
                    ),
                    maxLines = 1,
                )
            }
        }
        if (bucket.showHeaderChip) {
            Spacer(GlanceModifier.width(5.dp))
            FreshnessChip(model, bucket, stateColor)
        }
        Spacer(GlanceModifier.width(4.dp))
        Image(
            provider = ImageProvider(R.drawable.ic_widget_chevron_right),
            contentDescription = null,
            modifier = GlanceModifier.size(14.dp),
        )
    }
}

@Composable
private fun FreshnessChip(
    model: MachineWidgetModel,
    bucket: WidgetBucket,
    stateColor: Color,
) {
    Row(
        modifier = GlanceModifier
            .background(ImageProvider(R.drawable.widget_chip_bg))
            .padding(horizontal = 6.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(
            provider = ImageProvider(dotResourceFor(model.state)),
            contentDescription = null,
            modifier = GlanceModifier.size(5.dp),
        )
        Spacer(GlanceModifier.width(3.dp))
        Text(
            text = if (model.refreshing) "SYNC" else model.state.chipLabel,
            style = TextStyle(
                color = ColorProvider(if (model.refreshing) WidgetPalette.accent else stateColor),
                fontWeight = FontWeight.Bold,
                fontSize = if (bucket == WidgetBucket.LARGE) 9.sp else 8.sp,
            ),
            maxLines = 1,
        )
    }
}

// ---------------------------------------------------------------------------
// CPU / RAM cards
// ---------------------------------------------------------------------------

@Composable
private fun MetricsRow(node: NodeSnapshot, bucket: WidgetBucket) {
    Row(modifier = GlanceModifier.fillMaxWidth()) {
        MetricCard(
            label = "CPU",
            icon = R.drawable.ic_widget_cpu,
            value = node.cpuPercent,
            bucket = bucket,
            modifier = GlanceModifier.defaultWeight(),
        )
        Spacer(GlanceModifier.width(8.dp))
        MetricCard(
            label = "RAM",
            icon = R.drawable.ic_widget_memory,
            value = node.memoryUsedPercent,
            bucket = bucket,
            modifier = GlanceModifier.defaultWeight(),
        )
    }
}

@Composable
private fun MetricCard(
    label: String,
    icon: Int,
    value: Double?,
    bucket: WidgetBucket,
    modifier: GlanceModifier,
) {
    val valueColor = severityColor(value)
    Column(
        modifier = modifier
            .background(ImageProvider(R.drawable.widget_inner_card_bg))
            .padding(bucket.metricPadding),
    ) {
        if (bucket.inlineMetrics) {
            Row(
                modifier = GlanceModifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Image(
                    provider = ImageProvider(icon),
                    contentDescription = null,
                    modifier = GlanceModifier.size(bucket.metricIcon),
                )
                Spacer(GlanceModifier.width(4.dp))
                Text(
                    text = label,
                    style = TextStyle(
                        color = ColorProvider(WidgetPalette.textSecondary),
                        fontWeight = FontWeight.Bold,
                        fontSize = bucket.metricTitle,
                    ),
                    maxLines = 1,
                )
                Spacer(GlanceModifier.defaultWeight())
                Text(
                    text = Format.percent(value),
                    style = TextStyle(
                        color = ColorProvider(valueColor),
                        fontWeight = FontWeight.Bold,
                        fontSize = bucket.metricValue,
                    ),
                    maxLines = 1,
                )
            }
        } else {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Image(
                    provider = ImageProvider(icon),
                    contentDescription = null,
                    modifier = GlanceModifier.size(bucket.metricIcon),
                )
                Spacer(GlanceModifier.width(5.dp))
                Text(
                    text = label,
                    style = TextStyle(
                        color = ColorProvider(WidgetPalette.textSecondary),
                        fontWeight = FontWeight.Bold,
                        fontSize = bucket.metricTitle,
                    ),
                    maxLines = 1,
                )
            }
            Spacer(GlanceModifier.height(2.dp))
            Text(
                text = Format.percent(value),
                style = TextStyle(
                    color = ColorProvider(valueColor),
                    fontWeight = FontWeight.Bold,
                    fontSize = bucket.metricValue,
                ),
                maxLines = 1,
            )
        }
        Spacer(GlanceModifier.height(if (bucket.inlineMetrics) 2.dp else 3.dp))
        ProgressBar(value, valueColor, bucket)
    }
}

@Composable
private fun ProgressBar(value: Double?, color: Color, bucket: WidgetBucket) {
    val heightModifier = GlanceModifier.fillMaxWidth().height(bucket.metricBar)
    if (value == null) {
        // Honest unavailable state: an empty track, never a zero-width lie.
        Box(
            modifier = heightModifier.background(ImageProvider(R.drawable.widget_progress_track)),
        ) {}
    } else {
        LinearProgressIndicator(
            progress = (value.coerceIn(0.0, 100.0) / 100.0).toFloat(),
            modifier = heightModifier,
            color = ColorProvider(color),
            backgroundColor = ColorProvider(WidgetPalette.track),
        )
    }
}

// ---------------------------------------------------------------------------
// Secondary 2x2 metrics
// ---------------------------------------------------------------------------

@Composable
private fun FactsGrid(node: NodeSnapshot, bucket: WidgetBucket) {
    val gap = if (bucket == WidgetBucket.LARGE) 8.dp else 7.dp
    Column(modifier = GlanceModifier.fillMaxWidth()) {
        Row(modifier = GlanceModifier.fillMaxWidth()) {
            Fact(
                icon = R.drawable.ic_widget_thermometer,
                label = "TEMPERATURE",
                value = Format.temperatureCelsius(node.temperatureCelsius),
                bucket = bucket,
                modifier = GlanceModifier.defaultWeight(),
            )
            Spacer(GlanceModifier.width(gap))
            Fact(
                icon = R.drawable.ic_widget_clock,
                label = "UPTIME",
                value = Format.uptime(node.uptimeSeconds),
                bucket = bucket,
                modifier = GlanceModifier.defaultWeight(),
            )
        }
        Spacer(GlanceModifier.height(gap))
        Row(modifier = GlanceModifier.fillMaxWidth()) {
            Fact(
                icon = R.drawable.ic_widget_arrow_down,
                label = "RX",
                value = Format.bytesPerSecond(node.rxBytesPerSecond),
                bucket = bucket,
                modifier = GlanceModifier.defaultWeight(),
            )
            Spacer(GlanceModifier.width(gap))
            Fact(
                icon = R.drawable.ic_widget_arrow_up,
                label = "TX",
                value = Format.bytesPerSecond(node.txBytesPerSecond),
                bucket = bucket,
                modifier = GlanceModifier.defaultWeight(),
            )
        }
    }
}

@Composable
private fun Fact(
    icon: Int,
    label: String,
    value: String,
    bucket: WidgetBucket,
    modifier: GlanceModifier,
) {
    Row(
        modifier = modifier
            .background(ImageProvider(R.drawable.widget_fact_bg))
            .padding(horizontal = bucket.factPaddingH, vertical = bucket.factPaddingV),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(
            provider = ImageProvider(icon),
            contentDescription = null,
            modifier = GlanceModifier.size(bucket.factIcon),
        )
        Spacer(GlanceModifier.width(6.dp))
        Column(modifier = GlanceModifier.defaultWeight()) {
            Text(
                text = label,
                style = TextStyle(
                    color = ColorProvider(WidgetPalette.textSecondary),
                    fontWeight = FontWeight.Bold,
                    fontSize = bucket.factLabel,
                ),
                maxLines = 1,
            )
            Text(
                text = value,
                style = TextStyle(
                    color = ColorProvider(WidgetPalette.textPrimary),
                    fontWeight = FontWeight.Bold,
                    fontSize = bucket.factValue,
                ),
                maxLines = 1,
            )
        }
    }
}

// ---------------------------------------------------------------------------
// Footer and refresh
// ---------------------------------------------------------------------------

@Composable
private fun Footer(model: MachineWidgetModel, bucket: WidgetBucket) {
    val text = footerText(model)
    Row(
        modifier = GlanceModifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = text,
            style = TextStyle(
                color = ColorProvider(if (model.refreshing) WidgetPalette.accent else stateColor(model.state)),
                fontSize = bucket.footerText,
            ),
            maxLines = 1,
            modifier = GlanceModifier.defaultWeight(),
        )
        Spacer(GlanceModifier.width(bucket.footerGap))
        RefreshAction(bucket)
    }
}

@Composable
private fun RefreshAction(bucket: WidgetBucket) {
    Row(
        modifier = GlanceModifier
            .clickable(actionSendBroadcast<WidgetActionReceiver>())
            .padding(horizontal = 6.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Image(
            provider = ImageProvider(R.drawable.ic_widget_refresh),
            contentDescription = null,
            modifier = GlanceModifier.size(11.dp),
        )
        Spacer(GlanceModifier.width(3.dp))
        Text(
            text = "Refresh",
            style = TextStyle(
                color = ColorProvider(WidgetPalette.accent),
                fontWeight = FontWeight.Bold,
                fontSize = bucket.footerText,
            ),
            maxLines = 1,
        )
    }
}

private fun footerText(model: MachineWidgetModel): String {
    if (model.refreshing) return "Refreshing…"
    val age = Format.age(System.currentTimeMillis(), model.lastUpdateEpochMs)
    return when (model.state) {
        MachineWidgetState.EMPTY -> "waiting for first update"
        MachineWidgetState.UNKNOWN ->
            if (model.node == null) "no telemetry for this node" else "unknown · $age"
        MachineWidgetState.LIVE -> "updated $age"
        MachineWidgetState.DELAYED -> "delayed · $age"
        MachineWidgetState.STALE -> "stale · $age"
        MachineWidgetState.OFFLINE -> "offline · $age"
        MachineWidgetState.DEGRADED -> "degraded · $age"
        MachineWidgetState.GATEWAY_UNREACHABLE ->
            if (model.node == null) "gateway unreachable" else "gateway down · $age"
    }
}

// ---------------------------------------------------------------------------
// Empty / not-yet-reported / gateway-down
// ---------------------------------------------------------------------------

@Composable
private fun ColumnScope.EmptyCard(model: MachineWidgetModel, bucket: WidgetBucket) {
    Header(model, bucket)
    Spacer(GlanceModifier.height(bucket.sectionGap))
    Column(
        modifier = GlanceModifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = if (model.refreshing) "Refreshing…" else "No telemetry yet",
            style = TextStyle(
                color = ColorProvider(
                    if (model.refreshing) WidgetPalette.accent else WidgetPalette.textPrimary,
                ),
                fontWeight = FontWeight.Bold,
                fontSize = if (bucket == WidgetBucket.NARROW) 11.sp else 13.sp,
            ),
            maxLines = 1,
        )
        Spacer(GlanceModifier.height(2.dp))
        Text(
            text = "Open the app to connect",
            style = TextStyle(
                color = ColorProvider(WidgetPalette.textSecondary),
                fontSize = if (bucket == WidgetBucket.NARROW) 8.sp else 9.sp,
            ),
            maxLines = 1,
        )
    }
    Spacer(GlanceModifier.height(bucket.footerTopGap))
    Footer(model, bucket)
}

@Composable
private fun ColumnScope.WaitingCard(model: MachineWidgetModel, bucket: WidgetBucket) {
    Header(model, bucket)
    Spacer(GlanceModifier.height(bucket.sectionGap))
    Column(
        modifier = GlanceModifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "Waiting for ${model.displayName}",
            style = TextStyle(
                color = ColorProvider(WidgetPalette.textPrimary),
                fontWeight = FontWeight.Bold,
                fontSize = if (bucket == WidgetBucket.NARROW) 11.sp else 13.sp,
            ),
            maxLines = 1,
        )
        Spacer(GlanceModifier.height(2.dp))
        Text(
            text = "Not reported by the gateway yet",
            style = TextStyle(
                color = ColorProvider(WidgetPalette.textSecondary),
                fontSize = if (bucket == WidgetBucket.NARROW) 8.sp else 9.sp,
            ),
            maxLines = 1,
        )
    }
    Spacer(GlanceModifier.height(bucket.footerTopGap))
    Footer(model, bucket)
}

@Composable
private fun ColumnScope.GatewayEmptyCard(model: MachineWidgetModel, bucket: WidgetBucket) {
    Header(model, bucket)
    Spacer(GlanceModifier.height(bucket.sectionGap))
    Column(
        modifier = GlanceModifier.fillMaxWidth(),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "Gateway unreachable",
            style = TextStyle(
                color = ColorProvider(WidgetPalette.critical),
                fontWeight = FontWeight.Bold,
                fontSize = if (bucket == WidgetBucket.NARROW) 11.sp else 13.sp,
            ),
            maxLines = 1,
        )
        Spacer(GlanceModifier.height(2.dp))
        Text(
            text = "Check Tailscale or Settings, then refresh",
            style = TextStyle(
                color = ColorProvider(WidgetPalette.textSecondary),
                fontSize = if (bucket == WidgetBucket.NARROW) 8.sp else 9.sp,
            ),
            maxLines = 1,
        )
    }
    Spacer(GlanceModifier.height(bucket.footerTopGap))
    Footer(model, bucket)
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

private fun stateColor(state: MachineWidgetState): Color = when (dotTokenFor(state)) {
    DotToken.HEALTHY -> WidgetPalette.healthy
    DotToken.WARNING -> WidgetPalette.warning
    DotToken.CRITICAL -> WidgetPalette.critical
    DotToken.NEUTRAL -> WidgetPalette.textSecondary
}

private fun dotResourceFor(state: MachineWidgetState): Int = when (dotTokenFor(state)) {
    DotToken.HEALTHY -> R.drawable.dot_healthy
    DotToken.WARNING -> R.drawable.dot_warning
    DotToken.CRITICAL -> R.drawable.dot_critical
    DotToken.NEUTRAL -> R.drawable.dot_neutral
}

/** Matches the app's `severityForPercent`: <70 healthy, <90 warning, else critical. */
private fun severityColor(value: Double?): Color = when {
    value == null -> WidgetPalette.textSecondary
    value < 70.0 -> WidgetPalette.healthy
    value < 90.0 -> WidgetPalette.warning
    else -> WidgetPalette.critical
}

/** Explicit intent: the widget opens the matching machine detail deep link. */
private fun machineDetailIntent(context: Context, nodeId: String): Intent {
    val uri = Uri.Builder()
        .scheme("homelabmonitor")
        .authority("machine")
        .appendPath(nodeId)
        .build()
    return Intent(context, MainActivity::class.java).apply {
        action = Intent.ACTION_VIEW
        data = uri
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
}
