package com.anzhiyu.yuyucode.kit.remote

import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.ShareSession
import com.anzhiyu.yuyucode.kit.core.AskingChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

@OptIn(ExperimentalCoroutinesApi::class)
class ShareConnectionTest {
    @TempDir lateinit var folder: File
    private val peer = RemoteChannelReconnectTest()
    private val key = NoiseKeyPair.generate()
    private val device = NoiseKeyPair.generate()
    private val address = DirectAddress("192.0.2.8", 4545)
    private val paired = peer.testHost(key, listOf(address)).copy(accountId = "acct_1")
    private val writes = mutableListOf<JsonObject>()
    private var published = JsonArray(emptyList())
    private val status get() = jsonObj(
        "kettu" to jsonObj("account" to jsonObj("email" to "one@example.invalid"), "offered" to true),
        "cloudflare" to jsonObj("accountId" to "cf", "subdomain" to "demo"),
        "published" to published,
    )
    private enum class Reply { Refused, Lost, Offline }
    private var reply = Reply.Refused

    private suspend fun serve(server: MemoryTransport, hostKey: NoiseKeyPair, account: String?) {
        val wire = peer.acceptHostHandshake(server, hostKey)
        wire.open(server.receive())
        peer.sendJson(server, wire, peer.welcomeJson(account = account, addresses = listOf(address)))
        while (true) {
            val message = (wire.open(server.receive()) as? NoiseChannel.Message.Json)?.value?.jsonObject ?: continue
            when (message.str("type")) {
                "ping" -> peer.sendJson(server, wire, pongMessage())
                "request" -> {
                    val result = when (message.str("method")) {
                        "host.info" -> jsonObj("sharing" to true)
                        "sharing.status", "sharing.refresh" -> status
                        "sharing.publish" -> {
                            writes += message.getValue("params").jsonObject
                            if (reply == Reply.Lost) continue
                            if (reply == Reply.Offline) {
                                peer.sendJson(server, wire, jsonObj(
                                    "type" to "error", "id" to message["id"],
                                    "error" to jsonObj("code" to "offline", "message" to "Host is offline.",
                                        "data" to jsonObj("reason" to "host_offline")),
                                ))
                                continue
                            }
                            jsonObj("failed" to "storage_full")
                        }
                        else -> error("Unexpected method")
                    }
                    peer.sendJson(server, wire, jsonObj("type" to "response", "id" to message["id"], "result" to result))
                }
            }
        }
    }

    // AppModel drops the host scope and channel on sign-out. Only the pairing survives.
    private inner class Connection(private val test: TestScope, store: KnownHostStore, known: KnownHost, hostKey: NoiseKeyPair) {
        private val dispatcher = StandardTestDispatcher(test.testScheduler)
        private val scope = CoroutineScope(SupervisorJob() + dispatcher)
        lateinit var server: MemoryTransport
        var unavailable = false
        val remote = RemoteChannel(
            host = known, clientProvider = { peer.testClient.copy(account = known.accountId) },
            deviceKey = { device }, store = store, dispatcher = dispatcher,
            nowMonotonicMs = { test.testScheduler.currentTime },
            connect = {
                if (unavailable) awaitCancellation()
                val (phone, computer) = MemoryTransport.pair()
                server = computer
                test.backgroundScope.launch {
                    try {
                        serve(computer, hostKey, known.accountId)
                    } catch (e: TransportException) {
                        if (e.reason != TransportException.Reason.CLOSED) throw e
                    }
                }
                phone
            },
        )
        val client = HostClient(AskingChannel(remote, scope))
        var input = ShareSession.Input(11, 11, true, 1, true, false)
        val viewer = ShareSession("art", client)
        val view get() = viewer.snapshot(input)

        fun publish() = viewer.submit(scope, Action.Publish, view, false) { input }

        fun loseConnection() {
            remote.setForeground(false)
            unavailable = true
            server.close()
            test.runCurrent()
            remote.setForeground(true)
            test.runCurrent()
            assertTrue(remote.connectionState.value is ConnectionState.Online)
        }

        fun stop() {
            scope.cancel()
            remote.stop()
        }
    }

    private suspend fun TestScope.withHost(
        store: KnownHostStore, known: KnownHost = paired, hostKey: NoiseKeyPair = key,
        block: suspend Connection.() -> Unit,
    ) {
        val visible = store.accountGroups(known.accountId).current.single { it.id == known.id }
        val connection = Connection(this, store, visible, hostKey)
        try {
            withTimeout(15_000) {
                connection.remote.start()
                connection.remote.connectionState.first { it is ConnectionState.Online }
                connection.viewer.prefetch()
                connection.viewer.open(connection.input)
                connection.block()
            }
        } finally {
            connection.stop()
            runCurrent()
        }
    }

