package com.anzhiyu.yuyucode.android.ui.routines

import android.app.Application
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.routines.cards.changedRoutineMessage
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineList
import com.anzhiyu.yuyucode.kit.model.RoutineTrigger
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.remote.BYTES_FEATURE
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.LIST_ETAG_FEATURE
import com.anzhiyu.yuyucode.kit.remote.MemoryTransport
import com.anzhiyu.yuyucode.kit.remote.NoiseChannel
import com.anzhiyu.yuyucode.kit.remote.NoiseHandshake
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.NoisePattern
import com.anzhiyu.yuyucode.kit.remote.PROTOCOL_VERSION
import com.anzhiyu.yuyucode.kit.remote.RESPONSE_STREAM_FEATURE
import com.anzhiyu.yuyucode.kit.remote.RawDeflate
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.pongMessage
import com.anzhiyu.yuyucode.kit.remote.streamEndMessage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * End-to-end [RoutinePageState.save] conflict test and [AppModel.trimMemory] / background
 * list-cache lifecycle verification against a real [RemoteChannel].
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class RoutinePageSaveConflictTest {

    private val canonicalJson = Json {
        isLenient = false
        encodeDefaults = true
        explicitNulls = true
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        val hex = "0123456789abcdef"
        val out = CharArray(digest.size * 2)
        for (i in digest.indices) {
            val v = digest[i].toInt() and 0xFF
            out[i * 2] = hex[v ushr 4]
            out[i * 2 + 1] = hex[v and 0x0F]
        }
        return String(out)
    }

    private fun makeRoutine(prompt: String, updatedAt: Double): Routine = Routine(
        id = "rt-page-1",
        name = "Morning report",
        prompt = prompt,
        agentId = "claude-code",
        trigger = RoutineTrigger(schedule = Schedule.STANDARD),
        updatedAt = updatedAt,
    )

    private fun bigList(target: Routine): RoutineList {
        val pad = (1..20).map { i ->
            Routine(
                id = "rt-fill-$i",
                name = "Fill $i",
                prompt = "fill-body-$i-".repeat(220),
                agentId = "claude-code",
                trigger = RoutineTrigger(schedule = Schedule.STANDARD),
            )
        }
        return RoutineList(routines = listOf(target) + pad, timeZone = "Asia/Shanghai")
    }

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun routinePageSaveRevalidatesIndependentlyDuringHalfStreamAndAppTrimMemoryClearsCache() {
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val mainExec = Executors.newSingleThreadExecutor()
        val mainDispatcher = mainExec.asCoroutineDispatcher()
        Dispatchers.setMain(mainDispatcher)

        val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        var appModel: AppModel? = null
        var hostModel: HostModel? = null
        var remoteChannel: RemoteChannel? = null
        val pageScope = CoroutineScope(SupervisorJob() + mainDispatcher)
        val releaseFirstStream = CompletableDeferred<Unit>()

        try {
            val hostKey = NoiseKeyPair.generate()
            val deviceKey = NoiseKeyPair.generate()
            val addr = DirectAddress("203.0.113.89", 42420)
            val known = KnownHost(
                name = "Desk",
                publicKey = hostKey.publicKey,
                addresses = listOf(addr),
                platform = "darwin",
                version = "0.2.0",
            )

            val initial = makeRoutine("Initial prompt", updatedAt = 100.0)
            val computerEdit = makeRoutine("Computer prompt", updatedAt = 200.0)
            val current = AtomicReference(initial)
            val firstStreamPaused = CompletableDeferred<Unit>()
            val armHalfStream = AtomicBoolean(false)
            val routineListRequests = AtomicInteger(0)
            val routineUpdates = AtomicInteger(0)
            val routineConditions = CopyOnWriteArrayList<String?>()

            val channel = RemoteChannel(
                host = known,
                client = ClientInfo(kind = "android", version = "0.0.42", platform = "android 15"),
                deviceKey = { deviceKey },
                timing = RemoteChannel.Timing(backoffMs = 20L, quietMs = 60_000L, waitingQuietMs = 60_000L),
                connect = {
                    val (cMem, sMem) = MemoryTransport.pair()
                    serverScope.launch {
                        try {
                            val hs = NoiseHandshake(
                                pattern = NoisePattern.IK,
                                role = NoiseHandshake.Role.Responder { true },
                                staticKey = hostKey,
                            )
                            hs.readMessage(sMem.receive())
                            sMem.send(hs.writeMessage())
                            val ch = NoiseChannel(hs.split())
                            fun sendJson(obj: JsonObject) = synchronized(ch) {
                                for (frame in ch.seal(NoiseChannel.Message.Json(obj))) sMem.send(frame)
                            }
                            fun sendBytes(sid: UInt, bytes: ByteArray) = synchronized(ch) {
                                for (frame in ch.seal(NoiseChannel.Message.Bytes(sid, bytes))) sMem.send(frame)
                            }

                            ch.open(sMem.receive())
                            sendJson(
                                JsonObject(
                                    mapOf(
                                        "type" to JsonPrimitive("welcome"),
                                        "protocol" to JsonPrimitive(PROTOCOL_VERSION),
                                        "host" to jsonObj("name" to "Desk", "platform" to "darwin", "version" to "0.2.0"),
                                        "features" to JsonArray(
                                            listOf(
                                                JsonPrimitive(RESPONSE_STREAM_FEATURE),
                                                JsonPrimitive(BYTES_FEATURE),
                                                JsonPrimitive(LIST_ETAG_FEATURE),
                                            ),
                                        ),
                                        "listEpoch" to JsonPrimitive("epoch-page-save-1"),
                                        "terminal" to JsonPrimitive(true),
                                        "addresses" to JsonArray(listOf(jsonObj("host" to addr.host, "port" to addr.port))),
                                        "device" to jsonObj("id" to "dev-1", "name" to "Pixel"),
                                    ),
                                ),
                            )

                            var nextStream = 2U
                            while (true) {
                                val msg = (ch.open(sMem.receive()) as? NoiseChannel.Message.Json)?.value as? JsonObject ?: continue
                                when (msg.str("type")) {
                                    "ping" -> sendJson(pongMessage())
                                    "request" -> {
                                        val wireId = msg.int("id") ?: continue
                                        when (msg.str("method")) {
                                            "routines.update" -> {
                                                routineUpdates.incrementAndGet()
                                                sendJson(jsonObj("type" to "response", "id" to wireId, "result" to YuyuJson.encodeToJsonElement(current.get())))
                                            }
                                            "routines.list" -> {
                                                routineListRequests.incrementAndGet()
                                                val cond = msg.str("ifNoneMatch")
                                                routineConditions.add(cond)
                                                val snap = YuyuJson.encodeToJsonElement(bigList(current.get()))
                                                val raw = canonicalJson.encodeToString(
                                                    JsonElement.serializer(),
                                                    snap,
                                                ).toByteArray(Charsets.UTF_8)
                                                val etag = sha256Hex(raw)
                                                if (cond == etag) {
                                                    sendJson(jsonObj("type" to "response", "id" to wireId, "notModified" to true, "etag" to etag))
                                                } else {
                                                    val sid = nextStream
                                                    nextStream += 2U
                                                    val compressed = RawDeflate.deflate(raw)
                                                    sendJson(
                                                        jsonObj(
                                                            "type" to "response.stream",
                                                            "id" to wireId,
                                                            "stream" to sid.toLong(),
                                                            "size" to compressed.size,
                                                            "encoding" to "deflate",
                                                            "etag" to etag,
                                                        ),
                                                    )
                                                    if (armHalfStream.compareAndSet(true, false)) {
                                                        val mid = compressed.size / 2
                                                        sendBytes(sid, compressed.copyOfRange(0, mid))
                                                        firstStreamPaused.complete(Unit)
                                                        serverScope.launch {
                                                            releaseFirstStream.await()
                                                            sendBytes(sid, compressed.copyOfRange(mid, compressed.size))
                                                            sendJson(streamEndMessage(sid))
                                                        }
                                                    } else {
                                                        sendBytes(sid, compressed)
                                                        sendJson(streamEndMessage(sid))
                                                    }
                                                }
                                            }
                                            "sessions.list", "projects.list", "tasks.list", "agents.list", "agents.options", "bots.groups" ->
                                                sendJson(jsonObj("type" to "response", "id" to wireId, "result" to JsonArray(emptyList())))
                                            "bots.list" ->
                                                sendJson(jsonObj("type" to "response", "id" to wireId, "result" to jsonObj("bots" to JsonArray(emptyList()), "requests" to JsonArray(emptyList()), "channels" to JsonArray(emptyList()))))
                                            "agentInbox.list" ->
                                                sendJson(jsonObj("type" to "response", "id" to wireId, "result" to jsonObj("items" to JsonArray(emptyList()))))
                                            else ->
                                                sendJson(jsonObj("type" to "response", "id" to wireId, "result" to jsonObj()))
                                        }
                                    }
                                }
                            }
                        } catch (_: Throwable) {
                        }
                    }
                    cMem
                },
            )
            remoteChannel = channel

            val app = AppModel(RuntimeEnvironment.getApplication())
            appModel = app

            runBlocking {
                withTimeout(15_000L) {
                    // Register the host on AppModel's main dispatcher and mark it exempt from
                    // rebuildVisibleHosts(), otherwise AppModel's startup observers can race
                    // against the test thread and stop the injected host before it comes online.
                    val host = withContext(mainDispatcher) {
                        app.setRelayEnabled(false)
                        val created = HostModel(known, channel, deviceCache = null, app = app, dispatcher = mainDispatcher)
                        hostModel = created
                        @Suppress("UNCHECKED_CAST")
                        val demoIds = AppModel::class.java.getDeclaredField("demoHostIds")
                            .apply { isAccessible = true }
                            .get(app) as MutableSet<String>
                        @Suppress("UNCHECKED_CAST")
                        val registered = AppModel::class.java.getDeclaredField("hostModels")
                            .apply { isAccessible = true }
                            .get(app) as MutableMap<String, HostModel>
                        demoIds += created.id
                        registered[created.id] = created
                        created
                    }

                    channel.start()
                    host.state.first { it.linkVisual == HostLinkVisual.Online }

                    val page = withContext(mainDispatcher) {
                        RoutinePageState(app, host, initial.id, pageScope).also { it.accept(initial) }
                    }

                    // 1. Earlier routines.list stream stalls halfway
                    val beforeStart = routineListRequests.get()
                    armHalfStream.set(true)
                    val stalledRead = serverScope.async { host.client.routines() }
                    firstStreamPaused.await()
                    assertEquals(beforeStart + 1, routineListRequests.get())

                    // 2. Computer modifies the routine while stream #1 is still half-received
                    current.set(computerEdit)

                    // 3. RoutinePageState.save must send an independent routines.list and report conflict
                    val saveJobs = withContext(mainDispatcher) {
                        page.save(initial, RoutineChange.Prompt("Phone prompt"))
                        pageScope.coroutineContext[Job]!!.children.toList()
                    }
                    saveJobs.forEach { it.join() }
                    assertEquals(beforeStart + 2, routineListRequests.get())
                    assertEquals(0, routineUpdates.get())
                    val (busyAfterSave, saveError, promptAfterSave) = withContext(mainDispatcher) {
                        Triple(page.busy, page.saveError, page.routine?.prompt)
                    }
                    assertFalse(busyAfterSave)
                    assertEquals(changedRoutineMessage(), saveError)
                    assertEquals("Computer prompt", promptAfterSave)

                    // Release stalled stream #1
                    releaseFirstStream.complete(Unit)
                    stalledRead.await()

                    // 4. Going to background retains list cache (next read sends cached 64-hex etag)
                    withContext(mainDispatcher) { host.onEnterBackground() }
                    host.client.routines()
                    val tagAfterBackground = routineConditions.last()
                    assertTrue("Expected cached 64-hex etag after backgrounding, got $tagAfterBackground", tagAfterBackground?.length == 64)

                    // 5. AppModel.trimMemory() (invoked by YuyuApplication.onTrimMemory) clears list cache
                    withContext(mainDispatcher) { app.trimMemory() }
                    host.client.routines()
                    assertEquals("", routineConditions.last())
                }
            }
        } finally {
            releaseFirstStream.complete(Unit)
            pageScope.cancel()
            hostModel?.stop()
            remoteChannel?.stop()
            appModel?.let { app ->
                app.state.value.hosts.forEach { it.stop() }
                runCatching {
                    val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                    (scopeField.get(app) as CoroutineScope).cancel()
                }
            }
            serverScope.cancel()
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
            mainExec.shutdownNow()
            YuyuStrings.currentLocale = prevLocale
        }
    }
}
