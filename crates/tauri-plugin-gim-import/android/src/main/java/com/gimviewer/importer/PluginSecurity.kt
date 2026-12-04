package com.gimviewer.importer

import android.app.Activity
import android.app.AlertDialog
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@InvokeArg class PluginConfirmationArgs { lateinit var title: String; lateinit var message: String }
@InvokeArg class PluginSealArgs { lateinit var binding: String; lateinit var value: String }

/** Dialogs belong to the foreground Activity. The AES key is non-exportable. */
internal class PluginSecurity(private val activity: Activity) {
    private var activeDialog: AlertDialog? = null

    fun confirm(invoke: Invoke) {
        val args = invoke.parseArgs(PluginConfirmationArgs::class.java)
        activity.runOnUiThread {
            if (activity.isFinishing || activity.isDestroyed || activeDialog != null) {
                invoke.reject("确认窗口暂不可用", "BACKEND_UNAVAILABLE")
                return@runOnUiThread
            }
            var approved = false
            val dialog = AlertDialog.Builder(activity)
                .setTitle(args.title).setMessage(args.message)
                .setNegativeButton("取消", null)
                .setPositiveButton("确认") { _, _ -> approved = true }.create()
            dialog.setOnDismissListener {
                activeDialog = null
                invoke.resolve(JSObject().put("approved", approved))
            }
            activeDialog = dialog
            dialog.show()
        }
    }

    fun destroy() { activeDialog?.dismiss() }

    /** Used only by the host's authorized runtime invocation; no plaintext IPC command is exported. */
    fun open(binding: String, sealed: String): String {
        val bytes = Base64.decode(sealed, Base64.NO_WRAP)
        val length = bytes.first().toInt() and 0xff
        require(length == 12 && bytes.size >= 1 + length + 16)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, encryptionKey(), GCMParameterSpec(128, bytes, 1, length))
        cipher.updateAAD(binding.toByteArray(Charsets.UTF_8))
        val plain = cipher.doFinal(bytes, 1 + length, bytes.size - 1 - length)
        return try { plain.toString(Charsets.UTF_8) } finally { plain.fill(0) }
    }

    fun seal(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(PluginSealArgs::class.java)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, encryptionKey())
            cipher.updateAAD(args.binding.toByteArray(Charsets.UTF_8))
            val plain = args.value.toByteArray(Charsets.UTF_8)
            val ciphertext = try { cipher.doFinal(plain) } finally { plain.fill(0) }
            val envelope = byteArrayOf(cipher.iv.size.toByte()) + cipher.iv + ciphertext
            invoke.resolve(JSObject().put("sealed", Base64.encodeToString(envelope, Base64.NO_WRAP)))
        } catch (_: Exception) {
            invoke.reject("Android Keystore 未能保存凭据", "OPERATION_FAILED")
        }
    }

    companion object {
        private const val ALIAS = "gim-plugin-settings-v1"
        @Synchronized private fun encryptionKey(): SecretKey {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
            val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()
            return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
                .apply { init(spec) }.generateKey()
        }
    }
}
