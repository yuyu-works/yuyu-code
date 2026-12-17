package com.anzhiyu.yuyucode.kit.model

private const val STARTED_OPTIMISTIC_ENTRY_ID: String = "started:prompt"

private val FILE_EDIT_TOOL_KINDS: Set<ToolEntry.Kind> = setOf(
    ToolEntry.Kind.EDIT,
    ToolEntry.Kind.DELETE,
    ToolEntry.Kind.MOVE,
)

/**
 * Facts describing what an Edit from here operation removes, stops, and keeps, used to decide
 * whether confirmation is needed and to populate the confirmation dialog.
 */
data class EditFromFacts(
    val entryId: String,
    /** User turns from the chosen message onward that will leave the thread. */
    val turns: Int,
    /** Distinct files changed by completed edit/delete/move tools from this turn onward. */
    val files: Int,
    /** True when the agent also reverts disk file changes (for example OpenCode `rewindFiles`). */
    val filesBack: Boolean,
    /** True when any execute tool ran from this turn onward. */
    val commands: Boolean,
    /** True when a turn is currently running or awaiting permission. */
    val running: Boolean,
    /** Running background tasks that will be stopped. */
    val tasks: Int,
    /** Context tokens up to the chosen message that an expired prompt cache resends; null when unknown. */
    val keptTokens: Int?,
) {
    /**
     * Only the latest message whose turn changed no files, ran no commands, and stops nothing
     * rewinds without asking for confirmation.
     */
    val needsConfirmation: Boolean
        get() = turns > 1 || files > 0 || commands || running || tasks > 0
}

/** Extracted composer fields from a host-returned [UserContent] list (rewind message or Put back draft). */
data class ContentDraftPayload(
    val text: String,
    val attachments: List<Attachment>,
    val links: List<String>,
    val pluginMentions: List<PluginMentionRef> = emptyList(),
    val pages: List<ContentRef.Page> = emptyList(),
)

/**
 * Returns true when [entry] is a real user prompt sent as its own turn: not steered into a running
 * turn, not from another session, not an approval or Kettu system prompt, and not a local optimistic
 * placeholder waiting for host confirmation.
 */
fun isOwnPrompt(entry: ThreadEntry?): Boolean {
    val user = (entry as? ThreadEntry.User)?.entry ?: return false
    if (user.id.startsWith(OPTIMISTIC_ENTRY_PREFIX) || user.id == STARTED_OPTIMISTIC_ENTRY_ID) {
        return false
    }
    return user.steered != true &&
        user.from == null &&
        user.approval == null &&
        user.kettu == null
}

/** Index of the latest agent switch (`takeover`) in [entries], or -1 when there is none. */
fun lastSwitchAt(entries: List<ThreadEntry>): Int {
    for (i in entries.lastIndex downTo 0) {
        if (entries[i] is ThreadEntry.Takeover) return i
    }
    return -1
}

/** Returns true when Edit from here can start at [index], given the latest switch at [switchAt]. */
fun canEditAt(
    entries: List<ThreadEntry>,
    index: Int,
    switchAt: Int = lastSwitchAt(entries),
): Boolean = index > switchAt && index in entries.indices && isOwnPrompt(entries[index])

/**
 * Whether a session supports Edit from here, matching desktop `useEditable`:
 * requires a non-subagent, non-archived, non-starting session whose agent advertises native
 * `capabilities.rewind == true` and whose thread has not been flagged `noRewind`.
 */
fun canEditFromSession(
    session: SessionView?,
    agent: AgentStatus?,
    archived: Boolean,
): Boolean {
    if (session == null || archived) return false
    if (session.origin == SessionOrigin.SUBAGENT) return false
    if (session.noRewind == true) return false
    if (session.status == SessionStatus.STARTING) return false
    return agent?.capabilities?.rewind == true
}

/** Returns the set of user entry IDs eligible for Edit from here in [entries]. */
fun editableUserEntryIds(
    entries: List<ThreadEntry>,
    session: SessionView?,
    agent: AgentStatus?,
    archived: Boolean,
): Set<String> {
    if (!canEditFromSession(session, agent, archived) || entries.isEmpty()) return emptySet()
    val switchAt = lastSwitchAt(entries)
    val start = (switchAt + 1).coerceAtLeast(0)
    val ids = LinkedHashSet<String>()
    for (i in start until entries.size) {
        val entry = entries[i]
        if (isOwnPrompt(entry)) ids.add(entry.id)
    }
    return ids
}

