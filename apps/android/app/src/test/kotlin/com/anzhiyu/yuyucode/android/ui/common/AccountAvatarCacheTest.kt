package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageBitmapConfig
import androidx.compose.ui.graphics.colorspace.ColorSpace
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.kit.account.AccountAvatarFetchResult
import com.anzhiyu.yuyucode.kit.account.AccountAvatarStore
import java.io.File

class AccountAvatarCacheTest {

    private class FakeImageBitmap(val tag: String) : ImageBitmap {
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
    }

    private val pngV1 = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x01, 0x02, 0x03, 0x04,
    )

    private val pngV2 = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x05, 0x06, 0x07, 0x08,
    )

    @Test
    fun `calculateAvatarSampleSize keeps small avatars at 1x and bounds large images to 512px`() {
        assertEquals(1, calculateAvatarSampleSize(96, 96))
        assertEquals(1, calculateAvatarSampleSize(256, 256))
        assertEquals(1, calculateAvatarSampleSize(512, 512))
        assertEquals(2, calculateAvatarSampleSize(800, 800))
        assertEquals(2, calculateAvatarSampleSize(1024, 1024))
        assertEquals(4, calculateAvatarSampleSize(2048, 1024))
        assertEquals(8, calculateAvatarSampleSize(4096, 4096))
        assertEquals(1, calculateAvatarSampleSize(0, -1))
    }

    @Test
    fun `controller preserves cached bitmap across failed refresh, applies live revalidation, and clears on sign-out`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val url = "https://lh3.googleusercontent.com/a/ACg8ocController=s96-c"
        val bitmapV1 = FakeImageBitmap("v1")
        val bitmapV2 = FakeImageBitmap("v2")
        var now = 1_700_000_000_000L
        var nextFetchResult: AccountAvatarFetchResult = AccountAvatarFetchResult.Updated(bytes = pngV1)
        var revalidationSignal: CompletableDeferred<Unit>? = null

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                nowMs = { now },
                scope = storeScope,
                fetch = { _, _, _ ->
                    val res = nextFetchResult
                    revalidationSignal?.complete(Unit)
                    res
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes ->
                    when {
                        bytes.contentEquals(pngV1) -> bitmapV1
                        bytes.contentEquals(pngV2) -> bitmapV2
                        else -> null
                    }
                },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)
            assertTrue(controller.isAttached())

            // Initial sync loads and publishes bitmapV1.
            controller.syncForUrl(url)
            assertSame(bitmapV1, controller.bitmaps[url])

            // Forced refresh fails (e.g. Google 429 / offline) -> existing bitmapV1 stays displayed.
            nextFetchResult = AccountAvatarFetchResult.Failed(statusCode = 429)
            controller.refresh(url, force = true, resetRetry = true, cancelInFlight = true)
            assertSame(bitmapV1, controller.bitmaps[url])

            // 48 hours later, background stale-while-revalidate gets v2 -> live-updates bitmaps map.
            now += 48L * 60L * 60L * 1000L
            nextFetchResult = AccountAvatarFetchResult.Updated(bytes = pngV2)
            revalidationSignal = CompletableDeferred()
            controller.load(url)
            revalidationSignal!!.await()
            val deadline = System.nanoTime() + 2_000_000_000L
            while (controller.bitmaps[url] !== bitmapV2 && System.nanoTime() < deadline) {
                delay(10L)
            }
            assertSame(bitmapV2, controller.bitmaps[url])

            // Sign-out clears decoded bitmap and disk cache immediately.
            controller.syncForUrl(null)
            assertNull(controller.bitmaps[url])
            assertTrue(controller.bitmaps.isEmpty())
            assertEquals(0, tempDir.listFiles()?.size ?: 0)
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }

    @Test
    fun `controller recovers automatically when initial fetch fails and retry runs after network recovery`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val url = "https://lh3.googleusercontent.com/a/ACg8ocRecover=s96-c"
        val bitmapV1 = FakeImageBitmap("v1")
        var online = false

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                scope = storeScope,
                fetch = { _, _, _ ->
                    if (online) {
                        AccountAvatarFetchResult.Updated(bytes = pngV1)
                    } else {
                        AccountAvatarFetchResult.Failed(statusCode = null)
                    }
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes -> if (bytes.contentEquals(pngV1)) bitmapV1 else null },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)

            // Cold start offline -> bitmap absent, placeholder shown.
            controller.syncForUrl(url)
            assertNull(controller.bitmaps[url])

            // Network comes back -> resetRetry triggers immediate recovery without restart.
            online = true
            controller.refresh(url, force = false, resetRetry = true, cancelInFlight = true)
            assertSame(bitmapV1, controller.bitmaps[url])
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }

    @Test
    fun `resolve distinguishes cold loading neutral placeholder, cached ready, and failed fallback`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val url = "https://lh3.googleusercontent.com/a/ACg8ocStates=s96-c"
        val bitmapV1 = FakeImageBitmap("v1")
        var online = false

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                scope = storeScope,
                fetch = { _, _, _ ->
                    if (online) {
                        AccountAvatarFetchResult.Updated(bytes = pngV1)
                    } else {
                        AccountAvatarFetchResult.Failed(statusCode = null)
                    }
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes -> if (bytes.contentEquals(pngV1)) bitmapV1 else null },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)

            // No URL falls back immediately; an uncached URL starts in neutral Loading (no initial flash).
            assertEquals(AccountAvatarDisplayState.Fallback, controller.resolve(null, accountId = "acc-1"))
            assertEquals(AccountAvatarDisplayState.Loading, controller.resolve(url, accountId = "acc-1"))

            // Failed cold fetch transitions Loading -> Fallback.
            controller.syncForAccount(accountId = "acc-1", rawUrl = url)
            assertEquals(AccountAvatarDisplayState.Fallback, controller.resolve(url, accountId = "acc-1"))

            // Recovery transitions directly Fallback -> Ready without blinking back to Loading.
            online = true
            controller.refresh(url, force = false, resetRetry = true, cancelInFlight = true)
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url, accountId = "acc-1"))
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }

    @Test
    fun `same account URL change keeps previous picture visible until new photo decodes`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val url1 = "https://lh3.googleusercontent.com/a/ACg8ocSameV1=s96-c"
        val url2 = "https://lh3.googleusercontent.com/a/ACg8ocSameV2=s96-c"
        val bitmapV1 = FakeImageBitmap("v1")
        val bitmapV2 = FakeImageBitmap("v2")
        val url2Started = CompletableDeferred<Unit>()
        val url2Gate = CompletableDeferred<AccountAvatarFetchResult>()

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                scope = storeScope,
                fetch = { url, _, _ ->
                    if (url == url1) {
                        AccountAvatarFetchResult.Updated(bytes = pngV1)
                    } else {
                        url2Started.complete(Unit)
                        url2Gate.await()
                    }
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes ->
                    when {
                        bytes.contentEquals(pngV1) -> bitmapV1
                        bytes.contentEquals(pngV2) -> bitmapV2
                        else -> null
                    }
                },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)

            controller.syncForAccount(accountId = "acc-1", rawUrl = url1)
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url1, accountId = "acc-1"))

            val switchJob = launch {
                controller.syncForAccount(accountId = "acc-1", rawUrl = url2)
            }
            url2Started.await()

            // While url2 is in flight for the same account, v1 stays visible with zero placeholder flash.
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url2, accountId = "acc-1"))

            url2Gate.complete(AccountAvatarFetchResult.Updated(bytes = pngV2))
            switchJob.join()
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV2), controller.resolve(url2, accountId = "acc-1"))

            // Clearing the avatar URL immediately falls back rather than keeping the removed picture.
            controller.syncForAccount(accountId = "acc-1", rawUrl = null)
            assertEquals(AccountAvatarDisplayState.Fallback, controller.resolve(null, accountId = "acc-1"))
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }

    @Test
    fun `switching accounts isolates pictures even for an identical URL and drops late replies`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val sharedUrl = "https://lh3.googleusercontent.com/a/ACg8ocShared=s96-c"
        val bitmapA = FakeImageBitmap("alice")
        val bitmapB = FakeImageBitmap("bob")
        val bobStarted = CompletableDeferred<Unit>()
        val bobGate = CompletableDeferred<AccountAvatarFetchResult>()
        var fetchCount = 0

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                scope = storeScope,
                fetch = { _, _, _ ->
                    fetchCount += 1
                    if (fetchCount == 1) {
                        AccountAvatarFetchResult.Updated(bytes = pngV1)
                    } else {
                        bobStarted.complete(Unit)
                        bobGate.await()
                    }
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes ->
                    when {
                        bytes.contentEquals(pngV1) -> bitmapA
                        bytes.contentEquals(pngV2) -> bitmapB
                        else -> null
                    }
                },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)

            controller.syncForAccount(accountId = "alice", rawUrl = sharedUrl)
            assertEquals(AccountAvatarDisplayState.Ready(bitmapA), controller.resolve(sharedUrl, accountId = "alice"))

            // Before syncForAccount even starts for Bob, resolve never exposes Alice's picture to Bob.
            assertEquals(AccountAvatarDisplayState.Loading, controller.resolve(sharedUrl, accountId = "bob"))

            // Switch to Bob with the identical URL: Alice's bitmap and disk file must be purged immediately.
            val bobJob = async {
                controller.syncForAccount(accountId = "bob", rawUrl = sharedUrl)
            }
            bobStarted.await()
            assertEquals(AccountAvatarDisplayState.Loading, controller.resolve(sharedUrl, accountId = "bob"))
            assertNull(controller.bitmaps[sharedUrl])

            bobGate.complete(AccountAvatarFetchResult.Updated(bytes = pngV2))
            bobJob.await()
            assertEquals(AccountAvatarDisplayState.Ready(bitmapB), controller.resolve(sharedUrl, accountId = "bob"))
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }

    @Test
    fun `refresh with cancelInFlight does not flash Fallback or drop retainedBitmap while replacing in-flight load`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val url1 = "https://lh3.googleusercontent.com/a/ACg8ocCancelV1=s96-c"
        val url2 = "https://lh3.googleusercontent.com/a/ACg8ocCancelV2=s96-c"
        val bitmapV1 = FakeImageBitmap("v1")
        val bitmapV2 = FakeImageBitmap("v2")
        val firstUrl2Started = CompletableDeferred<Unit>()
        val firstUrl2Gate = CompletableDeferred<AccountAvatarFetchResult>()
        val secondUrl2Started = CompletableDeferred<Unit>()
        val secondUrl2Gate = CompletableDeferred<AccountAvatarFetchResult>()
        var url2Fetches = 0

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                scope = storeScope,
                fetch = { url, _, _ ->
                    if (url == url1) {
                        AccountAvatarFetchResult.Updated(bytes = pngV1)
                    } else {
                        url2Fetches += 1
                        if (url2Fetches == 1) {
                            firstUrl2Started.complete(Unit)
                            firstUrl2Gate.await()
                        } else {
                            secondUrl2Started.complete(Unit)
                            secondUrl2Gate.await()
                        }
                    }
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes ->
                    when {
                        bytes.contentEquals(pngV1) -> bitmapV1
                        bytes.contentEquals(pngV2) -> bitmapV2
                        else -> null
                    }
                },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)

            controller.syncForAccount(accountId = "acc-1", rawUrl = url1)
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url1, accountId = "acc-1"))

            // Start switching to url2; v1 remains retained while url2 loads.
            val firstLoad = launch {
                controller.syncForAccount(accountId = "acc-1", rawUrl = url2)
            }
            firstUrl2Started.await()
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url2, accountId = "acc-1"))

            // Network recovery / manual refresh cancels the in-flight load and starts a fresh one.
            val refreshJob = launch {
                controller.refresh(url2, force = false, resetRetry = true, cancelInFlight = true)
            }
            secondUrl2Started.await()
            firstLoad.join()

            // The cancelled predecessor must NOT flash Fallback or clear retainedBitmap.
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url2, accountId = "acc-1"))

            secondUrl2Gate.complete(AccountAvatarFetchResult.Updated(bytes = pngV2))
            refreshJob.join()
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV2), controller.resolve(url2, accountId = "acc-1"))
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }

    @Test
    fun `trimMemory releases in-memory bitmaps while preserving durable disk cache`(
        @TempDir tempDir: File,
    ) = runBlocking {
        val url = "https://lh3.googleusercontent.com/a/ACg8ocTrim=s96-c"
        val bitmapV1 = FakeImageBitmap("v1")
        var fetches = 0

        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val ctrlScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val store = AccountAvatarStore(
                folder = tempDir,
                scope = storeScope,
                fetch = { _, _, _ ->
                    fetches += 1
                    AccountAvatarFetchResult.Updated(bytes = pngV1)
                },
            )
            val controller = AccountAvatarController(
                decode = { bytes -> if (bytes.contentEquals(pngV1)) bitmapV1 else null },
                mainDispatcher = Dispatchers.Unconfined,
                decodeDispatcher = Dispatchers.Unconfined,
                scope = ctrlScope,
            )
            controller.attach(store)

            controller.syncForAccount(accountId = "acc-1", rawUrl = url)
            assertEquals(1, fetches)
            assertEquals(0L, controller.trimEpoch)
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url, accountId = "acc-1"))

            controller.trimMemory()
            assertTrue(controller.bitmaps.isEmpty())
            assertEquals(1L, controller.trimEpoch)
            assertEquals(AccountAvatarDisplayState.Loading, controller.resolve(url, accountId = "acc-1"))

            // Trimming again when already empty must not spuriously bump trimEpoch.
            controller.trimMemory()
            assertEquals(1L, controller.trimEpoch)

            // Reloading (driven by trimEpoch) hydrates from durable disk without any second network fetch.
            controller.load(url, accountId = "acc-1")
            assertEquals(1, fetches)
            assertEquals(AccountAvatarDisplayState.Ready(bitmapV1), controller.resolve(url, accountId = "acc-1"))
        } finally {
            ctrlScope.cancel()
            storeScope.cancel()
        }
    }
}
