package com.anzhiyu.yuyucode.android.ui.common

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import coil.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.kit.account.AccountAvatarStore
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

internal const val MAX_AVATAR_DECODE_SIDE_PX: Int = 512

/**
 * Computes a power-of-two [BitmapFactory.Options.inSampleSize] so decoded account avatars stay
 * bounded to [maxSidePx] per side without upscaling small profile images.
 */
internal fun calculateAvatarSampleSize(
    width: Int,
    height: Int,
    maxSidePx: Int = MAX_AVATAR_DECODE_SIDE_PX,
): Int {
    if (width <= 0 || height <= 0 || maxSidePx <= 0) return 1
    var sample = 1
    val largest = maxOf(width, height)
    while (largest / sample > maxSidePx) {
        sample *= 2
    }
    return sample
}

/**
 * Verifies that [bytes] represent a complete, decodable raster image bounded to [maxSidePx] per
 * side so truncated transfers or non-image payloads never overwrite a valid cached avatar.
 */
internal fun isDecodableAvatarImage(
    bytes: ByteArray,
    maxSidePx: Int = MAX_AVATAR_DECODE_SIDE_PX,
): Boolean = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching false
    val decodeOpts = BitmapFactory.Options().apply {
        inSampleSize = calculateAvatarSampleSize(bounds.outWidth, bounds.outHeight, maxSidePx)
    }
    val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts) ?: return@runCatching false
    decoded.recycle()
    true
}.getOrDefault(false)

/** Decodes raw avatar image bytes into a bounded [ImageBitmap], or returns null when unreadable. */
internal fun decodeAvatarBitmap(
    bytes: ByteArray,
    maxSidePx: Int = MAX_AVATAR_DECODE_SIDE_PX,
): ImageBitmap? = runCatching {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
    val decodeOpts = BitmapFactory.Options().apply {
        inSampleSize = calculateAvatarSampleSize(bounds.outWidth, bounds.outHeight, maxSidePx)
    }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, decodeOpts)?.asImageBitmap()
}.getOrNull()

/** Synchronous display state for an account avatar slot. */
internal sealed interface AccountAvatarDisplayState {
    /** A decoded bitmap is ready to draw immediately on frame 1. */
    data class Ready(val bitmap: ImageBitmap) : AccountAvatarDisplayState

    /** The remote/disk avatar is still loading with no retained photo yet; show a neutral tile. */
    data object Loading : AccountAvatarDisplayState

    /** No avatar URL is set, or loading failed without a cached copy; show the initial fallback. */
    data object Fallback : AccountAvatarDisplayState
}

/**
 * Coordinates Compose-observable decoded account avatar bitmaps with a durable [AccountAvatarStore].
 * Separated from [AccountAvatarRegistry] so unit tests can exercise lifecycle transitions without
 * depending on Android's main looper or [BitmapFactory].
 */
