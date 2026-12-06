package com.homelabmonitor.storage

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-256/GCM string encryption backed by an AndroidKeyStore key
 * (alias `homelab_monitor_token_key`, per docs/contracts/android-bridge.md).
 *
 * Every secret the native layer persists (client credential, OAuth-style token
 * pair) goes through [encrypt] first; the DataStore only ever sees Base64
 * (iv || ciphertext). Decryption failures return `null` instead of throwing so
 * callers can treat a corrupted value as "not configured".
 */
object KeystoreCrypto {

    private const val TAG = "HomelabKeystore"
    private const val KEY_ALIAS = "homelab_monitor_token_key"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val GCM_IV_LENGTH_BYTES = 12

    private val keyLock = Any()

    /** Returns true when the AndroidKeyStore key can be created/loaded on this device. */
    fun isAvailable(): Boolean = try {
        getOrCreateKey()
        true
    } catch (e: Exception) {
        Log.e(TAG, "AndroidKeyStore unavailable: ${e.javaClass.simpleName}")
        false
    }

    /** Encrypts UTF-8 plaintext into Base64(iv || ciphertext). */
    fun encrypt(plainText: String): String? = try {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val cipherText = cipher.doFinal(plainText.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        Base64.encodeToString(iv + cipherText, Base64.NO_WRAP)
    } catch (e: Exception) {
        Log.e(TAG, "encryption failed: ${e.javaClass.simpleName}")
        null
    }

    /** Decrypts Base64(iv || ciphertext) back to UTF-8 plaintext, or null on any failure. */
    fun decrypt(encoded: String?): String? {
        if (encoded.isNullOrBlank()) return null
        return try {
            val bytes = Base64.decode(encoded, Base64.NO_WRAP)
            if (bytes.size <= GCM_IV_LENGTH_BYTES) return null
            val iv = bytes.copyOfRange(0, GCM_IV_LENGTH_BYTES)
            val cipherText = bytes.copyOfRange(GCM_IV_LENGTH_BYTES, bytes.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(cipherText), Charsets.UTF_8)
        } catch (e: Exception) {
            Log.w(TAG, "decryption failed: ${e.javaClass.simpleName}")
            null
        }
    }

    private fun getOrCreateKey(): SecretKey {
        synchronized(keyLock) {
            val keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
            (keyStore.getEntry(KEY_ALIAS, null) as? KeyStore.SecretKeyEntry)?.let { return it.secretKey }

            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
            generator.init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            )
            return generator.generateKey()
        }
    }
}
