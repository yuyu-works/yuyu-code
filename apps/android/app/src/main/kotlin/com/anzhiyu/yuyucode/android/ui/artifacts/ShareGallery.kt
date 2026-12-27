package com.anzhiyu.yuyucode.android.ui.artifacts

import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import com.anzhiyu.yuyucode.android.BuildConfig
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AllowLandscapeEffect
import com.anzhiyu.yuyucode.kit.client.ShareSession.Availability
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.model.SharePage.Action
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** An isolated drawer. Even Open, Copy, Send and Settings have no external effects. */
@Composable
internal fun ShareGalleryOrApp(app: @Composable () -> Unit) {
    if (!(BuildConfig.DEBUG || BuildConfig.BENCH)) return app()
    val activity = LocalActivity.current
    val id = remember(activity) { activity?.intent?.getStringExtra("yuyu_share_case") } ?: return app()
    val tap = remember(activity) {
        when (activity?.intent?.getStringExtra("yuyu_share_tap")) {
            "c" -> ShareAccess.CODE
            "p" -> ShareAccess.PRIVATE
            "g" -> ShareAccess.PUBLIC
            else -> null
        }
    }
    AllowLandscapeEffect()
    var visible by remember { mutableStateOf(true) }
    var sample by remember(id) { mutableStateOf(example(id)) }
    var tapped by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxSize().background(Palette.colors.card).clickable { visible = true })
    if (!visible) return
    val s = sample
    val plan = s.plan()
    val data = SharePageData(
        if (YuyuStrings.isChinese()) "iPhone 首页会话列表 新稿" else "iPhone Home session list",
        "MacBook Pro", ArtifactKind.WEB, s.page, s.status, s.head, s.page?.publishedAt, s.visitors,
        s.doing, s.failed, s.target, plan,
        if (s.status == null) Availability.Loading
        else Availability.Ready,
        buttonKey = s,
    )
    SharePageView(
        data,
        ShareActions(
            dismiss = { visible = false },
            refresh = {}, settings = {}, open = {},
            target = { sample = s.copy(target = it, failed = null) },
            share = { item, operation ->
                s == sample && item == s.page?.let(plan::item) && (operation != ShareOperation.Send || item.canSend)
            },
            act = { action, _ ->
                if (s == sample && s.doing == null) {
                    if (action is Action.Access && s.page == null) {
                        sample = s.copy(choice = action.level, failed = null)
                    } else {
                        sample = s.copy(doing = action, failed = null)
                        scope.launch {
                            delay(400)
                            sample = s.apply(action)
                        }
                    }
                }
            },
        ),
        autoTap = tap.takeUnless { tapped },
        onTapped = { tapped = true },
    )
}

private data class Sample(
    val status: SharingStatus?,
    val page: PublishedArtifact?,
    val target: SharingTarget,
    val choice: ShareAccess,
    val head: Int,
    val visitors: Int,
    val cloud: Boolean,
    val companyOff: Boolean,
    val doing: Action?,
    val failed: SharePage.Failure?,
) {
    fun plan() = SharePage.plan(page, status, head, cloud, visitors, doing, failed, target, choice, companyOff = companyOff)

    fun apply(action: Action): Sample {
        if (action == Action.Unpublish) return example(if (companyOff) "nowhere-company" else "new")
        if (action == Action.Publish) return example(if (target == SharingTarget.CLOUDFLARE) "cloudflare" else choice.rawValue)
        val old = page ?: return this
        val next = when (action) {
            is Action.Access -> old.copy(access = action.level, reportedCode = "7k4m".takeIf { action.level == ShareAccess.CODE },
                codeLocked = false)
            Action.NewCode -> old.copy(reportedCode = if (old.code == "7k4m") "8h2n" else "7k4m", codeLocked = false)
            Action.Update -> old.copy(version = head, publishedAt = System.currentTimeMillis().toDouble())
            else -> old
        }
        return copy(status = status?.copy(published = listOf(next)), page = next, failed = null, doing = null)
    }
}

private fun example(id: String): Sample {
    val cloudflare = id.startsWith("cloudflare") || id.endsWith("-cloudflare")
    val target = if (cloudflare) SharingTarget.CLOUDFLARE else SharingTarget.KETTU
    val fresh = id.startsWith("new-") || id.startsWith("publish") || id.startsWith("nowhere") ||
        id == "new" || id == "loading"
    val access = when {
        id.startsWith("private") || id == "changing" || id == "change-failed" -> ShareAccess.PRIVATE
        id.startsWith("code") || id == "company-off" -> ShareAccess.CODE
        else -> ShareAccess.PUBLIC
    }
    val choice = when (id) {
        "new-two", "publish-failed" -> ShareAccess.CODE
        "publishing" -> ShareAccess.PUBLIC
        else -> ShareAccess.PRIVATE
    }
    val doing = when (id) {
        "changing" -> Action.Access(ShareAccess.CODE)
        "publishing" -> Action.Publish
        else -> null
    }
    val failed = when (id) {
        "change-failed" -> SharePage.Failure(Action.Access(ShareAccess.CODE), SharingFailureException("network"))
        "update-failed", "update-failed-long" -> SharePage.Failure(Action.Update,
            SharingFailureException(if (id.endsWith("long")) "unsupported_file" else "network"))
        "publish-failed", "publish-failed-long" -> SharePage.Failure(Action.Publish,
            SharingFailureException(if (id.endsWith("long")) "storage_full" else "network"))
        else -> null
    }
    val head = if (id.contains("newer") || id.startsWith("update-") ||
        id in listOf("change-failed", "other-account", "company-off")) 12 else 11
    val visitors = when (id) {
        "private-auto" -> 2
        "newer", "public-auto-watch", "code-watch", "cloudflare" -> 3
        else -> 0
    }
    val email = "lin@example.com"
    val page = if (fresh) null else PublishedArtifact(
        "art_report", if (cloudflare) "https://home-list.lin-demo.workers.dev/" else "https://k3m8tq2hva.yuyupage.com/",
        11, System.currentTimeMillis() - 30_000.0, target, id == "other-account" || id == "cloud-off",
        email.takeIf { id == "other-account" }, access, "7k4m".takeIf { access == ShareAccess.CODE },
        id == "code-locked", id == "taken-down",
    )
    val full = id == "nearly-full" || id == "newer-over-full"
    val status = if (id == "loading") null else SharingStatus(
        SharingStatus.Yuyu(
            SharingStatus.Yuyu.Account(email).takeUnless { id == "nowhere" },
            SharingStatus.Yuyu.Storage(if (full) 10.83e9 else 4.56e9, 11.4e9),
            if (id == "new-only-cloudflare") null else id != "closed" && id != "nowhere-closed",
        ),
        SharingStatus.Cloudflare("demo", "lin-demo").takeIf { cloudflare || id == "new-two" },
        listOfNotNull(page), SharingStatus.Auto(id.contains("auto") || id == "code-watch"),
    )
    return Sample(status, page, target, choice, head, visitors, !id.endsWith("cloud-off"),
        id == "company-off" || id == "nowhere-company", doing, failed)
}
