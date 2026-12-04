package com.gimviewer.importer.runtime

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class HostHttpsBrokerTest {
    @Test fun explicitGrantAndHeaderPolicy() {
        val broker = HostHttpsBroker(setOf("service.example"))
        val signed = broker.authorizedRequest("https://service.example/read", "POST", mapOf("Content-Type" to "application/json"), "{}".toByteArray())
        assertEquals("service.example", signed.url.host)
        for (url in listOf("https://other.example/a","http://service.example/a","https://service.example:4443/a",
                "https://service.example.other.example/a","https://user@service.example/a","https://127.0.0.1/a")) {
            assertTrue(runCatching { broker.authorizedRequest(url,"GET",emptyMap(),byteArrayOf()) }.isFailure)
        }
        for (key in listOf("Host","Proxy-Authorization","Connection","Transfer-Encoding")) {
            assertTrue(runCatching { broker.authorizedRequest("https://service.example","GET",mapOf(key to "bad"),byteArrayOf()) }.isFailure)
        }
        assertTrue(runCatching { broker.authorizedRequest("https://service.example","PUT",emptyMap(),byteArrayOf()) }.isFailure)
    }

    @Test fun boundedRepliesAndCancellationUseOnlyAuthorizedTransport() {
        var calls = 0
        var body = "fixture".toByteArray()
        val transport = OkHttpClient.Builder().addInterceptor { chain ->
            calls++
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(302).message("Found").header("Location","https://other.example")
                .body(body.toResponseBody()).build()
        }.build()
        val broker = HostHttpsBroker(setOf("service.example"), transport)
        val response = broker.fetch("https://service.example/notes","GET",emptyMap(),byteArrayOf())
        assertEquals(302,response.status)
        assertEquals("fixture",String(response.body))
        assertEquals(listOf("https://other.example"),response.headers["location"])
        assertEquals(1,calls)
        body = ByteArray(2 * 1024 * 1024 + 1)
        assertTrue(runCatching { broker.fetch("https://service.example/notes","GET",emptyMap(),byteArrayOf()) }.isFailure)
        broker.cancel()
        assertTrue(runCatching { broker.fetch("https://service.example/notes","GET",emptyMap(),byteArrayOf()) }.isFailure)
        assertEquals(2,calls)
    }
}
