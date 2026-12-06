package com.homelabmonitor.bridge

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

/**
 * ReactPackage exposing [MonitoringModule] to JS as `HomelabMonitor`.
 *
 * Registered manually in `MainApplication.getPackages()` (the template's
 * PackageList pattern). Uses the classic `createNativeModules` hook, which RN
 * 0.88 still consumes for new-architecture apps through the legacy module
 * interop layer — `NativeModules.HomelabMonitor` resolves on bridgeless/new
 * arch builds without any codegen.
 */
class MonitoringPackage : ReactPackage {

    @Suppress("DEPRECATION") // RN 0.88 routes legacy packages through TurboModule interop.
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(MonitoringModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<in Nothing, in Nothing>> =
        emptyList()
}
