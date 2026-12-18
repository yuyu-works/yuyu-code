package com.anzhiyu.yuyucode.kit.model

import java.util.Locale

/** Parsed leading `@handle` (ASCII `@` or full-width `＠`) Bot mention in a composer draft. */
data class LeadingBotMention(
    val handle: String,
    val body: String,
    /** True when whitespace follows `@handle` (e.g. `@ops ` or `@ops check`). */
    val hasDelimiter: Boolean,
)

/** Resolved leading `@handle` handoff targeting an existing Bot on the host. */
data class LeadingBotHandoff(
    val bot: BotView,
    val body: String,
    val hasDelimiter: Boolean,
)

private val LEADING_BOT_MENTION_REGEX =
    Regex("""^\s*[@\uFF20]([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})(?:([ \t]+|\r?\n)([\s\S]*))?$""")

/**
 * Extracts a leading `@handle` (ASCII `@` or full-width `＠`) and its remaining message body.
 * Matches Desktop's `parseLeadingBotMention` handle grammar (`[a-z0-9][a-z0-9_-]{0,31}`).
 */
fun parseLeadingBotMention(text: String): LeadingBotMention? {
    val match = LEADING_BOT_MENTION_REGEX.matchEntire(text) ?: return null
    val handle = match.groupValues[1].lowercase(Locale.ROOT)
    val delimiter = match.groupValues[2]
    val body = match.groupValues[3].trim()
    return LeadingBotMention(
        handle = handle,
        body = body,
        hasDelimiter = delimiter.isNotEmpty(),
    )
}

/** Looks up a Bot by handle (case-insensitive). */
fun botByHandle(bots: List<BotView>, handle: String): BotView? {
    val normalized = handle.trim().lowercase(Locale.ROOT)
    if (normalized.isEmpty()) return null
    return bots.firstOrNull { it.handle.equals(normalized, ignoreCase = true) }
}

/**
 * Matches a leading `@<handle>` in [text] against [bots].
 * When [requireDelimiter] is true, requires whitespace after `@<handle>` so typing a prefix like
 * `@ops` while completing `@ops-prod` in the `@` popup does not prematurely activate a banner.
 */
fun matchLeadingBotHandoff(
    text: String,
    bots: List<BotView>,
    requireDelimiter: Boolean = true,
): LeadingBotHandoff? {
    val parsed = parseLeadingBotMention(text) ?: return null
    if (requireDelimiter && !parsed.hasDelimiter) return null
    val bot = botByHandle(bots, parsed.handle) ?: return null
    return LeadingBotHandoff(
        bot = bot,
        body = parsed.body,
        hasDelimiter = parsed.hasDelimiter,
    )
}

/**
 * Strips a leading `@handle` (ASCII `@` or full-width `＠`) from [text], keeping any following
 * instructions intact. Returns [text] unchanged if it does not start with that handle.
 */
fun stripLeadingBotMention(text: String, handle: String): String {
    val escaped = Regex.escape(handle.trim())
    if (escaped.isEmpty()) return text
    val re = Regex("""^\s*[@\uFF20]$escaped(?:[ \t]+|\r?\n|$)""", RegexOption.IGNORE_CASE)
    return if (re.containsMatchIn(text)) re.replaceFirst(text, "") else text
}

/**
 * Filters Bots for the composer `@` suggestion popup, matching against `handle` or `name` with
 * prefix matches ranked ahead of substring matches.
 */
fun filterMentionBots(
    bots: List<BotView>,
    query: String,
    limit: Int = 6,
): List<BotView> {
    if (bots.isEmpty() || limit <= 0) return emptyList()
    val eligible = bots.filter { it.handle.isNotBlank() }
    val needle = query.trim().lowercase(Locale.ROOT)
    if (needle.isEmpty()) return eligible.take(limit)

    val handlePrefix = ArrayList<BotView>()
    val namePrefix = ArrayList<BotView>()
    val contains = ArrayList<BotView>()
    for (bot in eligible) {
        val handle = bot.handle.lowercase(Locale.ROOT)
        val name = bot.name.lowercase(Locale.ROOT)
        when {
            handle.startsWith(needle) -> handlePrefix.add(bot)
            name.startsWith(needle) -> namePrefix.add(bot)
            handle.contains(needle) || name.contains(needle) -> contains.add(bot)
        }
    }
    val merged = ArrayList<BotView>(handlePrefix.size + namePrefix.size + contains.size).apply {
        addAll(handlePrefix)
        addAll(namePrefix)
        addAll(contains)
    }
    return merged.take(limit)
}

/**
 * Appends referenced workspace file paths to a Bot handoff message body, matching Desktop's
 * `formatBotHandoffResources` format so `@file` mentions carry exact paths into `bots.handoff`.
 */
fun formatBotHandoffResources(
    body: String,
    filePaths: List<String>,
): String {
    if (filePaths.isEmpty()) return body
    val seen = LinkedHashSet<String>()
    val lines = ArrayList<String>(filePaths.size)
    for (raw in filePaths) {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) continue
        val isFolder = trimmed.endsWith("/")
        val key = "${if (isFolder) "d" else "f"}:$trimmed"
        if (!seen.add(key)) continue
        val escaped = trimmed.replace("`", "'")
        lines.add("- ${if (isFolder) "Folder" else "File"}: `$escaped`")
    }
    if (lines.isEmpty()) return body
    val header = if (lines.size == 1) "Referenced workspace resource:" else "Referenced workspace resources:"
    val block = (listOf(header) + lines).joinToString("\n")
    val trimmedBody = body.trimEnd()
    return if (trimmedBody.isNotBlank()) "$trimmedBody\n\n$block" else block
}
