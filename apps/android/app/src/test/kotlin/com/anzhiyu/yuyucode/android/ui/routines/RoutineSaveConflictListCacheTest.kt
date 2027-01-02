package com.anzhiyu.yuyucode.android.ui.routines

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.Routine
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
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * Verifies that pre-save and full-access routine checks never coalesce into an earlier
 * half-received `routines.list` stream: an independent request always goes to the computer so
 * concurrent computer edits trigger conflict rejection instead of silent overwrite.
 */
class RoutineSaveConflictListCacheTest {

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
        id = "rt-target",
        name = "Nightly check",
        prompt = prompt,
        agentId = "claude-code",
        botId = "bot-review",
        trigger = RoutineTrigger(schedule = Schedule.STANDARD),
        scope = PermissionScope(PermissionScope.Level.COMMANDS, web = true),
        updatedAt = updatedAt,
    )

    private fun bigRoutineList(target: Routine): RoutineList {
        // Make the response exceed 64 KiB so it travels over response.stream in chunks.
        val filler = (1..20).map { i ->
            Routine(
                id = "rt-pad-$i",
                name = "Padding $i",
                prompt = "padding-content-$i-".repeat(220),
                agentId = "claude-code",
                trigger = RoutineTrigger(schedule = Schedule.STANDARD),
            )
        }
        return RoutineList(routines = listOf(target) + filler, timeZone = "Asia/Shanghai")
    }

    private suspend fun verifyConflictWhileOlderStreamIsHalfReceived(supportsListEtag: Boolean) {
        val hostKey = NoiseKeyPair.generate()
        val deviceKey = NoiseKeyPair.generate()
        val addr = DirectAddress("203.0.113.88", 42420)
        val known = KnownHost(
            name = "Routine Studio",
            publicKey = hostKey.publicKey,
            addresses = listOf(addr),
            platform = "darwin",
            version = "0.2.0",
        )

        val initialRoutine = makeRoutine("Original prompt", updatedAt = 100.0)
        val computerEdited = makeRoutine("Edited on computer", updatedAt = 200.0)
        val currentRoutine = AtomicReference(initialRoutine)

        val firstStreamHalfSent = CompletableDeferred<Unit>()
        val releaseFirstStreamRest = CompletableDeferred<Unit>()
        val armHalfStream = AtomicBoolean(false)
        val routineListRequestCount = AtomicInteger(0)
        val routineUpdateCount = AtomicInteger(0)
        val serverScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

        val channel = RemoteChannel(
            host = known,
            client = ClientInfo(kind = "android", version = "0.0.42", platform = "android 15"),
            deviceKey = { deviceKey },
            timing = RemoteChannel.Timing(attemptMs = 2_000L, backoffMs = 20L, quietMs = 60_000L, waitingQuietMs = 60_000L),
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

                        ch.open(sMem.receive()) // hello
                        val features = mutableListOf(
                            RESPONSE_STREAM_FEATURE,
                            BYTES_FEATURE,
                            Routine.BOT_FULL_ACCESS_FEATURE,
                        )
                        if (supportsListEtag) features.add(LIST_ETAG_FEATURE)
                        val welcome = LinkedHashMap<String, JsonElement>()
                        welcome["type"] = JsonPrimitive("welcome")
                        welcome["protocol"] = JsonPrimitive(PROTOCOL_VERSION)
                        welcome["host"] = jsonObj("name" to "Routine Studio", "platform" to "darwin", "version" to "0.2.0")
                        welcome["features"] = JsonArray(features.map { JsonPrimitive(it) })
                        welcome["terminal"] = JsonPrimitive(true)
                        welcome["addresses"] = JsonArray(listOf(jsonObj("host" to addr.host, "port" to addr.port)))
                        welcome["device"] = jsonObj("id" to "dev-1", "name" to "Pixel")
                        if (supportsListEtag) welcome["listEpoch"] = JsonPrimitive("epoch-routine-conflict")
                        sendJson(JsonObject(welcome))

                        var nextStream = 2U
                        while (true) {
                            val msg = (ch.open(sMem.receive()) as? NoiseChannel.Message.Json)?.value as? JsonObject ?: continue
                            when (msg.str("type")) {
                                "ping" -> sendJson(pongMessage())
                                "request" -> {
                                    val wireId = msg.int("id") ?: continue
                                    when (msg.str("method")) {
                                        "routines.update" -> {
                                            routineUpdateCount.incrementAndGet()
                                            sendJson(jsonObj("type" to "response", "id" to wireId, "result" to YuyuJson.encodeToJsonElement(currentRoutine.get())))
                                        }
                                        "routines.list" -> {
                                            routineListRequestCount.incrementAndGet()
                                            val snapshot = YuyuJson.encodeToJsonElement(bigRoutineList(currentRoutine.get()))
                                            val raw = canonicalJson.encodeToString(
                                                JsonElement.serializer(),
                                                snapshot,
                                            ).toByteArray(Charsets.UTF_8)
                                            val cond = msg.str("ifNoneMatch")
                                            val etag = if (supportsListEtag && cond != null) sha256Hex(raw) else null
                                            if (etag != null && cond == etag) {
                                                sendJson(jsonObj("type" to "response", "id" to wireId, "notModified" to true, "etag" to etag))
                                            } else {
                                                val sid = nextStream
                                                nextStream += 2U
                                                val compressed = RawDeflate.deflate(raw)
                                                val hdr = LinkedHashMap<String, JsonElement>()
                                                hdr["type"] = JsonPrimitive("response.stream")
                                                hdr["id"] = JsonPrimitive(wireId)
                                                hdr["stream"] = JsonPrimitive(sid.toLong())
                                                hdr["size"] = JsonPrimitive(compressed.size)
                                                hdr["encoding"] = JsonPrimitive("deflate")
                                                if (etag != null) hdr["etag"] = JsonPrimitive(etag)
                                                sendJson(JsonObject(hdr))
                                                if (armHalfStream.compareAndSet(true, false)) {
                                                    val mid = compressed.size / 2
                                                    sendBytes(sid, compressed.copyOfRange(0, mid))
                                                    firstStreamHalfSent.complete(Unit)
                                                    // Finish the stalled first stream asynchronously so the loop
                                                    // immediately handles the independent pre-save request.
                                                    serverScope.launch {
                                                        releaseFirstStreamRest.await()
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
                                        "projects.noProject", "settings.get", "providers.list", "agentProviders.listAll" ->
                                            sendJson(jsonObj("type" to "response", "id" to wireId, "result" to jsonObj()))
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

        val host = HostModel(known, channel, deviceCache = null, dispatcher = Dispatchers.Unconfined)
        val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            channel.start()
            withTimeout(5_000L) { host.state.first { it.linkVisual == HostLinkVisual.Online } }

            // 1. Start an earlier routines.list refresh that stalls halfway through its response.stream.
            val beforeStart = routineListRequestCount.get()
            armHalfStream.set(true)
            val backgroundRefresh = serverScope.async { host.client.routines() }
            withTimeout(5_000L) { firstStreamHalfSent.await() }
            assertEquals(beforeStart + 1, routineListRequestCount.get())

            // 2. Computer edits the routine while the older stream is still half-received.
            currentRoutine.set(computerEdited)

            // 3. Pre-save verification (same check as RoutinePageState.save) must send a NEW request
            //    immediately and detect the conflict without waiting for or coalescing into stream #1.
            val preSaveFresh = withTimeout(5_000L) { host.client.routines() }
                .routines.first { it.id == initialRoutine.id }
            assertEquals(beforeStart + 2, routineListRequestCount.get(), "Pre-save check must send an independent routines.list")
            assertEquals("Edited on computer", preSaveFresh.prompt)
            assertFalse(initialRoutine.sameSettings(preSaveFresh), "Conflict must be detected before saving")

            // 4. Full-access confirmation pre-check must also send an independent request and reject.
            val coordinator = RoutineDetailAutoSaveCoordinator(host, initialRoutine.id, uiScope)
            coordinator.onRoutineSnapshot(initialRoutine, forceSyncForm = true)
            val outcome = withTimeout(5_000L) { coordinator.grantFullAccess(initialRoutine) { true } }
            assertEquals(RoutineDetailAutoSaveCoordinator.FullAccessGrantOutcome.TARGET_CHANGED, outcome)
            assertEquals(beforeStart + 3, routineListRequestCount.get())
            assertEquals(0, routineUpdateCount.get(), "Conflicting save/grant must never send routines.update")

            // 5. Release the older stream: it finishes cleanly and does not regress subsequent reads.
            releaseFirstStreamRest.complete(Unit)
            val oldList = withTimeout(5_000L) { backgroundRefresh.await() }
            assertEquals("Original prompt", oldList.routines.first { it.id == initialRoutine.id }.prompt)

            val afterOldFinished = withTimeout(5_000L) { host.client.routines() }
                .routines.first { it.id == initialRoutine.id }
            assertEquals("Edited on computer", afterOldFinished.prompt)
        } finally {
            releaseFirstStreamRest.complete(Unit)
            uiScope.cancel()
            host.stop()
            channel.stop()
            serverScope.cancel()
        }
    }

    @Test
    fun `pre-save and full-access checks send independent request and report conflict on list-etag host`(): Unit = runBlocking {
        verifyConflictWhileOlderStreamIsHalfReceived(supportsListEtag = true)
    }

    @Test
    fun `pre-save and full-access checks send independent request and report conflict on legacy host`(): Unit = runBlocking {
        verifyConflictWhileOlderStreamIsHalfReceived(supportsListEtag = false)
    }
}
