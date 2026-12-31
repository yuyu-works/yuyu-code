package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.loadBotChats
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LocalAppLocked
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.chatCursor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.isActive

internal data class BotChatPagesLoadState(
    val loading: Boolean,
    val failed: Boolean,
    val canLoad: Boolean,
    val retry: () -> Unit,
)

private data class BotChatPagesLoadKey(
    val host: HostModel,
    val connectionEpoch: Long,
    val botId: String,
    val createdAt: Double,
    val archived: Boolean,
    val active: Boolean,
    val attempt: Int,
)

@Composable
internal fun rememberBotChatPagesLoader(
    host: HostModel,
    hostState: HostUiState,
    bot: BotView,
    archived: Boolean,
    enabled: Boolean,
    online: Boolean,
): BotChatPagesLoadState {
    val locked = LocalAppLocked.current
    val more = bot.chatCursor(archived) != null
    val canLoad = enabled && online && hostState.hasSyncedBots && !locked &&
        host.isPairedBotHomeHost && hostState.isPairedBotHomeHost
    val active = canLoad && more
    var attempt by remember(host, bot.id, bot.createdAt, archived) { mutableIntStateOf(0) }
    var loading by remember(host, bot.id, bot.createdAt, archived) { mutableStateOf(false) }
    var failed by remember(host, bot.id, bot.createdAt, archived) { mutableStateOf(false) }
    val key = BotChatPagesLoadKey(
        host = host,
        connectionEpoch = hostState.connectionEpoch,
        botId = bot.id,
        createdAt = bot.createdAt,
        archived = archived,
        active = active,
        attempt = attempt,
    )
    LaunchedEffect(key) {
        failed = false
        loading = key.active
        if (!key.active) return@LaunchedEffect
        try {
            host.loadBotChats(
                botId = key.botId,
                createdAt = key.createdAt,
                connectionEpoch = key.connectionEpoch,
                archived = key.archived,
            )
        } catch (e: CancellationException) {
            if (!currentCoroutineContext().isActive) throw e
        } catch (_: Throwable) {
            if (currentCoroutineContext().isActive) failed = true
        } finally {
            if (currentCoroutineContext().isActive) loading = false
        }
    }
    return BotChatPagesLoadState(
        loading = loading,
        failed = failed,
        canLoad = canLoad,
        retry = { attempt += 1 },
    )
}

@Composable
internal fun BotChatPagesFooterRow(
    listedCount: Int,
    totalCount: Int,
    state: BotChatPagesLoadState,
    modifier: Modifier = Modifier,
    actionEnabled: Boolean = state.canLoad,
    onAction: () -> Unit = state.retry,
) {
    LocalLanguageVersion.current
    val colors = Palette.colors
    val total = maxOf(totalCount, listedCount)
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = YuyuStrings.tf("%lld of %lld chats listed", listedCount.toLong(), total.toLong()),
            style = YuyuType.facts,
            color = colors.ink3,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        when {
            state.loading -> DotMatrix(size = 14.dp, color = colors.ink3, animated = true)
            state.failed -> YuyuButton(
                text = YuyuStrings.t("Retry"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                enabled = actionEnabled,
                onClick = onAction,
            )
            else -> YuyuButton(
                text = YuyuStrings.t("Load more"),
                style = YuyuButtonStyle.Subtle,
                compact = true,
                enabled = actionEnabled,
                onClick = onAction,
            )
        }
    }
}

@Composable
internal fun BotChatPagesFooterCard(
    listedCount: Int,
    totalCount: Int,
    state: BotChatPagesLoadState,
    modifier: Modifier = Modifier,
    actionEnabled: Boolean = state.canLoad,
    onAction: () -> Unit = state.retry,
) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(14.dp)
    Box(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(colors.card)
            .border(0.5.dp, colors.lineSubtle, shape)
            .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        BotChatPagesFooterRow(
            listedCount = listedCount,
            totalCount = totalCount,
            state = state,
            actionEnabled = actionEnabled,
            onAction = onAction,
        )
    }
}
