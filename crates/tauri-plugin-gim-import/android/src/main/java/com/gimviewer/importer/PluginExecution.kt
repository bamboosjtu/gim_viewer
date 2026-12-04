package com.gimviewer.importer

import android.app.Activity
import app.tauri.annotation.InvokeArg
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import com.gimviewer.importer.runtime.IsolatedPluginRuntime
import org.json.JSONObject
import java.util.UUID

@InvokeArg class PluginRunArgs {
    var installationId = ""
    var revision: Long = 0
    var token = ""
    var sourceSha256: String? = null
    var sourceGeneration: Long? = null
    var payload = ""
    var progress: Channel? = null
    var authorizedDomains: Array<String> = emptyArray()
}

/** Keeps cancellation and result delivery scoped to one invocation across the JNI boundary. */
internal class PluginExecution(activity: Activity, private val secrets: PluginSecurity) {
    private val runtime = IsolatedPluginRuntime(activity)
    private data class Run(
        val id: String,
        val revision: Long,
        val sourceSha256: String?,
        val sourceGeneration: Long?,
        var invoke: Invoke? = null,
    )
    private val requests = mutableMapOf<String,Run>()

    fun availability(invoke: Invoke) {
        invoke.resolve(JSObject().put("reason", runtime.unavailableReason() ?: JSONObject.NULL).put("https", true))
    }

    @Synchronized fun reserve(invoke: Invoke) {
        val args = invoke.parseArgs(PluginRunArgs::class.java)
        stop { _, run -> run.id == args.installationId }
        val token = UUID.randomUUID().toString()
        requests[token] = Run(args.installationId, args.revision, args.sourceSha256, args.sourceGeneration)
        invoke.resolve(JSObject().put("token", token))
    }

    @Synchronized fun execute(invoke: Invoke) {
        val args = invoke.parseArgs(PluginRunArgs::class.java)
        val run = requests[args.token]
        if (run == null || run.id != args.installationId || run.revision != args.revision ||
            run.sourceSha256 != args.sourceSha256 || run.sourceGeneration != args.sourceGeneration ||
            run.invoke != null) {
            invoke.reject("插件请求已失效", "SESSION_SUPERSEDED")
            return
        }
        run.invoke = invoke
        try {
            val data = JSONObject(args.payload)
            val sealedFields = data.getJSONArray("protectedSettings")
            for (i in 0 until sealedFields.length()) {
                val item = sealedFields.getJSONObject(i)
                data.getJSONObject("settings").getJSONObject(item.getString("scope")).put(
                    item.getString("key"), secrets.open(item.getString("binding"),item.getString("sealed"))
                )
            }
            data.remove("protectedSettings")
            runtime.execute(args.token, data.toString(), { reply ->
                synchronized(this) {
                    if (requests.remove(args.token) === run) invoke.resolve(JSObject().put("reply",reply))
                }
            }, { pages ->
                synchronized(this) {
                    if (requests[args.token] === run && pages > 0) args.progress?.send(JSObject().put("pages",pages))
                }
            }, args.authorizedDomains.toSet())
        } catch (_: Exception) {
            requests.remove(args.token)
            invoke.reject("插件运行失败", "OPERATION_FAILED")
        }
    }

    @Synchronized fun cancel(invoke: Invoke) {
        val args = invoke.parseArgs(PluginRunArgs::class.java)
        if(args.installationId.isEmpty() && args.sourceSha256 != null) {
            stop { _, run -> run.sourceSha256 == args.sourceSha256 }
        } else {
            stop { token, run -> run.id == args.installationId && (args.token.isEmpty() || token == args.token) }
        }
        invoke.resolve(JSObject())
    }

    private fun stop(match: (String, Run)->Boolean) {
        for ((token, run) in requests.filter { match(it.key,it.value) }) {
            requests.remove(token)
            runtime.cancel(token)
            run.invoke?.reject("插件请求已取消", "CANCELLED")
        }
    }

    @Synchronized fun destroy() { stop { _,_ -> true }; runtime.destroy() }
}
