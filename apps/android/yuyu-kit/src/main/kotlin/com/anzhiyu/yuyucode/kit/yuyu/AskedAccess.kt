package com.anzhiyu.yuyucode.kit.yuyu

import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.model.ToolEntry

/** Whether it is a request for access and nothing else, by the options Codex gives one. */
val PendingPermission.asksForAccess: Boolean
    get() = options.any { it.id == "allow_permissions_turn" || it.id == "allow_permissions_session" }

/**
 * Whether it asks to use something its title and command don't name, such as the network or a
 * folder: it can only be allowed where [askedAccess] is shown.
 */
val ToolEntry.asksForAccess: Boolean
    get() {
        val permission = waitingPermission ?: return false
        return permission.asksForAccess ||
            content.any { it is ToolContent.Markdown && it.permissionLines != null }
    }

/**
 * What it asks to use, a line each: in the app's language where this version knows every line of
 * the computer's list, else in the computer's words. Empty where the computer says nothing.
 */
val ToolEntry.askedAccess: List<String>
    get() {
        val permission = waitingPermission ?: return emptyList()
        if (!asksForAccess && toolKind != ToolEntry.Kind.EXECUTE) return emptyList()
        return content.filterIsInstance<ToolContent.Markdown>().flatMap { item ->
            val lines = item.permissionLines
            val worded = lines.orEmpty().mapNotNull { it.text }
            when {
                worded.isNotEmpty() && worded.size == lines?.size -> worded
                // A computer before 0.2.6 doesn't tell what a command asks for from what an agent says of it.
                lines == null && !permission.asksForAccess && repeatsCommand(item.markdown) -> emptyList()
                else -> item.markdown.lines().map { it.trim().removePrefix("- ") }.filter { it.isNotEmpty() }
            }
        }
    }

private val ToolEntry.waitingPermission: PendingPermission? get() = permission.takeIf { permissionResult == null }

/** Whether a text only repeats the command, or is what it printed. */
private fun ToolEntry.repeatsCommand(markdown: String): Boolean {
    val text = markdown.trim()
    return text.startsWith("`") || text.startsWith("$ ") || text == rawInput || text == title
}
