package com.anzhiyu.yuyucode.kit.remote

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import java.io.IOException
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * 验证切网快速验证、慢 ping 路径比较 2 分钟冷却与仅蜂窝私网直连过滤（对齐 ios#330 与 connection.md）：
 * 1. `PathTimes.slowCompareDelayMs` 2 分钟冷却计算；
 * 2. `isPrivateDirectHost` / `filterDirectAddresses` 全面过滤私网/局域网地址并保留公网直连地址；
 * 3. `RemoteChannel` 握手 `hello.features` 声明 `tool-output-append`；
 * 4. 仅蜂窝模式下跳过私网直连地址、仅拨公网地址；
 * 5. 慢 ping 触发路径比较遵守冷却间隔，而主动切网 `networkChanged()` 不受冷却限制立刻比较；
 * 6. `AsideConnection.verifyFast` 在切网后按短保活（2s + 3s）快速探测并放下无响应的待命连接。
 */
class PathCompareCooldownAndFilterTest {

    private val testClient = ClientInfo(kind = "android", version = "0.0.11", platform = "android 15")

    private suspend fun acceptHostHandshake(
        serverTransport: Transport,
        hostKey: NoiseKeyPair,
    ): NoiseChannel {
        val hs = NoiseHandshake(
            pattern = NoisePattern.IK,
            role = NoiseHandshake.Role.Responder { true },
            staticKey = hostKey,
        )
        hs.readMessage(serverTransport.receive())
        serverTransport.send(hs.writeMessage())
        return NoiseChannel(hs.split())
    }

    private fun sendJson(transport: Transport, channel: NoiseChannel, payload: JsonObject) {
        for (frame in channel.seal(NoiseChannel.Message.Json(payload))) {
            transport.send(frame)
        }
    }

