package com.anzhiyu.yuyucode.android.ui.artifacts

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.kit.client.ShareSession
import com.anzhiyu.yuyucode.kit.client.openSharedLink
import com.anzhiyu.yuyucode.kit.client.shareVisitors
import com.anzhiyu.yuyucode.kit.model.ArtifactKind
import com.anzhiyu.yuyucode.kit.model.ShareAccess
import com.anzhiyu.yuyucode.kit.model.SharePage
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import com.anzhiyu.yuyucode.kit.model.SharingTarget
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.UUID

@Composable
internal fun ShareSheet(
    app: AppModel,
    host: HostModel,
    session: ShareSession,
    input: () -> ShareSession.Input,
    title: String,
    kind: ArtifactKind,
    onSettings: () -> Unit,
    onRequestOpenExternal: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val ui by host.state.collectAsState()
    val companyOff by app.state.collectSliceAsState { !it.instancePolicy.allowPublicSharing }
    val revision by session.revision.collectAsState()
    val current by rememberUpdatedState(input)
    val now = input().copy(companyOff = companyOff)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val writes = remember(host) { CoroutineScope(host.dispatcher + requireNotNull(host.scopeJob)) }
    val haptics = rememberYuyuHaptics()
    var refresh by remember { mutableIntStateOf(0) }
    var visitors by remember { mutableStateOf<Int?>(null) }
    val snapshot = remember(session, revision, now, visitors) { session.snapshot(now, visitors) }
    val page = snapshot.id.selection.page
    val ready = snapshot.availability == ShareSession.Availability.Ready
    val data = SharePageData(
        title, ui.name, kind, page, session.status, now.head, page?.let { ui.phoneTime(it.publishedAt) },
        visitors, session.doing, snapshot.failed, snapshot.id.selection.target, snapshot.plan,
        snapshot.availability, session.unmatched, session.destinationChanged, snapshot.id,
    )

    DisposableEffect(session) { onDispose { session.close() } }
    LaunchedEffect(session, now) { session.discardStaleFailure(now) }
    LaunchedEffect(session, now.connection, now.allowed, refresh) {
        if (now.connection != null && now.allowed) {
            host.refreshCloudEnabled()
            if (isActive && current().connection == now.connection) session.open(current())
        }
    }

    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val counted = page?.takeIf {
        ready && now.cloudEnabled && session.status?.kettu?.offered != false &&
            it.target == SharingTarget.KETTU && !it.otherAccount && it.openTo != null && it.openTo != ShareAccess.PRIVATE
    }
    LaunchedEffect(counted, lifecycle, now.connection) {
        visitors = null
        if (counted != null) lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (isActive && session.page == counted && current().cloudEnabled) {
                visitors = try {
                    host.client.shareVisitors(counted.id)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
                delay(15_000)
            }
        }
    }

    fun valid() = ready && session.snapshot(current()).let {
        it.id == snapshot.id && it.availability == ShareSession.Availability.Ready
    }
    fun share(item: SharePage.Item, operation: ShareOperation): Boolean {
        if (session.item(snapshot, current()) != item) return false
        val content = when (operation) {
            ShareOperation.Code -> item.code ?: return false
            ShareOperation.Address -> item.url
            else -> item.code?.let { YuyuStrings.tf("%@\nAccess code: %@", item.url, it) } ?: item.url
        }
        if (operation == ShareOperation.Send) {
            if (!item.canSend) return false
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, content)
            }
            context.startActivity(Intent.createChooser(intent, null))
        } else {
            return copyShare(context, content, item.code != null && operation != ShareOperation.Address)
        }
        return true
    }

    SharePageView(
        data,
        ShareActions(
            dismiss = onDismiss,
            refresh = { refresh++ },
            settings = onSettings,
            open = {
                if (valid() && page != null && snapshot.plan.open) scope.launch {
                    val own = page.target == SharingTarget.KETTU && !page.otherAccount && current().cloudEnabled
                    val url = if (own) runCatching { host.client.openSharedLink(page.id) }.getOrNull() else null
                    if (isActive && session.page == page) onRequestOpenExternal(url ?: page.url)
                }
            },
            target = { if (valid()) session.select(it) },
            share = ::share,
            act = { action, confirmed ->
                if (valid()) {
                    if (action is Action.Access && page == null && snapshot.plan.levels == SharePage.Control.On) {
                        session.select(action.level)
                    } else {
                        val job = session.submit(writes, action, snapshot, confirmed) { current() }
                        scope.launch {
                            job.join()
                            if (session.snapshot(current()).failed != null) haptics.reject()
                        }
                    }
                }
            },
        ),
    )
}

private fun copyShare(context: Context, text: String, sensitive: Boolean): Boolean {
    val manager = context.applicationContext.getSystemService(ClipboardManager::class.java) ?: return false
    val clip = ClipData.newPlainText(null, text)
    if (!sensitive) {
        manager.setPrimaryClip(clip)
        return true
    }
    val marker = UUID.randomUUID().toString()
    clip.description.extras = PersistableBundle().apply {
        putBoolean("android.content.extra.IS_SENSITIVE", true)
        putString("share-copy", marker)
    }
    manager.setPrimaryClip(clip)
    // Do not keep the code or read clipboard contents to identify this copy.
    val handler = Handler(Looper.getMainLooper())
    val lifecycle = ProcessLifecycleOwner.get().lifecycle
    fun expire() {
        if (manager.primaryClipDescription?.extras?.getString("share-copy") == marker) {
            if (Build.VERSION.SDK_INT >= 28) manager.clearPrimaryClip()
            else manager.setPrimaryClip(ClipData.newPlainText(null, ""))
        }
    }
    handler.postDelayed({
        // Android may deny the clipboard to background apps. Check again once the app is active.
        expire()
        if (!lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
            lifecycle.addObserver(object : LifecycleEventObserver {
                override fun onStateChanged(source: androidx.lifecycle.LifecycleOwner, event: Lifecycle.Event) {
                    if (event == Lifecycle.Event.ON_RESUME) {
                        source.lifecycle.removeObserver(this)
                        handler.post { expire() }
                    }
                }
            })
        }
    }, 60_000)
    return true
}
