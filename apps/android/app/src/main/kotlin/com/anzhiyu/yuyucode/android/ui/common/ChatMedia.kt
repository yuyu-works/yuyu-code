package com.anzhiyu.yuyucode.android.ui.common

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.system.ApkInstaller
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.android.ui.session.RemoteMediaPlayerDialog
import com.anzhiyu.yuyucode.kit.client.downloadMediaToDir
import com.anzhiyu.yuyucode.kit.model.MediaKind
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch

private val opening = ConcurrentHashMap.newKeySet<Triple<String, String?, String>>()

internal suspend fun <T> openChatMedia(
    hostId: String,
    sessionId: String?,
    path: String,
    current: () -> Boolean,
    download: suspend () -> T,
    present: (Result<T>) -> Unit,
) {
    val target = Triple(hostId, sessionId, path)
    if (!current() || !opening.add(target)) return
    try {
        val result = runCatching { download() }
        currentCoroutineContext().ensureActive()
        if (result.exceptionOrNull() !is CancellationException && current()) present(result)
    } finally {
        opening.remove(target)
    }
}

private data class Playing(val file: File, val link: LinkTapDecision.OpenMediaFile, val mime: String)

/** The download scope and player leave the composition together when the conversation changes. */
@Composable
internal fun rememberChatMediaOpener(
    app: AppModel,
    host: HostModel,
    sessionId: String?,
    botChat: Pair<String, String>? = null,
    current: () -> Boolean = { true },
): (LinkTapDecision.OpenMediaFile, String) -> Unit = key(host, sessionId, botChat) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var playing by remember { mutableStateOf<Playing?>(null) }
    playing?.let {
        RemoteMediaPlayerDialog(it.file, it.link.kind, it.link.title, it.mime) { playing = null }
    }
    val open: (LinkTapDecision.OpenMediaFile, String) -> Unit = { link, projectPath ->
        scope.launch {
            openChatMedia(host.id, sessionId, link.path, { app.hostById(host.id) === host && current() }, {
                app.showToast(YuyuStrings.t("Downloading…"))
                host.client.downloadMediaToDir(
                    cacheRoot = File(context.serverCacheDir, "remote-media"),
                    projectPath = projectPath,
                    path = link.path,
                    sessionId = sessionId,
                )
            }) { result ->
                result.onSuccess { (file, media) ->
                    val mime = media.mimeType.ifBlank {
                        when (link.kind) {
                            MediaKind.VIDEO -> "video/mp4"
                            MediaKind.AUDIO -> "audio/mpeg"
                            MediaKind.DOCUMENT -> "application/pdf"
                            else -> "application/octet-stream"
                        }
                    }
                    if (link.kind == MediaKind.VIDEO || link.kind == MediaKind.AUDIO) {
                        playing = Playing(file, link, mime)
                    } else if (ApkInstaller.isApkFile(file.name, mime)) {
                        app.apkInstaller.presentDownloadedApk(file, displayName = link.title, mimeType = mime)
                    } else {
                        shareOrOpenExportedFile(context, file, mime, preferOpen = true)
                    }
                }.onFailure { err ->
                    app.showToast(err.message ?: YuyuStrings.t("Media file is not accessible"))
                }
            }
        }
    }
    open
}