    private fun welcomeJson(
        addresses: List<DirectAddress> = emptyList(),
        resumeToken: String = "tok_1",
        features: List<String> = listOf(STANDBY_FEATURE),
    ): JsonObject {
        val map = LinkedHashMap<String, JsonElement>()
        map["type"] = JsonPrimitive("welcome")
        map["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
        map["host"] = jsonObj("name" to "Test Mac", "platform" to "darwin", "version" to "0.1.33")
        map["features"] = JsonArray(features.map { JsonPrimitive(it) })
        map["terminal"] = JsonPrimitive(true)
        map["addresses"] = JsonArray(addresses.map { jsonObj("host" to it.host, "port" to it.port) })
        map["resume"] = JsonPrimitive(resumeToken)
        return JsonObject(map)
    }

    @Test
    fun `PathTimes 慢 ping 路径比较冷却严格遵守 2 分钟间隔`() {
        assertEquals(120_000L, PathTimes.SLOW_COMPARE_GAP_MS)
        // 首次从未比较过：立即可比
        assertEquals(0L, PathTimes.slowCompareDelayMs(lastCompareAtMs = null, nowMs = 10_000L))
        // 距离上次比较仅过去 30 秒：需再等 90 秒
        assertEquals(90_000L, PathTimes.slowCompareDelayMs(lastCompareAtMs = 10_000L, nowMs = 40_000L))
        // 刚好满 2 分钟：立即可比
        assertEquals(0L, PathTimes.slowCompareDelayMs(lastCompareAtMs = 10_000L, nowMs = 130_000L))
        // 超过 2 分钟：立即可比
        assertEquals(0L, PathTimes.slowCompareDelayMs(lastCompareAtMs = 10_000L, nowMs = 200_000L))
    }

    @Test
    fun `仅蜂窝网络过滤所有私网与局域网直连地址，同时保留公网 IP 与公网域名`() {
        val privateHosts = listOf(
            "10.0.0.5",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.42",
            "100.64.0.12",
            "100.127.255.1",
            "127.0.0.1",
            "169.254.10.20",
            "fd7a:115c:a1e0::1",
            "fc00::1234",
            "fe80::1%wlan0",
            "[fd00::5]",
            "::1",
            "::ffff:192.168.1.10",
            "localhost",
            "macbook.local",
        )
        for (h in privateHosts) {
            assertTrue(isPrivateDirectHost(h), "应识别为私网/局域网地址: $h")
        }

        val publicHosts = listOf(
            "203.0.113.10",
            "8.8.8.8",
            "172.15.0.1",
            "172.32.0.1",
            "100.63.255.255",
            "100.128.0.1",
            "2001:db8::1",
            "frp.example.com",
            "studio.my-host.net",
        )
        for (h in publicHosts) {
            assertFalse(isPrivateDirectHost(h), "不应误判公网地址为私网: $h")
        }

        val mixed = listOf(
            DirectAddress("192.168.1.20", 42420),
            DirectAddress("10.0.0.8", 42420),
            DirectAddress("frp.example.com", 42420),
            DirectAddress("203.0.113.10", 42420),
        )
        // Wi-Fi/常规网络下保留全部地址
        assertEquals(mixed, filterDirectAddresses(mixed, cellularOnly = false))
        // 仅蜂窝网络下跳过私网直连，只保留公网地址
        assertEquals(
            listOf(DirectAddress("frp.example.com", 42420), DirectAddress("203.0.113.10", 42420)),
            filterDirectAddresses(mixed, cellularOnly = true),
        )
    }

    @Test
    fun `RemoteChannel 握手声明 tool-output-append 且仅蜂窝模式下跳过私网直连地址`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val lanAddr = DirectAddress("192.168.1.88", 42420)
        val publicAddr = DirectAddress("203.0.113.88", 42420)
        val host = KnownHost(
            name = "Test Mac",
            publicKey = hostKey.publicKey,
            addresses = listOf(lanAddr, publicAddr),
            platform = "darwin",
            version = "0.1.33",
        )

        val dialedAddresses = CopyOnWriteArrayList<DirectAddress>()
        val capturedFeatures = CompletableDeferred<List<String>>()
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(attemptMs = 2_000L, backoffMs = 50L),
            connect = { addr ->
                dialedAddresses.add(addr)
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        val ch = acceptHostHandshake(sMem, hostKey)
                        val hello = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                        val feats = (hello.value as JsonObject)["features"]!!.jsonArray.map { it.toString().trim('"') }
                        capturedFeatures.complete(feats)
                        sendJson(sMem, ch, welcomeJson(addresses = listOf(lanAddr, publicAddr)))
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            if (msg.value.str("type") == "ping") sendJson(sMem, ch, pongMessage())
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            // 预设仅蜂窝网络状态后再启动：绝不能拨号 192.168.1.88，只拨公网 203.0.113.88
            channel.setCellularOnly(true)
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }

            val feats = withTimeout(2_000L) { capturedFeatures.await() }
            assertTrue(TOOL_OUTPUT_APPEND_FEATURE in feats, "hello.features 必须声明 tool-output-append")
            assertEquals(listOf(publicAddr), dialedAddresses)
            assertEquals(HostReach.Direct(publicAddr), channel.reachState.value)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `慢 ping 路径比较遵守冷却，但主动 networkChanged 不受冷却限制立刻触发对比`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val primaryAddr = DirectAddress("203.0.113.10", 42420)
        val altAddr = DirectAddress("203.0.113.11", 42420)
        val host = KnownHost(
            name = "Test Mac",
            publicKey = hostKey.publicKey,
            addresses = listOf(primaryAddr, altAddr),
            platform = "darwin",
            version = "0.1.33",
        )

        val monoClock = AtomicLong(1_000L)
        val altProbeCount = AtomicInteger(0)
        val pingCount = AtomicInteger(0)
        val serverJobs = Collections.synchronizedList(mutableListOf<kotlinx.coroutines.Job>())

        val channel = RemoteChannel(
            host = host,
            client = testClient,
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(
                attemptMs = 2_000L,
                backoffMs = 50L,
                quietMs = 40L,
                answerMs = 180L,
                waitingQuietMs = 30L,
                waitingAnswerMs = 150L,
                probeMs = 400L,
                // 设置足够长的慢 ping 冷却，验证冷却期内慢 ping 不会立即重探，但主动切网立刻重探
                slowCompareGapMs = 60_000L,
            ),
            nowMonotonicMs = { monoClock.get() },
            connect = { addr ->
                if (addr == altAddr) {
                    altProbeCount.incrementAndGet()
                    throw IOException("alt busy")
                }
                val (cMem, sMem) = MemoryTransport.pair()
                val job = launch(Dispatchers.Default) {
                    try {
                        // 握手阶段推进 10ms，建立稳定非零初始 RTT 基准，避免首次正常 ping 误判变慢
                        monoClock.addAndGet(10L)
                        val ch = acceptHostHandshake(sMem, hostKey)
                        ch.open(sMem.receive())
                        sendJson(sMem, ch, welcomeJson(addresses = listOf(primaryAddr, altAddr), features = emptyList()))
                        while (true) {
                            val msg = ch.open(sMem.receive()) as NoiseChannel.Message.Json
                            if (msg.value.str("type") == "ping") {
                                val n = pingCount.incrementAndGet()
                                // 第 1 次 ping 正常（10ms 基准），第 2 次 ping 人为变慢（500ms > 2x 基准）
                                monoClock.addAndGet(if (n == 1) 10L else 500L)
                                sendJson(sMem, ch, pongMessage())
                            }
                        }
                    } catch (_: Throwable) {
                    }
                }
                serverJobs.add(job)
                cMem
            },
        )

        try {
            channel.start()
            withTimeout(3_000L) { channel.connectionState.first { it is ConnectionState.Online } }
            val probesAfterConnect = altProbeCount.get()

            // 先主动对比一次，建立 lastCompareAtMs（冷却计时开始）
            channel.comparePaths()
            val probesAfterFirstCompare = altProbeCount.get()
            assertTrue(probesAfterFirstCompare > probesAfterConnect)

            // 推进时钟触发第 1、2 次保活 ping（第 2 次慢 ping 超过 2 倍中位数），但仍在 60s 冷却期内
            monoClock.addAndGet(80L)
            withTimeout(2_000L) {
                while (pingCount.get() < 1) delay(10L)
            }
            // 留出 pong 读取更新 heardAtMs 的窗口后再推进下一次静默间隔
            delay(40L)
            monoClock.addAndGet(80L)
            withTimeout(2_000L) {
                while (pingCount.get() < 2) delay(10L)
            }
            // 给一点异步调度时间：因仍在 60s 冷却期内，不得触发新的 altAddr 探测
            delay(120L)
            assertEquals(probesAfterFirstCompare, altProbeCount.get(), "慢 ping 在冷却期内不得立刻重复对比路径")

            // 主动事件 networkChanged() 不受 2 分钟冷却限制，必须立刻触发候选路径对比
            channel.networkChanged(cellularOnly = false)
            withTimeout(2_000L) {
                while (altProbeCount.get() <= probesAfterFirstCompare) delay(15L)
            }
            assertTrue(altProbeCount.get() > probesAfterFirstCompare)
        } finally {
            channel.stop()
            serverJobs.forEach { it.cancel() }
        }
    }

