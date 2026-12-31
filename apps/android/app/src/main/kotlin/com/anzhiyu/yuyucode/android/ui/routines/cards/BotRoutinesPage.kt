package com.anzhiyu.yuyucode.android.ui.routines

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.PullToRefresh
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineFreshCount
import com.anzhiyu.yuyucode.android.ui.routines.cards.routineShape
import com.anzhiyu.yuyucode.android.ui.session.SessionBackButton
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.botSchedule
import java.time.ZoneId
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

internal class BotRoutines(
    val rows: List<Routine>,
    val snapshot: HostRoutinesSnapshot,
    val online: Boolean,
    val hostName: String,
    val reload: suspend () -> Unit,
)

/** Keep the settings shortcuts and the Bot's own list on the same host snapshot. */
@Composable
internal fun rememberBotRoutines(host: HostModel, botId: String): BotRoutines = key(host, botId) {
    val lists = remember { RoutineCardLists() }
    val loading = rememberRoutinesHostLoadState(
        targetHosts = listOf(host),
        hostIdOf = HostModel::id,
        stateFlowOf = HostModel::state,
        fetchRoutines = { it.client.routines() },
        snapshots = lists.snapshots,
        fallbackErrorMessage = { t("Failed to load") },
    )
    val state = loading.targetHostStates.single().second
    val snapshot = lists.snapshots[host.id] ?: HostRoutinesSnapshot()
    val rows = remember(snapshot.list, botId) {
        LazyListKeyUtils.deduplicateByKey(snapshot.list.routines.filter { it.botId == botId }) { it.id }
    }
    val loadHost by rememberUpdatedState(loading.loadHost)
    LaunchedEffect(host.channel) {
        host.channel.events.filter {
            it.name == "routine.changed" || it.name == "routine.removed" || it.name == "routine.run"
        }.collectLatest {
            delay(100)
            loadHost(host)
        }
    }
    BotRoutines(rows, snapshot, state.isRoutineHostOnline(), state.name) { loadHost(host) }
}

@Composable
internal fun BotRoutinesPage(
    host: HostModel,
    bot: BotView,
    routines: BotRoutines,
    onNavigate: (AppRoute) -> Unit,
    onBack: () -> Unit,
) {
    val colors = Palette.colors
    val safe = rememberClosedBottomSafeClearanceDp()
    val scope = rememberCoroutineScope()
    val snapshot = routines.snapshot
    val error = snapshot.error ?: snapshot.list.problem?.reason
    val zh = remember(LocalLanguageVersion.current) { YuyuStrings.isChinese() }
    val use24 = DateFormat.is24HourFormat(LocalContext.current)
    val zone = ZoneId.systemDefault()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(60_000 - System.currentTimeMillis() % 60_000)
            now = System.currentTimeMillis()
        }
    }
    val clock = remember(now, zone, zh, use24) { ListClock(now, zone, zh, use24) }

    Box(Modifier.fillMaxSize().background(colors.desk), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxSize()) {
            Row(
                Modifier.fillMaxWidth().topSafeInsetPadding().padding(horizontal = 8.dp, vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                SessionBackButton(otherWaitingCount = 0, onClick = onBack)
                Column(Modifier.weight(1f)) {
                    Text(t("Routines"), style = YuyuType.navTitle, color = colors.ink)
                    Text(bot.name, style = YuyuType.tag, color = colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            PullToRefresh(topPadding = 0.dp, onRefresh = routines.reload) {
                LazyColumn(
                    Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 16.dp, bottom = safe + 16.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item {
                        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                            when {
                                !routines.online -> Text(tf("Shown when %@ is back", routines.hostName),
                                    color = colors.ink3, style = YuyuType.facts)
                                error != null -> {
                                    Text(tf("Couldn’t read the routines on %@: %@", routines.hostName, error),
                                        color = colors.warning, style = YuyuType.facts)
                                    TextButton(enabled = !snapshot.loading, onClick = { scope.launch { routines.reload() } }) {
                                        Text(t("Try again"), color = colors.control)
                                    }
                                }
                                !snapshot.loaded || (snapshot.loading && routines.rows.isEmpty()) ->
                                    Box(Modifier.fillMaxWidth().height(74.dp), contentAlignment = Alignment.Center) {
                                        DotMatrix(color = colors.ink3)
                                    }
                                routines.rows.isEmpty() -> Text(t("No routines yet"), color = colors.ink3, style = YuyuType.facts)
                                else -> Unit
                            }
                        }
                    }
                    items(routines.rows, key = { it.id }) { routine ->
                        BotRoutineRow(routine, clock) {
                            onNavigate(AppRoute.RoutineDetail(host.id, routine.id))
                        }
                    }
                    item {
                        Text(
                            tf("They are also in the Routines tab. A routine %@ runs stays inside what you granted it.", bot.name),
                            Modifier.padding(horizontal = 16.dp, vertical = 8.dp), style = YuyuType.facts, color = colors.ink3,
                        )
                        Row(
                            Modifier.fillMaxWidth().clip(routineShape()).background(colors.card)
                                .clickable { onNavigate(AppRoute.Routines(host.id)) }
                                .padding(horizontal = 16.dp, vertical = 16.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            YuyuIconView(icon = YuyuIcon.Routines, size = 20.dp, tint = colors.ink2)
                            Text(t("All routines"), Modifier.weight(1f), style = YuyuType.rowTitle, color = colors.ink)
                            YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BotRoutineRow(
    routine: Routine,
    clock: ListClock,
    open: () -> Unit,
) {
    val colors = Palette.colors
    val name = routine.name.ifBlank { t("Routine") }
    val schedule = routine.botSchedule(clock.zone)
    val wait = routine.owedWait
    val paused = routine.state == Routine.State.Paused
    val next = schedule.next
    val line = when {
        routine.state == Routine.State.Done -> t("Ended")
        !routine.enabled || routine.state == Routine.State.Off -> t("Off (routine)")
        wait != null -> routineWaitTitle(wait)
        paused -> routine.pause?.resetsAt?.toLong()?.let {
            val time = listOfNotNull(clock.day(it), clock.time(it)).joinToString(" ")
            tf("Paused near the plan limit until %@", time)
        } ?: t("Paused near the plan limit")
        next != null -> tf("Next: %@", clock.datedTime(next))
        routine.state == Routine.State.On -> t("On")
        else -> t("Unknown")
    }
    val shape = routineShape()
    Row(
        Modifier.fillMaxWidth().clip(shape).background(colors.card).border(0.5.dp, colors.line, shape)
            .clickable(onClick = open).heightIn(min = 74.dp).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(name, color = if (routine.enabled) colors.ink else colors.ink2,
                style = YuyuType.navTitle, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                RoutineFreshCount(routine.unseen.ended, clock.zh)
                Text(line, color = if (paused || wait != null) colors.warning else colors.ink3, style = YuyuType.facts)
            }
            schedule.failure?.let { last ->
                Text(failureReason(last, clock.zh, includeStatus = true), color = colors.dangerStrong,
                    style = YuyuType.facts, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
            val status = when (routine.activeRun?.status) {
                RunStatus.Queued -> t("Queued")
                RunStatus.Starting -> t("Starting…")
                RunStatus.Running -> t("Running")
                RunStatus.Waiting -> t("Needs you")
                else -> null
            }
            if (status != null) Text(status, color = colors.att, style = YuyuType.tag)
        }
        YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.faint)
    }
}
