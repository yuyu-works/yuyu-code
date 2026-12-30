package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.botChats
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.chatCursor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal const val BOT_CHAT_PAGE_MAX_STEPS: Int = 10

internal class BotChatPageRejectedException(message: String) : IllegalStateException(message)

/**
 * Returns the live [BotView] for [botId] only when this host is still online on [connectionEpoch],
 * has live synced bots, still belongs to its [AppModel] (when attached) while unlocked, and still
 * holds the same incarnation ([createdAt]) of the Bot.
 */
internal fun HostModel.liveBotForPaging(
    botId: String,
    createdAt: Double,
    connectionEpoch: Long,
): BotView? {
    val currentApp = app
    if (currentApp != null) {
        if (currentApp.hostById(id) !== this || currentApp.lock.locked.value) return null
    }
    val current = state.value
    if (!isOnline || !hasSyncedBotList || !isPairedBotHomeHost) return null
    if (current.connectionEpoch != connectionEpoch) return null
    return current.bot(botId)?.takeIf { it.createdAt == createdAt }
}

/**
 * Loads up to [maxSteps] pages of older open or archived chats for one Bot opening.
 *
 * When a host update changes the Bot while a page is in flight, [HostModel.appendBotChatsPage]
 * rejects the stale page and [HostModel.botChatsTaken] has advanced; the loop retries from the
 * fresh cursor within the same [maxSteps] budget instead of treating the race as an error.
 */
internal suspend fun HostModel.loadBotChats(
    botId: String,
    createdAt: Double,
    connectionEpoch: Long,
    archived: Boolean,
    maxSteps: Int = BOT_CHAT_PAGE_MAX_STEPS,
) {
    var appendedAny = false
    try {
        for (step in 0 until maxSteps) {
            currentCoroutineContext().ensureActive()
            val bot = liveBotForPaging(botId, createdAt, connectionEpoch)
                ?: throw CancellationException("Bot paging context is no longer live")
            val before = bot.chatCursor(archived) ?: return
            val askedAt = botChatsTaken
            val result = client.botChats(bot.id, archived = archived, before = before)
            currentCoroutineContext().ensureActive()
            if (liveBotForPaging(botId, createdAt, connectionEpoch) == null) {
                throw CancellationException("Bot paging context changed during load")
            }
            if (appendBotChatsPage(result, bot.id, archived, before, askedAt)) {
                appendedAny = true
            } else if (botChatsTaken == askedAt) {
                throw BotChatPageRejectedException("Rejected invalid bot chat page for $botId")
            }
        }
    } finally {
        if (appendedAny) persistBotChatPages()
    }
}
