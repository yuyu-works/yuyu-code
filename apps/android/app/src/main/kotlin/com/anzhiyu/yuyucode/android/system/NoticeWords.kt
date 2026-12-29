package com.anzhiyu.yuyucode.android.system

import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.session.McpCall
import com.anzhiyu.yuyucode.kit.push.AttentionParts
import com.anzhiyu.yuyucode.kit.push.HostAttention

/**
 * A notice's title and body with Kettu's own words in the app's language. The commands, files,
 * replies and titles in them stay as the computer sent them, and so does all of the text when the
 * computer did not say what it is made of.
 */
internal data class NoticeWords(val title: String, val body: String) {
    companion object {
        fun of(attention: HostAttention): NoticeWords {
            val title: String
            val body: String?
            when (val parts = attention.parts) {
                null -> {
                    title = attention.title
                    body = null
                }
                is AttentionParts.Request -> {
                    title = attention.title
                    body = request(parts)
                }
                is AttentionParts.TurnEnded -> {
                    title = if (parts.done) YuyuStrings.tf("%@ · done", parts.session) else parts.session
                    body = turn(parts)
                }
            }
            // Words that would be cut may lose what the request is about, or the counts at the end.
            val isQuestion = attention.parts is AttentionParts.Ask ||
                NotificationReplySupport.isQuestionAttention(attention)
            val fallback = if (attention.kind == HostAttention.Kind.PERMISSION && !isQuestion) {
                McpCall.permissionBody(attention.body)
            } else {
                attention.body
            }
            return NoticeWords(title, body?.takeIf { it.length <= HostAttention.MAX_BODY } ?: fallback)
        }

        private fun request(parts: AttentionParts.Request): String? = when (parts) {
            is AttentionParts.Run -> {
                val command = parts.command
                val said = parts.agentWords
                when {
                    command != null -> YuyuStrings.tf("Wants to run %@", lines(command, parts.moreLines))
                    said != null -> YuyuStrings.tf("Wants to run a command. The agent says: %@", said)
                    else -> YuyuStrings.t("Wants to run a command")
                }
            }
            is AttentionParts.Files -> (parts.file?.let { files(it, parts.moreFiles) } ?: parts.agentWords)?.let {
                when (parts.change) {
                    AttentionParts.Change.EDIT -> YuyuStrings.tf("Wants to edit %@", it)
                    AttentionParts.Change.DELETE -> YuyuStrings.tf("Wants to delete %@", it)
                    AttentionParts.Change.MOVE -> YuyuStrings.tf("Wants to move %@", it)
                }
            }
            is AttentionParts.Use -> YuyuStrings.tf("Wants to use %@", McpCall.displayTitle(parts.tool))
            is AttentionParts.Ask -> YuyuStrings.tf("Asks: %@", parts.question)
            AttentionParts.Permission -> YuyuStrings.t("Asks for permission")
        }

        private fun lines(first: String, more: Int): String =
            if (more == 0) first else YuyuStrings.tf("%@ … and %lld more lines", first, more)

        private fun files(first: String, more: Int): String =
            if (more == 0) first else YuyuStrings.tf("%@ and %lld more files", first, more)

        /** The background tasks are left to [BackgroundWords]; null when only the text has the reply. */
        private fun turn(parts: AttentionParts.TurnEnded): String? {
            val text = parts.reply ?: when (parts.reason ?: return null) {
                AttentionParts.Reason.END_TURN -> YuyuStrings.t("Finished")
                AttentionParts.Reason.CANCELLED -> YuyuStrings.t("Cancelled")
                AttentionParts.Reason.MAX_TOKENS -> YuyuStrings.t("Stopped at the token limit")
                AttentionParts.Reason.MAX_TURN_REQUESTS -> YuyuStrings.t("Stopped at the request limit")
                AttentionParts.Reason.REFUSAL -> YuyuStrings.t("The agent refused")
            }
            return if (parts.changedFiles == 0) text else YuyuStrings.tf("%@ %lld files changed.", text, parts.changedFiles)
        }
    }
}
