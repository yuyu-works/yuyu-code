package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.HostFsEntry
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** Return the original target for a separate decision only if the computer has no Trash. */
suspend fun HostClient.moveHostFileToTrash(entry: HostFsEntry): HostFsEntry? {
    try {
        fsDelete(entry.path, permanently = false)
        return null
    } catch (failure: HostRpcException) {
        if (!failure.isTrashUnavailable) throw failure
        return entry
    }
}

/** No automatic retry. Recheck what the user saw before issuing the irreversible request. */
suspend fun HostClient.deleteConfirmedHostFile(directory: String, entry: HostFsEntry, current: () -> Boolean): Boolean {
    if (!current()) return false
    val listing = fsListDir(directory, includeHidden = true)
    currentCoroutineContext().ensureActive()
    if (listing.path != directory || listing.entries.singleOrNull { it.path == entry.path } != entry || !current()) {
        return false
    }
    fsDelete(entry.path, permanently = true)
    return true
}
