package com.homelabmonitor

import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate
import com.homelabmonitor.deeplink.MachineDeepLinks

class MainActivity : ReactActivity() {

  /**
   * react-native-screens explicitly forbids restoring its screen fragments
   * from Android's saved instance state ("Screen fragments should never be
   * restored"). Without `super.onCreate(null)`, relaunching the task after an
   * OS process kill crashes before React can navigate — exactly the
   * process-death path a home-screen widget must survive.
   */
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(null)
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "HomelabMonitor"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  /**
   * Widget taps arrive as `ACTION_VIEW` deep links. `singleTask` reuses the
   * existing task, so React Navigation's initial-URL path does not run again;
   * record the node and let the JS layer navigate when the app is resumed.
   */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    MachineDeepLinks.record(intent)
  }
}
