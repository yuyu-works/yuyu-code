package com.anzhiyu.yuyucode.kit.model

/**
 * Pure models and extraction helpers for inline GitHub PR/Issue link chips in the composer
 * (mirrors iOS `ComposerChips.swift` & `ComposerChipLayout.swift`).
 */
data class ComposerGitHubChip(
    val reference: GitHubReference,
    val rawUrl: String,
    val title: String? = null,
    val pullState: PullRequest.State? = null,
    val issueState: GitHubIssue.State? = null,
) {
    /** Stable key deduplicating identical owner/repo#number references. */
    val key: String
        get() = "${reference.owner.lowercase()}/${reference.repo.lowercase()}#${reference.number}"

    /** Compact `#123` tag always visible even on narrow widths. */
    val numberLabel: String
        get() = "#${reference.number}"

    /** Secondary label: resolved title when available, otherwise `owner/repo`. */
    val detailLabel: String
        get() = title?.takeIf { it.isNotBlank() } ?: "${reference.owner}/${reference.repo}"
}

object ComposerChipExtractor {
    private val GITHUB_URL_PATTERN = Regex(
        """https?://(?:www\.)?github\.com/([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+)/(pull|issues)/(\d+)(?:[/?#][^\s)\]>]*)?""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Extracts unique GitHub PR & Issue URLs typed or pasted into [draftText], preserving first-seen order.
     */
    fun extractGitHubLinks(draftText: String, maxCount: Int = 6): List<ComposerGitHubChip> {
        if (draftText.isBlank() || maxCount <= 0) return emptyList()
        val results = ArrayList<ComposerGitHubChip>()
        val seen = HashSet<String>()
        for (match in GITHUB_URL_PATTERN.findAll(draftText)) {
            val rawUrl = match.value.trimEnd('.', ',', ';', ')', ']', '>')
            val ref = GitHubReference.fromUrl(rawUrl) ?: continue
            val chip = ComposerGitHubChip(reference = ref, rawUrl = rawUrl)
            if (seen.add(chip.key)) {
                results.add(chip)
                if (results.size >= maxCount) break
            }
        }
        return results
    }

    /**
     * Removes the matched [rawUrl] from [draftText] cleanly, collapsing any doubled spaces left behind
     * while preserving line breaks around other text.
     */
    fun removeLinkFromDraft(draftText: String, rawUrl: String): String {
        val idx = draftText.indexOf(rawUrl)
        if (idx < 0) return draftText
        val before = draftText.substring(0, idx)
        val after = draftText.substring(idx + rawUrl.length)
        val joined = when {
            before.endsWith(" ") && after.startsWith(" ") -> before + after.drop(1)
            else -> before + after
        }
        return joined.trim()
    }

    /**
     * Computes a safe maximum chip width for narrow viewports so PR/Issue chips never overflow
     * or clip adjacent elements (matching iOS `ComposerChipLayout`).
     */
    fun clampedChipMaxWidthDp(availableWidthDp: Float, horizontalReserveDp: Float = 24f): Float {
        val budget = (availableWidthDp - horizontalReserveDp).coerceAtLeast(120f)
        return budget.coerceAtMost(280f)
    }
}
