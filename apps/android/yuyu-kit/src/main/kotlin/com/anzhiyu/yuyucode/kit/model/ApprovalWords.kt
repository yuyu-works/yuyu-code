package com.anzhiyu.yuyucode.kit.model

/** What the card of a request to approve says: the whole command it would run, and why it is asked. */
data class ApprovalWords(
    /** The title as the card shows it; null where that only repeats the command. */
    val heading: String?,
    /** The whole command, which the card shows in a place of its own. */
    val command: String?,
    /** Why it is asked, as the computer and then the agent put it, a line each. */
    val reason: String?,
)

fun ToolEntry.approvalWords(title: String): ApprovalWords =
    approvalWords(title, rawInput.takeIf { toolKind == ToolEntry.Kind.EXECUTE }, permission?.reason, description)

fun BotWorkRequestEntry.approvalWords(title: String): ApprovalWords =
    approvalWords(title, rawInput.takeUnless { hasOwnView }, permission?.reason, reason)

/** Whether it asks questions, or to approve a plan or fill in a form, whose input is no command. */
private val BotWorkRequestEntry.hasOwnView: Boolean
    get() = permission?.run { !questions.isNullOrEmpty() || plan != null || elicitation != null } == true

/** A reason never takes the command's place, and nothing the card already shows is said again. */
private fun approvalWords(title: String, input: String?, vararg said: String?): ApprovalWords {
    val command = input?.trim()?.takeIf { it.isNotEmpty() }
    val reasons = said.mapNotNull { it?.trim() }
        .filter { it.isNotEmpty() && it != title && it != command }
        .distinct()
    return ApprovalWords(
        heading = title.takeUnless { command != null && repeatsCommand(it, command) },
        command = command,
        reason = reasons.joinToString("\n").takeIf { it.isNotEmpty() },
    )
}

private val spacing = Regex("[\\s`]+")
private val verb = Regex("^(run|execute) ", RegexOption.IGNORE_CASE)

/** Whether [title] says only the [command], or its first line, as "Run npm test" and "`npm test`" do. */
private fun repeatsCommand(title: String, command: String): Boolean {
    fun plain(text: String) = text.replace(spacing, " ").trim()
    val said = plain(title)
    val runs = listOf(plain(command), plain(command.lineSequence().first()))
    return said in runs || said.replace(verb, "") in runs
}
