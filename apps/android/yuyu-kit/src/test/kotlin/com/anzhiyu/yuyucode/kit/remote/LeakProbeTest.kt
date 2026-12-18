package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.core.jsonObj
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.random.Random

class LeakProbeTest {
    private class Socket(private val mem: MemoryTransport) : RelaySocket {
        private var told = false
        override suspend fun open() = Unit
        override fun send(message: RelaySocketMessage) {
            if (message is RelaySocketMessage.Data) mem.send(message.data)
        }
        override suspend fun receive(): RelaySocketMessage {
            if (!told) {
                told = true
                return RelaySocketMessage.Text("""{"type":"joined"}""")
            }
            return try {
                RelaySocketMessage.Data(mem.receive())
            } catch (_: Throwable) {
                throw RelaySocketClosedException(1000)
            }
        }
        override suspend fun drained(below: Int) = mem.drained(below)
        override fun close() = mem.close()
    }

    private fun <T> busy(work: () -> T): T {
        val on = AtomicBoolean(true)
        val threads = List(Runtime.getRuntime().availableProcessors() * 2) {
            Thread { while (on.get()) Math.sin(it.toDouble()) }.apply { isDaemon = true; start() }
        }
        try {
            return work()
        } finally {
            on.set(false)
            threads.forEach { it.join() }
        }
    }

    /** Runs the race many times; says which paths were left open a while after stop(). */
    private fun race(rounds: Int, welcomes: Boolean, relayToo: Boolean): String {
        val dir = Files.createTempDirectory("probe").toFile()
        val left = ConcurrentLinkedQueue<String>()
        val opened = ConcurrentLinkedQueue<String>()
        val everyone = ConcurrentLinkedQueue<Pair<String, MemoryTransport>>()
        runBlocking(Dispatchers.Default) {
            val hosts = CoroutineScope(SupervisorJob() + Dispatchers.Default)
            repeat(rounds) { round ->
                val hostKey = NoiseKeyPair.generate()
                val deviceKey = NoiseKeyPair.generate()
                val clients = ConcurrentLinkedQueue<Pair<String, MemoryTransport>>()
                val reached = CountDownLatch(1)
                fun serve(end: MemoryTransport) = hosts.launch {
                    try {
                        val hs = NoiseHandshake(NoisePattern.IK, NoiseHandshake.Role.Responder { true }, hostKey)
                        hs.readMessage(end.receive())
                        end.send(hs.writeMessage())
                        val ch = NoiseChannel(hs.split())
                        if (welcomes) {
                            ch.open(end.receive())
                            val frames = ch.seal(
                                NoiseChannel.Message.Json(
                                    jsonObj(
                                        "type" to "welcome",
                                        "protocol" to 4,
                                        "host" to jsonObj("name" to "Mac", "platform" to "darwin", "version" to "0.1.25"),
                                        "features" to JsonArray(emptyList()),
                                        "terminal" to false,
                                        "device" to jsonObj("id" to "dev", "name" to "Pixel"),
                                    ),
                                ),
                            )
                            frames.forEach { end.send(it) }
                        }
                        reached.countDown()
                        while (true) end.receive()
                    } catch (_: Throwable) {
                    }
                }
                val channel = RemoteChannel(
                    host = KnownHost(
                        name = "Mac",
                        publicKey = hostKey.publicKey,
                        addresses = listOf(DirectAddress("127.0.0.1", 47821)),
                        relay = if (relayToo) HostRelay(Relay.hostId(ByteArray(32) { 0x66 }), listOf(Relay.MAIN)) else null,
                    ),
                    client = ClientInfo(version = "0.0.8", platform = "android"),
                    deviceKey = { deviceKey },
                    store = KnownHostStore(java.io.File(dir, "$round.json")),
                    relay = RemoteChannel.RelayAccess(
                        main = Relay.MAIN,
                        token = { "tok" },
                        allowed = { true },
                        staggerMs = 10L,
                        open = { _, _ ->
                            val (client, host) = MemoryTransport.pair()
                            clients.add("relay" to client)
                            serve(host)
                            Socket(client)
                        },
                    ),
                    timing = RemoteChannel.Timing(attemptMs = 5_000L),
                ) { _ ->
                    val (client, host) = MemoryTransport.pair()
                    clients.add("direct" to client)
                    serve(host)
                    client
                }
                channel.start()
                if (!reached.await(15, TimeUnit.SECONDS)) left.add("no handshake")
                if (welcomes) {
                    val until = System.nanoTime() + Random.nextLong(400_000L)
                    while (System.nanoTime() < until) Unit
                } else {
                    delay(20)
                }
                channel.stop()
                everyone.addAll(clients)
            }
            // Every connection has had at least this long to be closed since its stop().
            delay(10_000)
            everyone.forEach { (path, client) ->
                opened.add(path)
                if (!client.isClosed) left.add(path)
            }
            hosts.cancel()
        }
        dir.deleteRecursively()
        return "PROBE rounds=$rounds opened=${opened.groupingBy { it }.eachCount()} leftOpen=${left.groupingBy { it }.eachCount()}"
    }

    @Test
    fun `stopped after the handshake, quiet`() {
        fail<Unit>(race(1_500, welcomes = false, relayToo = true))
    }

    @Test
    fun `stopped after the handshake, busy`() {
        fail<Unit>(busy { race(1_500, welcomes = false, relayToo = true) })
    }

    @Test
    fun `stopped at the welcome, quiet`() {
        fail<Unit>(race(6_000, welcomes = true, relayToo = false))
    }

    @Test
    fun `stopped at the welcome, busy`() {
        fail<Unit>(busy { race(3_000, welcomes = true, relayToo = false) })
    }
}
