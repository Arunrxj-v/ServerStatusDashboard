package com.homelabmonitor.storage

import android.content.Context
import android.util.Log
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first

private val Context.homelabAuthDataStore by preferencesDataStore(name = "homelab_auth")

/** The mobile client credential handed over once by the user via the RN bridge. */
data class ClientCredential(
    val clientId: String,
    val clientSecret: String,
)

/** The native service's OWN OAuth-style token pair (independent from the RN app's pair). */
data class TokenPair(
    val accessToken: String,
    val refreshToken: String,
    val accessExpiresAtEpochMs: Long,
)

/**
 * Android-Keystore-encrypted persistence for the native layer's secrets
 * (docs/contracts/android-bridge.md "Authentication model").
 *
 * Lives in its own DataStore file (`homelab_auth`) so metric snapshots in
 * `homelab_widget` can never contain secrets, even in ciphertext form. All
 * values are AES/GCM ciphertext produced by [KeystoreCrypto]; a corrupted or
 * un-decryptable value reads back as `null` (treated as "not configured").
 */
class TokenStore(private val context: Context) {

    companion object {
        private const val TAG = "HomelabTokenStore"
        private val CLIENT_ID_ENC = stringPreferencesKey("client_id_enc")
        private val CLIENT_SECRET_ENC = stringPreferencesKey("client_secret_enc")
        private val ACCESS_TOKEN_ENC = stringPreferencesKey("access_token_enc")
        private val REFRESH_TOKEN_ENC = stringPreferencesKey("refresh_token_enc")
        private val ACCESS_EXPIRES_AT_MS = longPreferencesKey("access_expires_at_ms")
    }

    suspend fun saveCredentials(credential: ClientCredential) {
        val idEnc = KeystoreCrypto.encrypt(credential.clientId)
        val secretEnc = KeystoreCrypto.encrypt(credential.clientSecret)
        if (idEnc == null || secretEnc == null) {
            Log.e(TAG, "failed to encrypt credentials; configuration not persisted")
            throw IllegalStateException("AndroidKeyStore encryption failed; credentials not persisted")
        }
        context.homelabAuthDataStore.edit { prefs ->
            prefs[CLIENT_ID_ENC] = idEnc
            prefs[CLIENT_SECRET_ENC] = secretEnc
        }
    }

    suspend fun readCredentials(): ClientCredential? {
        val prefs = context.homelabAuthDataStore.data.first()
        val idEnc = prefs[CLIENT_ID_ENC] ?: return null
        val secretEnc = prefs[CLIENT_SECRET_ENC] ?: return null
        val clientId = KeystoreCrypto.decrypt(idEnc)
            ?: run {
                Log.w(TAG, "stored client id could not be decrypted; treating as unconfigured")
                return null
            }
        val clientSecret = KeystoreCrypto.decrypt(secretEnc)
            ?: run {
                Log.w(TAG, "stored client secret could not be decrypted; treating as unconfigured")
                return null
            }
        return ClientCredential(clientId, clientSecret)
    }

    suspend fun hasCredentials(): Boolean =
        context.homelabAuthDataStore.data.first().let { it[CLIENT_ID_ENC] != null && it[CLIENT_SECRET_ENC] != null }

    suspend fun saveTokens(pair: TokenPair) {
        val accessEnc = KeystoreCrypto.encrypt(pair.accessToken)
        val refreshEnc = KeystoreCrypto.encrypt(pair.refreshToken)
        if (accessEnc == null || refreshEnc == null) {
            Log.e(TAG, "failed to encrypt token pair; keeping previous pair")
            throw IllegalStateException("AndroidKeyStore encryption failed; token pair not persisted")
        }
        context.homelabAuthDataStore.edit { prefs ->
            prefs[ACCESS_TOKEN_ENC] = accessEnc
            prefs[REFRESH_TOKEN_ENC] = refreshEnc
            prefs[ACCESS_EXPIRES_AT_MS] = pair.accessExpiresAtEpochMs
        }
    }

    suspend fun readTokens(): TokenPair? {
        val prefs = context.homelabAuthDataStore.data.first()
        val accessEnc = prefs[ACCESS_TOKEN_ENC] ?: return null
        val refreshEnc = prefs[REFRESH_TOKEN_ENC] ?: return null
        val access = KeystoreCrypto.decrypt(accessEnc)
            ?: run {
                Log.w(TAG, "stored access token could not be decrypted; forcing re-auth")
                return null
            }
        val refresh = KeystoreCrypto.decrypt(refreshEnc) ?: return null
        val expiresAt = prefs[ACCESS_EXPIRES_AT_MS] ?: 0L
        return TokenPair(access, refresh, expiresAt)
    }

    /** Removes the token pair (used when a new credential replaces the old configuration). */
    suspend fun clearTokens() {
        context.homelabAuthDataStore.edit { prefs ->
            prefs.remove(ACCESS_TOKEN_ENC)
            prefs.remove(REFRESH_TOKEN_ENC)
            prefs.remove(ACCESS_EXPIRES_AT_MS)
        }
    }
}
