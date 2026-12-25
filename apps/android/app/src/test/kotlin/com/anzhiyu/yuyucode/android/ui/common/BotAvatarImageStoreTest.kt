package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageBitmapConfig
import androidx.compose.ui.graphics.colorspace.ColorSpace
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.shouldClearBotAvatarsOnAccountChange
import com.anzhiyu.yuyucode.kit.account.AccountProfile
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignedInAccount
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotAvatarPalette
import com.anzhiyu.yuyucode.kit.model.BotAvatarPreset
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File
import java.nio.file.Path
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Runnable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir

@OptIn(ExperimentalCoroutinesApi::class)
class BotAvatarImageStoreTest {

    private data class FakeImage(val tag: String)

    private class FakeComposeBitmap(val tag: String) : ImageBitmap {
        override val width: Int = 96
        override val height: Int = 96
        override val config: ImageBitmapConfig = ImageBitmapConfig.Argb8888
        override val colorSpace: ColorSpace = ColorSpaces.Srgb
        override val hasAlpha: Boolean = true
        override fun readPixels(
            buffer: IntArray,
            startX: Int,
            startY: Int,
            width: Int,
            height: Int,
            bufferOffset: Int,
            stride: Int,
        ) = Unit

        override fun prepareToDraw() = Unit

        override fun equals(other: Any?): Boolean =
            this === other || (other is FakeComposeBitmap && tag == other.tag)

        override fun hashCode(): Int = tag.hashCode()

        override fun toString(): String = "FakeComposeBitmap($tag)"
    }

    private fun decodeFake(bytes: ByteArray): FakeImage? {
        val text = bytes.toString(Charsets.UTF_8)
        return if (text.startsWith("IMG:")) FakeImage(text.removePrefix("IMG:")) else null
    }

    private fun decodeFakeBitmap(bytes: ByteArray): ImageBitmap? {
        val text = bytes.toString(Charsets.UTF_8)
        return if (text.startsWith("IMG:")) FakeComposeBitmap(text.removePrefix("IMG:")) else null
    }

    private fun fakeBytes(tag: String): ByteArray = "IMG:$tag".toByteArray(Charsets.UTF_8)

    private fun fakeBase64(tag: String): String = Base64.getEncoder().encodeToString(fakeBytes(tag))

    private fun fakeDataUrl(tag: String, mime: String = "image/jpeg"): String =
        "data:$mime;base64,${fakeBase64(tag)}"

    private fun imageBot(
        id: String,
        file: String = "avatar.jpg",
        updatedAt: Double = 1_000.0,
        crop: BotAvatar.Crop? = null,
    ): BotView = BotView(
        id = id,
        name = "Helper $id",
        handle = "helper-$id",
        avatar = BotAvatar.Image(file = file, crop = crop),
        updatedAt = updatedAt,
    )

    private fun presetBot(
        id: String,
        updatedAt: Double = 2_000.0,
    ): BotView = BotView(
        id = id,
        name = "Helper $id",
        handle = "helper-$id",
        avatar = BotAvatar.Preset(BotAvatarPreset.Fox, BotAvatarPalette.FOX),
        updatedAt = updatedAt,
    )

