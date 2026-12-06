package com.homelabmonitor.network

import android.util.Log
import androidx.annotation.VisibleForTesting
import com.homelabmonitor.model.NodeStatus
import com.homelabmonitor.storage.ClientCredential
import com.homelabmonitor.storage.TokenPair
import com.homelabmonitor.storage.TokenStore
import com.homelabmonitor.util.Iso8601
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Thrown when a gateway payload fails schema sanity checks. Never persisted. */
class GatewayValidationException(message: String) : Exception(message)

/** Thrown when authentication fails (invalid credentials, rejected refresh, 401). Open for specialized 401 handling. */
open class GatewayAuthException(message: String) : Exception(message)

/** Thrown on any non-success HTTP status other than 401. */
class GatewayHttpException(val code: Int, message: String) : Exception(message)

/** 401 from an authenticated route: the caller refreshes once and retries once. */
class GatewayUnauthorizedException :
    GatewayAuthException("access token rejected by gateway (401)")

/** GET /api/v1/overview after validation. Pure data, honest nulls. */
data class ValidatedOverview(
    val gatewayTimeEpochMs: Long?,
    val nodes: List<ValidatedOverviewNode>,
)

data class ValidatedOverviewNode(
    val nodeId: String,
    val hostname: String,
    val status: NodeStatus,
    val lastTelemetryAtEpochMs: Long?,
    val cpuPercent: Double?,
    val memoryUsedPercent: Double?,
    val temperatureCelsius: Double?,
    val rxBytesPerSecond: Double?,
    val txBytesPerSecond: Double?,
    val uptimeSeconds: Long?,
    val dockerNodeRole: String?,
    val ollamaAvailable: Boolean?,
)

/**
 * HTTP/WebSocket client for the gateway REST+WS surface
 * (docs/contracts/api-v1.md).
 *
 * Lifecycle: one instance per monitoring session (created by the service or
 * worker with the current gateway base URL); [dispose] releases its OkHttp
 * resources when the session ends.
 *
 * Security invariants:
 * - TLS verification stays ON (no custom trust managers, no hostname relaxations);
 * - tokens and secrets are never logged ([redactForLog] scrubs any that leak
 *   into an error message, e.g. the one-time WS ticket in a URL);
 * - a 401 triggers exactly ONE refresh + retry, never a loop.
 */
class GatewayClient(baseUrl: String) {

    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    private val base: String = normalizeBaseUrl(baseUrl)

    init {
        require(base.startsWith("https://") || base.startsWith("http://")) {
            "gateway URL must be http(s), got: $base"
        }
    }

