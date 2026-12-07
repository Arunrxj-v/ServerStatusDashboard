package com.homelabmonitor.widget

import android.content.Context
import android.util.Log
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.provideContent
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.storage.WidgetDataStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Common Glance implementation for a widget permanently bound to one machine.
 *
 * Each concrete subclass ([HomeServerWidget], [HpLaptopWidget]) is its own
 * AppWidget provider with its own receiver, provider-info XML and launcher
 * label. That fixed subclass is the stable per-widget identity: every placed
 * instance of `HomeServerWidget` renders `home-server`, every instance of
 * `HpLaptopWidget` renders `hp-laptop`, and multiple copies of either type
 * share the same read-only projection without interfering with each other.
 *
 * No widget instance stores credentials, and no node ID is ever read from
 * mutable per-instance state; the association is compile-time constant.
 */
abstract class MachineWidgetBase(
    private val spec: MachineWidgetSpec,
) : GlanceAppWidget() {

    override val sizeMode = SizeMode.Responsive(WIDGET_SIZES)

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val uiModel = try {
            withContext(Dispatchers.IO) {
                WidgetDataStore(context).readUiModel(System.currentTimeMillis())
            }
        } catch (e: Exception) {
            Log.w(
                TAG,
                "${spec.nodeId}: failed to read widget data: ${e.javaClass.simpleName}",
            )
            buildWidgetUiModel(
                snapshotJson = null,
                gatewayReachableKey = null,
                refreshing = false,
                nowMs = System.currentTimeMillis(),
            )
        }
        val model = buildMachineWidgetModel(uiModel, spec)
        provideContent { MachineWidgetContent(model) }
    }

    companion object {
        private const val TAG = "HomelabWidget"

        /**
         * Width buckets for the two-column card and height buckets for the
         * fact grid. The actual RemoteViews always fills the launcher-assigned
         * bounds; these sizes only select which sections are composed.
         */
        val WIDGET_SIZES: Set<DpSize> = setOf(
            DpSize(180.dp, 110.dp),
            DpSize(250.dp, 120.dp),
            DpSize(250.dp, 150.dp),
            DpSize(250.dp, 180.dp),
            DpSize(250.dp, 210.dp),
            DpSize(320.dp, 270.dp),
        )
    }
}

/** Home Server widget — permanently renders the `home-server` node only. */
class HomeServerWidget : MachineWidgetBase(MachineWidgetCatalog.HOME_SERVER)

/** HP Laptop widget — permanently renders the `hp-laptop` node only. */
class HpLaptopWidget : MachineWidgetBase(MachineWidgetCatalog.HP_LAPTOP)

/**
 * Launcher provider for [HomeServerWidget]. Must stay exported so launcher
 * processes can bind; Glance handles update/resize callbacks internally.
 */
class HomeServerWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = HomeServerWidget()
}

/** Launcher provider for [HpLaptopWidget]. */
class HpLaptopWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = HpLaptopWidget()
}