internal class AccountAvatarController(
    private val decode: (ByteArray) -> ImageBitmap? = { decodeAvatarBitmap(it) },
    private val mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
    private val decodeDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Default),
) {
    private data class BytesFingerprint(
        val size: Int,
        val sha256: ByteArray,
    ) {
        override fun equals(other: Any?): Boolean =
            this === other || (other is BytesFingerprint && size == other.size && sha256.contentEquals(other.sha256))

        override fun hashCode(): Int = 31 * size + sha256.contentHashCode()

        companion object {
            fun of(bytes: ByteArray): BytesFingerprint =
                BytesFingerprint(size = bytes.size, sha256 = CryptoPrimitives.sha256(bytes))
        }
    }

    @Volatile
    private var store: AccountAvatarStore? = null

    /** Compose-observable map from normalized avatar URL to decoded [ImageBitmap]. */
    val bitmaps = mutableStateMapOf<String, ImageBitmap>()

    /** Monotonically increasing signal bumped when [trimMemory] clears decoded bitmaps. */
    var trimEpoch by mutableLongStateOf(0L)
        private set

    private val failedUrls = mutableStateMapOf<String, Boolean>()
    private var activeAccountId by mutableStateOf<String?>(null)
    private var retainedAccountId by mutableStateOf<String?>(null)
    private var retainedBitmap by mutableStateOf<ImageBitmap?>(null)

    private val syncMutex = Mutex()
    private val fingerprints = ConcurrentHashMap<String, BytesFingerprint>()
    private val generation = AtomicInteger(0)
    private var lastSyncedAccountId: String? = null
    private var lastSyncedUrl: String? = null
    private var syncedInitialized: Boolean = false

    fun isAttached(): Boolean = store != null

    /**
     * Resolves the immediate display state for [rawUrl] without blocking on I/O:
     * - Cached exact hit -> [AccountAvatarDisplayState.Ready]
     * - Same account switching to a new URL -> keeps previous bitmap visible while loading
     * - Different account -> never reuses the previous account's picture
     * - Cold uncached load -> [AccountAvatarDisplayState.Loading] (neutral placeholder)
     * - Absent URL or failed load -> [AccountAvatarDisplayState.Fallback]
     */
    fun resolve(rawUrl: String?, accountId: String? = null): AccountAvatarDisplayState {
        val normalized = AccountAvatarStore.normalizeUrl(rawUrl)
            ?: return AccountAvatarDisplayState.Fallback
        if (!isAttached()) return AccountAvatarDisplayState.Fallback
        val cleanAccountId = accountId?.trim()?.takeIf { it.isNotEmpty() }
        val currentAccount = activeAccountId
        if (cleanAccountId != null && currentAccount != null && cleanAccountId != currentAccount) {
            return AccountAvatarDisplayState.Loading
        }
        bitmaps[normalized]?.let { return AccountAvatarDisplayState.Ready(it) }
        val failed = failedUrls[normalized] == true
        val retained = retainedBitmap
        if (!failed && retained != null && cleanAccountId != null && retainedAccountId == cleanAccountId) {
            return AccountAvatarDisplayState.Ready(retained)
        }
        if (failed) return AccountAvatarDisplayState.Fallback
        return AccountAvatarDisplayState.Loading
    }

    /** Attaches the application-scoped [AccountAvatarStore] and subscribes to background revalidation updates. */
    fun attach(avatarStore: AccountAvatarStore) {
        val previous = store
        if (previous === avatarStore) return
        previous?.setUpdateListener(null)
        store = avatarStore
        avatarStore.setUpdateListener { url, bytes ->
            val gen = generation.get()
            scope.launch {
                publishBytes(url = url, bytes = bytes, expectedGen = gen, expectedStore = avatarStore)
            }
        }
    }

    /**
     * Synchronizes active account avatar state with [rawUrl], pruning obsolete cached images when
     * the account switches, changes avatar, removes its avatar, or signs out, then loads [rawUrl].
     */
    suspend fun syncForUrl(rawUrl: String?) {
        syncForAccount(accountId = lastSyncedAccountId, rawUrl = rawUrl)
    }

    /**
     * Synchronizes active account avatar state with [accountId] and [rawUrl].
     *
     * - Switching accounts or signing out clears previous pictures immediately so one account can
     *   never see another's photo, even if both share the same URL.
     * - Changing URLs for the same signed-in account retains the current bitmap while the new
     *   image loads so the avatar transitions without flashing a placeholder.
     */
    suspend fun syncForAccount(accountId: String?, rawUrl: String?) {
        val activeStore = store ?: return
        val cleanAccountId = accountId?.trim()?.takeIf { it.isNotEmpty() }
        val normalized = AccountAvatarStore.normalizeUrl(rawUrl)
        withContext(NonCancellable) {
            syncMutex.withLock {
                val previousAccountId = lastSyncedAccountId
                val previousUrl = lastSyncedUrl
                val accountSwitched = syncedInitialized &&
                    (previousAccountId != cleanAccountId) &&
                    (previousAccountId != null || cleanAccountId != null)
                val urlChanged = !syncedInitialized || previousUrl != normalized
                val sameAccountPhotoChange = syncedInitialized &&
                    cleanAccountId != null &&
                    previousAccountId == cleanAccountId &&
                    normalized != null &&
                    previousUrl != null &&
                    previousUrl != normalized
                val switchedAway = accountSwitched || (syncedInitialized && previousUrl != normalized) || normalized == null
                if (switchedAway) {
                    generation.incrementAndGet()
                }
                lastSyncedAccountId = cleanAccountId
                lastSyncedUrl = normalized
                syncedInitialized = true

                if (accountSwitched) {
                    // Purge the previous account first even if the incoming account shares the URL.
                    activeStore.syncActiveUrl(null)
                    if (normalized != null) {
                        activeStore.syncActiveUrl(normalized)
                    }
                    pruneDecoded(
                        keepUrl = null,
                        nextAccountId = cleanAccountId,
                        retainSameAccountBitmap = false,
                        previousUrl = null,
                    )
                } else if (urlChanged) {
                    activeStore.syncActiveUrl(normalized)
                    pruneDecoded(
                        keepUrl = normalized,
                        nextAccountId = cleanAccountId,
                        retainSameAccountBitmap = sameAccountPhotoChange,
                        previousUrl = previousUrl,
                    )
                } else {
                    withContext(mainDispatcher) {
                        activeAccountId = cleanAccountId
                    }
                }
            }
        }
        if (normalized != null) {
            load(normalized)
        }
    }

    /** Loads and decodes the avatar for [rawUrl] via the attached [AccountAvatarStore]. */
    suspend fun load(rawUrl: String?, accountId: String? = null) {
        val activeStore = store ?: return
        val normalized = AccountAvatarStore.normalizeUrl(rawUrl) ?: return
        val cleanAccountId = accountId?.trim()?.takeIf { it.isNotEmpty() }
        val currentAccount = activeAccountId
        if (cleanAccountId != null && currentAccount != null && cleanAccountId != currentAccount) {
            return
        }
        val gen = generation.get()
        try {
            val bytes = activeStore.load(normalized)
            if (bytes == null) {
                markLoadFailed(url = normalized, expectedGen = gen, expectedStore = activeStore)
                return
            }
            val published = publishBytes(url = normalized, bytes = bytes, expectedGen = gen, expectedStore = activeStore)
            if (!published) {
                markLoadFailed(url = normalized, expectedGen = gen, expectedStore = activeStore)
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            markLoadFailed(url = normalized, expectedGen = gen, expectedStore = activeStore)
        }
    }

    /**
     * Retries or force-revalidates the avatar for [rawUrl], optionally resetting in-memory retry
     * backoff first (for foreground return, network recovery, or manual user refresh).
     */
    suspend fun refresh(
        rawUrl: String?,
        force: Boolean = false,
        resetRetry: Boolean = false,
        cancelInFlight: Boolean = false,
    ) {
        val activeStore = store ?: return
        val normalized = AccountAvatarStore.normalizeUrl(rawUrl) ?: return
        val gen = if (resetRetry && cancelInFlight) {
            // Bump generation before cancelling in-flight loads so a cancelled predecessor cannot
            // call markLoadFailed and flash Fallback or drop retainedBitmap while refresh runs.
            generation.incrementAndGet()
        } else {
            generation.get()
        }
        try {
            if (resetRetry) {
                activeStore.resetRetryState(cancelInFlight = cancelInFlight)
            }
            val bytes = if (force) {
                activeStore.refresh(normalized)
            } else {
                activeStore.load(normalized)
            }
            if (bytes == null) {
                markLoadFailed(url = normalized, expectedGen = gen, expectedStore = activeStore)
                return
            }
            val published = publishBytes(url = normalized, bytes = bytes, expectedGen = gen, expectedStore = activeStore)
            if (!published) {
                markLoadFailed(url = normalized, expectedGen = gen, expectedStore = activeStore)
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            // Never clear an already-displayed valid avatar on transient refresh errors.
            markLoadFailed(url = normalized, expectedGen = gen, expectedStore = activeStore)
        }
    }

    /** Releases memory-only decoded bitmaps under memory pressure while keeping disk cache intact. */
    fun trimMemory() {
        fingerprints.clear()
        scope.launch(mainDispatcher) {
            val hadEntries = bitmaps.isNotEmpty() || retainedBitmap != null
            bitmaps.clear()
            retainedAccountId = null
            retainedBitmap = null
            if (hadEntries) {
                trimEpoch += 1L
            }
        }
    }

    /** Clears all decoded bitmaps and resets the backing store. */
    suspend fun clear() {
        val activeStore = store
        withContext(NonCancellable) {
            syncMutex.withLock {
                generation.incrementAndGet()
                lastSyncedAccountId = null
                lastSyncedUrl = null
                syncedInitialized = false
                fingerprints.clear()
                withContext(mainDispatcher) {
                    bitmaps.clear()
                    failedUrls.clear()
                    activeAccountId = null
                    retainedAccountId = null
                    retainedBitmap = null
                }
                activeStore?.clear()
            }
        }
    }

    private suspend fun pruneDecoded(
        keepUrl: String?,
        nextAccountId: String?,
        retainSameAccountBitmap: Boolean,
        previousUrl: String?,
    ) {
        if (keepUrl == null) {
            fingerprints.clear()
            withContext(mainDispatcher) {
                bitmaps.clear()
                failedUrls.clear()
                activeAccountId = nextAccountId
                retainedAccountId = null
                retainedBitmap = null
            }
            return
        }
        fingerprints.keys.retainAll(setOf(keepUrl))
        withContext(mainDispatcher) {
            val carried = if (retainSameAccountBitmap) {
                previousUrl?.let { bitmaps[it] } ?: retainedBitmap
            } else {
                null
            }
            val staleKeys = bitmaps.keys.filter { it != keepUrl }
            staleKeys.forEach { bitmaps.remove(it) }
            val staleFailed = failedUrls.keys.filter { it != keepUrl }
            staleFailed.forEach { failedUrls.remove(it) }
            activeAccountId = nextAccountId
            if (retainSameAccountBitmap && carried != null && nextAccountId != null) {
                retainedAccountId = nextAccountId
                retainedBitmap = carried
            } else {
                retainedAccountId = null
                retainedBitmap = null
            }
        }
    }

    private suspend fun markLoadFailed(
        url: String,
        expectedGen: Int,
        expectedStore: AccountAvatarStore,
    ) {
        if (generation.get() != expectedGen || store !== expectedStore) return
        val active = expectedStore.activeUrlOrNull()
        if (active != null && active != url) return
        withContext(mainDispatcher) {
            if (generation.get() != expectedGen || store !== expectedStore) return@withContext
            val latestActive = expectedStore.activeUrlOrNull()
            if (latestActive != null && latestActive != url) return@withContext
            if (!bitmaps.containsKey(url)) {
                failedUrls[url] = true
                retainedAccountId = null
                retainedBitmap = null
            }
        }
    }

    private suspend fun publishBytes(
        url: String,
        bytes: ByteArray,
        expectedGen: Int,
        expectedStore: AccountAvatarStore,
    ): Boolean {
        if (generation.get() != expectedGen || store !== expectedStore) return true
        val active = expectedStore.activeUrlOrNull()
        if (active != null && active != url) return true
        val latestBeforeDecode = expectedStore.peekCached(url)
        if (latestBeforeDecode != null && !latestBeforeDecode.contentEquals(bytes)) return true
        val fp = BytesFingerprint.of(bytes)
        if (fingerprints[url] == fp && bitmaps.containsKey(url)) {
            withContext(mainDispatcher) {
                failedUrls.remove(url)
            }
            return true
        }
        val decoded = withContext(decodeDispatcher) { decode(bytes) } ?: return false
        if (generation.get() != expectedGen || store !== expectedStore) return true
        withContext(mainDispatcher) {
            if (generation.get() != expectedGen || store !== expectedStore) return@withContext
            val latestActive = expectedStore.activeUrlOrNull()
            if (latestActive != null && latestActive != url) return@withContext
            val latestAfterDecode = expectedStore.peekCached(url)
            if (latestAfterDecode != null && !latestAfterDecode.contentEquals(bytes)) return@withContext
            fingerprints[url] = fp
            bitmaps[url] = decoded
            failedUrls.remove(url)
            val currentAccount = activeAccountId
            if (currentAccount != null) {
                retainedAccountId = currentAccount
                retainedBitmap = decoded
            }
        }
        return true
    }
}

/** Process-wide Compose-observable registry for signed-in account avatars. */
object AccountAvatarRegistry {
    private val controller = AccountAvatarController()

    internal val bitmaps
        get() = controller.bitmaps

    internal val trimEpoch: Long
        get() = controller.trimEpoch

    fun isAttached(): Boolean = controller.isAttached()

    fun attach(avatarStore: AccountAvatarStore) = controller.attach(avatarStore)

    internal fun resolve(rawUrl: String?, accountId: String? = null): AccountAvatarDisplayState =
        controller.resolve(rawUrl = rawUrl, accountId = accountId)

    suspend fun syncForUrl(rawUrl: String?) = controller.syncForUrl(rawUrl)

    suspend fun syncForAccount(accountId: String?, rawUrl: String?) =
        controller.syncForAccount(accountId = accountId, rawUrl = rawUrl)

    suspend fun load(rawUrl: String?, accountId: String? = null) =
        controller.load(rawUrl = rawUrl, accountId = accountId)

    suspend fun refresh(
        rawUrl: String?,
        force: Boolean = false,
        resetRetry: Boolean = false,
        cancelInFlight: Boolean = false,
    ) = controller.refresh(
        rawUrl = rawUrl,
        force = force,
        resetRetry = resetRetry,
        cancelInFlight = cancelInFlight,
    )

    fun trimMemory() = controller.trimMemory()

    suspend fun clear() = controller.clear()
}

/**
 * Renders the account avatar photo from [AccountAvatarRegistry] (backed by durable local storage
 * and automatic failure recovery), falling back to Coil only in standalone previews where no
 * [AccountAvatarStore] has been attached.
 */
@Composable
internal fun AccountAvatarPhoto(
    avatarUrl: String?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    accountId: String? = null,
) {
    val normalizedUrl = remember(avatarUrl) { AccountAvatarStore.normalizeUrl(avatarUrl) }
    if (normalizedUrl == null) return
    val trimEpoch = AccountAvatarRegistry.trimEpoch
    val state = AccountAvatarRegistry.resolve(rawUrl = normalizedUrl, accountId = accountId)
    LaunchedEffect(accountId, normalizedUrl, trimEpoch) {
        AccountAvatarRegistry.load(rawUrl = normalizedUrl, accountId = accountId)
    }
    if (state is AccountAvatarDisplayState.Ready) {
        Image(
            bitmap = state.bitmap,
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = modifier,
        )
    } else if (!AccountAvatarRegistry.isAttached()) {
        AsyncImage(
            model = normalizedUrl,
            contentDescription = contentDescription,
            contentScale = ContentScale.Crop,
            modifier = modifier,
        )
    }
}
