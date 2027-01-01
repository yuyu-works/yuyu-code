package com.anzhiyu.yuyucode.kit.model

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Bounded per-viewer FIFO cache of decoded custom cursor pictures (`max 64`).
 *
 * Decoding runs on [decodeDispatcher] off the UI thread, each image id is decoded at most once
 * while cached, and any in-flight decode from a previous viewer is discarded on [reset] or when
 * a new viewer becomes [ready].
 */
class RemoteDesktopCursorImageCache<T : Any>(
    private val scope: CoroutineScope,
    private val decodeDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val decode: suspend (RemoteDesktopCursorImage) -> T?,
    private val onChanged: () -> Unit = {},
) {
    private val lock = Any()
    private var epoch: Long = 0L
    private var viewerId: String? = null
    private var _enabled: Boolean = false
    private val order = ArrayDeque<String>(MAX_ENTRIES)
    private val jobs = HashMap<String, Job>(MAX_ENTRIES)
    private val decoding = HashSet<String>(MAX_ENTRIES)
    private val pictures = HashMap<String, T>(MAX_ENTRIES)

    val enabled: Boolean
        get() = synchronized(lock) { _enabled }

    val size: Int
        get() = synchronized(lock) { order.size }

    fun ready(viewerId: String, capabilities: List<String>) {
        val supported = REMOTE_DESKTOP_CURSOR_IMAGE_CAPABILITY in capabilities
        val toCancel = ArrayList<Job>()
        var changed = false
        synchronized(lock) {
            if (this.viewerId != viewerId || _enabled != supported) {
                changed = clearLocked(toCancel) || _enabled != supported
            }
            this.viewerId = viewerId
            _enabled = supported
        }
        toCancel.forEach { it.cancel() }
        if (changed) onChanged()
    }

    fun reset() {
        val toCancel = ArrayList<Job>()
        val changed = synchronized(lock) {
            val hadEntries = clearLocked(toCancel)
            val wasEnabled = _enabled
            viewerId = null
            _enabled = false
            hadEntries || wasEnabled
        }
        toCancel.forEach { it.cancel() }
        if (changed) onChanged()
    }

    fun add(image: RemoteDesktopCursorImage): Job? {
        val id = image.id
        var evictedJob: Job? = null
        var evictedVisible = false
        val job: Job = synchronized(lock) {
            if (!_enabled || id in jobs) return null
            if (order.size >= MAX_ENTRIES) {
                val oldest = order.removeFirst()
                evictedJob = jobs.remove(oldest)
                val evictedDecoding = decoding.remove(oldest)
                val evictedPicture = pictures.remove(oldest) != null
                evictedVisible = evictedPicture || evictedDecoding
            }
            order.addLast(id)
            decoding.add(id)
            val currentEpoch = epoch
            val created = scope.launch(start = CoroutineStart.LAZY) {
                val decoded = try {
                    withContext(decodeDispatcher) { decode(image) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    null
                }
                val currentJob = coroutineContext[Job]
                val changed = synchronized(lock) {
                    if (epoch != currentEpoch || jobs[id] !== currentJob) {
                        false
                    } else {
                        val wasDecoding = decoding.remove(id)
                        if (decoded != null) {
                            pictures[id] = decoded
                            true
                        } else {
                            wasDecoding
                        }
                    }
                }
                if (changed) onChanged()
            }
            jobs[id] = created
            created
        }
        evictedJob?.cancel()
        if (evictedVisible) onChanged()
        job.start()
        return job
    }

    fun picture(cursor: RemoteDesktopCursorState): T? = picture(cursor.visible, cursor.image)

    fun picture(visible: Boolean, imageId: String?): T? {
        if (!visible || imageId == null) return null
        return synchronized(lock) {
            if (!_enabled) null else pictures[imageId]
        }
    }

    fun isDecoding(imageId: String?): Boolean {
        if (imageId == null) return false
        return synchronized(lock) { _enabled && imageId in decoding }
    }

    private fun clearLocked(toCancel: MutableList<Job>): Boolean {
        epoch++
        val hadState = order.isNotEmpty() || pictures.isNotEmpty() || jobs.isNotEmpty() || decoding.isNotEmpty()
        toCancel.addAll(jobs.values)
        jobs.clear()
        decoding.clear()
        order.clear()
        pictures.clear()
        return hadState
    }

    companion object {
        const val MAX_ENTRIES: Int = 64
    }
}
