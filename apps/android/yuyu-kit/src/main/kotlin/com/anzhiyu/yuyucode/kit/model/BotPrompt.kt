package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

/** A display-only view of the opening user entry. Legacy context alone adds no sender label. */
data class BotPrompt(val title: String?, val text: String)

@Serializable
private class PromptTag(
    val source: String,
    private val header: String,
    private val end: String,
    private val tail: String? = null,
    val titleGroup: Int? = null,
    val botGroup: Int? = null,
    val handleGroup: Int? = null,
) {
    @Transient val start = Regex(header)
    @Transient val finish = Regex(end, RegexOption.MULTILINE)
    @Transient val suffix = tail?.let(::Regex)
}

private val promptTags by lazy {
    BotPrompt::class.java.getResourceAsStream("/BotPromptTags.json")?.bufferedReader()?.use {
        ModelJson.decodeFromString<List<PromptTag>>(it.readText())
    }.orEmpty()
}

private val hiddenInTitle = Regex("""[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]""")

/** What a run's header has in place of the name of its Routine, which is the session's title. */
private val routineId = Regex("r-[0-9a-f]{12}")

private fun String?.cleanName(): String? = this?.replace(hiddenInTitle, "")?.trim()?.ifEmpty { null }

/** A missing firstEntryId means the thread still has older pages. Never infer authorship from text. */
fun UserEntry.botPrompt(firstEntryId: String?, origin: SessionOrigin?, bot: BotSessionRef?): BotPrompt? {
    if (id != firstEntryId || bot == null || kettu == true || kettuEvent != null || approval == true) return null
    val source = bot.sourceKind
    when (origin) {
        SessionOrigin.ROUTINE -> if (from != null) return null
        SessionOrigin.BOT_WORK -> {
            if (from != null && from.bot == null) return null
            if (source == null && from?.bot == null) return null
        }
        SessionOrigin.BOT_MAIN -> Unit
        else -> return null
    }
    val part = content.filterNot { it is UserContent.Ref && it.ref is ContentRef.AttachmentRef }
        .singleOrNull() as? UserContent.Text ?: return null
    var text = part.text
    val context = promptTags.firstOrNull { it.source == "context" }
    if (context != null) {
        while (true) {
            val start = context.start.find(text) ?: break
            val end = context.finish.find(text, start.range.last + 1) ?: break
            text = text.substring(end.range.last + 1)
        }
    }
    val legacy = if (text == part.text) null else BotPrompt(null, text.ifBlank { "" })
    for (rule in promptTags) {
        if (rule.titleGroup == null) continue
        val matchesSource = when (origin) {
            SessionOrigin.ROUTINE -> rule.source == "routine"
            SessionOrigin.BOT_WORK -> rule.source != "routine" && (source == null || source.rawValue == rule.source)
            else -> false
        }
        if (!matchesSource) continue
        val header = rule.start.find(text) ?: continue
        val end = rule.finish.find(text, header.range.last + 1) ?: return legacy
        fun group(index: Int?) = index?.let { header.groups[it]?.value.cleanName() }
        val title = group(rule.titleGroup) ?: return legacy
        val name = bot.botName.cleanName() ?: group(rule.botGroup) ?: group(rule.handleGroup)?.let { "@$it" }
            ?: (from?.bot?.name ?: bot.botHandle ?: bot.botId).cleanName()
        val body = text.substring(end.range.last + 1)
        val prompt = rule.suffix?.replaceFirst(body, "") ?: body
        val isId = origin == SessionOrigin.ROUTINE && routineId.matches(title)
        return BotPrompt(if (name == null) title else if (isId) name else "$name · $title", prompt)
    }
    return legacy
}
