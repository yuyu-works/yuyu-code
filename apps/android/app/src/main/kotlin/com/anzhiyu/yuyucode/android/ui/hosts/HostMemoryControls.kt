package com.anzhiyu.yuyucode.android.ui.hosts

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.memoryOverview
import com.anzhiyu.yuyucode.kit.client.setBotMemoryEnabled
import com.anzhiyu.yuyucode.kit.model.MemoryOverview

@Composable
internal fun rememberHostMemoryControls(client: HostClient): HostMemoryControls =
    remember(client) { HostMemoryControls(client) }

internal class HostMemoryControls(private val client: HostClient) {
    var overview by mutableStateOf<MemoryOverview?>(null)
        private set

    private var pendingBots by mutableStateOf<Boolean?>(null)
    val savingBots: Boolean get() = pendingBots != null
    val botEnabled: Boolean? get() = pendingBots ?: overview?.botEnabled

    private var readVersion = 0L

    suspend fun reload(): MemoryOverview {
        // An earlier read may outlive the refresh after a successful write.
        val version = ++readVersion
        val loaded = client.memoryOverview()
        if (version == readVersion) overview = loaded
        return overview ?: loaded
    }

    suspend fun setBotEnabled(enabled: Boolean) {
        val confirmed = overview?.botEnabled ?: return
        if (savingBots || confirmed == enabled) return
        pendingBots = enabled
        try {
            client.setBotMemoryEnabled(enabled)
            // The write is confirmed even if the following read fails.
            overview = overview?.copy(botEnabled = enabled)
            reload()
        } finally {
            pendingBots = null
        }
    }
}
