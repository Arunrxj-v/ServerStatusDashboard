package com.homelabmonitor.widget

import android.content.Context
import android.util.Log
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.provideContent
import com.homelabmonitor.model.buildWidgetUiModel
import com.homelabmonitor.storage.WidgetDataStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * The home-screen widget — the primary product experience.
 *
 * A REAL launcher-installable AppWidget (receiver
 * [HomelabWidgetReceiver], provider info `res/xml/homelab_widget_info.xml`)
 * rendering BOTH machines in one combined Glance view. `SizeMode.Responsive`
 * maps three width buckets to layouts:
 *
 * - small  (180x110 dp, 3x2 cells): hostname + status dot + CPU% + RAM%,
 *   footer "updated Xm ago";
 * - medium (260x180 dp, 4x3 cells): adds temperature and down/up throughput;
 * - large  (320x250 dp, 5x4 cells): adds uptime, Docker role, Ollama badge
 *   and per-machine "updated Xm ago".
 *
 * All state comes from `WidgetDataStore` truth; freshness is recomputed at
 * every render (ADR-005), so a dead updater still renders an honest
 * "stale" widget instead of fake-live data.
 */
class HomelabWidget : GlanceAppWidget() {

    override val sizeMode = SizeMode.Responsive(setOf(SMALL_SIZE, MEDIUM_SIZE, LARGE_SIZE))

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val model = try {
            withContext(Dispatchers.IO) {
                WidgetDataStore(context).readUiModel(System.currentTimeMillis())
            }
        } catch (e: Exception) {
            Log.w(TAG, "failed to read widget data: ${e.javaClass.simpleName}")
            // Render the honest empty state instead of crashing the host.
            buildWidgetUiModel(
                snapshotJson = null,
                gatewayReachableKey = null,
                refreshing = false,
                nowMs = System.currentTimeMillis(),
            )
        }
        provideContent { WidgetContent(model) }
    }

    companion object {
        private const val TAG = "HomelabWidget"

        val SMALL_SIZE = DpSize(180.dp, 110.dp)
        val MEDIUM_SIZE = DpSize(260.dp, 180.dp)
        val LARGE_SIZE = DpSize(320.dp, 250.dp)
    }
}
