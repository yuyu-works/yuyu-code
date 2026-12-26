package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.home.HomeBotItem
import com.anzhiyu.yuyucode.android.ui.home.HomeProjectsSnapshot
import com.anzhiyu.yuyucode.kit.model.HomeProjectLayout
import com.anzhiyu.yuyucode.kit.model.HomeProjectSort

/** Use the same owner resolution, archive filtering and session keys as Home. */
@Composable
internal fun rememberDispatchedRows(app: AppModel): CardHomeDispatch {
    val hosts by app.state.collectSliceAsState { it.hosts }
    val pairs = collectKeyedHostStates(hosts)
    return remember(pairs) {
        val snapshot = HomeProjectsSnapshot.build(
            pairs, pairs.size > 1, HomeProjectLayout.COMPUTER, HomeProjectSort.CUSTOM,
            showEmpty = true, flatOrder = emptyList(),
        )
        val bots = pairs.flatMap { (host, state) ->
            if (!host.isPairedBotHomeHost || !state.isPairedBotHomeHost) emptyList()
            else state.bots.map { HomeBotItem(host, state, it) }
        }
        CardHomeDispatch(snapshot, bots, Questions(emptyList()))
    }
}

@Composable
internal fun WorkBatchRow(owner: HomeBotItem, rows: List<CardHomeRow>, onClick: () -> Unit) {
    val waiting = rows.count { it.node.needsYou }
    val running = rows.count { it.node.running }
    val title = owner.bot.name
    HomeSessionCard(
        title = title,
        subtitle = listOfNotNull(
            if (running > 0) YuyuStrings.tf("%lld running", running) else null,
            if (waiting > 0) YuyuStrings.tf("%lld need you", waiting) else null,
            YuyuStrings.tf("^[%lld session](inflect: true) (Home)", rows.size),
        ).joinToString(" · "),
        agentId = owner.bot.agentId,
        mark = { BotAvatarView(owner.bot.avatar, title, 40.dp) },
        stacked = true,
        waiting = waiting,
        running = running > 0,
        unread = rows.any { it.fresh },
        onClick = onClick,
    )
}
