package com.anzhiyu.yuyucode.android.ui.marketplace

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.ListingVisibility
import com.anzhiyu.yuyucode.kit.model.MarketAccount
import com.anzhiyu.yuyucode.kit.model.MarketPublished
import com.anzhiyu.yuyucode.kit.model.MineListing
import com.anzhiyu.yuyucode.kit.model.MineVersion
import com.anzhiyu.yuyucode.kit.model.PublishDraft
import com.anzhiyu.yuyucode.kit.model.VersionStatus
import java.util.Locale

// ============================================================================
// Pure domain model & helpers for Your page, Listing page, and Publish wizard
// ============================================================================

/** Aggregate stats shown in the 3-column summary card on Your page. */
internal data class YouPageStats(
    val listings: Int,
    val totalInstalls: Int,
    val weekInstalls: Int,
)

/** Item shown in the "Needs you" card on Your page (no left accent stripe). */
internal sealed interface YouNeedsItem {
    val key: String

    data class RefusedVersion(
        val listing: MineListing,
        val version: MineVersion,
        val originPath: String?,
    ) : YouNeedsItem {
        override val key: String = "refused:${listing.id}:${version.version}"
    }

    data class DraftReady(
        val draft: PublishDraft,
    ) : YouNeedsItem {
        override val key: String = "draft:${draft.id}"
    }
}

/** Suggests a valid default publisher handle from the user's Kettu account. */
internal fun suggestDefaultHandle(account: MarketAccount?): String {
    val raw = account?.name?.takeIf { it.isNotBlank() }
        ?: account?.email?.substringBefore('@')
        ?: return ""
    return raw.lowercase(Locale.ROOT)
        .replace(Regex("""[^a-z0-9-]+"""), "-")
        .replace(Regex("""-{2,}"""), "-")
        .trim('-')
        .take(30)
}

/** Computes aggregate totals across all listings owned by the signed-in account. */
internal fun computeYouPageStats(published: MarketPublished?): YouPageStats {
    val listings = published?.mine?.listings.orEmpty()
    return YouPageStats(
        listings = listings.size,
        totalInstalls = listings.sumOf { it.installs.total },
        weekInstalls = listings.sumOf { it.installs.week },
    )
}

/** Collects refused versions and agent-prepared drafts for the "Needs you" card. */
internal fun buildYouNeedsItems(published: MarketPublished?): List<YouNeedsItem> {
    if (published == null || published.account == null) return emptyList()
    val out = mutableListOf<YouNeedsItem>()
    val listings = published.mine?.listings.orEmpty()
    listings.forEach { listing ->
        val refused = listing.reviewVersions.firstOrNull { it.status == VersionStatus.REFUSED }
        if (refused != null) {
            out += YouNeedsItem.RefusedVersion(
                listing = listing,
                version = refused,
                originPath = published.origins[listing.id]?.path,
            )
        }
    }
    published.drafts.forEach { draft ->
        out += YouNeedsItem.DraftReady(draft)
    }
    return out
}

/** Formats listing visibility into plain language matching the redesign. */
internal fun formatVisibilityLabel(visibility: ListingVisibility): String = when (visibility) {
    ListingVisibility.EVERYONE -> YuyuStrings.t("Public")
    ListingVisibility.ONLY_ME -> YuyuStrings.t("Private")
    ListingVisibility.UNLISTED -> YuyuStrings.t("Unlisted")
}

/** Formats kind raw value into a human-readable singular label. */
internal fun formatListingKindLabel(kind: String): String = when (kind) {
    "agent-plugin", "plugin" -> YuyuStrings.t("Plugin")
    "skill" -> YuyuStrings.t("Skill")
    "mcp-server" -> YuyuStrings.t("MCP server")
    "theme" -> YuyuStrings.t("Theme")
    "workflow" -> YuyuStrings.t("Workflow")
    else -> kind
}

/** Returns the status pill label & tone shown on Your page listing rows. */
internal fun listingRedesignPill(listing: MineListing): Pair<String, String> {
    if (listing.takenDown != null) return YuyuStrings.t("Taken down") to "danger"
    val review = listing.reviewVersions
    if (review.any { it.status == VersionStatus.REFUSED }) {
        return YuyuStrings.t("Changes requested") to "warn"
    }
    if (review.any { it.status == VersionStatus.HELD }) {
        return YuyuStrings.t("In review") to "info"
    }
    if (!listing.current.isNullOrBlank() || listing.versions.any { it.status == VersionStatus.LIVE }) {
        return YuyuStrings.t("Live") to "ok"
    }
    return YuyuStrings.t("Draft") to "muted"
}

/** Preserved status badge helper for unit tests and compatibility. */
internal fun listingStatusBadge(listing: MineListing): Pair<String, String> = when {
    listing.takenDown != null -> YuyuStrings.t("Taken down") to "danger"
    listing.versions.any { it.status == VersionStatus.REFUSED } -> YuyuStrings.t("Not approved") to "danger"
    listing.versions.any { it.status == VersionStatus.HELD } && listing.current == null ->
        YuyuStrings.t("In review") to "warn"
    listing.visibility == ListingVisibility.ONLY_ME -> YuyuStrings.t("Only me") to "muted"
    listing.current != null -> YuyuStrings.t("Published") to "ok"
    else -> YuyuStrings.t("Draft") to "muted"
}

/** Formats a prefilled prompt for "Fix in a session" on a rejected version. */
internal fun buildFixInSessionPrompt(
    listing: MineListing,
    version: MineVersion,
    originPath: String?,
): String {
    val reason = version.refusal?.reason?.takeIf { it.isNotBlank() }
    val parts = buildList {
        add("Fix Marketplace review feedback for ${listing.name} ${version.version}.")
        if (reason != null) add("Reviewer note: \"$reason\"")
        if (!originPath.isNullOrBlank()) add("Source folder: $originPath")
        add("Update the files so it passes review and prepare the next version to publish.")
    }
    return parts.joinToString("\n")
}
