package com.gimviewer.importer.runtime

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream

internal const val MAX_RUNTIME_BYTES = 32 * 1024 * 1024
internal fun failure(code: String): String = JSONObject().put("ok", false).put("code", code).toString()

private val errorCodes = setOf("authentication", "permission", "network", "incomplete", "unsupported", "failed")

/** Consume progress frames and one terminal response without buffering unbounded lines. */
internal fun readRuntimeFrames(input: InputStream, onProgress: (Int) -> Unit): String {
    val chunk = ByteArray(8192)
    val line = ByteArrayOutputStream()
    var total = 0
    while (true) {
        val read = input.read(chunk)
        if (read < 0) return failure("failed")
        total += read
        if (total > MAX_RUNTIME_BYTES) return failure("incomplete")
        var start = 0
        for (i in 0 until read) {
            if (chunk[i] != 10.toByte()) continue
            line.write(chunk, start, i - start)
            val frame = JSONObject(line.toString("UTF-8"))
            if (frame.opt("ok") == true) {
                val rows = frame.opt("rows") as? JSONArray ?: return failure("incomplete")
                return JSONObject().put("ok", true).put("rows", rows).toString()
            }
            if (frame.opt("ok") == false) {
                val code = frame.optString("code")
                return failure(if (code in errorCodes) code else "failed")
            }
            val page = frame.opt("pages") as? Int ?: return failure("failed")
            if (page <= 0) return failure("failed")
            onProgress(page)
            line.reset()
            start = i + 1
        }
        line.write(chunk, start, read - start)
    }
}
