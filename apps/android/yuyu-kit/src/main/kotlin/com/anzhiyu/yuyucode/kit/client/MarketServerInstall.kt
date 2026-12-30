package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.model.MarketServer
import com.anzhiyu.yuyucode.kit.model.MarketSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

/** One open form, bound to its original computer and server. Never retain the submitted keys. */
class MarketServerInstall(private val client: HostClient, private val id: String) {
    private var targetVersion: String? = null
    var registered = false
        private set

    fun nameFor(current: List<MarketServer>, sourceId: String = id): String =
        MarketServer.nameFor(sourceId, current.filterNot { it.id == id })

    /** Registration errors propagate. False means only the key write needs another attempt. */
    suspend fun install(
        values: Map<String, String>,
        onRegistered: (MarketSettings) -> Unit,
        isCurrent: () -> Boolean = { true },
        prepare: suspend () -> MarketServer,
    ): Boolean {
        suspend fun checkCurrent() {
            currentCoroutineContext().ensureActive()
            if (!isCurrent()) throw CancellationException()
        }
        checkCurrent()
        if (!registered) {
            val added = prepare()
            require(added.id == id)
            val updated = client.editMarketServers(put = listOf(added), isCurrent = isCurrent)
            checkCurrent()
            targetVersion = updated.mcpKeyTargetVersions[id]
            registered = true
            onRegistered(updated)
        }
        checkCurrent()
        val filled = values.mapValues { it.value.trim() }.filterValues { it.isNotEmpty() }
        if (filled.isEmpty()) return true
        val saved = try {
            client.setMarketKeys(id, filled, targetVersion)
            true
        } catch (_: Exception) {
            // An error returned by a host may echo the input.
            false
        }
        checkCurrent()
        return saved
    }
}
