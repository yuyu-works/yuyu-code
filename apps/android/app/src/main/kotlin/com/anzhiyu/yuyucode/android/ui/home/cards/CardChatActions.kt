package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.bots.chatDisplayTitle
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.SwipeRowAction
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeNode
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.openChatCount
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal enum class ChatChange { Archive, Restore, Delete, Rename, Main, Read, Unread }

/** Process updates in order: each reply replaces the Bot snapshot. Undo only successful archives. */
internal suspend fun applyChatChange(
    app: AppModel,
    owner: HomeBotItem,
    action: ChatChange,
    targets: List<BotChat>,
    title: String,
) {
    val host = owner.host
    val id = owner.bot.id
    val archived = mutableListOf<BotChat>()
    var failure: String? = null
    for (target in targets) {
        currentCoroutineContext().ensureActive()
        val bot = host.state.value.bot(id)
        val chat = bot?.chat(target.id)
        if (!host.isOnline || bot == null || chat == null || chat.archived != target.archived) {
            failure = YuyuStrings.t("Action failed")
            continue
        }
        if (action == ChatChange.Archive || action == ChatChange.Delete) {
            val only = bot.allChats.singleOrNull { !it.archived }
            if (bot.openChatCount <= 1 && only?.id == chat.id && chat.sessionId == null) continue
        }
        val result = when (action) {
            ChatChange.Archive -> host.archiveBotChat(id, chat.id).onSuccess { updated ->
                if (updated.chat(chat.id)?.archived == true) archived.add(chat)
            }
            ChatChange.Restore -> host.restoreBotChat(id, chat.id)
            ChatChange.Delete -> host.deleteBotChat(id, chat.id)
            ChatChange.Rename -> host.renameBotChat(id, chat.id, title)
            ChatChange.Main -> if (chat.isDefaultCandidate) host.setBotDefaultChat(id, chat.id) else continue
            ChatChange.Read, ChatChange.Unread -> {
                chat.sessionId?.let { host.markSessionUnread(it, action == ChatChange.Unread) }
                continue
            }
        }
        result.exceptionOrNull()?.let { failure = it.message ?: YuyuStrings.t("Action failed") }
    }
    if (archived.isNotEmpty()) {
        val message = if (archived.size == 1) YuyuStrings.t("Chat archived")
            else YuyuStrings.tf("Archived %lld chats", archived.size)
        app.showAsyncToast(
            message = listOfNotNull(message, failure).joinToString(" · "),
            actionLabel = YuyuStrings.t("Undo"),
            onAction = {
                for (chat in archived) {
                    if (host.state.value.bot(id)?.chat(chat.id)?.archived == true) {
                        host.restoreBotChat(id, chat.id).onFailure {
                            app.showToast(it.message ?: YuyuStrings.t("Undo failed"))
                        }
                    }
                }
            },
        )
    } else if (failure != null) {
        app.showToast(failure.orEmpty())
    } else if (action == ChatChange.Archive) {
        app.showToast(YuyuStrings.t("Chat closed"))
    }
}

@Composable
internal fun BotListChatRow(
    owner: HomeBotItem,
    chat: BotChat,
    byId: Map<String, SessionSummary>,
    node: HomeNode,
    asks: List<WaitingRequestEntry>,
    now: Long,
    swipe: MutableState<String?>,
    enabled: Boolean,
    protectedChat: Boolean,
    chosen: Boolean?,
    onSession: (String) -> Unit,
    onClick: () -> Unit,
    onChange: (ChatChange) -> Unit,
) {
    val bot = owner.bot
    val state = owner.hostState
    val main = bot.isDefaultChat(chat)
    val session = byId[chat.sessionId]
    val unread = chat.unread == true || node.isUnread
    val channelKey = chat.channel?.channelKey
    val channel = channelKey?.let { key -> state.botChannels.firstOrNull { it.channelKey == key } }
    val agent = session?.agentId?.takeIf { it.isNotBlank() } ?: bot.agentId
    val colors = Palette.colors
    var menu by remember { mutableStateOf(false) }
    val action = if (chat.archived) ChatChange.Restore else ChatChange.Archive
    val actionLabel = YuyuStrings.t(when {
        chat.archived -> "Restore"
        chat.kind == BotChatKind.CHANNEL -> "Close chat"
        else -> "Archive"
    })
    val readLabel = YuyuStrings.t(if (unread) "Mark as read" else "Mark as unread")
    val readChange = if (unread) ChatChange.Read else ChatChange.Unread
    val interactive = enabled && chosen == null
    HomeCardSwipe(
        key = chat.id, opened = swipe, horizontalInset = 12.dp,
        leading = if (interactive && session != null && !chat.archived) listOfNotNull(
            SwipeRowAction(if (unread) YuyuIcon.MailOpen else YuyuIcon.Mail, readLabel, colors.control, onClick = { onChange(readChange) }),
            if (session.parentId != null || session.isBotWork) null else SwipeRowAction(
                if (session.isPinned) YuyuIcon.Unpin else YuyuIcon.Pin,
                YuyuStrings.t(if (session.isPinned) "Unpin" else "Pin"), colors.info,
                onClick = { if (owner.host.isOnline) owner.host.togglePinSession(session.id, !session.isPinned) },
            ),
        ) else emptyList(),
        archive = if (!interactive || protectedChat) null else SwipeRowAction(
            if (chat.archived) YuyuIcon.Undo else YuyuIcon.Archive, actionLabel, colors.info, onClick = { onChange(action) },
        ),
        delete = if (!interactive || protectedChat) null else SwipeRowAction(
            YuyuIcon.Trash, YuyuStrings.t("Delete"), colors.danger, onClick = { onChange(ChatChange.Delete) },
        ),
    ) { close ->
        Box {
            CardSessionTree(
                node = node,
                title = if (main) YuyuStrings.t("Main chat") else chatDisplayTitle(chat, bot, byId),
                subtitle = if (chat.archived || (session == null && asks.isEmpty())) {
                    HomeCardLine(formatCardTime(chat.updatedAt, now))
                } else nodeSubtitle(node, asks, now),
                agent = agent, nowMs = now, onSession = onSession,
                channel = channel?.displayShortLabel ?: channelKey?.substringAfterLast(':'),
                channelIcon = channel?.pluginIcon,
                unread = unread && !chat.archived,
                running = !chat.archived && node.cardRunning(asks.isNotEmpty()),
                waiting = if (chat.archived) 0 else asks.size,
                modifier = if (chosen != null) selectionBorder(chosen) else Modifier,
                onOpen = { if (!close()) onClick() },
                onLongClick = if (interactive) ({ close(); menu = true }) else null,
            )
            if (menu) DropdownMenu(true, { menu = false }) {
                fun dispatch(change: ChatChange) { menu = false; onChange(change) }
                if (!chat.archived) {
                    ListMenuItem(YuyuStrings.t("Rename"), enabled) { dispatch(ChatChange.Rename) }
                    if (chat.isDefaultCandidate && !main) {
                        ListMenuItem(YuyuStrings.t("Set as main chat"), enabled) { dispatch(ChatChange.Main) }
                    }
                    if (session != null) ListMenuItem(readLabel, enabled) { dispatch(readChange) }
                }
                if (!protectedChat) {
                    ListMenuItem(actionLabel, enabled) { dispatch(action) }
                    ListMenuItem(YuyuStrings.t("Delete…"), enabled) { dispatch(ChatChange.Delete) }
                }
            }
        }
    }
}
