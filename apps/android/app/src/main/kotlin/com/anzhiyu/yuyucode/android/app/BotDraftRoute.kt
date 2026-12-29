package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SideChatView
import com.anzhiyu.yuyucode.kit.model.SlashCommand

internal enum class BotDraftRoute { MAIN, SIDE }

internal fun SessionUiState.botSideChat(chat: BotChat?): SideChatView? {
    if (chat == null || !chat.isDefaultCandidate || chat.sessionId != ref.sessionId) return null
    if (summary?.isBotWork == true || sessionView?.origin == SessionOrigin.BOT_WORK ||
        sessionView?.bot?.role == BotSessionRef.Role.WORK
    ) return null
    return sideChat
}

internal val SessionUiState.agentBtw: SlashCommand?
    get() {
        val command = sessionView?.commands?.firstOrNull { it.name.removePrefix("/") == "btw" } ?: return null
        return if (command.name == "btw") command else command.copy(name = "btw")
    }

private val btw = Regex("""/btw(?:\s+([\s\S]*))?""")

internal fun SessionModel.sendBotDraft(chat: BotChat?, steerNow: Boolean): BotDraftRoute {
    val current = state.value
    val match = btw.matchEntire(current.draft.trim())
    if (match == null || current.botSideChat(chat) == null || current.agentBtw != null) {
        send(steerNow = steerNow)
        return BotDraftRoute.MAIN
    }

    // Side questions are text only. Keep any attachments in the main composer.
    updateDraft("")
    val question = match.groupValues[1].trim()
    if (question.isNotEmpty()) {
        askSideChat(question) {
            if (state.value.draft.isEmpty()) updateDraft(current.draft)
        }
    }
    return BotDraftRoute.SIDE
}