    @Test
    fun `AsideConnection verifyFast 在切网后按短保活超时迅速放下无响应待命连接`(): Unit = runBlocking {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val (clientMem, serverMem) = MemoryTransport.pair()
        val handoff = HandoffTransport(clientMem)

        val serverDeferred = async(Dispatchers.Default) { acceptHostHandshake(serverMem, hostKey) }
        val hs = NoiseHandshake(
            pattern = NoisePattern.IK,
            role = NoiseHandshake.Role.Initiator(hostKey.publicKey),
            staticKey = deviceKey,
        )
        handoff.send(hs.writeMessage())
        hs.readMessage(handoff.receive())
        val clientChannel = NoiseChannel(hs.split())
        val serverChannel = serverDeferred.await()

        val monoClock = AtomicLong(1_000L)
        val standing = CompletableDeferred<Unit>()
        val ended = CompletableDeferred<Unit>()
        val aside = AsideConnection(
            transport = handoff,
            channel = clientChannel,
            reach = HostReach.Relay(Relay.MAIN, null),
            quietMs = 10_000L,
            answerMs = 5_000L,
            nowMs = { monoClock.get() },
        ) { _, event ->
            when (event) {
                AsideConnection.Event.StandingBy -> standing.complete(Unit)
                AsideConnection.Event.Ended -> ended.complete(Unit)
                is AsideConnection.Event.Rtt -> Unit
            }
        }

        try {
            sendJson(serverMem, serverChannel, jsonObj("type" to "standby"))
            withTimeout(2_000L) { standing.await() }
            assertTrue(aside.isStanding)

            // 模拟切网（已静默超过短保活 50ms，触发立即发 ping，并在 80ms 无回后放下，不等原 10s+5s）
            monoClock.addAndGet(100L)
            aside.verifyFast(fastQuietMs = 50L, fastAnswerMs = 80L)

            val pingFrame = withTimeout(2_000L) { serverMem.receive() }
            val pingMsg = serverChannel.open(pingFrame) as NoiseChannel.Message.Json
            assertEquals("ping", pingMsg.value.str("type"))

            // 不回 pong，推进单调时钟超过 80ms，待命连接应迅速关闭并触发 Ended
            monoClock.addAndGet(100L)
            withTimeout(2_000L) { ended.await() }
            assertFalse(aside.isOpen)
        } finally {
            aside.close()
            serverMem.close()
        }
    }
}