    /** Releases connection pools and dispatcher threads. Safe to call twice. */
    fun dispose() {
        http.dispatcher.executorService.shutdown()
        http.connectionPool.evictAll()
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Auth
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    /** POST /api/v1/auth/token — full client-credential acquisition. */
    suspend fun acquireTokens(credential: ClientCredential): TokenPair {
        val body = JSONObject()
            .put("client_id", credential.clientId)
            .put("client_secret", credential.clientSecret)
            .toString()
        val request = Request.Builder()
            .url("$base/api/v1/auth/token")
            .post(body.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request) { response -> parseTokenPair(response) }
    }

    /** POST /api/v1/auth/refresh — rotating refresh; 401 means the refresh token was consumed/revoked. */
    suspend fun refreshTokens(refreshToken: String): TokenPair {
        val body = JSONObject().put("refresh_token", refreshToken).toString()
        val request = Request.Builder()
            .url("$base/api/v1/auth/refresh")
            .post(body.toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request) { response -> parseTokenPair(response) }
    }

    /**
     * Returns a currently valid access token, refreshing (or fully re-acquiring
     * when the refresh was rejected) as needed and persisting the new pair.
     * The margin avoids using a token in its final seconds.
     */
    suspend fun ensureValidAccessToken(tokenStore: TokenStore, credential: ClientCredential): String {
        val nowMs = System.currentTimeMillis()
        val current = tokenStore.readTokens()
        if (current != null && current.accessExpiresAtEpochMs - ACCESS_TOKEN_MARGIN_MS > nowMs) {
            return current.accessToken
        }
        val next: TokenPair = if (!current?.refreshToken.isNullOrBlank()) {
            try {
                refreshTokens(current!!.refreshToken)
            } catch (e: GatewayAuthException) {
                Log.w(TAG, "refresh token rejected; re-acquiring with client credential")
                acquireTokens(credential)
            }
        } else {
            acquireTokens(credential)
        }
        tokenStore.saveTokens(next)
        return next.accessToken
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // REST
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    /** GET /api/v1/overview with a bearer token. Throws [GatewayUnauthorizedException] on 401. */
    suspend fun fetchOverview(accessToken: String): String {
        val request = Request.Builder()
            .url("$base/api/v1/overview")
            .header("Authorization", "Bearer $accessToken")
            .get()
            .build()
        return executeJson(request) { response ->
            response.body?.string() ?: throw IOException("empty overview response")
        }
    }

    /**
     * `fetchOverview` with the contract's 401-single-retry: ensure a token,
     * fetch, and if the gateway still says 401 force ONE refresh before a final
     * attempt. A second 401 surfaces as [GatewayAuthException].
     */
    suspend fun fetchOverviewWithRetry(tokenStore: TokenStore, credential: ClientCredential): String {
        val token = ensureValidAccessToken(tokenStore, credential)
        return try {
            fetchOverview(token)
        } catch (e: GatewayUnauthorizedException) {
            Log.w(TAG, "overview returned 401; forcing one token refresh and retrying once")
            val refreshed = forceRefresh(tokenStore, credential)
            fetchOverview(refreshed)
        }
    }

    private suspend fun forceRefresh(tokenStore: TokenStore, credential: ClientCredential): String {
        val current = tokenStore.readTokens()
        val next: TokenPair = if (!current?.refreshToken.isNullOrBlank()) {
            try {
                refreshTokens(current!!.refreshToken)
            } catch (e: GatewayAuthException) {
                Log.w(TAG, "forced refresh rejected; re-acquiring with client credential")
                acquireTokens(credential)
            }
        } else {
            acquireTokens(credential)
        }
        tokenStore.saveTokens(next)
        return next.accessToken
    }

    /** POST /api/v1/auth/ws-ticket — single-use, 30 s TTL ticket for the WS connection. */
    suspend fun getWsTicket(accessToken: String): String {
        val request = Request.Builder()
            .url("$base/api/v1/auth/ws-ticket")
            .header("Authorization", "Bearer $accessToken")
            .post(ByteArray(0).toRequestBody(JSON_MEDIA_TYPE))
            .build()
        return executeJson(request) { response ->
            val json = parseBodyJson(response)
            val ticket = json.optString("ticket")
            if (ticket.isBlank()) throw IOException("ws-ticket response missing ticket")
            ticket
        }
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // WebSocket
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    /**
     * Opens `WS /api/v1/ws/monitor?ticket=...` and suspends until the session
     * ends (server close or transport failure). [onOpen] fires once connected,
     * [onMessage] once per text frame, [onSessionEnded] with the failure (or
     * null after a clean close) right before this call resumes. Cancellation of
     * the calling coroutine closes the socket.
     */
    suspend fun openMonitorSocket(
        ticket: String,
        onOpen: () -> Unit,
        onMessage: (String) -> Unit,
        onSessionEnded: (Throwable?) -> Unit,
    ) {
        val request = Request.Builder().url(buildWsUrl(base, ticket)).build()
        return suspendCancellableCoroutine { continuation ->
            val resumed = AtomicBoolean(false)

            fun endSession(error: Throwable?) {
                if (resumed.compareAndSet(false, true)) {
                    try {
                        onSessionEnded(error)
                    } catch (e: Exception) {
                        Log.w(TAG, "onSessionEnded handler failed: ${safeErrorMessage(e)}")
                    }
                    continuation.resume(Unit)
                }
            }

            val listener = object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    try {
                        onOpen()
                    } catch (e: Exception) {
                        Log.w(TAG, "onOpen handler failed: ${safeErrorMessage(e)}")
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    try {
                        onMessage(text)
                    } catch (e: Exception) {
                        Log.w(TAG, "onMessage handler failed: ${safeErrorMessage(e)}")
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    endSession(null)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    Log.w(
                        TAG,
                        "monitor socket failed: code=${response?.code ?: -1} ${safeErrorMessage(t)}",
                    )
                    endSession(t)
                }
            }

            val webSocket = http.newWebSocket(request, listener)
            continuation.invokeOnCancellation { webSocket.cancel() }
        }
    }

    // ---------------------------------------------------------------------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------------------------------------------------------------------

    private suspend fun execute(request: Request): Response =
        suspendCancellableCoroutine { continuation ->
            val call = http.newCall(request)
            continuation.invokeOnCancellation { call.cancel() }
            call.enqueue(
                object : Callback {
                    override fun onFailure(call: Call, e: IOException) {
                        continuation.resumeWithException(e)
                    }

                    override fun onResponse(call: Call, response: Response) {
                        continuation.resume(response)
                    }
                }
            )
        }

    private suspend fun <T> executeJson(request: Request, transform: (Response) -> T): T {
        val response = execute(request)
        try {
            if (response.code == 401) throw GatewayUnauthorizedException()
            if (!response.isSuccessful) {
                throw GatewayHttpException(response.code, "HTTP ${response.code} at ${request.url.encodedPath}")
            }
            return transform(response)
        } finally {
            response.close()
        }
    }

    private fun parseTokenPair(response: Response): TokenPair {
        val json = parseBodyJson(response)
        val access = json.optString("access_token")
        val refresh = json.optString("refresh_token")
        if (access.isBlank() || refresh.isBlank()) throw IOException("token response missing access/refresh token")
        val expiresIn = json.optLong("expires_in", DEFAULT_ACCESS_TOKEN_TTL_SECONDS)
        return TokenPair(
            accessToken = access,
            refreshToken = refresh,
            accessExpiresAtEpochMs = System.currentTimeMillis() + expiresIn * 1_000L,
        )
    }

    private fun parseBodyJson(response: Response): JSONObject {
        val text = response.body?.string() ?: throw IOException("empty response body")
        return try {
            JSONObject(text)
        } catch (e: JSONException) {
            throw IOException("malformed JSON response")
        }
    }

    companion object {
        private const val TAG = "HomelabNetwork"
        private const val DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 900L
        private const val ACCESS_TOKEN_MARGIN_MS = 30_000L
        private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()

        /** Strips whitespace and trailing slashes: "https://host.ts.net/" -> "https://host.ts.net". */
        fun normalizeBaseUrl(url: String): String {
            var normalized = url.trim()
            while (normalized.endsWith("/")) {
                normalized = normalized.dropLast(1)
            }
            return normalized
        }

        /** Builds the one-time-ticket WS URL, never logged in full (the ticket is a secret). */
        fun buildWsUrl(baseUrl: String, ticket: String): String {
            val normalized = normalizeBaseUrl(baseUrl)
            val (scheme, host) = when {
                normalized.startsWith("https://", ignoreCase = true) ->
                    "wss" to normalized.substring("https://".length)
                normalized.startsWith("http://", ignoreCase = true) ->
                    "ws" to normalized.substring("http://".length)
                else -> throw IllegalArgumentException("base URL must be http(s)")
            }
            val encodedTicket = URLEncoder.encode(ticket, "UTF-8")
            return "$scheme://$host/api/v1/ws/monitor?ticket=$encodedTicket"
        }

        /**
         * Error text safe for logs: class name plus a redacted, length-capped
         * message. Removes one-time WS tickets, bearer tokens and any
         * `*_token` query parameter that might have leaked into a message.
         */
        fun safeErrorMessage(t: Throwable): String {
            val name = t.javaClass.simpleName.ifEmpty { "Exception" }
            val message = t.message?.let { redactForLog(it).take(180) }.orEmpty()
            return if (message.isBlank()) name else "$name: $message"
        }

        fun redactForLog(message: String): String = message
            .replace(Regex("ticket=[^&\\s]+"), "ticket=***")
            .replace(Regex("(?i)bearer\\s+[A-Za-z0-9._~+/=-]+"), "Bearer ***")
            .replace(Regex("(?i)(access_token|refresh_token)=[^&\\s]+"), "$1=***")

        /**
         * Schema sanity check for GET /api/v1/overview per
         * docs/contracts/android-bridge.md: node entries must have a node_id,
         * percents within 0..100, non-negative rates, parseable receipt
         * timestamps. REJECTS the whole payload on any violation — the widget
         * never persists garbage. Absent metrics are legal (honest null).
         */
        @Throws(GatewayValidationException::class)
        @JvmStatic
        @VisibleForTesting
        fun validateOverviewPayload(payloadJson: String): ValidatedOverview {
            val root = try {
                JSONObject(payloadJson)
            } catch (e: JSONException) {
                throw GatewayValidationException("overview payload is not valid JSON")
            }
            if (root.has("schema_version") && !root.isNull("schema_version")) {
                val version = root.optInt("schema_version")
                if (version != 1) throw GatewayValidationException("unsupported schema_version $version")
            }
            val nodesArray = root.optJSONArray("nodes")
                ?: throw GatewayValidationException("overview payload missing nodes array")

            val nodes = ArrayList<ValidatedOverviewNode>(nodesArray.length())
            for (i in 0 until nodesArray.length()) {
                val entry = nodesArray.optJSONObject(i)
                    ?: throw GatewayValidationException("nodes[$i] is not an object")
                val nodeId = entry.optString("node_id", "").trim()
                if (nodeId.isEmpty()) throw GatewayValidationException("nodes[$i] missing node_id")

                val lastTelemetryAt: Long? =
                    if (entry.has("last_telemetry_at") && !entry.isNull("last_telemetry_at")) {
                        val iso = entry.optString("last_telemetry_at")
                        Iso8601.parseToEpochMs(iso)
                            ?: throw GatewayValidationException("nodes[$i] last_telemetry_at unparseable: $iso")
                    } else {
                        null
                    }

                nodes.add(
                    ValidatedOverviewNode(
                        nodeId = nodeId,
                        hostname = entry.optString("hostname", nodeId),
                        status = NodeStatus.fromWire(entry.optString("status")),
                        lastTelemetryAtEpochMs = lastTelemetryAt,
                        cpuPercent = entry.validatedPercent("cpu_percent", i),
                        memoryUsedPercent = entry.validatedPercent("memory_used_percent", i),
                        temperatureCelsius = entry.validatedFinite("temperature_celsius", i),
                        rxBytesPerSecond = entry.validatedNonNegative("rx_bytes_per_second", i),
                        txBytesPerSecond = entry.validatedNonNegative("tx_bytes_per_second", i),
                        uptimeSeconds = entry.validatedNonNegativeLong("uptime_seconds", i),
                        dockerNodeRole = entry.optStringOrNull("docker_node_role"),
                        ollamaAvailable = entry.optBooleanOrNull("ollama_available"),
                    )
                )
            }
            val gatewayTime: Long? =
                if (root.has("gateway_time") && !root.isNull("gateway_time")) {
                    Iso8601.parseToEpochMs(root.optString("gateway_time"))
                } else {
                    null
                }
            return ValidatedOverview(gatewayTime, nodes)
        }

        private fun JSONObject.validatedFinite(key: String, index: Int): Double? {
            if (!has(key) || isNull(key)) return null
            val value = optDouble(key, Double.NaN)
            if (value.isNaN() || value.isInfinite()) {
                throw GatewayValidationException("nodes[$index] $key is not a finite number")
            }
            return value
        }

        private fun JSONObject.validatedPercent(key: String, index: Int): Double? {
            val value = validatedFinite(key, index) ?: return null
            if (value < 0.0 || value > 100.0) {
                throw GatewayValidationException("nodes[$index] $key out of range 0..100: $value")
            }
            return value
        }

        private fun JSONObject.validatedNonNegative(key: String, index: Int): Double? {
            val value = validatedFinite(key, index) ?: return null
            if (value < 0.0) {
                throw GatewayValidationException("nodes[$index] $key is negative: $value")
            }
            return value
        }

        private fun JSONObject.validatedNonNegativeLong(key: String, index: Int): Long? {
            if (!has(key) || isNull(key)) return null
            val value = optLong(key, Long.MIN_VALUE)
            if (value == Long.MIN_VALUE || value < 0L) {
                throw GatewayValidationException("nodes[$index] $key is not a non-negative integer")
            }
            return value
        }

        private fun JSONObject.optStringOrNull(key: String): String? =
            if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotBlank() } else null

        private fun JSONObject.optBooleanOrNull(key: String): Boolean? =
            if (has(key) && !isNull(key)) optBoolean(key) else null
    }
}