    /** A Bot with an avatar from a pack, whose picture always has the same file name. */
    private fun packBot(
        avatarId: String,
        updatedAt: Double,
        name: String = "Helper bot-1",
    ): BotView = BotView(
        id = "bot-1",
        name = name,
        handle = "helper-bot-1",
        avatar = YuyuJson.decodeFromString(
            BotAvatar.serializer(),
            """{"kind":"pack","packId":"origami","avatarId":"$avatarId","mode":"tinted","palette":"sage","file":"avatar-idle.svg"}""",
        ),
        updatedAt = updatedAt,
    )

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
            val file = botAvatarVersionKey("avatar.webp", 1_000.0)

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
        val file = botAvatarVersionKey("avatar.webp", 1_000.0)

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
            val v1Key = botAvatarVersionKey("avatar.jpg", 1_000.0)
            val v2Key = botAvatarVersionKey("avatar.jpg", 2_000.0)
            store.load(owner, v1Key) { BotAvatarFetchResult.Bytes(fakeBytes("v1")) }
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Ready(FakeImage("v1"), v1Key), store.resolve(owner, v1Key))

            val gate = CompletableDeferred<BotAvatarFetchResult>()
            val pending = async { store.load(owner, v2Key) { gate.await() } }
            advanceUntilIdle()

            // While v2 loads, v1 stays visible with fileKey=v1Key so v2's crop isn't applied to v1.
            assertEquals(BotAvatarLoadState.Ready(FakeImage("v1"), v1Key), store.resolve(owner, v2Key))

            gate.complete(BotAvatarFetchResult.Bytes(fakeBytes("v2")))
            assertEquals(FakeImage("v2"), pending.await())
            advanceUntilIdle()

            assertEquals(BotAvatarLoadState.Ready(FakeImage("v2"), v2Key), store.resolve(owner, v2Key))
            val diskFiles = diskDir.listFiles()?.map(File::getName).orEmpty()
            assertEquals(listOf(BotAvatarImageStore.diskFileName(owner, v2Key)), diskFiles)
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun revalidateReplacesSameFilenameWithoutFlashReusesIdenticalBytesAndEvictsOnMissing(
        @TempDir tempDir: Path,
    ) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        val decodeCalls = AtomicInteger(0)
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = { bytes ->
                    decodeCalls.incrementAndGet()
                    decodeFake(bytes)
                },
                initialDiskDir = diskDir,
            )
            val owner = "bot:host-1:bot-fixed"
            val v1Key = botAvatarVersionKey("avatar.jpg", 1_000.0)
            val v2Key = botAvatarVersionKey("avatar.jpg", 2_000.0)
            val v3Key = botAvatarVersionKey("avatar.jpg", 3_000.0)

            store.load(owner, v1Key) { BotAvatarFetchResult.Bytes(fakeBytes("photo-v1")) }
            advanceUntilIdle()
            assertEquals(1, decodeCalls.get())

            // Same fixed filename with bumped updatedAt: revalidate keeps v1 visible without flashing.
            val gate = CompletableDeferred<BotAvatarFetchResult>()
            val revalJob = async { store.revalidate(owner, v2Key) { gate.await() } }
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Ready(FakeImage("photo-v1"), v1Key), store.resolve(owner, v2Key))

            gate.complete(BotAvatarFetchResult.Bytes(fakeBytes("photo-v2")))
            assertEquals(FakeImage("photo-v2"), revalJob.await())
            advanceUntilIdle()
            assertEquals(2, decodeCalls.get())
            assertEquals(BotAvatarLoadState.Ready(FakeImage("photo-v2"), v2Key), store.resolve(owner, v2Key))
            assertEquals(
                listOf(BotAvatarImageStore.diskFileName(owner, v2Key)),
                diskDir.listFiles()?.map(File::getName).orEmpty(),
            )

            // Same fixed filename with bumped updatedAt but identical bytes: reuses bitmap without re-decoding.
            val reused = store.revalidate(owner, v3Key) { BotAvatarFetchResult.Bytes(fakeBytes("photo-v2")) }
            advanceUntilIdle()
            assertEquals(FakeImage("photo-v2"), reused)
            assertEquals(2, decodeCalls.get(), "identical bytes must reuse existing bitmap without decoding")
            assertEquals(BotAvatarLoadState.Ready(FakeImage("photo-v2"), v3Key), store.resolve(owner, v3Key))

            // Even with the exact same key (updatedAt == 0), revalidate still hits fetch instead of disk/memory.
            val sameKeyOwner = "bot:host-1:bot-zero"
            store.load(sameKeyOwner, "avatar.jpg") { BotAvatarFetchResult.Bytes(fakeBytes("zero-v1")) }
            advanceUntilIdle()
            store.revalidate(sameKeyOwner, "avatar.jpg") { BotAvatarFetchResult.Bytes(fakeBytes("zero-v2")) }
            advanceUntilIdle()
            assertEquals(
                BotAvatarLoadState.Ready(FakeImage("zero-v2"), "avatar.jpg"),
                store.resolve(sameKeyOwner, "avatar.jpg"),
            )

            // Transient Unreachable during revalidate keeps cached photo visible (no blink).
            val v4Key = botAvatarVersionKey("avatar.jpg", 4_000.0)
            assertNull(store.revalidate(owner, v4Key) { BotAvatarFetchResult.Unreachable })
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Ready(FakeImage("photo-v2"), v3Key), store.resolve(owner, v4Key))

            // Missing during revalidate evicts stale cached photo from memory and disk.
            val v5Key = botAvatarVersionKey("avatar.jpg", 5_000.0)
            assertNull(store.revalidate(owner, v5Key) { BotAvatarFetchResult.Missing })
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Fallback, store.resolve(owner, v5Key))
            assertTrue(
                diskDir.listFiles()?.none { it.name.startsWith(BotAvatarImageStore.ownerDiskPrefix(owner)) } ?: true,
            )
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun seedBumpsGenerationAndCancelsInFlightLoadSoStaleReplyCannotClobberUpload(@TempDir tempDir: Path) = runTest {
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
            val owner = "bot:host-1:bot-race"
            val fixedKey = "avatar.jpg"
            val loadStarted = CompletableDeferred<Unit>()
            val loadGate = CompletableDeferred<BotAvatarFetchResult>()

            val staleLoad = async {
                store.load(owner, fixedKey) {
                    loadStarted.complete(Unit)
                    // Simulate a non-cooperative fetch that ignores cancellation and returns stale bytes.
                    try {
                        loadGate.await()
                    } catch (_: Throwable) {
                        BotAvatarFetchResult.Bytes(fakeBytes("stale-old"))
                    }
                }
            }
            advanceUntilIdle()
            loadStarted.await()

            // Upload seeds the brand-new photo while the earlier load is still in flight.
            val seeded = store.seed(owner, fixedKey, fakeBytes("uploaded-new"))
            advanceUntilIdle()
            assertEquals(FakeImage("uploaded-new"), seeded)
            assertEquals(BotAvatarLoadState.Ready(FakeImage("uploaded-new"), fixedKey), store.resolve(owner, fixedKey))

            // Even if the stale load finishes afterward, neither memory nor disk may revert to stale-old.
            loadGate.complete(BotAvatarFetchResult.Bytes(fakeBytes("stale-old")))
            staleLoad.await()
            advanceUntilIdle()

            assertEquals(BotAvatarLoadState.Ready(FakeImage("uploaded-new"), fixedKey), store.resolve(owner, fixedKey))
            val diskFile = File(diskDir, BotAvatarImageStore.diskFileName(owner, fixedKey))
            assertArrayEquals(fakeBytes("uploaded-new"), diskFile.readBytes())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun formatFlipPngToJpgToPngNeverServesStaleMemoryOrDiskPhoto(@TempDir tempDir: Path) = runTest {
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
            val owner = "bot:host-1:bot-flip"
            store.load(owner, "avatar.png") { BotAvatarFetchResult.Bytes(fakeBytes("png-old")) }
            advanceUntilIdle()
            assertEquals(BotAvatarLoadState.Ready(FakeImage("png-old"), "avatar.png"), store.resolve(owner, "avatar.png"))

            // Flip to JPG: must evict old PNG from both memory and disk.
            store.load(owner, "avatar.jpg") { BotAvatarFetchResult.Bytes(fakeBytes("jpg-mid")) }
            advanceUntilIdle()
            assertNull(store.peek(owner, "avatar.png"))
            assertEquals(
                listOf(BotAvatarImageStore.diskFileName(owner, "avatar.jpg")),
                diskDir.listFiles()?.map(File::getName).orEmpty(),
            )

            // Flip back to PNG: must fetch fresh PNG bytes instead of serving stale png-old.
            val fetches = AtomicInteger(0)
            val loaded = store.load(owner, "avatar.png") {
                fetches.incrementAndGet()
                BotAvatarFetchResult.Bytes(fakeBytes("png-new"))
            }
            advanceUntilIdle()
            assertEquals(1, fetches.get())
            assertEquals(FakeImage("png-new"), loaded)
            assertEquals(BotAvatarLoadState.Ready(FakeImage("png-new"), "avatar.png"), store.resolve(owner, "avatar.png"))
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
    fun evictOwnerPrefixPurgesMemoryDiskOnlyEntriesAndInFlightForOneHostOnly(@TempDir tempDir: Path) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val diskDir = tempDir.resolve("bot_avatars").toFile()

        // Pre-populate a disk-only Bot photo for host-a from a previous process.
        val priorScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val priorStore = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = priorScope,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            priorStore.load("bot:host-a:disk-only", "avatar.jpg@100") {
                BotAvatarFetchResult.Bytes(fakeBytes("disk-only-a"))
            }
            advanceUntilIdle()
        } finally {
            priorScope.cancel()
        }

        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            store.load("bot:host-a:live", "avatar.jpg@100") { BotAvatarFetchResult.Bytes(fakeBytes("live-a")) }
            store.load("bot:host-b:keep", "avatar.jpg@100") { BotAvatarFetchResult.Bytes(fakeBytes("keep-b")) }
            advanceUntilIdle()

            val inFlightStarted = CompletableDeferred<Unit>()
            val inFlightGate = CompletableDeferred<BotAvatarFetchResult>()
            val inFlightJob = async {
                store.load("bot:host-a:inflight", "avatar.jpg@100") {
                    inFlightStarted.complete(Unit)
                    try {
                        inFlightGate.await()
                    } catch (_: Throwable) {
                        BotAvatarFetchResult.Bytes(fakeBytes("late-a"))
                    }
                }
            }
            advanceUntilIdle()
            inFlightStarted.await()

            // Evict host-a: removes memory, disk-only files, and cancels in-flight fetches for host-a only.
            store.evictOwnerPrefix("bot:host-a:")
            inFlightGate.complete(BotAvatarFetchResult.Bytes(fakeBytes("late-a")))
            inFlightJob.await()
            advanceUntilIdle()

            assertNull(store.peek("bot:host-a:live", "avatar.jpg@100"))
            assertNull(store.peek("bot:host-a:inflight", "avatar.jpg@100"))
            assertEquals(BotAvatarLoadState.Loading, store.resolve("bot:host-a:live", "avatar.jpg@100"))
            assertEquals(
                BotAvatarLoadState.Ready(FakeImage("keep-b"), "avatar.jpg@100"),
                store.resolve("bot:host-b:keep", "avatar.jpg@100"),
            )
            val remainingFiles = diskDir.listFiles()?.map(File::getName).orEmpty()
            assertEquals(
                listOf(BotAvatarImageStore.diskFileName("bot:host-b:keep", "avatar.jpg@100")),
                remainingFiles,
            )

            // Sign-out / account switch clear wipes remaining hosts from memory and disk.
            store.clear()
            advanceUntilIdle()
            assertEquals(0, store.memoryEntryCount())
            assertEquals(0, store.retainedOwnerCount())
            assertEquals(emptyList<String>(), diskDir.listFiles()?.map(File::getName).orEmpty())
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun lruEvictionPrunesLatestByOwnerAndTrimMemoryPreservesDiskCache(@TempDir tempDir: Path) = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val storeScope = CoroutineScope(SupervisorJob() + dispatcher)
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        try {
            val store = BotAvatarImageStore(
                maxMemoryEntries = 2,
                ioDispatcher = dispatcher,
                decodeDispatcher = dispatcher,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            store.load("bot:h1:b1", "avatar.jpg@1") { BotAvatarFetchResult.Bytes(fakeBytes("b1")) }
            store.load("bot:h1:b2", "avatar.jpg@1") { BotAvatarFetchResult.Bytes(fakeBytes("b2")) }
            store.load("bot:h1:b3", "avatar.jpg@1") { BotAvatarFetchResult.Bytes(fakeBytes("b3")) }
            advanceUntilIdle()

            assertEquals(2, store.memoryEntryCount())
            assertEquals(2, store.retainedOwnerCount(), "evicted LRU entry must also be pruned from latestByOwner")
            assertEquals(BotAvatarLoadState.Loading, store.resolve("bot:h1:b1", "avatar.jpg@1"))

            // Memory pressure trim clears in-memory bitmaps without deleting disk files,
            // and advances retryEpoch + version so mounted composables re-hydrate from disk on resume.
            val versionBeforeTrim = store.version.value
            val retryBeforeTrim = store.retryEpoch.value
            store.trimMemory()
            assertEquals(0, store.memoryEntryCount())
            assertEquals(0, store.retainedOwnerCount())
            assertEquals(3, diskDir.listFiles()?.size ?: 0)
            assertEquals(versionBeforeTrim + 1L, store.version.value)
            assertEquals(retryBeforeTrim + 1L, store.retryEpoch.value)

            // Calling trimMemory again when memory is already empty must not spuriously bump epochs.
            store.trimMemory()
            assertEquals(versionBeforeTrim + 1L, store.version.value)
            assertEquals(retryBeforeTrim + 1L, store.retryEpoch.value)

            // Subsequent load (triggered by retryEpoch) hydrates straight from disk with zero host RPCs.
            val rpcCalls = AtomicInteger(0)
            assertEquals(
                FakeImage("b2"),
                store.load("bot:h1:b2", "avatar.jpg@1") {
                    rpcCalls.incrementAndGet()
                    BotAvatarFetchResult.Unreachable
                },
            )
            advanceUntilIdle()
            assertEquals(0, rpcCalls.get())
            assertEquals(BotAvatarLoadState.Ready(FakeImage("b2"), "avatar.jpg@1"), store.resolve("bot:h1:b2", "avatar.jpg@1"))
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun evictOwnerPrefixThenClearSerializesDiskWipeAheadOfIncomingWarmLoadAndSeed(
        @TempDir tempDir: Path,
    ) = runBlocking {
        // Adversarial manual dispatcher that runs queued disk tasks in LIFO order to reproduce
        // Dispatchers.IO non-FIFO scheduling between clear() and incoming host warmFromDisk/load.
        val lifoQueue = ArrayDeque<Runnable>()
        val adversarialIo = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) {
                synchronized(lifoQueue) { lifoQueue.addLast(block) }
            }
        }
        fun drainLifo() {
            while (true) {
                val next = synchronized(lifoQueue) {
                    if (lifoQueue.isEmpty()) null else lifoQueue.removeLast()
                } ?: break
                next.run()
            }
        }

        val diskDir = tempDir.resolve("bot_avatars").toFile()
        val storeScope = CoroutineScope(SupervisorJob() + adversarialIo)
        try {
            val store = BotAvatarImageStore(
                ioDispatcher = adversarialIo,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = storeScope,
                decode = ::decodeFake,
                initialDiskDir = diskDir,
            )
            val outgoingOwner = "bot:host-a:bot-1"
            val sharedOwner = "bot:shared-host:bot-shared"
            val incomingLoadOwner = "bot:host-b:bot-in"
            val incomingSeedOwner = "bot:host-b:bot-seed"

            // Populate outgoing Account A files on disk.
            val init1 = async(Dispatchers.Unconfined) {
                store.load(outgoingOwner, "avatar.jpg@100") { BotAvatarFetchResult.Bytes(fakeBytes("acct-a-1")) }
            }
            val init2 = async(Dispatchers.Unconfined) {
                store.load(sharedOwner, "avatar.jpg@100") { BotAvatarFetchResult.Bytes(fakeBytes("acct-a-shared")) }
            }
            drainLifo()
            assertEquals(FakeImage("acct-a-1"), init1.await())
            assertEquals(FakeImage("acct-a-shared"), init2.await())
            assertEquals(2, diskDir.listFiles()?.size ?: 0)

            // Account switch: evictOwnerPrefix followed immediately by clear(), then immediate
            // incoming warmFromDisk (same hostId/botId/key), load, and seed before clear()'s IO runs.
            store.evictOwnerPrefix("bot:host-a:")
            store.clear()

            val warmJob = async(Dispatchers.Unconfined) {
                store.warmFromDisk(sharedOwner, "avatar.jpg@100")
            }
            val loadFetches = AtomicInteger(0)
            val incomingLoadJob = async(Dispatchers.Unconfined) {
                store.load(incomingLoadOwner, "avatar.jpg@100") {
                    loadFetches.incrementAndGet()
                    BotAvatarFetchResult.Bytes(fakeBytes("acct-b-loaded"))
                }
            }
            // seed() populates memory synchronously before clear()'s IO runs; clear() must still wipe disk.
            val seedJob = async(Dispatchers.Unconfined) {
                store.seed(incomingSeedOwner, "avatar.jpg@100", fakeBytes("acct-b-seeded"))
            }

            // Drain all queued IO tasks in adversarial LIFO order (incoming tasks start before clear()).
            drainLifo()

            assertEquals(FakeImage("acct-b-seeded"), seedJob.await())

            assertNull(
                warmJob.await(),
                "incoming warmFromDisk must wait for pending clear() and never read outgoing account bytes",
            )
            assertEquals(FakeImage("acct-b-loaded"), incomingLoadJob.await())
            assertEquals(1, loadFetches.get())

            val remaining = diskDir.listFiles()?.map(File::getName)?.sorted().orEmpty()
            val expected = listOf(
                BotAvatarImageStore.diskFileName(incomingLoadOwner, "avatar.jpg@100"),
                BotAvatarImageStore.diskFileName(incomingSeedOwner, "avatar.jpg@100"),
            ).sorted()
            assertEquals(expected, remaining, "all outgoing account files must be deleted while post-clear files persist")
        } finally {
            storeScope.cancel()
        }
    }

    @Test
    fun uploadBotAvatarEchoArrivingDuringDecodeDoesNotTriggerRedundantReadAvatarRpc(
        @TempDir tempDir: Path,
    ) = runBlocking {
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val decodeStarted = CompletableDeferred<Unit>()
        val decodeGate = CompletableDeferred<Unit>()
        val testStore = BotAvatarImageStore<ImageBitmap>(
            ioDispatcher = Dispatchers.Unconfined,
            decodeDispatcher = Dispatchers.Default,
            scope = storeScope,
            decode = { bytes ->
                if (bytes.toString(Charsets.UTF_8) == "IMG:new-upload") {
                    decodeStarted.complete(Unit)
                    runBlocking { decodeGate.await() }
                }
                decodeFakeBitmap(bytes)
            },
            initialDiskDir = diskDir,
        )
        BotAvatarRegistry.installForTest(testStore)

        val readCalls = AtomicInteger(0)
        val initialBot = imageBot("bot-1", file = "avatar.jpg", updatedAt = 1_000.0)
        val uploadedBot = imageBot("bot-1", file = "avatar.jpg", updatedAt = 2_000.0)
        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(BotList(bots = listOf(initialBot))) }
            .handle("bots.readAvatar") {
                readCalls.incrementAndGet()
                JsonObject(mapOf("dataUrl" to JsonPrimitive(fakeDataUrl("old-photo"))))
            }
            .handle("bots.uploadAvatar") { YuyuJson.encodeToJsonElement(uploadedBot) }
            .respond("sessions.list", JsonArray(emptyList()))
            .respond("projects.list", JsonArray(emptyList()))
            .respond("agents.list", JsonArray(emptyList()))
            .respond("agents.options", JsonArray(emptyList()))
            .respond("tasks.list", JsonArray(emptyList()))

        val host = HostModel(
            knownHost = KnownHost(name = "Host Echo", publicKey = ByteArray(32) { 9 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertTrue(host.refreshBots().isSuccess)
            BotAvatarRegistry.load(host, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg"))
            assertEquals(1, readCalls.get())

            val uploadJob = async(Dispatchers.Default) {
                host.uploadBotAvatar("bot-1", "image/jpeg", fakeBase64("new-upload"))
            }
            decodeStarted.await()

            // Host echoes bot.changed while uploadBotAvatar is still suspended inside seedBase64 decode.
            channel.emitEvent(
                "bot.changed",
                JsonObject(mapOf("bot" to YuyuJson.encodeToJsonElement(uploadedBot))),
            )

            decodeGate.complete(Unit)
            assertTrue(uploadJob.await().isSuccess)
            assertEquals(1, readCalls.get(), "echoed BotChanged during upload decode must not trigger bots.readAvatar")
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("new-upload"), "avatar.jpg@2000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )
        } finally {
            host.stop()
            BotAvatarRegistry.resetForTest()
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
    fun accountTransitionRuleClearsBotAvatarsOnSignOutAndSwitchOnly() {
        val alice = AccountStatus.SignedIn(
            SignedInAccount(
                profile = AccountProfile(id = "alice", email = "alice@example.test", name = "Alice"),
                subscription = "none",
            ),
        )
        val bob = AccountStatus.SignedIn(
            SignedInAccount(
                profile = AccountProfile(id = "bob", email = "bob@example.test", name = "Bob"),
                subscription = "none",
            ),
        )

        // Cold start under same account or signed out preserves cache.
        assertFalse(shouldClearBotAvatarsOnAccountChange(previousAccountId = "alice", nextStatus = alice))
        assertFalse(shouldClearBotAvatarsOnAccountChange(previousAccountId = null, nextStatus = AccountStatus.PlainSignedOut))
        // Opening OAuth sign-in flow before completion does not wipe cache.
        assertFalse(shouldClearBotAvatarsOnAccountChange(previousAccountId = "alice", nextStatus = AccountStatus.SigningIn))
        assertFalse(shouldClearBotAvatarsOnAccountChange(previousAccountId = null, nextStatus = AccountStatus.SigningIn))
        // Sign-out, forced sign-out, account switch, and fresh sign-in clear BotAvatarRegistry.
        assertTrue(shouldClearBotAvatarsOnAccountChange(previousAccountId = "alice", nextStatus = AccountStatus.PlainSignedOut))
        assertTrue(
            shouldClearBotAvatarsOnAccountChange(
                previousAccountId = null,
                nextStatus = AccountStatus.SignedOut(reason = SignedOutReason.ACCOUNT_PAGE),
            ),
        )
        assertTrue(shouldClearBotAvatarsOnAccountChange(previousAccountId = "alice", nextStatus = bob))
        assertTrue(shouldClearBotAvatarsOnAccountChange(previousAccountId = null, nextStatus = bob))
    }

    @Test
    fun hostModelReconcilesBotAvatarLifecycleAcrossEventsSnapshotsUploadsCropsMovesAndRevocation(
        @TempDir tempDir: Path,
    ) = runBlocking {
        val diskDir = tempDir.resolve("bot_avatars").toFile()
        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val testStore = BotAvatarImageStore<ImageBitmap>(
            ioDispatcher = Dispatchers.Unconfined,
            decodeDispatcher = Dispatchers.Unconfined,
            scope = storeScope,
            decode = ::decodeFakeBitmap,
            initialDiskDir = diskDir,
        )
        BotAvatarRegistry.installForTest(testStore)

        val readCalls = AtomicInteger(0)
        val avatarPayloadByBot = mutableMapOf(
            "bot-1" to fakeDataUrl("b1-v1"),
            "bot-2" to fakeDataUrl("b2-v1"),
            "bot-3" to fakeDataUrl("b3-v1"),
        )
        val currentBotList = AtomicReference(
            BotList(
                bots = listOf(
                    imageBot("bot-1", file = "avatar.jpg", updatedAt = 1_000.0),
                    imageBot("bot-2", file = "avatar.jpg", updatedAt = 1_000.0),
                    imageBot("bot-3", file = "avatar.jpg", updatedAt = 1_000.0),
                ),
            ),
        )
        val botGetResponse = AtomicReference(imageBot("bot-1", file = "avatar.jpg", updatedAt = 1_000.0))

        val channel = FixtureChannel()
            .handle("bots.list") { YuyuJson.encodeToJsonElement(currentBotList.get()) }
            .handle("bots.get") { YuyuJson.encodeToJsonElement(botGetResponse.get()) }
            .handle("bots.readAvatar") { params ->
                readCalls.incrementAndGet()
                val botId = (params["botId"] as? JsonPrimitive)?.content ?: ""
                val dataUrl = avatarPayloadByBot[botId]
                if (dataUrl == null) JsonNull else JsonObject(mapOf("dataUrl" to JsonPrimitive(dataUrl)))
            }
            .handle("bots.update") { params ->
                val changesObj = params["changes"] as? JsonObject
                val avatarKind = (changesObj?.get("avatar") as? JsonObject)?.get("kind") as? JsonPrimitive
                val next = if (avatarKind?.content == "image") {
                    imageBot(
                        "bot-1",
                        file = "avatar.jpg",
                        updatedAt = 1_500.0,
                        crop = BotAvatar.Crop(0.1, -0.1, 1.4),
                    )
                } else {
                    presetBot("bot-1", updatedAt = 1_600.0)
                }
                YuyuJson.encodeToJsonElement(next)
            }
            .handle("bots.uploadAvatar") {
                val next = imageBot("bot-1", file = "avatar.jpg", updatedAt = 2_000.0)
                YuyuJson.encodeToJsonElement(next)
            }
            .handle("bots.moveHome") { JsonNull }
            .respond("sessions.list", JsonArray(emptyList()))
            .respond("projects.list", JsonArray(emptyList()))
            .respond("agents.list", JsonArray(emptyList()))
            .respond("agents.options", JsonArray(emptyList()))
            .respond("tasks.list", JsonArray(emptyList()))

        val host = HostModel(
            knownHost = KnownHost(name = "Host One", publicKey = ByteArray(32) { 7 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            // Seed another host to prove revocation of Host One does not touch Host Two.
            testStore.seed("bot:other-host:bot-x", "avatar.jpg@100", fakeBytes("other-host"))

            // 1. Initial load populates bot-1, bot-2, bot-3.
            assertTrue(host.refreshBots().isSuccess)
            BotAvatarRegistry.load(host, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg"))
            BotAvatarRegistry.load(host, "bot-2", host.botAvatarVersionKey("bot-2", "avatar.jpg"))
            BotAvatarRegistry.load(host, "bot-3", host.botAvatarVersionKey("bot-3", "avatar.jpg"))
            assertEquals(3, readCalls.get())
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-v1"), "avatar.jpg@1000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", "avatar.jpg@1000"),
            )

            // 2. Local crop-only update retags to updatedAt=1500 without calling bots.readAvatar,
            //    and the echoed bot.changed event skips redundant revalidation.
            val cropRes = host.updateBot(
                "bot-1",
                BotChanges(avatar = BotAvatar.Image(file = "avatar.jpg", crop = BotAvatar.Crop(0.1, -0.1, 1.4))),
            )
            assertTrue(cropRes.isSuccess)
            assertEquals(3, readCalls.get(), "crop-only update must not re-fetch Bot avatar")
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-v1"), "avatar.jpg@1500"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )
            channel.emitEvent(
                "bot.changed",
                JsonObject(mapOf("bot" to YuyuJson.encodeToJsonElement(cropRes.getOrThrow()))),
            )
            assertEquals(3, readCalls.get(), "echoed BotChanged after crop-only update must not re-fetch")

            // 3. Local uploadBotAvatar seeds immediately without extra RPC and suppresses its own echo.
            val uploadRes = host.uploadBotAvatar("bot-1", "image/jpeg", fakeBase64("b1-uploaded"))
            assertTrue(uploadRes.isSuccess)
            assertEquals(3, readCalls.get(), "uploadBotAvatar must seed locally without calling bots.readAvatar")
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-uploaded"), "avatar.jpg@2000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )
            channel.emitEvent(
                "bot.changed",
                JsonObject(mapOf("bot" to YuyuJson.encodeToJsonElement(uploadRes.getOrThrow()))),
            )
            assertEquals(3, readCalls.get())

            // 4. Remote BotChanged with same fixed filename `avatar.jpg` and bumped updatedAt revalidates.
            avatarPayloadByBot["bot-1"] = fakeDataUrl("b1-remote-v3")
            val remoteV3 = imageBot("bot-1", file = "avatar.jpg", updatedAt = 3_000.0)
            channel.emitEvent(
                "bot.changed",
                JsonObject(mapOf("bot" to YuyuJson.encodeToJsonElement(remoteV3))),
            )
            assertEquals(4, readCalls.get())
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-remote-v3"), "avatar.jpg@3000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )

            // 5. uploadBotAvatar with undecodable bytes must evict stale photo and revalidate from host.
            avatarPayloadByBot["bot-1"] = fakeDataUrl("b1-host-authoritative")
            channel.handle("bots.uploadAvatar") {
                YuyuJson.encodeToJsonElement(imageBot("bot-1", file = "avatar.jpg", updatedAt = 3_500.0))
            }
            val badUpload = host.uploadBotAvatar("bot-1", "image/jpeg", Base64.getEncoder().encodeToString("NOT_IMG".toByteArray()))
            assertTrue(badUpload.isSuccess)
            assertEquals(5, readCalls.get(), "failed local seed decode must fall back to host revalidation")
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-host-authoritative"), "avatar.jpg@3500"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )

            // 6. refreshBot reconciles same-filename photo replacement.
            avatarPayloadByBot["bot-1"] = fakeDataUrl("b1-refresh-single")
            botGetResponse.set(imageBot("bot-1", file = "avatar.jpg", updatedAt = 4_000.0))
            assertTrue(host.refreshBot("bot-1").isSuccess)
            assertEquals(6, readCalls.get())
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-refresh-single"), "avatar.jpg@4000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )

            // 7. moveBotHome evicts moved bot from memory and disk.
            assertTrue(host.moveBotHome("bot-3", "other-host").isSuccess)
            assertNull(testStore.peek(BotAvatarRegistry.ownerKey(host.id, "bot-3"), "avatar.jpg@1000"))
            assertEquals(BotAvatarLoadState.Loading, BotAvatarRegistry.resolve(host.id, "bot-3", "avatar.jpg@1000"))

            // 8. bots.list snapshot (refreshAll / applyRefreshSnapshot) reconciles offline deletion,
            //    preset switch, and same-filename photo replacement.
            avatarPayloadByBot["bot-1"] = fakeDataUrl("b1-offline-sync")
            currentBotList.set(
                BotList(
                    bots = listOf(
                        imageBot("bot-1", file = "avatar.jpg", updatedAt = 5_000.0),
                        presetBot("bot-2", updatedAt = 5_000.0),
                    ),
                ),
            )
            host.refreshAll()
            assertEquals(7, readCalls.get())
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("b1-offline-sync"), "avatar.jpg@5000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", host.botAvatarVersionKey("bot-1", "avatar.jpg")),
            )
            assertEquals(BotAvatarLoadState.Loading, BotAvatarRegistry.resolve(host.id, "bot-2", "avatar.jpg@1000"))
            assertTrue(
                diskDir.listFiles()?.none {
                    it.name.startsWith(BotAvatarImageStore.ownerDiskPrefix(BotAvatarRegistry.ownerKey(host.id, "bot-2")))
                } ?: true,
            )

            // 9. refreshBots also evicts a bot removed while offline.
            currentBotList.set(BotList(bots = listOf(presetBot("bot-2", updatedAt = 5_000.0))))
            assertTrue(host.refreshBots().isSuccess)
            assertEquals(BotAvatarLoadState.Loading, BotAvatarRegistry.resolve(host.id, "bot-1", "avatar.jpg@5000"))

            // Re-seed bot-1 so we can verify device revocation clears Host One while preserving other-host.
            testStore.seed(BotAvatarRegistry.ownerKey(host.id, "bot-1"), "avatar.jpg@6000", fakeBytes("before-revoke"))
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("before-revoke"), "avatar.jpg@6000"),
                BotAvatarRegistry.resolve(host.id, "bot-1", "avatar.jpg@6000"),
            )

            // 10. Device revocation (Closing with forgetsDevice) evicts all cached bot avatars for this host only.
            host.handleChannelMessage(ChannelMessage.Closing(ClosingReason.REMOVED))
            assertEquals(BotAvatarLoadState.Loading, BotAvatarRegistry.resolve(host.id, "bot-1", "avatar.jpg@6000"))
            assertEquals(
                BotAvatarLoadState.Ready(FakeComposeBitmap("other-host"), "avatar.jpg@100"),
                testStore.resolve("bot:other-host:bot-x", "avatar.jpg@100"),
            )
            assertEquals(
                listOf(BotAvatarImageStore.diskFileName("bot:other-host:bot-x", "avatar.jpg@100")),
                diskDir.listFiles()?.map(File::getName).orEmpty(),
            )

            // 11. readBotAvatarResult maps missing vs error accurately.
            channel.respond("bots.readAvatar", JsonNull)
            assertEquals(BotAvatarFetchResult.Missing, host.readBotAvatarResult("bot-1"))
            channel.fail("bots.readAvatar", "timeout", "timed out")
            assertEquals(BotAvatarFetchResult.Unreachable, host.readBotAvatarResult("bot-1"))
        } finally {
            host.stop()
            BotAvatarRegistry.resetForTest()
            storeScope.cancel()
        }
    }

    @Test
    fun packAvatarIsReadForItsBotAndAgainOnlyWhenAnotherOneIsPicked(@TempDir tempDir: Path) = runBlocking {
        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        BotAvatarRegistry.installForTest(
            BotAvatarImageStore(
                ioDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = storeScope,
                decode = ::decodeFakeBitmap,
                initialDiskDir = tempDir.resolve("bot_avatars").toFile(),
            ),
        )

        val readCalls = AtomicInteger(0)
        val picture = AtomicReference("crane")
        val answer = AtomicReference<BotView>()
        val channel = FixtureChannel()
            .handle("bots.list") {
                YuyuJson.encodeToJsonElement(BotList(bots = listOf(packBot("crane", updatedAt = 1_000.0))))
            }
            .handle("bots.readAvatar") {
                readCalls.incrementAndGet()
                JsonObject(mapOf("dataUrl" to JsonPrimitive(fakeDataUrl(picture.get(), mime = "image/svg+xml"))))
            }
            .handle("bots.update") { YuyuJson.encodeToJsonElement(answer.get()) }
            .respond("sessions.list", JsonArray(emptyList()))
            .respond("projects.list", JsonArray(emptyList()))
            .respond("agents.list", JsonArray(emptyList()))
            .respond("agents.options", JsonArray(emptyList()))
            .respond("tasks.list", JsonArray(emptyList()))

        val host = HostModel(
            knownHost = KnownHost(name = "Host Pack", publicKey = ByteArray(32) { 5 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        fun versionKey() = host.botAvatarVersionKey("bot-1", "avatar-idle.svg")
        fun shown() = BotAvatarRegistry.resolve(host.id, "bot-1", versionKey())
        try {
            assertTrue(host.refreshBots().isSuccess)
            BotAvatarRegistry.load(host, "bot-1", versionKey())
            assertEquals(1, readCalls.get())
            assertEquals(BotAvatarLoadState.Ready(FakeComposeBitmap("crane"), "avatar-idle.svg@1000"), shown())

            // Another avatar of the pack is picked on the computer.
            picture.set("heron")
            channel.emitEvent(
                "bot.changed",
                JsonObject(mapOf("bot" to YuyuJson.encodeToJsonElement(packBot("heron", updatedAt = 2_000.0)))),
            )
            assertEquals(2, readCalls.get(), "another pack avatar must be read again")
            assertEquals(BotAvatarLoadState.Ready(FakeComposeBitmap("heron"), "avatar-idle.svg@2000"), shown())

            // A new name keeps the picture that is here.
            answer.set(packBot("heron", updatedAt = 3_000.0, name = "Renamed"))
            assertTrue(host.updateBot("bot-1", BotChanges(name = "Renamed")).isSuccess)
            assertEquals(2, readCalls.get(), "a new name must not read the avatar again")
            assertEquals(BotAvatarLoadState.Ready(FakeComposeBitmap("heron"), "avatar-idle.svg@3000"), shown())

            // The answer to a new name can bring an avatar picked elsewhere: the old picture is not its.
            answer.set(packBot("owl", updatedAt = 4_000.0, name = "Renamed again"))
            assertTrue(host.updateBot("bot-1", BotChanges(name = "Renamed again")).isSuccess)
            assertEquals("avatar-idle.svg@4000", versionKey())
            assertEquals(BotAvatarLoadState.Ready(FakeComposeBitmap("heron"), "avatar-idle.svg@3000"), shown())
        } finally {
            host.stop()
            BotAvatarRegistry.resetForTest()
            storeScope.cancel()
        }
    }

    @Test
    fun packSvgMayBeLargerThanAProjectIconAndKeepsItsMask() {
        val filler = "<path d=\"M0 0L1 1\"/>".repeat(1_000)
        val svg = """
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 380">
              <mask id="m"><rect width="360" height="360" fill="#fff"/></mask>
              <g mask="url(#m)"><circle cx="9" cy="9" r="4"/>$filler</g>
            </svg>
        """.trimIndent().toByteArray()
        assertNull(ProjectIconSvgParser.parse(svg))
        val mask = parseBotAvatarSvg(svg)?.byId?.get("m")
        assertEquals("mask", mask?.tag)
        assertEquals("rect", mask?.children?.single()?.tag)
        // A mask alone draws nothing.
        assertNull(parseBotAvatarSvg("<svg><mask id=\"m\"><rect width=\"9\" height=\"9\"/></mask></svg>".toByteArray()))
    }

    @Test
    fun packSvgInsideAnotherIsFittedIntoItsOwnBox() {
        val parsed = parseBotAvatarSvg(
            """<svg viewBox="0 0 100 100">
            <svg x="0" y="0" width="100" height="100" viewBox="-10 -20 200 200"><circle r="4"/></svg>
            <svg x="10%" width="50" viewBox="0 0 25 25"><circle r="4"/></svg></svg>""".toByteArray(),
        )
        val (whole, tall) = parsed!!.root.children.map { ProjectIconSvgParser.parseNestedBox(it.attrs, parsed.viewBox) }
        assertEquals(
            listOf(SvgTransform.Translate(0f, 0f), SvgTransform.Scale(0.5f, 0.5f), SvgTransform.Translate(10f, 20f)),
            whole.transforms,
        )
        assertEquals(listOf(10f, 0f, 50f, 100f), listOf(tall.left, tall.top, tall.width, tall.height))
        assertEquals(listOf(SvgTransform.Translate(10f, 25f), SvgTransform.Scale(2f, 2f)), tall.transforms.take(2))
    }

    @Test
    fun aGradientIsAsFlatAsTheShapeItIsLaidOver() {
        assertEquals(
            listOf(SvgTransform.Translate(18f, 36f), SvgTransform.Scale(92f, 60f)),
            ProjectIconSvgParser.stretchToBox(18f, 36f, 92f, 60f),
        )
        // A straight line is no box, and still takes its gradient.
        assertEquals(SvgTransform.Scale(40f, 40f), ProjectIconSvgParser.stretchToBox(0f, 5f, 40f, 0f).last())
        assertEquals(SvgTransform.Scale(1f, 1f), ProjectIconSvgParser.stretchToBox(0f, 5f, 0f, 0f).last())
    }

    @Test
    fun packSvgThatRunsOrFetchesSomethingIsRefusedOrLosesTheReference() {
        val refused = listOf(
            "<svg><script>alert(1)</script><circle r=\"4\"/></svg>",
            "<svg><foreignObject><iframe src=\"https://example.com\"/></foreignObject><circle r=\"4\"/></svg>",
            "<!DOCTYPE svg [<!ENTITY x SYSTEM \"file:///etc/hosts\">]><svg><circle r=\"4\"/></svg>",
            "<svg><circle r=\"4\"/>${" ".repeat(BOT_AVATAR_SVG_MAX_BYTES)}</svg>",
        )
        for (svg in refused) assertNull(parseBotAvatarSvg(svg.toByteArray()), svg.take(80))

        val parsed = parseBotAvatarSvg(
            """<svg><image href="https://example.com/a.png"/><use href="https://example.com/a.svg#x"/>
            <rect id="r" width="9" height="9" onload="go()" fill="url(https://example.com/p.svg#p)"
              mask="url(https://example.com/m.svg#m)"/></svg>""".toByteArray(),
        )
        assertEquals(setOf("id", "width", "height"), parsed?.byId?.get("r")?.attrs?.keys)
        assertFalse("https://" in parsed?.root.toString())
    }

    @Test
    fun avatarDataUrlKeepsRasterBytesAndRefusesOtherSchemesOrMimeTypes() {
        assertArrayEquals(byteArrayOf(0, 1, 2), extractBotAvatarDataUrlBytes("data:image/webp;base64,AAEC"))
        assertNull(extractBotAvatarDataUrlBytes("data:text/html;base64,AAEC"))
        assertNull(extractBotAvatarDataUrlBytes("https://example.com/a.png"))
    }

    @Test
    fun transformOriginMovesTheCentreOfATransform() {
        assertEquals(
            listOf(SvgTransform.Translate(64f, 54f), SvgTransform.Scale(2f, 2f), SvgTransform.Translate(-64f, -54f)),
            ProjectIconSvgParser.parseNodeTransforms(mapOf("transform" to "scale(2)", "transform-origin" to "64 54")),
        )
    }

    @Test
    fun hostAvatarDataUrlIsReadOncePerFileAndRetriedAfterOfflineOrFailure() = runBlocking {
        val channel = object : HostChannel {
            var reads = 0
            var failing = false
            override val events: Flow<HostEvent> = emptyFlow()

            override suspend fun request(method: String, params: JsonObject): JsonElement? {
                if (method != "bots.readAvatar") return JsonArray(emptyList())
                reads += 1
                yield()
                if (failing) throw HostRpcException("internal", "busy")
                return jsonObj("dataUrl" to "data:image/png;base64,AAA$reads")
            }
        }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32)),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
            assertNull(host.loadBotAvatarDataUrl("bot-1", "a.svg"))
            assertEquals(0, channel.reads)

            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            channel.failing = true
            assertNull(host.loadBotAvatarDataUrl("bot-1", "a.svg"))
            channel.failing = false

            val first = List(3) { async { host.loadBotAvatarDataUrl("bot-1", "a.svg") } }.awaitAll()
            assertEquals(1, first.toSet().size)
            assertEquals(2, channel.reads)
            assertEquals(first.first(), host.cachedBotAvatarDataUrl("bot-1", "a.svg"))

            assertNotEquals(first.first(), host.loadBotAvatarDataUrl("bot-1", "b.svg"))
            assertEquals(3, channel.reads)
        } finally {
            host.stop()
        }
    }
}