    @Test
    fun signInRebuildDoesNotPublishPrivateFilesOverAnUnansweredPublicPage() = runTest {
        val store = KnownHostStore(File(folder, "pairs.json"))
        store.save(paired)
        reply = Reply.Lost
        withHost(store) {
            viewer.select(SharingTarget.CLOUDFLARE)
            val pending = publish()
            runCurrent()
            assertFalse(pending.isCompleted)
            assertEquals("cloudflare", writes.single().str("target"))
            assertTrue(store.accountGroups(null).current.isEmpty())
        }
        reply = Reply.Refused
        withHost(store) {
            input = input.copy(head = 12, shown = 12)
            viewer.open(input)
            viewer.select(SharingTarget.KETTU)
            viewer.select(ShareAccess.PRIVATE)
            publish().join()
            assertEquals(1, writes.size)
            assertEquals(ShareSession.Availability.Pending, view.availability)
            val other = ShareSession("other", client)
            other.open(input)
            other.perform(Action.Publish, other.snapshot(input)) { input }
            assertEquals(listOf("art", "other"), writes.map { it.str("id") })
            published = JsonArray(listOf(jsonObj(
                "id" to "art", "target" to "cloudflare", "access" to "public", "version" to 11,
                "publishedAt" to 1, "url" to "https://example.invalid",
            )))
            viewer.open(input)
            assertEquals(SharingTarget.CLOUDFLARE, viewer.page?.target)
            assertEquals(ShareSession.Availability.Ready, view.availability)
            assertEquals(2, writes.size)
        }
    }

    @Test
    fun unansweredPublishDoesNotFollowAnotherPairing() = runTest {
        val store = KnownHostStore(File(folder, "pairs.json"))
        store.save(paired)
        reply = Reply.Lost
        withHost(store) {
            publish()
            runCurrent()
            assertEquals(1, writes.size)
        }
        reply = Reply.Refused
        val secondKey = NoiseKeyPair.generate()
        val second = peer.testHost(secondKey, listOf(address)).copy(accountId = paired.accountId)
        store.save(second)
        withHost(store, second, secondKey) { publish().join() }
        reply = Reply.Lost
        store.remove(paired.id)
        store.save(paired)
        withHost(store) {
            publish()
            runCurrent()
            assertEquals(3, writes.size)
        }
        reply = Reply.Refused
        store.save(paired.copy(accountId = "acct_2"))
        withHost(store, paired.copy(accountId = "acct_2")) { publish().join() }
        assertEquals(4, writes.size)
    }

    @Test
    fun offlineFromTheComputerCannotReleaseAnAlreadySentPublish() = runTest {
        val store = KnownHostStore(File(folder, "pairs.json"))
        store.save(paired)
        reply = Reply.Offline
        withHost(store) {
            viewer.select(ShareAccess.PUBLIC)
            publish().join()
            assertEquals("public", writes.single().str("access"))
        }
        withHost(store) {
            viewer.select(ShareAccess.PRIVATE)
            publish().join()
            assertEquals(1, writes.size)
            assertEquals(ShareSession.Availability.Pending, view.availability)
        }
    }

    @Test
    fun signingOutWithAQueuedPublishLeavesNothingToConfirm() = runTest {
        val store = KnownHostStore(File(folder, "pairs.json"))
        store.save(paired)
        withHost(store) {
            loseConnection()
            assertFalse(publish().isCompleted)
        }
        assertTrue(writes.isEmpty())
        withHost(store) { publish().join() }
        assertEquals(1, writes.size)
    }

    @Test
    fun failedQuietReconnectReleasesOnlyUnsentPublish() = runTest {
        val store = KnownHostStore(File(folder, "pairs.json"))
        store.save(paired)
        withHost(store) {
            loseConnection()
            val queued = publish()
            val probe = async(start = CoroutineStart.UNDISPATCHED) {
                runCatching { remote.request("probe") }.exceptionOrNull()
            }
            assertFalse(queued.isCompleted)
            remote.connectionState.first { it is ConnectionState.Failed || it is ConnectionState.Offline }
            queued.join()
            assertEquals("offline", (probe.await() as HostRpcException).code)
            assertTrue(writes.isEmpty())
            unavailable = false
            remote.retry()
            remote.connectionState.first { it is ConnectionState.Online }
            input = input.copy(connection = 2)
            viewer.open(input)
            assertTrue(writes.isEmpty())
            publish().join()
            assertEquals(1, writes.size)
        }
    }
}
