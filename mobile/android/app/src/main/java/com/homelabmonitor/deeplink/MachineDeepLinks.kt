package com.homelabmonitor.deeplink

import android.content.Intent
import java.util.concurrent.atomic.AtomicReference

/**
 * Tiny, credential-free holder for a machine deep link delivered to an already
 * running activity.
 *
 * Cold starts are handled by React Navigation's `linking` config through
 * `Linking.getInitialURL()`. Warm starts use `singleTask`: `MainActivity`
 * receives `onNewIntent`, records the node here, and the JS layer consumes it
 * when the app becomes active. Only `homelabmonitor://machine/{id}` is
 * accepted, and the ID is restricted to the gateway's identifier alphabet.
 */
object MachineDeepLinks {

    private const val SCHEME = "homelabmonitor"
    private const val HOST = "machine"
    private val NODE_ID_PATTERN = Regex("[A-Za-z0-9._-]{1,64}")

    private val pendingNodeId = AtomicReference<String?>(null)

    /** Records a valid machine link, ignoring anything else. */
    fun record(intent: Intent?) {
        val nodeId = parseNodeId(intent) ?: return
        pendingNodeId.set(nodeId)
    }

    /** Returns and clears the pending node ID (JS calls this once on resume). */
    fun consume(): String? = pendingNodeId.getAndSet(null)

    fun parseNodeId(intent: Intent?): String? {
        if (intent?.action != Intent.ACTION_VIEW) return null
        val uri = intent.data ?: return null
        if (!uri.scheme.equals(SCHEME, ignoreCase = true)) return null
        if (!uri.host.equals(HOST, ignoreCase = true)) return null
        val nodeId = uri.lastPathSegment?.trim().orEmpty()
        return nodeId.takeIf { NODE_ID_PATTERN.matches(it) }
    }
}
