package com.gimviewer.importer.runtime

import android.Manifest
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.os.Process
import java.io.FileOutputStream

internal object PluginNative {
    init { System.loadLibrary("gim_plugin_node") }
    external fun start(script: ByteArray, input: Int, result: Int, broker: Int): Int
}

/** One non-exported, isolated process instance runs one embedded Node invocation. */
class IsolatedNodeService : Service() {
    private var started = false
    private val control = Messenger(Handler(Looper.getMainLooper()) { message ->
        when (message.what) {
            START -> if (!started) {
                started = true
                launch(message)
            }
            STOP -> Process.killProcess(Process.myPid())
        }
        true
    })

    override fun onBind(intent: Intent): IBinder = control.binder

    override fun onUnbind(intent: Intent): Boolean {
        Process.killProcess(Process.myPid())
        return false
    }

    @Suppress("DEPRECATION")
    private fun launch(message: Message) {
        val data = message.data
        data.classLoader = ParcelFileDescriptor::class.java.classLoader
        val input = data.getParcelable<ParcelFileDescriptor>("input") ?: return
        val output = data.getParcelable<ParcelFileDescriptor>("output")
        val broker = data.getParcelable<ParcelFileDescriptor>("broker")
        if (output == null) {
            input.close()
            broker?.close()
            return
        }
        Thread({
            input.use { source ->
                output.use { sink ->
                    try {
                        check(checkSelfPermission(Manifest.permission.INTERNET) != PackageManager.PERMISSION_GRANTED)
                        val bootstrap = assets.open("gim-plugin-runner.cjs").use { it.readBytes() }
                        PluginNative.start(bootstrap, source.fd, sink.fd, broker?.fd ?: -1)
                    } catch (_: Throwable) {
                        // No exception text, JavaScript source, settings or runtime stderr exits the service.
                        runCatching {
                            FileOutputStream(sink.fileDescriptor).write("{\"ok\":false,\"code\":\"unsupported\"}\n".toByteArray())
                        }
                    } finally { broker?.close() }
                }
            }
        }, "gim-plugin-node").start()
    }

    companion object {
        internal const val START = 1
        internal const val STOP = 2
    }
}
