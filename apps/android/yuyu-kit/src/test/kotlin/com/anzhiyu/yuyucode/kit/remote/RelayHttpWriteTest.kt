package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.time.ZoneOffset
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class RelayHttpWriteTest {
    @Test
    fun `a list or report must not send headers after the login changed`() = runBlocking {
        for (path in listOf(Relay.REGIONS_PATH, Relay.REPORTS_PATH)) verifyWrite(path, changeLogin = true)
    }

    @Test
    fun `a list or report sends the renewal and refuses only the credential written`() = runBlocking {
        for (path in listOf(Relay.REGIONS_PATH, Relay.REPORTS_PATH)) verifyWrite(path, changeLogin = false)
    }

    private suspend fun verifyWrite(path: String, changeLogin: Boolean) = coroutineScope {
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            server.soTimeout = 4_000
            val peer = async(Dispatchers.IO) {
                server.accept().use { socket ->
                    socket.soTimeout = 4_000
                    val input = socket.getInputStream().bufferedReader()
                    val headers = generateSequence { input.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                    if (headers.isNotEmpty()) {
                        val length = headers.firstOrNull { it.startsWith("Content-Length:", true) }
                            ?.substringAfter(':')?.trim()?.toInt() ?: 0
                        repeat(length) { input.read() }
                        val status = if (path == Relay.REPORTS_PATH) 403 else 401
                        socket.getOutputStream().write(
                            "HTTP/1.1 $status Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray(),
                        )
                    }
                    headers
                }
            }
            val clock = AtomicLong(20_000L * 86_400_000L - 60_000L)
            val session = AtomicLong(1L)
            val issued = AtomicInteger()
            lateinit var service: RelayRegionService
            suspend fun renew() {
                clock.addAndGet(3_100_000L)
                service.token()
            }
            service = RelayRegionService(
                main = Relay.MAIN, accessToken = { "access" }, accountSession = session::get,
                nowMs = clock::get, zone = ZoneOffset.UTC, timing = RelayRegionService.Timing(firstReportMs = 0L),
                exchangeRelayToken = { RelayToken("kr1.${issued.incrementAndGet()}", clock.get() + 3_600_000L) },
                fetcher = AccountHttpFetcher { req ->
                    when {
                        req.url.endsWith(Relay.INFO_PATH) -> AccountHttpResponse(
                            200, """{"relay":"kettu","features":["relay-tokens","regions","reports"]}""".toByteArray(),
                        )
                        req.url.endsWith(path) -> {
                            if (changeLogin) session.incrementAndGet() else renew()
                            val local = req.copy(url = "http://127.0.0.1:${server.localPort}$path")
                            val reply = RelayRegionService.defaultFetcher.fetch(local)
                            if (!changeLogin) renew()
                            reply
                        }
                        else -> AccountHttpResponse(503, byteArrayOf())
                    }
                },
            )
            try {
                service.setActive(true)
                assertEquals("kr1.1", service.token())
                service.dialed(Relay.MAIN, RelayAttempt.JOINED, official = true)
                clock.addAndGet(120_000L)
                service.setForeground(true)
                val headers = peer.await()
                if (changeLogin) {
                    assertTrue(headers.isEmpty(), path)
                } else {
                    assertTrue("Authorization: Bearer kr1.2" in headers, path)
                    val generation = service.dialGeneration()
                    withTimeout(3_000) {
                        while (service.dialCurrent(generation, "kr1.2")) delay(5)
                    }
                    assertTrue(service.dialCurrent(generation, "kr1.1"))
                    assertEquals("kr1.3", service.token())
                }
            } finally {
                service.close()
            }
        }
    }
}
