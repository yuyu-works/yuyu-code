package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.jsonObjNullable
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.GenUiCardKey
import com.anzhiyu.yuyucode.kit.model.GenUiStatus
import com.anzhiyu.yuyucode.kit.model.GenUiValue
import com.anzhiyu.yuyucode.kit.model.HostAppIssue
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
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
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.Transport
import com.anzhiyu.yuyucode.kit.remote.pongMessage
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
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
    fun boardWaitsOnlyForTheFirstForegroundRound() {
        val host = model()
        host.onEnterBackground()
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
        host.handleChannelMessage(ChannelMessage.Waiting(2, 0L))
        assertEquals(false, host.state.value.boardRoundPending)
        host.onEnterForeground()
        assertEquals(true, host.state.value.boardRoundPending)
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
        assertEquals(true, host.state.value.boardRoundPending)
        host.handleChannelMessage(ChannelMessage.Waiting(2, 0L))
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
        assertEquals(false, host.state.value.boardRoundPending)
    }

    @Test
    fun resumeAfterFailureReadsTheMissingList(): Unit = runBlocking {
        val host = connected()
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Failed()))
        host.handleChannelMessage(ChannelMessage.Resumed)
        host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        assertTrue(host.state.value.sessionListPending)
        main.catchUp { computer.listsRead.get() >= 2 && !host.sessionsPending }
        assertEquals(2, computer.listsRead.get())
        assertEquals(false, host.state.value.sessionListPending)
    }

    /** A computer on the same network answers before the main thread gets to what the model queued. */
    @Test
    fun `shows a connection that settled before the model's coroutines ran`() = runBlocking {
        val deviceKey = NoiseKeyPair.generate()
        val known = KnownHost(
            name = "Desk",
            publicKey = NoiseKeyPair.generate().publicKey,
            addresses = listOf(DirectAddress("192.0.2.1", 42420)),
        )
        val remote = RemoteChannel(
            host = known,
            client = ClientInfo(version = "0.0.39"),
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(attemptMs = 200L, backoffMs = 60_000L, maxBackoffMs = 60_000L),
            connect = { throw IOException("refused") },
        )
        val host = HostModel(known, remote, null, null, dispatcher = main)
        try {
            remote.start()
            withTimeout(5_000) { remote.connectionState.first { it is ConnectionState.Reconnecting } }
            // The channel publishes its state before it queues the message the model consumes.
            main.catchUp { host.state.value.linkVisual == HostLinkVisual.Reconnecting }
            assertEquals(HostLinkVisual.Reconnecting, host.state.value.linkVisual)
        } finally {
            host.stop()
        }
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
    fun `a detached card reads edits from the computer before retrying its draft`(): Unit = runBlocking {
        channel.start()
        val host = model()
        main.catchUp()
        val key = GenUiCardKey(host.id, "session", "card")
        val card = host.genUiDrafts.open(key, mapOf("b" to GenUiValue.of("old")), GenUiStatus.WAITING)
        card.attach()
        card.editField("a", GenUiValue.of("phone"))
        card.beginTerminalAction()
        card.dispose()
        card.endTerminalAction(succeeded = false)
        assertTrue(host.genUiDrafts.hasOwedSave(key))

        computer.answering.complete(Unit)
        awaitWelcome(1)
        main.catchUp { computer.savedCards.isNotEmpty() }
        assertEquals(listOf(jsonObj("a" to "phone", "b" to "computer")), computer.savedCards)
        assertEquals(GenUiValue.of("computer"), card.currentDraft()["b"])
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
    fun `a subscription replay queued before pairing finishes reaches the registered host once`() = runBlocking {
        val replay = jsonObj("type" to "attention", "attention" to jsonObj("kind" to "subscription-expiry", "away" to true))
        channel.start()
        computer.answering.complete(Unit)
        awaitWelcome(1)
        computer.reportEvent(replay)
        withTimeout(5_000L) { channel.request("probe") }

        val host = model()
        val events = mutableListOf<JsonElement>()
        host.observeSubscriptionAlerts { source, event ->
            assertTrue(source === host && source.isOnline)
            events.add(event)
        }
        main.catchUp { computer.listsRead.get() >= 1 }
        assertEquals(listOf(replay), events)

        computer.reportEvent(jsonObj("type" to "attention", "attention" to jsonObj("kind" to "turn-ended")))
        computer.reportEvent(replay)
        withTimeout(5_000L) { channel.request("probe") }
        main.catchUp()
        assertEquals(listOf(replay, replay), events)
    }

    @Test
    fun `a replay after a computer upgrade refreshes a missing expiry choice but respects explicit off`() = runBlocking {
        val host = connected()
        main.catchUp { !host.cachedNotificationChoices.details }
        val original = host.cachedNotificationChoices
        assertEquals(false, original.details)
        assertNull(original.subscriptionExpiry)
        assertEquals(1, computer.notificationReads.get())

        computer.subscriptionExpiry = true
        computer.drop()
        awaitWelcome(2)
        main.catchUp { computer.listsRead.get() >= 2 }
        assertEquals(original, host.notificationChoices())
        assertEquals(1, computer.notificationReads.get())
        repeat(2) { assertEquals(original.copy(subscriptionExpiry = true), host.subscriptionChoices()) }
        assertEquals(2, computer.notificationReads.get())

        host.rememberNotificationChoices(original.copy(subscriptionExpiry = false))
        computer.drop()
        awaitWelcome(3)
        main.catchUp { computer.listsRead.get() >= 3 }
        assertEquals(false, host.subscriptionChoices().subscriptionExpiry)
        assertEquals(2, computer.notificationReads.get())
    }

    @Test
    fun `app issues follow the connection even when the model starts late`(): Unit = runBlocking {
        suspend fun report(issue: String?) {
            computer.reportAppIssue(issue)
            // The reply follows the event on the same wire, even while the main thread is busy.
            withTimeout(5_000L) { channel.request("probe") }
        }

        channel.start()
        computer.answering.complete(Unit)
        awaitWelcome(1)
        report("suspended")
        val host = model()
        main.catchUp { computer.listsRead.get() >= 1 }
        assertConnected(host, refreshes = 1)
        assertEquals(HostAppIssue.SUSPENDED, host.state.value.appIssue)

        report("unresponsive")
        main.catchUp()
        assertEquals(HostAppIssue.UNRESPONSIVE, host.state.value.appIssue)
        report(null)
        main.catchUp()
        assertNull(host.state.value.appIssue)

        // Let the old issue and a fresh connection queue up together.
        report("suspended")
        computer.drop()
        awaitWelcome(2)
        main.catchUp { computer.listsRead.get() >= 2 }
        assertConnected(host, refreshes = 2)
        assertNull(host.state.value.appIssue)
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

    @Test
    fun `a connected computer takes its new name, and names given on it later show here`(): Unit = runBlocking {
        val host = connected()
        channel.setDisplayName("Desk")

        assertEquals(ComputerRename.Computer, host.renameComputer("Office"))
        main.catchUp()
        assertEquals(listOf("Office"), computer.names)
        assertEquals("Office", host.state.value.name)
        assertNull(channel.host.displayName, "a name kept only here would hide the computer's own")

        computer.renameItself("Kitchen")
        main.catchUp { host.state.value.name == "Kitchen" }
        assertEquals("Kitchen", host.state.value.name)
    }

    @Test
    fun `a computer that refuses its new name keeps the old one and says why`(): Unit = runBlocking {
        val host = connected()
        channel.setDisplayName("Desk")
        computer.refusal = "The name is taken"

        val failure = runCatching { host.renameComputer("Office") }.exceptionOrNull()
        main.catchUp()
        assertEquals("The name is taken", failure?.message)
        assertEquals("Desk", host.state.value.name)
        assertEquals("Desk", channel.host.displayName)
    }

    @Test
    fun `a computer that is not connected gets its new name only here`(): Unit = runBlocking {
        channel.start()
        val host = model()
        main.catchUp()

        assertEquals(ComputerRename.ThisDevice, host.renameComputer("Office"))
        main.catchUp()
        assertEquals("Office", host.state.value.name)

        computer.answering.complete(Unit)
        awaitWelcome(1)
        main.catchUp { computer.listsRead.get() >= 1 }
        assertEquals("Office", host.state.value.name, "the name kept here survives connecting")
        assertEquals("Studio", channel.host.name)
        assertEquals(emptyList<String>(), computer.names)
    }

    private suspend fun connected(): HostModel {
        channel.start()
        val host = model()
        computer.answering.complete(Unit)
        awaitWelcome(1)
        main.catchUp { computer.listsRead.get() >= 1 }
        return host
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
        val notificationReads = AtomicInteger()
        val savedCards = CopyOnWriteArrayList<JsonObject>()
        @Volatile
        var subscriptionExpiry: Boolean? = null
        private val key = NoiseKeyPair.generate()
        private val phoneKey = NoiseKeyPair.generate()
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /** The names the computer was asked to take. */
        val names = CopyOnWriteArrayList<String>()

        /** Why the computer refuses a new name, or null when it takes it. */
        @Volatile
        var refusal: String? = null

        @Volatile
        private var connected: Transport? = null

        @Volatile
        private var tell: (JsonObject) -> Unit = {}

        fun renameItself(name: String) = tell(jsonObj("type" to "host.renamed", "name" to name))

        fun reportEvent(event: JsonObject) = tell(jsonObj("type" to "event", "event" to event))

        fun reportAppIssue(issue: String?) = tell(
            jsonObj("type" to "event", "event" to jsonObjNullable("type" to "host.app", "issue" to issue)),
        )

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

        private fun answer(message: JsonElement, result: JsonElement) =
            jsonObj("type" to "response", "id" to message.int("id"), "result" to result)

        private fun notifications(message: JsonElement): JsonObject {
            notificationReads.incrementAndGet()
            return answer(message, jsonObj(
                "choices" to jsonObj("details" to false, "subscriptionExpiry" to subscriptionExpiry),
                "target" to jsonObj("apns" to false, "activityStart" to false, "activityUpdate" to false),
                "signedIn" to true,
                "host" to jsonObj("id" to Relay.hostId(key.publicKey), "key" to Base64Url.encode(key.publicKey)),
            ))
        }

        private fun renamed(message: JsonElement): JsonObject {
            refusal?.let {
                return jsonObj("type" to "error", "id" to message.int("id"), "error" to jsonObj("code" to "invalid", "message" to it))
            }
            val name = message.obj("params")!!.obj("patch")!!.obj("remote")!!.str("name")!!
            names += name
            return answer(message, jsonObj("remote" to jsonObj("name" to name)))
        }

        private suspend fun serve(end: Transport) {
            val handshake = NoiseHandshake(
                pattern = NoisePattern.IK,
                role = NoiseHandshake.Role.Responder { true },
                staticKey = key,
            )
            handshake.readMessage(end.receive())
            end.send(handshake.writeMessage())
            val sealed = NoiseChannel(handshake.split())
            fun say(message: JsonObject) = synchronized(sealed) {
                sealed.seal(NoiseChannel.Message.Json(message)).forEach { end.send(it) }
            }
            tell = ::say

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
                        say(when (message.str("method")) {
                            "settings.update" -> renamed(message)
                            "notifications.get" -> notifications(message)
                            "sessions.entry" -> answer(message, jsonObj(
                                "kind" to "genui", "id" to "card", "status" to "waiting",
                                "state" to jsonObj("b" to "computer"),
                            ))
                            "genui.saveState" -> {
                                savedCards += message.obj("params")!!.obj("state")!!
                                answer(message, jsonObj())
                            }
                            else -> answer(message, JsonArray(emptyList()))
                        })
                    }
                }
            }
        }
    }
}
