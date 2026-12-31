package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.firstOrNull

/** Read immediately, then retry a failed request once on each new connection. */
suspend fun readDiffOnReconnect(connections: Flow<Any?>, read: suspend () -> Boolean) {
    var attempted = false
    var last: Any? = null
    connections.firstOrNull { connection ->
        if (attempted && (connection == null || connection == last)) return@firstOrNull false
        attempted = true
        last = connection
        read()
    }
}
