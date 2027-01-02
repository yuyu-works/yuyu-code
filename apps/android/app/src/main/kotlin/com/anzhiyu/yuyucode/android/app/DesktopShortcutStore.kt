package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.RemoteShortcutEntry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow

/** Only the current write outlives the viewer. A new editor waits for it before reading. */
internal class DesktopShortcutStore(private val scope: CoroutineScope) {
    val changes = MutableStateFlow(0L)
    private var write: Job? = null
    val hasPendingWrite: Boolean get() = write != null

    suspend fun awaitWrite() {
        write?.join()
    }

    /** Called on the main thread. Install the job before a synchronous settings event can arrive. */
    fun save(change: suspend () -> List<RemoteShortcutEntry>): Deferred<List<RemoteShortcutEntry>>? {
        if (write != null) return null
        val job = scope.async(start = CoroutineStart.LAZY) { change() }
        write = job
        job.invokeOnCompletion { write = null }
        job.start()
        return job
    }
}
