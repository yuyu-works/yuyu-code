package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.RemoteShortcut
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Keep edits in order even when the viewer rotates or closes before the reply. */
internal class DesktopShortcutWrites(private val host: HostModel, private val scope: CoroutineScope) {
    private class Edit(val epoch: Long, val items: List<RemoteShortcut>)
    private var pending by mutableStateOf(emptyMap<String, Edit>())
    private val writer = Mutex()

    fun draft(os: String, epoch: Long): List<RemoteShortcut>? = pending[os]?.takeIf { it.epoch == epoch }?.items

    fun submit(os: String, items: List<RemoteShortcut>) {
        val edit = Edit(host.state.value.connectionEpoch, items)
        pending = pending + (os to edit)
        scope.launch {
            writer.withLock {
                if (pending[os] !== edit) return@withLock
                try {
                    val state = host.state.value
                    if (!host.isOnline || state.connectionEpoch != edit.epoch || state.desktopShortcuts == null) {
                        return@withLock
                    }
                    val patch = HostSettingsPatch(buildJsonObject {
                        put("remoteDesktop", buildJsonObject {
                            put("shortcuts", buildJsonObject { put(os, RemoteShortcut.encode(items)) })
                        })
                    })
                    val reply = host.client.updateHostSettings(patch)
                    val confirmed = checkNotNull(reply.desktopShortcuts)
                    host.applyHostSettings(reply, state.settingsRevision)
                    // A concurrent read may predate the write, or another phone may have won.
                    val current = host.state.value
                    if (pending[os] === edit && current.connectionEpoch == edit.epoch &&
                        current.desktopShortcuts?.get(os) != confirmed[os]
                    ) host.refreshHostSettings()
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    if (pending[os] === edit) {
                        host.app?.showToast(YuyuStrings.t("Couldn't save it"))
                        host.refreshHostSettings()
                    }
                } finally {
                    if (pending[os] === edit) pending = pending - os
                }
            }
        }
    }
}
