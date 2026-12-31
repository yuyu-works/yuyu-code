package com.anzhiyu.yuyucode.kit.model

/**
 * Keeps an older state of a Bot from undoing the chats already shown, by the same rule as the
 * desktop app's `stores/bots.ts`.
 *
 * A short answer overtakes the `bot.changed` events queued before it, and a list is read a while
 * before it comes. Such an older state gives everything but its chats. Its host's clock tells which
 * is newer, unless the order does: a host sends its events in order and that of a change before its
 * answer, so once that event is here later ones are newer whatever their times, as with a clock set
 * back. So is a list asked for since, but it overtakes the queued events too, which still come after
 * it. What was queued for a connection never comes over a new one.
 */
internal class BotChatsOrder {

    /** Where the shown chats of a Bot come from. */
    private class Source(
        // Compare host windows to host windows, even after the drawer has read further.
        val bot: BotView,
        var loaded: BotView?,
        /** [taken] once they were, so a list can tell whether that was after it was asked for. */
        val seq: Long,
        /** The `bot.changed` of an answer is still to come, so others may come before it that are older. */
        var ahead: Boolean,
    )

    private val sources = HashMap<String, Source>()

    /** How often chats were taken from a state. */
    var taken: Long = 0L
        private set

    /** What to show of a Bot from the answer to a call. */
    fun answered(bot: BotView): BotView {
        val shown = sources[bot.id]
        // Answers can overtake each other too.
        if (shown != null && shown.ahead && changedAt(bot) < changedAt(shown.bot)) return withHostChats(bot)
        return take(bot, ahead = shown == null || shown.ahead || !sameChats(bot, shown.bot))
    }

    /** What to show of a Bot from its host's own `bot.changed`. */
    fun pushed(bot: BotView): BotView {
        val shown = sources[bot.id]
        if (shown != null && shown.ahead && hasOlderChats(bot, shown.bot)) return withHostChats(bot)
        return take(bot, ahead = false)
    }

    /** What to show of a Bot from a list; [askedAt] is what [taken] was when it was asked for. */
    fun listed(bot: BotView, askedAt: Long): BotView {
        val shown = sources[bot.id]
        if (shown != null && shown.seq > askedAt && hasOlderChats(bot, shown.bot)) return withHostChats(bot)
        return take(bot, ahead = shown?.ahead == true)
    }

    /** The Bot with the newest chats its host has given. */
    fun withHostChats(bot: BotView): BotView {
        val source = sources[bot.id] ?: return bot
        val newest = source.loaded ?: source.bot
        return bot.copy(
            chats = newest.chats,
            chatPage = newest.chatPage,
            mainSessionId = newest.mainSessionId,
            defaultChatId = newest.defaultChatId,
        )
    }

    fun append(
        result: BotChatsResult,
        botId: String,
        archived: Boolean,
        before: BotChatPage.Cursor,
        askedAt: Long,
    ): Boolean {
        val source = sources[botId] ?: return false
        if (source.seq > askedAt) return false
        val updated = source.loaded?.appendChats(result, archived, before) ?: return false
        source.loaded = updated
        return true
    }

    /** The host is on a new connection. */
    fun reconnected() {
        for (shown in sources.values) {
            shown.ahead = false
            shown.loaded = null
        }
    }

    /** Forgets every Bot that is not among [botIds]. */
    fun keepOnly(botIds: Set<String>) {
        sources.keys.retainAll(botIds)
    }

    private fun take(bot: BotView, ahead: Boolean): BotView {
        taken += 1L
        val loaded = bot.keepingPages(from = sources[bot.id]?.loaded)
        sources[bot.id] = Source(
            bot = bot,
            loaded = if (bot.chatPage == null) null else loaded,
            seq = taken,
            ahead = ahead,
        )
        return loaded
    }

    /** When a Bot or one of its chats last changed, by its host's clock. */
    private fun changedAt(bot: BotView): Double =
        bot.chats.orEmpty().fold(bot.updatedAt) { at, chat -> maxOf(at, chat.updatedAt) }

    private fun sameChats(a: BotView, b: BotView): Boolean =
        changedAt(a) == changedAt(b) &&
            a.mainSessionId == b.mainSessionId &&
            a.defaultChatId == b.defaultChatId &&
            a.chats.orEmpty() == b.chats.orEmpty() &&
            a.chatPage == b.chatPage

    /** Two changes can share a millisecond, so other chats at the same time are not newer. */
    private fun hasOlderChats(bot: BotView, shown: BotView): Boolean =
        changedAt(bot) <= changedAt(shown) && !sameChats(bot, shown)
}
