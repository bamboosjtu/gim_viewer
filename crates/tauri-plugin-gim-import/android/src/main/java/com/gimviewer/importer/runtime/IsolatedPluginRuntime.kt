package com.gimviewer.importer.runtime

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.Bundle
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.ZipFile

/** The host owns pipes and cancellation. No plugin code or Node library runs in its process. */
class IsolatedPluginRuntime(context: Context) {
    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private var active: Invocation? = null
    private var destroyed = false
    private val unavailable by lazy { checkAvailability() }

    fun unavailableReason(): String? = unavailable

    private fun checkAvailability(): String? {
        // The application may run an ARM64-only APK using Android's advertised native bridge.
        if (!android.os.Process.is64Bit() || "arm64-v8a" !in Build.SUPPORTED_ABIS) return "当前进程未提供 ARM64 插件运行时"
        if (Os.sysconf(OsConstants._SC_PAGESIZE) != 4096L) return "当前设备页大小尚未通过插件运行时验证"
        val info = app.applicationInfo
        val libraries = mutableSetOf("libnode.so", "libgim_plugin_node.so", "libc++_shared.so")
        libraries.removeAll { File(info.nativeLibraryDir, it).isFile }
        val apks = listOf(info.sourceDir) + info.splitSourceDirs.orEmpty().toList()
        for (apk in apks) {
            if (libraries.isEmpty()) break
            runCatching { ZipFile(apk).use { zip -> libraries.removeAll { zip.getEntry("lib/arm64-v8a/$it") != null } } }
        }
        return if (libraries.isEmpty()) null else "当前安装包缺少插件运行时"
    }

    fun execute(id: String, payload: String, onResult: (String) -> Unit, onProgress: (Int) -> Unit = {},
                authorizedDomains: Set<String> = emptySet()) {
        main.post {
            active?.finish(failure("failed"))
            if (destroyed || unavailableReason() != null) {
                onResult(failure("unsupported"))
                return@post
            }
            if (payload.length > MAX_RUNTIME_BYTES) {
                onResult(failure("incomplete"))
                return@post
            }
            val run = Invocation(id, payload, onResult, onProgress, authorizedDomains.toSet())
            active = run
            run.bind()
        }
    }

    fun cancel(id: String) { main.post { active?.takeIf { it.id == id }?.finish(failure("failed")) } }
    fun destroy() { main.post { destroyed = true; active?.finish(failure("failed")) } }

    private inner class Invocation(
        val id: String, private val payload: String,
        private val onResult: (String) -> Unit, private val onProgress: (Int) -> Unit,
        authorizedDomains: Set<String>,
    ) : ServiceConnection {
        private var bound = false
        private var remote: Messenger? = null
        private var inputWriter: ParcelFileDescriptor? = null
        private var resultReader: ParcelFileDescriptor? = null
        private val broker = if (authorizedDomains.isEmpty()) null else HostHttpsBroker(authorizedDomains)
        private var brokerSocket: ParcelFileDescriptor? = null
        private val pagesRead = AtomicInteger()
        private val progressQueued = AtomicBoolean()
        private val timeout = Runnable { finish(failure("failed")) }

        fun bind() {
            val name = "p" + UUID.randomUUID().toString().replace("-", "")
            bound = runCatching {
                app.bindIsolatedService(Intent(app, IsolatedNodeService::class.java),
                    Context.BIND_AUTO_CREATE, name, app.mainExecutor, this)
            }.getOrDefault(false)
            if (bound) main.postDelayed(timeout, 15_000) else finish(failure("unsupported"))
        }

        override fun onServiceConnected(component: ComponentName, service: IBinder) {
            if (active !== this) return
            main.removeCallbacks(timeout)
            main.postDelayed(timeout, 900_000)
            try {
                remote = Messenger(service)
                val request = ParcelFileDescriptor.createPipe()
                inputWriter = request[1]
                request[0].use { read ->
                    val result = ParcelFileDescriptor.createPipe()
                    resultReader = result[0]
                    result[1].use { write ->
                        sendDescriptors(read, write)
                    }
                }
                runPipes(inputWriter!!, resultReader!!)
            } catch (_: Exception) { finish(failure("failed")) }
        }

        private fun sendDescriptors(input: ParcelFileDescriptor, output: ParcelFileDescriptor) {
            val message = Message.obtain(null, IsolatedNodeService.START).apply {
                data = Bundle().apply { putParcelable("input", input); putParcelable("output", output) }
            }
            val host = broker
            if (host == null) { remote!!.send(message); return }
            val socket = ParcelFileDescriptor.createSocketPair()
            brokerSocket = socket[0]
            socket[1].use { child ->
                message.data.putParcelable("broker", child)
                remote!!.send(message)
            }
            Thread({ runCatching { host.serve(socket[0]) } }, "gim-plugin-https").start()
        }

        private fun runPipes(write: ParcelFileDescriptor, read: ParcelFileDescriptor) {
            Thread({
                try {
                    val bytes = payload.toByteArray(Charsets.UTF_8)
                    if (bytes.size > MAX_RUNTIME_BYTES) {
                        main.post { finish(failure("incomplete")) }
                    } else {
                        ParcelFileDescriptor.AutoCloseOutputStream(write).use { it.write(bytes) }
                    }
                } catch (_: Exception) { main.post { finish(failure("failed")) } }
            }, "gim-plugin-input").start()
            Thread({
                val value = runCatching {
                    ParcelFileDescriptor.AutoCloseInputStream(read).use { stream ->
                        readRuntimeFrames(stream, ::publishProgress)
                    }
                }.getOrElse { failure("failed") }
                main.post { finish(value) }
            }, "gim-plugin-output").start()
        }

        private fun publishProgress(pages: Int) {
            if (pages <= pagesRead.get()) return
            pagesRead.set(pages)
            if (progressQueued.compareAndSet(false, true)) main.post {
                progressQueued.set(false)
                if (active === this) onProgress(pagesRead.get())
            }
        }

        fun finish(value: String) {
            if (active !== this) return
            active = null
            main.removeCallbacks(timeout)
            broker?.cancel()
            runCatching { remote?.send(Message.obtain(null, IsolatedNodeService.STOP)) }
            if (bound) runCatching { app.unbindService(this) }
            runCatching { inputWriter?.close() }
            runCatching { resultReader?.close() }
            runCatching { brokerSocket?.close() }
            onResult(value)
        }

        override fun onServiceDisconnected(component: ComponentName) = finish(failure("failed"))
        override fun onBindingDied(component: ComponentName) = finish(failure("failed"))
        override fun onNullBinding(component: ComponentName) = finish(failure("unsupported"))
    }
}
