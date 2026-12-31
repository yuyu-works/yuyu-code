package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.firstOrNull

/** Read immediately, then retry a failed request once on each new connection. */
suspend fun readDiffOnReconnect(epochs: Flow<Long?>, read: suspend () -> Boolean) {
    var attempted = false
    var last: Long? = null
    epochs.firstOrNull { epoch ->
        if (attempted && (epoch == null || epoch == last)) return@firstOrNull false
        attempted = true
        last = epoch
        read()
    }
}
