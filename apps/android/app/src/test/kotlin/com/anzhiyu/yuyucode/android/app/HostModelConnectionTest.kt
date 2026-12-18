package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.MemoryTransport
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.NoiseHandshake
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.NoisePattern
import com.anzhiyu.yuyucode.kit.remote.PROTOCOL_VERSION
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.Transport
import com.anzhiyu.yuyucode.kit.remote.pongMessage
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.CoroutineContext

/** A [HostModel] shows what its connection says, however late the app gets to listen to it. */
class HostModelConnectionTest {

    private val computer = FakeComputer()
    private val main = BusyMain()
    private val channel = computer.channel()
    private val hosts = mutableListOf<HostModel>()

    @AfterEach
    fun stop() {
        hosts.forEach { it.stop() }
        channel.stop()
        computer.stop()
    }

    @Test
    fun `a computer that connects before the app listens shows as connected`(): Unit = runBlocking {
        channel.start()
        val host = model()
        computer.answering.complete(Unit)
        awaitWelcome(1)
        main.catchUp { computer.listsRead.get() >= 1 }

        assertConnected(host, refreshes = 1)
    }

    @Test
    fun `a computer connected before its model exists allows terminals`(): Unit = runBlocking {
        channel.start()
        computer.answering.complete(Unit)
        awaitWelcome(1)
        val host = model()
        main.catchUp { computer.listsRead.get() >= 1 }

        assertConnected(host, refreshes = 1)
    }

    @Test
    fun `a reconnection the app was too busy to see still refreshes the lists`(): Unit = runBlocking {
        channel.start()
        val host = model()
        main.catchUp()
        computer.answering.complete(Unit)
        awaitWelcome(1)
        main.catchUp { computer.listsRead.get() >= 1 }
        assertConnected(host, refreshes = 1)

        computer.drop()
        awaitWelcome(2)
        main.catchUp { computer.listsRead.get() >= 2 }

        assertConnected(host, refreshes = 2)
    }

    private fun model() = HostModel(
        knownHost = channel.host,
        channel = channel,
        deviceCache = null,
        dispatcher = main,
    ).also { hosts += it }

    private suspend fun awaitWelcome(count: Int) = withTimeout(10_000L) {
        while (computer.welcomes.get() < count || channel.connectionState.value !is ConnectionState.Online) delay(10L)
    }

    private fun assertConnected(host: HostModel, refreshes: Int) {
        val shown = host.state.value
        assertEquals(HostLinkVisual.Online, shown.linkVisual, "the app missed that the computer is connected")
        assertTrue(shown.terminalAllowed, "the app missed that terminals are allowed")
        assertEquals(refreshes.toLong(), shown.connectionEpoch, "new connections the app took up")
        assertEquals(refreshes, computer.listsRead.get(), "times the app read the sessions")
    }

    /** A main thread with other things to do: what it is handed waits for [catchUp]. */
    private class BusyMain : CoroutineDispatcher() {
        private val waiting = LinkedBlockingQueue<Runnable>()

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            waiting.add(block)
        }

        /** Runs what waits and what follows from it, until it is [done] and nothing comes for a while. */
        fun catchUp(done: () -> Boolean = { true }) {
            val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
            while (System.nanoTime() < deadline) {
                val next = waiting.poll(500L, TimeUnit.MILLISECONDS)
                if (next != null) next.run() else if (done()) return
            }
        }
    }

    /** A computer on the network that lets the phone in once [answering] completes. */
    private class FakeComputer {
        val answering = CompletableDeferred<Unit>()
        val welcomes = AtomicInteger()
        val listsRead = AtomicInteger()
        private val key = NoiseKeyPair.generate()
        private val phoneKey = NoiseKeyPair.generate()
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        @Volatile
        private var connected: Transport? = null

        fun channel() = RemoteChannel(
            host = KnownHost(
                name = "Studio",
                publicKey = key.publicKey,
                addresses = listOf(DirectAddress("203.0.113.7", 47821)),
            ),
            client = ClientInfo(kind = "android", version = "0.0.0", platform = "android 15"),
            deviceKey = { phoneKey },
            timing = RemoteChannel.Timing(backoffMs = 20L),
            connect = {
                answering.await()
                val (phoneEnd, computerEnd) = MemoryTransport.pair()
                connected = computerEnd
                scope.launch { runCatching { serve(computerEnd) } }
                phoneEnd
            },
        )

        fun drop() {
            connected?.close()
        }

        fun stop() = scope.cancel()

        private suspend fun serve(end: Transport) {
            val handshake = NoiseHandshake(
                pattern = NoisePattern.IK,
                role = NoiseHandshake.Role.Responder { true },
                staticKey = key,
            )
            handshake.readMessage(end.receive())
            end.send(handshake.writeMessage())
            val sealed = NoiseChannel(handshake.split())
            fun say(message: JsonObject) =
                sealed.seal(NoiseChannel.Message.Json(message)).forEach { end.send(it) }

            sealed.open(end.receive())
            say(
                jsonObj(
                    "type" to "welcome",
                    "protocol" to PROTOCOL_VERSION,
                    "host" to jsonObj("name" to "Studio", "platform" to "darwin", "version" to "0.2.0"),
                    "features" to JsonArray(emptyList()),
                    "terminal" to JsonPrimitive(true),
                    "addresses" to JsonArray(emptyList()),
                ),
            )
            welcomes.incrementAndGet()
            while (true) {
                val message = (sealed.open(end.receive()) as? NoiseChannel.Message.Json)?.value ?: continue
                when (message.str("type")) {
                    "ping" -> say(pongMessage())
                    "request" -> {
                        if (message.str("method") == "sessions.list") listsRead.incrementAndGet()
                        say(jsonObj("type" to "response", "id" to message.int("id"), "result" to JsonArray(emptyList())))
                    }
                }
            }
        }
    }
}
