package com.gimviewer.importer.runtime

import android.os.ParcelFileDescriptor
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.InputStream
import java.util.Base64
import java.util.Locale
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

private const val REQUEST_BODY_MAX = 1024 * 1024
private const val RESPONSE_BODY_MAX = 2 * 1024 * 1024
private const val REQUEST_FRAME_MAX = 2 * 1024 * 1024
private const val RESPONSE_FRAME_MAX = 4 * 1024 * 1024
private val INPUT_HEADERS = setOf("accept", "accept-language", "content-type", "authorization", "cookie", "if-none-match", "if-modified-since")
private val OUTPUT_HEADERS = setOf("content-type", "etag", "last-modified", "set-cookie", "retry-after", "location")
private class Denied : Exception()

/** Trust comes from the verified installation. Never use a domain supplied in plugin IPC as a grant. */
internal class HostHttpsBroker(domains: Set<String>, private val transport: Call.Factory = client) {
    private val grants = domains.map { it.lowercase(Locale.ROOT) }.toSet()
    private val stopped = AtomicBoolean()
    private val active = AtomicReference<Call?>()

    fun cancel() {
        stopped.set(true)
        active.getAndSet(null)?.cancel()
    }

    fun serve(descriptor: ParcelFileDescriptor) {
        withConnection { serveFrames(descriptor) }
    }

    // Keep the lease until the previous connection's broker has drained, including after cancellation.
    internal fun withConnection(block: () -> Unit) {
        connectionGate.withLock {
            if (!stopped.get()) block()
        }
    }

    private fun serveFrames(descriptor: ParcelFileDescriptor) {
        val writer = ParcelFileDescriptor.dup(descriptor.fileDescriptor)
        DataInputStream(ParcelFileDescriptor.AutoCloseInputStream(descriptor)).use { input ->
            DataOutputStream(ParcelFileDescriptor.AutoCloseOutputStream(writer)).use { output ->
                while (!stopped.get()) {
                    val length = input.readInt()
                    if (length !in 1..REQUEST_FRAME_MAX) return
                    val bytes = ByteArray(length)
                    input.readFully(bytes)
                    val result = try {
                        execute(JSONObject(String(bytes, Charsets.UTF_8)))
                    } catch (_: Denied) {
                        JSONObject().put("ok", false).put("code", "permission")
                    } catch (_: Exception) {
                        JSONObject().put("ok", false).put("code", "network")
                    }
                    val frame = result.toString().toByteArray(Charsets.UTF_8)
                    if (stopped.get() || frame.size > RESPONSE_FRAME_MAX) return
                    output.writeInt(frame.size)
                    output.write(frame)
                    output.flush()
                }
            }
        }
    }

    private fun execute(message: JSONObject): JSONObject {
        val headers = mutableMapOf<String, String>()
        val fields = message.optJSONObject("headers")
        fields?.keys()?.forEach { key -> headers[key] = fields.get(key) as? String ?: throw Denied() }
        val body = message.optString("body", "")
        if (body.length > (REQUEST_BODY_MAX + 2) / 3 * 4) throw Denied()
        val reply = fetch(message.getString("url"), message.getString("method"), headers, Base64.getDecoder().decode(body))
        return JSONObject().put("ok", true).put("status", reply.status).put("headers", JSONObject(reply.headers))
            .put("body", Base64.getEncoder().encodeToString(reply.body))
    }

    internal data class Reply(val status: Int, val headers: Map<String,List<String>>, val body: ByteArray)

    internal fun fetch(url: String, method: String, headers: Map<String,String>, data: ByteArray): Reply {
        val call = transport.newCall(authorizedRequest(url, method, headers, data))
        active.set(call)
        try {
            if (stopped.get()) { call.cancel(); throw Denied() }
            return call.execute().use { response ->
                val payload = response.body
                if (payload != null && payload.contentLength() > RESPONSE_BODY_MAX) throw Denied()
                val result = payload?.byteStream()?.let(::boundedResponse) ?: byteArrayOf()
                val responseHeaders = mutableMapOf<String,List<String>>()
                for (name in OUTPUT_HEADERS) {
                    val values = response.headers.values(name)
                    if (values.isNotEmpty()) responseHeaders[name] = values
                }
                Reply(response.code, responseHeaders, result)
            }
        } finally { active.compareAndSet(call, null) }
    }

    internal fun authorizedRequest(rawUrl: String, method: String, headers: Map<String,String>, body: ByteArray): Request {
        val url = rawUrl.toHttpUrlOrNull() ?: throw Denied()
        if (url.scheme != "https" || url.port != 443 || url.host !in grants ||
            url.host.contains(':') || url.host.all { it.isDigit() || it == '.' } ||
            url.encodedUsername.isNotEmpty() || url.encodedPassword.isNotEmpty() || url.encodedFragment != null)
            throw Denied()
        if (method !in setOf("GET", "POST") || (method == "GET" && body.isNotEmpty()) ||
            body.size > REQUEST_BODY_MAX || headers.size > INPUT_HEADERS.size) throw Denied()
        val builder = Request.Builder().url(url)
        for ((key, value) in headers) {
            if (key.lowercase(Locale.ROOT) !in INPUT_HEADERS || value.length > 8192) throw Denied()
            builder.header(key, value)
        }
        return if (method == "POST") builder.post(body.toRequestBody()).build() else builder.get().build()
    }

    private fun boundedResponse(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val chunk = ByteArray(8192)
        while (true) {
            val count = input.read(chunk)
            if (count < 0) return out.toByteArray()
            if (out.size() + count > RESPONSE_BODY_MAX) throw Denied()
            out.write(chunk, 0, count)
        }
    }

    companion object {
        private val connectionGate = ReentrantLock(true)
        // No shared app/browser cookie jar, ambient origin credentials, redirects or automatic retries.
        private val client = OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES).followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS).callTimeout(30, TimeUnit.SECONDS).build()
    }
}