/** ID of the latest non-steered user entry in [entries], or null when none exists. */
fun lastUserEntryId(entries: List<ThreadEntry>): String? {
    for (i in entries.lastIndex downTo 0) {
        val entry = entries[i]
        if (entry is ThreadEntry.User && entry.entry.steered != true) {
            return entry.id
        }
    }
    return null
}

/** Number of user turns removed when rewinding from [index] onward (steered prompts excluded). */
fun turnsFrom(entries: List<ThreadEntry>, index: Int): Int {
    var turns = 0
    for (i in index.coerceAtLeast(0) until entries.size) {
        val entry = entries[i]
        if (entry is ThreadEntry.User && entry.entry.steered != true) turns++
    }
    return turns
}

/**
 * Context tokens at the end of the last turn before [upToExclusive]: returns `turn_end.used` when
 * reported, null when the preceding `turn_end` omitted `used`, and 0 when no prior turn ended.
 */
fun usedAtEnd(entries: List<ThreadEntry>, upToExclusive: Int = entries.size): Int? {
    val end = upToExclusive.coerceAtMost(entries.size)
    for (i in (end - 1) downTo 0) {
        val entry = entries[i]
        if (entry is ThreadEntry.TurnEnd) return entry.entry.used
    }
    return 0
}

/**
 * Computes [EditFromFacts] for rewinding [entries] from [entryId], matching desktop `editFacts`.
 * Returns null if [entryId] is not present in [entries].
 */
fun computeEditFromFacts(
    entries: List<ThreadEntry>,
    session: SessionView,
    agent: AgentStatus?,
    entryId: String,
): EditFromFacts? {
    val at = entries.indexOfFirst { it.id == entryId }
    if (at < 0) return null
    val files = LinkedHashSet<String>()
    var commands = false
    for (i in at until entries.size) {
        val tool = (entries[i] as? ThreadEntry.Tool)?.entry ?: continue
        if (tool.toolKind == ToolEntry.Kind.EXECUTE) commands = true
        if (tool.toolKind !in FILE_EDIT_TOOL_KINDS || tool.status != ToolEntry.Status.COMPLETED) continue
        for (location in tool.locations) {
            if (location.path.isNotBlank()) files.add(location.path)
        }
        for (item in tool.content) {
            when (item) {
                is ToolContent.Diff -> if (item.path.isNotBlank()) files.add(item.path)
                is ToolContent.Digest -> {
                    val path = item.digest.path
                    if (item.digest.of == ContentDigest.Of.DIFF && !path.isNullOrBlank()) {
                        files.add(path)
                    }
                }
                else -> Unit
            }
        }
    }
    val running = session.status == SessionStatus.RUNNING || session.status == SessionStatus.AWAITING_PERMISSION
    val tasks = session.background?.count { it.status == BackgroundTask.Status.RUNNING } ?: 0
    return EditFromFacts(
        entryId = entryId,
        turns = turnsFrom(entries, at),
        files = files.size,
        filesBack = agent?.capabilities?.rewindFiles == true,
        commands = commands,
        running = running,
        tasks = tasks,
        keptTokens = usedAtEnd(entries, at),
    )
}

/** Extracts the base harness identifier from an agent id (dropping any `~slug` suffix). */
fun harnessOf(agentId: String): String {
    val tilde = agentId.indexOf('~')
    return if (tilde < 0) agentId else agentId.substring(0, tilde)
}

/** Extracts plain text, attachment records, file links, and plugin mentions from a [UserContent] payload. */
fun extractContentDraftPayload(content: List<UserContent>): ContentDraftPayload {
    val text = content.plainText().trim()
    val refs = content.mapNotNull { (it as? UserContent.Ref)?.ref }
    val attachments = refs.mapNotNull { (it as? ContentRef.AttachmentRef)?.attachment }
    val links = refs.mapNotNull { (it as? ContentRef.Link)?.uri?.takeIf { uri -> uri.isNotBlank() } }
    val pluginMentions = refs.mapNotNull { (it as? ContentRef.Plugin)?.mention }
    val pages = refs.mapNotNull { it as? ContentRef.Page }
    return ContentDraftPayload(
        text = text,
        attachments = attachments,
        links = links,
        pluginMentions = pluginMentions,
        pages = pages,
    )
}
