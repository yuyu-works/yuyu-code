package com.anzhiyu.yuyucode.android.ui.home.cards

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.ui.bots.BotAvatarView
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import java.time.Instant
import java.time.ZoneId

/** The Bot work route has no project parameter. Keep a project batch scoped to its Home snapshot. */
@Composable
internal fun CardHomeViewport(
    home: LazyListState,
    state: CardHomeState,
    projects: List<CardHomeSection>,
    modifier: Modifier,
    contentPadding: PaddingValues,
    content: LazyListScope.() -> Unit,
) {
    val close = { state.opened.value = null; state.batch.value = null }
    BackHandler(enabled = state.batch.value != null, onBack = close)
    AnimatedContent(
        targetState = state.batch.value,
        modifier = modifier,
        transitionSpec = {
            if (state.motion.enabled) {
                val direction = if (targetState == null) -1 else 1
                slideInHorizontally { it * direction } togetherWith slideOutHorizontally { -it * direction }
            } else EnterTransition.None togetherWith ExitTransition.None
        },
        label = "Home dispatch filter",
    ) { key ->
        val group = remember(key, projects) {
            if (key == null) null else projects.asSequence().flatMap { it.rows.asSequence() }
                .firstOrNull { it.bot != null && it.batchKey() == key }
        }
        // A group becomes an ordinary card when only one dispatch remains after an archive.
        val rows = group?.let { it.batch.ifEmpty { listOf(it) } }.orEmpty()
        var query by rememberSaveable(key) { mutableStateOf("") }
        val list = if (key == null) home else rememberLazyListState()
        if (key != null) {
            LaunchedEffect(group == null) { if (group == null) close() }
            LaunchedEffect(list) {
                snapshotFlow { list.isScrollInProgress }.collect { if (it) state.opened.value = null }
            }
        }
        LazyColumn(
            state = list, modifier = Modifier.fillMaxSize(), contentPadding = contentPadding,
            userScrollEnabled = state.reorder.draggingItemKey == null,
        ) {
            if (key == null) {
                content()
                return@LazyColumn
            }
            val owner = group?.bot ?: return@LazyColumn
            val project = group.project ?: return@LazyColumn
            item("batch-title") {
                Row(Modifier.fillMaxWidth().padding(end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = close) {
                        YuyuIconView(YuyuIcon.ChevronLeft, tint = Palette.colors.ink, contentDescription = YuyuStrings.t("Back"))
                    }
                    BotAvatarView(owner.bot.avatar, owner.bot.name, 30.dp, host = owner.host, botId = owner.bot.id)
                    Column(Modifier.weight(1f).padding(horizontal = 10.dp).semantics { heading() }) {
                        Text(owner.bot.name, fontWeight = FontWeight.SemiBold, color = Palette.colors.ink)
                        Text(project.displayName + " · " + project.hostState.name, color = Palette.colors.ink3, fontSize = 13.sp)
                    }
                }
                YuyuDialogTextField(
                    value = query, onValueChange = { query = it }, modifier = Modifier.fillMaxWidth().padding(12.dp),
                    placeholder = YuyuStrings.tf("Search ^[%lld session](inflect: true)", rows.size),
                )
            }
            val zone = ZoneId.systemDefault()
            val today = Instant.ofEpochMilli(state.nowMs).atZone(zone).toLocalDate()
            val visible = rows.filter { it.title.contains(query.trim(), ignoreCase = true) }
            if (visible.isEmpty()) item("batch-empty") {
                Text(YuyuStrings.t("No matching sessions"), Modifier.padding(20.dp), color = Palette.colors.ink3)
            }
            val titles = listOf("Needs you", "Running", "Today", "Yesterday", "Earlier")
            val groups = visible.groupBy {
                val day = Instant.ofEpochMilli(it.node.updatedAt.toLong()).atZone(zone).toLocalDate()
                when {
                    it.waiting > 0 -> 0
                    it.running > 0 -> 1
                    day >= today -> 2
                    day == today.minusDays(1) -> 3
                    else -> 4
                }
            }
            for ((index, items) in groups.toSortedMap()) {
                item("batch-group:$index") {
                    Text(
                        YuyuStrings.t(titles[index]) + "  " + items.size,
                        Modifier.padding(horizontal = 20.dp, vertical = 8.dp).semantics { heading() },
                        fontSize = 15.sp, fontWeight = FontWeight.SemiBold, color = Palette.colors.ink2,
                    )
                }
                items.forEach { cardRow(it, state) }
            }
        }
    }
}
