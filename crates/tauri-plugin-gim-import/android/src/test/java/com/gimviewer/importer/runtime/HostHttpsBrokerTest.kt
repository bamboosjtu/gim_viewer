package com.gimviewer.importer.runtime

import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit.MILLISECONDS
import java.util.concurrent.TimeUnit.SECONDS
import java.util.concurrent.TimeoutException

class HostHttpsBrokerTest {
    @Test fun nextBrokerWaitsForPreviousConnectionToDrainAfterCancellation() {
        val first = HostHttpsBroker(setOf("service.example"))
        val second = HostHttpsBroker(setOf("service.example"))
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val offered = CountDownLatch(1)
        val workers = Executors.newFixedThreadPool(2)
        try {
            val previous = workers.submit {
                first.withConnection {
                    entered.countDown()
                    check(release.await(5, SECONDS))
                }
            }
            assertTrue(entered.await(5, SECONDS))
            first.cancel()
            val next = workers.submit {
                offered.countDown()
                second.withConnection { assertEquals(0L, release.count) }
            }
            assertTrue(offered.await(5, SECONDS))
            assertTrue(runCatching { next.get(150, MILLISECONDS) }.exceptionOrNull() is TimeoutException)
            release.countDown()
            previous.get(5, SECONDS)
            next.get(5, SECONDS)
        } finally {
            release.countDown()
            workers.shutdownNow()
        }
    }

    @Test fun explicitGrantAndHeaderPolicy() {
        val broker = HostHttpsBroker(setOf("service.example"))
        val signed = broker.authorizedRequest(
            "https://service.example/read", "POST",
            mapOf("Content-Type" to "application/json", "cis-random-key" to "cipher", "userTicket" to "null"),
            "{}".toByteArray(),
        )
        assertEquals("service.example", signed.url.host)
        assertEquals("cipher", signed.header("cis-random-key"))
        assertEquals("null", signed.header("userTicket"))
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
                .header("cis-token","session-token").header("Connection","keep-alive")
                .body(body.toResponseBody()).build()
        }.build()
        val broker = HostHttpsBroker(setOf("service.example"), transport)
        val response = broker.fetch("https://service.example/notes","GET",emptyMap(),byteArrayOf())
        assertEquals(302,response.status)
        assertEquals("fixture",String(response.body))
        assertEquals(listOf("https://other.example"),response.headers["location"])
        assertEquals(listOf("session-token"),response.headers["cis-token"])
        assertNull(response.headers["connection"])
        assertEquals(1,calls)
        body = ByteArray(2 * 1024 * 1024 + 1)
        assertTrue(runCatching { broker.fetch("https://service.example/notes","GET",emptyMap(),byteArrayOf()) }.isFailure)
        broker.cancel()
        assertTrue(runCatching { broker.fetch("https://service.example/notes","GET",emptyMap(),byteArrayOf()) }.isFailure)
        assertEquals(2,calls)
    }
}
