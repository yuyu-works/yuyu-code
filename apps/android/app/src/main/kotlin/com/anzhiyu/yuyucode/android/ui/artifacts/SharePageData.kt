package com.anzhiyu.yuyucode.android.ui.artifacts

import com.anzhiyu.yuyucode.android.app.YuyuInstanceStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.home.formatShortAgo
import com.anzhiyu.yuyucode.kit.client.ShareSession.Availability
import com.anzhiyu.yuyucode.kit.model.*
import com.anzhiyu.yuyucode.kit.model.SharePage.*

internal fun ShareAccess.shareIcon() = when (this) {
    ShareAccess.PRIVATE -> YuyuIcon.Lock
    ShareAccess.CODE -> YuyuIcon.Key
    ShareAccess.PUBLIC -> YuyuIcon.Globe
}

internal enum class ShareOperation { Address, Code, Copy, Send }

internal class ShareActions(
    val dismiss: () -> Unit,
    val refresh: () -> Unit,
    val settings: () -> Unit,
    val open: () -> Unit,
    val target: (SharingTarget) -> Unit,
    val share: (Item, ShareOperation) -> Boolean,
    val act: (Action, Boolean) -> Unit,
)

internal data class SharePageData(
    val title: String,
    val computer: String,
    val kind: ArtifactKind,
    val page: PublishedArtifact?,
    val status: SharingStatus?,
    val head: Int?,
    val publishedAt: Double?,
    val visitors: Int?,
    val doing: Action?,
    val failed: Failure?,
    val destination: SharingTarget?,
    val plan: SharePage,
    val availability: Availability = Availability.Ready,
    val unmatched: Boolean = false,
    val destinationChanged: Boolean = false,
    val buttonKey: Any? = null,
) {
    private val checking get() = doing == Action.Publish && failed?.what == Action.Publish
    private val destinationMessage get() = t("The publishing destination or account changed. Check your selection before publishing.")
    private val unmatchedMessage get() = t("The last publish may have succeeded, but we couldn’t identify the page.")
    private val checkMessage get() = t("Couldn’t check the publish status. Refresh to check again.")
    private val serviceMessage get() = if (failed?.what == Action.Publish && destination == SharingTarget.KETTU) {
        t("Can’t reach the Yuyu Code sharing service to check the publish status.")
    } else t("Can’t reach the Yuyu Code sharing service right now.")

    private fun reason(): String {
        val error = failed?.error ?: return ""
        return if (error.reason == "unconfirmed") {
            t("Tap “Try again” to check. If the page wasn’t published, we’ll retry once with the same settings.")
        } else sharingFailureText(error)
    }

    fun readProblem(): String? = when (availability) {
        Availability.Loading, Availability.Ready -> null
        Availability.Unsupported -> t("This computer doesn’t support page sharing.")
        Availability.Forbidden -> t("You don’t have permission to share this page.")
        Availability.Failed -> t("Couldn’t read sharing settings from this computer.")
        Availability.CheckFailed -> reason() + "\n" + checkMessage
        Availability.Unreached, Availability.Pending -> buildList {
            if (availability == Availability.Pending) add(t("The last publish is still unconfirmed. Refresh to check again."))
            if (unmatched) add(unmatchedMessage)
            if (destinationChanged) add(destinationMessage)
            if (plan.refreshProblem == Notice.Unreached) add(serviceMessage)
            else if (availability == Availability.Unreached) add(t("Can’t reach the sharing service right now. Refresh to try again."))
        }.joinToString("\n")
    }

    fun heading(): String = when (plan.head) {
        Head.Private -> t("Only you can see it")
        Head.Code -> t("Anyone with\nthe code")
        Head.Public -> t("Anyone with the link")
        Head.New -> if (unmatched) t("Publish again?") else t("Not published yet")
        Head.Publishing -> if (checking) t("Checking status") else t("Publishing")
        Head.AccessUnconfirmed -> t("Access uncertain")
        Head.PublishUnconfirmed -> t("Publish status\nunconfirmed")
        Head.PublishFailed -> t("It didn’t publish")
        Head.UpdateFailed -> tf("Version %lld\ndidn’t go up", head)
        Head.TakenDown -> t("This page\nwas taken down")
        Head.Nowhere -> t("Nowhere to\npublish yet")
        null -> ""
    }

    fun subtitle(part: Sub, compact: Boolean = false): String {
        if (checking) return t("Waiting for the computer to confirm the last publish.")
        return when (part) {
            Sub.Version -> {
                val date = publishedAt ?: 0.0
                val minutes = (System.currentTimeMillis() - date.toLong()) / 60_000L
                val ago = when {
                    compact -> formatShortAgo(date)
                    minutes < 1 -> t("just now")
                    minutes < 60 -> tf("%lld min ago", minutes)
                    minutes < 1440 -> tf("%lld h ago", minutes / 60)
                    else -> tf("%lld d ago", minutes / 1440)
                }
                tf(if (compact) "v%lld · %@" else "Version %lld, %@", page?.version, ago)
            }
            Sub.Auto -> if (compact) t("Auto-updates") else t("Updates itself")
            Sub.Watching -> tf("%lld viewing", visitors ?: 0)
            Sub.OnCloudflare -> t("On your own Cloudflare")
            Sub.NewHint -> t("You get a link that\nopens in any browser")
            Sub.WillBePrivate -> t("Only you will see it")
            Sub.WillBeCode -> t("Anyone with the code will see it")
            Sub.WillBePublic -> t("Anyone with the link will see it")
            Sub.Reason -> if (failed?.error?.reason == "rate_limited") {
                t("Too many in a short time. Try again in a few minutes")
            } else t("Can’t reach the sharing service")
            Sub.StillOld -> tf("The link still shows %lld", page?.version)
        }
    }

    fun notice(kind: Notice, remaining: String): Pair<String, String?> {
        val (title, detail) = when (kind) {
            Notice.AccessUnconfirmed -> when (page?.unconfirmed) {
                ShareAccess.PUBLIC -> t("Anyone with the link may be able to open this page.")
                ShareAccess.CODE -> t("People with an access code may be able to open this page.")
                else -> t("This page may still be online.")
            } to t("Refresh to check before sharing.")
            Notice.Unreached -> serviceMessage to null
            Notice.CheckFailed -> checkMessage to null
            Notice.DestinationChanged -> destinationMessage to null
            Notice.Unmatched -> unmatchedMessage to if (destinationChanged) destinationMessage else
                t("Check Settings › Sharing on your computer before publishing again.")
            Notice.Newer -> tf("Version %lld is ready", head) to subtitle(Sub.StillOld)
            Notice.CodeLocked -> t("Locked after too many wrong codes") to t("A new code lets people in again")
            Notice.NearlyFull -> tf("Cloud storage is almost full, %@ left", remaining) to
                t("Unpublish a few pages in Settings › Sharing")
            Notice.OtherAccount -> if (page?.target == SharingTarget.CLOUDFLARE) {
                t("Published with another Cloudflare account. Connect that account to change it.") to null
            } else (page?.accountEmail?.trim()?.takeIf { it.isNotEmpty() }?.let {
                tf("Published with %@", it)
            } ?: t("Published with another Yuyu Code account")) to t("Sign in with that account to change it")
            Notice.CloudOff -> tf("Cloud is off on %@", computer) to t("You can’t change this page here")
            Notice.CompanyOff -> YuyuInstanceStrings.t("Your company has turned off public sharing") to
                YuyuInstanceStrings.t("You can still stop sharing what’s already out")
            Notice.Closed -> t("Sharing is paused") to t("This page can’t be opened or changed now")
            Notice.Reason -> reason() to null
            Notice.Failed -> when (val action = failed?.what) {
                is Action.Access -> when (action.level) {
                    ShareAccess.CODE -> t("Couldn’t switch to Access code")
                    ShareAccess.PUBLIC -> t("Couldn’t switch to Public")
                    ShareAccess.PRIVATE -> t("Couldn’t switch to Private")
                }
                Action.NewCode -> t("Couldn’t change the code")
                Action.Unpublish -> t("Couldn’t unpublish")
                else -> ""
            } to reason()
        }
        val extra = when (plan.refreshProblem?.takeUnless { it == kind }) {
            Notice.Unreached -> serviceMessage
            Notice.CheckFailed -> checkMessage
            else -> null
        }
        return title to listOfNotNull(detail, extra).takeIf { it.isNotEmpty() }?.joinToString("\n")
    }

    fun explanation(note: Note): String = when (note) {
        Note.TakenDown -> t(TAKEN_DOWN_NOTE)
        Note.Cdn -> t("The page loads its scripts and fonts from public CDNs.")
        Note.CloudflarePublic -> t("Pages on Cloudflare are public: anyone with the link can open them.")
        Note.CloudOffOrCloudflare -> tf("Kettu cloud is off on %@. Connect a Cloudflare account in Settings › Sharing to publish.", computer)
        Note.ClosedOrCloudflare -> t("Sharing is paused") + "\n" + t("Connect a Cloudflare account in Settings › Sharing.")
        Note.SignInOrCloudflare -> tf("Sign in to Yuyu Code on %@, or connect your own Cloudflare account, to publish.", computer)
        Note.CompanyOff -> YuyuInstanceStrings.t("Your company doesn’t allow publishing pages online.")
    }
}
