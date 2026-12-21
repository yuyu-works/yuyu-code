package com.anzhiyu.yuyucode.android.ui.common

import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File
import java.nio.file.Path
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

@OptIn(ExperimentalCoroutinesApi::class)
class BotAvatarImageStoreTest {

    private data class FakeImage(val tag: String)

    private fun decodeFake(bytes: ByteArray): FakeImage? {
        val text = bytes.toString(Charsets.UTF_8)
        return if (text.startsWith("IMG:")) FakeImage(text.removePrefix("IMG:")) else null
    }

    private fun fakeBytes(tag: String): ByteArray = "IMG:$tag".toByteArray(Charsets.UTF_8)

    @Test
    fun coldLoadShowsNeutralLoadingThenResolvesSynchronouslyWithoutRefetch(@TempDir tempDir: Path) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = tempDir.toFile(),
            )
            val owner = "bot:host-1:bot-1"
            val file = "avatar-v1.webp"

            assertEquals(BotAvatarLoadState.Fallback, store.resolve(owner, null))
            assertEquals(BotAvatarLoadState.Fallback, store.resolve(owner, "   "))
            assertEquals(BotAvatarLoadState.Loading, store.resolve(owner, file))

            val fetches = AtomicInteger(0)
            val loaded = store.load(owner, file) {
                fetches.incrementAndGet()
                BotAvatarFetchResult.Bytes(fakeBytes("photo-1"))
            }
            advanceUntilIdle()

            assertEquals(FakeImage("photo-1"), loaded)
            assertEquals(1, fetches.get())
            assertEquals(BotAvatarLoadState.Ready(FakeImage("photo-1"), file), store.resolve(owner, file))
            assertEquals(FakeImage("photo-1"), store.peek(owner, file))

            // Remounts, screen transitions, and LazyColumn scroll-backs reuse memory synchronously.
            val second = store.load(owner, file) {
                fetches.incrementAndGet()
                BotAvatarFetchResult.Bytes(fakeBytes("photo-2"))
            }
            assertEquals(FakeImage("photo-1"), second)
            assertEquals(1, fetches.get())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun diskCacheHydratesAcrossProcessRestartWithoutHostRpc(@TempDir tempDir: Path) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        val owner = "bot:host-1:bot-1"
        val file = "avatar-v1.webp"

        val scope1 = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val firstProcess = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = scope1,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            val loaded = firstProcess.load(owner, file) { BotAvatarFetchResult.Bytes(fakeBytes("bot-pic")) }
            advanceUntilIdle()
            assertEquals(FakeImage("bot-pic"), loaded)
        } finally {
            scope1.cancel()
        }

        val scope2 = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val restarted = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = scope2,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            assertNull(restarted.peek(owner, file))
            val warmed = restarted.warmFromDisk(owner, file)
            advanceUntilIdle()

            assertEquals(FakeImage("bot-pic"), warmed)
            assertEquals(BotAvatarLoadState.Ready(FakeImage("bot-pic"), file), restarted.resolve(owner, file))

            val rpcCalls = AtomicInteger(0)
            val fromLoad = restarted.load(owner, file) {
                rpcCalls.incrementAndGet()
                BotAvatarFetchResult.Unreachable
            }
            assertEquals(FakeImage("bot-pic"), fromLoad)
            assertEquals(0, rpcCalls.get())
        } finally {
            scope2.cancel()
        }
    }

    @Test
    fun sameBotPhotoChangeKeepsPreviousPictureVisibleUntilReplacementDecodes(@TempDir tempDir: Path) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            val owner = "bot:host-1:bot-1"
            store.load(owner, "v1.webp") { BotAvatarFetchResult.Bytes(fakeBytes("v1")) }
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Ready(FakeImage("v1"), "v1.webp"), store.resolve(owner, "v1.webp"))

            val gate = CompletableDeferred<BotAvatarFetchResult>()
            val pending = async { store.load(owner, "v2.webp") { gate.await() } }
            advanceUntilIdle()

            // While v2 loads, v1 stays visible with fileKey="v1.webp" so v2's crop isn't applied to v1.
            assertEquals(BotAvatarLoadState.Ready(FakeImage("v1"), "v1.webp"), store.resolve(owner, "v2.webp"))

            gate.complete(BotAvatarFetchResult.Bytes(fakeBytes("v2")))
            assertEquals(FakeImage("v2"), pending.await())
            advanceUntilIdle()

            assertEquals(BotAvatarLoadState.Ready(FakeImage("v2"), "v2.webp"), store.resolve(owner, "v2.webp"))
            val diskFiles = diskDir.listFiles()?.map(File::getName).orEmpty()
            assertEquals(listOf(BotAvatarImageStore.diskFileName(owner, "v2.webp")), diskFiles)
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun seedPopulatesMemoryAndDiskImmediatelyAndPrunesOlderFiles(@TempDir tempDir: Path) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            val owner = "bot:host-1:bot-9"
            store.load(owner, "old.png") { BotAvatarFetchResult.Bytes(fakeBytes("old")) }
            advanceUntilIdle()

            val seeded = store.seed(owner, "new.png", fakeBytes("new"))
            advanceUntilIdle()

            assertEquals(FakeImage("new"), seeded)
            assertEquals(BotAvatarLoadState.Ready(FakeImage("new"), "new.png"), store.resolve(owner, "new.png"))
            val diskFiles = diskDir.listFiles()?.map(File::getName).orEmpty()
            assertEquals(listOf(BotAvatarImageStore.diskFileName(owner, "new.png")), diskFiles)
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun transientFailureFallsBackAndRetriesOnReconnectWithoutLoadingBlink(@TempDir tempDir: Path) = runTest {
        val clock = AtomicLong(1_000L)
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val store = BotAvatarImageStore(
                nowMs = { clock.get() },
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = tempDir.toFile(),
            )
            val owner = "bot:host-1:bot-2"
            val file = "pic.webp"

            val attempts = AtomicInteger(0)
            assertNull(store.load(owner, file) {
                attempts.incrementAndGet()
                BotAvatarFetchResult.Unreachable
            })
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Fallback, store.resolve(owner, file))

            // Backoff suppresses duplicate retries until reconnect.
            store.load(owner, file) {
                attempts.incrementAndGet()
                BotAvatarFetchResult.Bytes(fakeBytes("recovered"))
            }
            advanceUntilIdle()
            assertEquals(1, attempts.get())

            // Reconnect bumps retryEpoch while keeping Fallback visible until retry succeeds.
            val epochBefore = store.retryEpoch.value
            assertTrue(store.retryUnreachable(ownerPrefix = "bot:host-1:"))
            assertEquals(epochBefore + 1L, store.retryEpoch.value)
            assertEquals(BotAvatarLoadState.Fallback, store.resolve(owner, file))

            val recovered = store.load(owner, file) {
                attempts.incrementAndGet()
                BotAvatarFetchResult.Bytes(fakeBytes("recovered"))
            }
            advanceUntilIdle()
            assertEquals(2, attempts.get())
            assertEquals(FakeImage("recovered"), recovered)
            assertEquals(BotAvatarLoadState.Ready(FakeImage("recovered"), file), store.resolve(owner, file))
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun permanentFailureDropsStalePreviousPhotoAndConcurrentLoadsDeduplicate() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
            )
            val owner = "bot:host-1:bot-3"
            store.load(owner, "v1.png") { BotAvatarFetchResult.Bytes(fakeBytes("v1")) }
            advanceUntilIdle()

            store.load(owner, "missing.png") { BotAvatarFetchResult.Missing }
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Fallback, store.resolve(owner, "missing.png"))
            assertFalse(store.retryUnreachable())

            val fetches = AtomicInteger(0)
            val gate = CompletableDeferred<BotAvatarFetchResult>()
            val jobs = List(5) {
                async {
                    store.load("bot:host-1:bot-4", "shared.png") {
                        fetches.incrementAndGet()
                        gate.await()
                    }
                }
            }
            advanceUntilIdle()
            assertEquals(1, fetches.get())
            gate.complete(BotAvatarFetchResult.Bytes(fakeBytes("once")))
            assertEquals(List(5) { FakeImage("once") }, jobs.awaitAll())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun dataUrlHelpersValidatePrefixEncodingAndBounds() {
        val raw = byteArrayOf(1, 2, 3, 4, 5)
        val encoded = Base64.getEncoder().encodeToString(raw)

        assertArrayEquals(raw, extractBotAvatarDataUrlBytes("data:image/webp;base64,$encoded"))
        assertArrayEquals(raw, extractBotAvatarDataUrlBytes("DATA:IMAGE/PNG;charset=utf-8;base64,$encoded"))
        assertNull(extractBotAvatarDataUrlBytes("data:text/plain;base64,$encoded"))
        assertNull(extractBotAvatarDataUrlBytes("data:image/png,$encoded"))
        assertNull(extractBotAvatarDataUrlBytes("https://example.test/a.png"))
        assertNull(decodeBotAvatarBase64Bytes(encoded, maxBytes = 4))
    }

    @Test
    fun hostModelCropOnlyUpdatePreservesCachedBotAvatarAndPresetUpdateEvictsIt() = runBlocking {
        val raw = fakeBytes("bot-avatar-bytes")
        val dataUrl = "data:image/webp;base64,${Base64.getEncoder().encodeToString(raw)}"
        val readCalls = AtomicInteger(0)
        val botJsonCrop = JsonObject(
            mapOf(
                "id" to JsonPrimitive("bot-1"),
                "name" to JsonPrimitive("Helper"),
                "handle" to JsonPrimitive("helper"),
                "avatar" to JsonObject(
                    mapOf(
                        "kind" to JsonPrimitive("image"),
                        "file" to JsonPrimitive("pic-1.webp"),
                        "crop" to JsonObject(
                            mapOf(
                                "x" to JsonPrimitive(0.1),
                                "y" to JsonPrimitive(-0.1),
                                "scale" to JsonPrimitive(1.5),
                            ),
                        ),
                    ),
                ),
            ),
        )
        val botJsonPreset = JsonObject(
            mapOf(
                "id" to JsonPrimitive("bot-1"),
                "name" to JsonPrimitive("Helper"),
                "handle" to JsonPrimitive("helper"),
                "avatar" to JsonObject(
                    mapOf(
                        "kind" to JsonPrimitive("preset"),
                        "preset" to JsonPrimitive("fox"),
                        "palette" to JsonPrimitive("fox"),
                    ),
                ),
            ),
        )

        val channel = FixtureChannel()
            .handle("bots.readAvatar") {
                readCalls.incrementAndGet()
                JsonObject(mapOf("dataUrl" to JsonPrimitive(dataUrl)))
            }
            .handle("bots.update") { params ->
                val changesObj = params["changes"] as? JsonObject
                val avatarKind = (changesObj?.get("avatar") as? JsonObject)?.get("kind") as? JsonPrimitive
                if (avatarKind?.content == "image") botJsonCrop else botJsonPreset
            }
        val host = HostModel(
            knownHost = KnownHost(
                name = "Test Host",
                publicKey = ByteArray(32) { 7 },
            ),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertEquals(dataUrl, host.loadBotAvatarDataUrl("bot-1", "pic-1.webp"))
            assertEquals(1, readCalls.get())
            assertEquals(BotAvatarFetchResult.Bytes(raw), host.readBotAvatarResult("bot-1"))
            assertEquals(2, readCalls.get())

            val cropUpdate = host.updateBot(
                "bot-1",
                BotChanges(avatar = BotAvatar.Image(file = "pic-1.webp", crop = BotAvatar.Crop(0.1, -0.1, 1.5))),
            )
            assertTrue(cropUpdate.isSuccess)
            assertEquals(dataUrl, host.loadBotAvatarDataUrl("bot-1", "pic-1.webp"))
            assertEquals(2, readCalls.get(), "crop-only update must not evict cached Bot avatar")

            val presetUpdate = host.updateBot(
                "bot-1",
                BotChanges(avatar = BotAvatar.Preset(BotAvatarPreset.Fox, BotAvatarPalette.FOX)),
            )
            assertTrue(presetUpdate.isSuccess)
            assertEquals(dataUrl, host.loadBotAvatarDataUrl("bot-1", "pic-1.webp"))
            assertEquals(3, readCalls.get(), "switching away from image avatar should evict cached entry")

            channel.respond("bots.readAvatar", JsonNull)
            assertEquals(BotAvatarFetchResult.Missing, host.readBotAvatarResult("bot-1"))
            channel.fail("bots.readAvatar", "timeout", "timed out")
            assertEquals(BotAvatarFetchResult.Unreachable, host.readBotAvatarResult("bot-1"))
        } finally {
            host.stop()
        }
    }
}
