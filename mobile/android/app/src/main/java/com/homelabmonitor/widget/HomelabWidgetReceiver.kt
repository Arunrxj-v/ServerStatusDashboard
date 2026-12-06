package com.homelabmonitor.widget

import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver

/**
 * Launcher-facing AppWidget provider for [HomelabWidget].
 *
 * Declared in the manifest with `APPWIDGET_UPDATE` + the
 * `android.appwidget.provider` meta-data pointing at
 * `res/xml/homelab_widget_info.xml`. Glance handles onUpdate/onOptionsChanged
 * (resize), so this class only binds the widget instance. Must stay
 * `exported="true"` — launcher processes bind to it.
 */
class HomelabWidgetReceiver : GlanceAppWidgetReceiver() {

    override val glanceAppWidget: GlanceAppWidget = HomelabWidget()
}
