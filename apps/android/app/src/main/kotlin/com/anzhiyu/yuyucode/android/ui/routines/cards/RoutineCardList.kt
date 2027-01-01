package com.anzhiyu.yuyucode.android.ui.routines

import android.text.format.DateFormat
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.toRect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.Paint
import androidx.compose.ui.graphics.withSaveLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.RoutineRunRef
import com.anzhiyu.yuyucode.android.app.CountForms
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.HostSystemIcon
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.artifacts.stripMarkdownToPlainText
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarOverlayPadding
import com.anzhiyu.yuyucode.android.ui.common.LocalTopBarScrollReporter
import com.anzhiyu.yuyucode.android.ui.common.PullToRefresh
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.rememberLazyListScrolledState
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.home.cards.currentWorkText
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineAnswerButtons
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineAvatar
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineCardActions
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineSecondLine
import com.anzhiyu.yuyucode.android.ui.routines.cards.RoutineTimeSlot
import com.anzhiyu.yuyucode.android.ui.routines.cards.routineFreshText
import com.anzhiyu.yuyucode.android.ui.routines.cards.routineQuickPermission
import com.anzhiyu.yuyucode.kit.client.deleteRoutine
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.client.runNow
import com.anzhiyu.yuyucode.kit.client.runs
import com.anzhiyu.yuyucode.kit.client.updateRoutine
import com.anzhiyu.yuyucode.kit.model.PermissionRisk
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import com.anzhiyu.yuyucode.kit.model.RoutineListHost
import com.anzhiyu.yuyucode.kit.model.RoutineListItem
import com.anzhiyu.yuyucode.kit.model.RoutineListPlan
import com.anzhiyu.yuyucode.kit.model.RoutineListPlan.Card
import com.anzhiyu.yuyucode.kit.model.RoutineListPlan.Group
import com.anzhiyu.yuyucode.kit.model.RoutineListPlan.Line
import com.anzhiyu.yuyucode.kit.model.RoutineListPlan.Side
import com.anzhiyu.yuyucode.kit.model.RoutineRun
import com.anzhiyu.yuyucode.kit.model.RunPage
import com.anzhiyu.yuyucode.kit.model.RunStatus
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.resolvePermissionRisk
import com.anzhiyu.yuyucode.kit.model.routineListPlan
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun tr(isZh: Boolean, en: String, zh: String) = if (isZh) zh else en

internal class ListClock(val now: Long, val zone: ZoneId, val zh: Boolean, use24: Boolean) {
    val locale = if (zh) Locale.SIMPLIFIED_CHINESE else Locale.US
    private val timeFormat = DateTimeFormatter.ofPattern(if (use24) "HH:mm" else if (zh) "ah:mm" else "h:mm a", locale)
    private val dateFormat = DateTimeFormatter.ofPattern(if (zh) "M月d日" else "MMM d", locale)
    private val weekday = DateTimeFormatter.ofPattern("EEE", locale)
    private val today = local(now).toLocalDate()
    private fun local(at: Long) = Instant.ofEpochMilli(at).atZone(zone)
    fun time(at: Long) = local(at).format(timeFormat)
    fun time(at: String) = LocalTime.parse(at).format(timeFormat)
    fun date(at: Long) = local(at).format(dateFormat)

    fun datedTime(at: ZonedDateTime) =
        listOf(at.format(dateFormat), at.format(weekday), at.format(timeFormat)).joinToString(" ")

    fun day(at: Long): String? {
        val date = local(at).toLocalDate()
        return when (date.toEpochDay() - today.toEpochDay()) {
            0L -> null
            1L -> tr(zh, "tomorrow", "明天")
            in 2L..6L -> date.format(weekday)
            else -> date.format(dateFormat)
        }
    }

    fun summary(plan: RoutineListPlan): String {
        if (plan.on == 0) return tr(zh, "All off. Nothing will run.", "都关着，到点也不会跑")
        val count = tr(zh, "${plan.on} on", "${plan.on} 个开着")
        val next = plan.next ?: return count
        val day = day(next).orEmpty()
        val whenEn = if (day.isEmpty()) "" else " $day"
        return tr(zh, "$count, next$whenEn at ${time(next)}", "$count，下一次$day ${time(next)}")
    }

    fun elapsed(since: Long): String {
        val minutes = (now - since).coerceAtLeast(0L) / 60_000
        return when {
            minutes >= 60 -> tr(zh, "${minutes / 60} h", "${minutes / 60} 小时")
            minutes > 0 -> tr(zh, "$minutes min", "$minutes 分钟")
            else -> tr(zh, "<1 min", "不到 1 分钟")
        }
    }

    fun cadence(schedule: Schedule): String = when (schedule) {
        is Schedule.Once -> tr(zh, "once", "只一次")
        is Schedule.Weekly -> {
            val days = schedule.describe(locale).removeSuffix(if (zh) " ${schedule.time}" else " at ${schedule.time}")
            if (zh && days.startsWith("周") && days != "周末") "每$days" else days
        }
        is Schedule.CronExpr -> "Cron"
        is Schedule.Every -> if (schedule.minutes == 1) tr(zh, "Every minute", "每分钟") else schedule.describe(locale)
        is Schedule.Unknown -> YuyuStrings.t("Unknown")
    }
}

internal class RoutineCardLists {
    val snapshots = mutableStateMapOf<String, HostRoutinesSnapshot>()
    private val hasReceipt = mutableStateMapOf<String, Boolean>()

    fun rows(hostId: String, cached: List<Routine>): List<Routine> {
        val snapshot = snapshots[hostId] ?: return cached
        if (!snapshot.loaded) return cached
        // An empty list after deleting the last routine is authoritative, even if
        // the next refresh fails before the removal reaches the shared cache.
        if (snapshot.error != null && snapshot.list.routines.isEmpty() && hasReceipt[hostId] != true) return cached
        return snapshot.list.routines
    }

    fun applyReceipt(hostId: String, cached: List<Routine>, routineId: String, updated: Routine?) {
        val snapshot = snapshots[hostId] ?: HostRoutinesSnapshot()
        val current = rows(hostId, cached)
        val next = when {
            updated == null -> current.filterNot { it.id == routineId }
            current.none { it.id == routineId } -> listOf(updated) + current
            else -> current.map { if (it.id == routineId) updated else it }
        }
        hasReceipt[hostId] = true
        snapshots[hostId] = snapshot.copy(list = snapshot.list.copy(routines = next), loaded = true)
    }
}

private data class Computer(
    val host: HostModel,
    val state: HostUiState,
    val snapshot: HostRoutinesSnapshot?,
    val routines: List<Routine>,
) {
    val online get() = state.isRoutineHostOnline()
    val reading get() = online && snapshot?.loaded != true
    val problem get() = snapshot?.list?.problem?.reason
    val error get() = snapshot?.error
    val needsNotice get() = error != null || problem != null || (routines.isEmpty() && (!online || reading))
}

private data class Waiting(
    val request: ThreadRequest?,
    val count: Int,
    val quick: ThreadRequest.Permission?,
    val since: Long?,
)

private data class ListEntry(
    val computer: Computer,
    val routine: Routine,
    val waiting: Waiting?,
    val streak: RoutineFailureStreak? = null,
) {
    val host get() = computer.host
    val active get() = routine.activeRun?.takeIf { it.status.isActive }
    val last get() = routine.lastRun
    val session get() = active?.sessionId?.takeIf { it.isNotBlank() }
    val key get() = host.id to routine.id
    val since: Long?
        get() {
            val run = active ?: return (last?.endedAt ?: last?.time)?.toLong()
            return waiting?.since ?: run.startedAt?.let { (it + run.workingMs).toLong() }
        }

    fun item() = routine.toRoutineListItem(
        host.id, since,
        asks = when {
            waiting?.quick != null -> listOf(RoutineListItem.Ask.QUICK)
            waiting != null && waiting.count > 0 -> listOf(RoutineListItem.Ask.LOOK)
            else -> emptyList()
        },
    )

    fun runRoute(): AppRoute = session?.let {
        AppRoute.RoutineRun(RoutineRunRef(host.id, routine.id, it, routine.name, active?.time, routine.scope.level))
    } ?: AppRoute.RoutineDetail(host.id, routine.id)
}

internal fun Routine.toRoutineListItem(host: String, since: Long?, asks: List<RoutineListItem.Ask>) = RoutineListItem(
    host = host,
    id = id,
    name = name,
    state = when {
        owedWait != null -> RoutineListItem.State.OWED
        state == Routine.State.Off -> RoutineListItem.State.OFF
        state == Routine.State.Done -> RoutineListItem.State.DONE
        state == Routine.State.Paused -> RoutineListItem.State.PAUSED
        enabled -> RoutineListItem.State.ON
        else -> RoutineListItem.State.OFF
    },
    active = activeRun?.status?.takeIf { it.isActive },
    last = lastRun?.status,
    next = nextRunAt?.toLong(),
    since = since,
    resumes = pause?.resetsAt?.toLong(),
    unseen = unseen.ended, // Failed and timed-out runs are already included.
    asks = asks,
)

@Composable
private fun rememberEntry(app: AppModel, computer: Computer, routine: Routine, requests: RequestStore.Snapshot): ListEntry {
    val run = routine.activeRun
    val sid = run?.sessionId
    if (!computer.online || run?.status != RunStatus.Waiting || sid.isNullOrBlank()) {
        // Remember the result outside the lazy row, but only read history when it becomes visible.
        val streak = routine.lastRun?.takeIf { it.status.isFailed }?.let { last ->
            remember(computer.host, routine.id, last.id) { RoutineFailureStreak(last.id) }
        }
        return ListEntry(computer, routine, null, streak)
    }
    val host = computer.host
    val open = requests.asksByKey["${host.id}/$sid"]
    val reported = computer.state.session(sid)?.permissionCount ?: 0
    val keepsAnswers by app.requests.answerSessions.collectSliceAsState(host.id, sid) { "${host.id}/$sid" in it }
    val waiting = remember(host, sid, open, reported, computer.state.botRequests, keepsAnswers) {
        val asks = requests.waitingRequestsFor(host.id, sid, botRequests = computer.state.botRequests)
        val count = maxOf(reported, asks.size, open?.entries.orEmpty().size + open?.suggestions.orEmpty().size)
        val quick = if (keepsAnswers && count == 1 && open?.entries?.size == 1) routineQuickPermission(asks) else null
        Waiting(asks.singleOrNull(), count, quick, requests.askedAtFor(host.id, sid)?.toLong())
    }
    LaunchedEffect(host, sid, run.id, computer.state.connectionEpoch) {
        app.requests.rereadSession(host, sid)
    }
    return ListEntry(computer, routine, waiting)
}

@Composable
internal fun RoutineCardList(
    app: AppModel,
    hostIdFilter: String? = null,
    onBack: (() -> Unit)? = null,
    onNavigate: (AppRoute) -> Unit,
) {
    val lang = LocalLanguageVersion.current
    val zh = remember(lang) { YuyuStrings.isChinese() }
    val colors = Palette.colors
    val allHosts by app.state.collectSliceAsState { it.hosts }
    val globalFilter by app.state.collectSliceAsState { it.hostFilter }
    val hosts = remember(allHosts, hostIdFilter) {
        allHosts.filter { hostIdFilter == null || it.id == hostIdFilter }
    }
    val lists = remember(hosts) { RoutineCardLists() }
    val requests by app.requests.state.collectSliceAsState {
        RequestStore.Snapshot(asksByKey = it.asksByKey, routinesByHost = it.routinesByHost, barHeightDp = it.barHeightDp)
    }
    val loading = rememberRoutinesHostLoadState(
        targetHosts = hosts,
        hostIdOf = HostModel::id,
        stateFlowOf = HostModel::state,
        fetchRoutines = { it.client.routines() },
        snapshots = lists.snapshots,
        fallbackErrorMessage = { tr(zh, "Failed to load routines", "加载定时任务失败") },
    )
    val loadHost by rememberUpdatedState(loading.loadHost)
    val computers = loading.targetHostStates.map { (host, state) ->
        val snapshot = lists.snapshots[host.id]
        val rows = lists.rows(host.id, requests.routinesByHost[host.id].orEmpty())
        Computer(host, state, snapshot, LazyListKeyUtils.deduplicateByKey(rows) { it.id })
    }
    hosts.forEach { host ->
        key(host.id) {
            LaunchedEffect(host, host.channel) {
                host.channel.events.filter {
                    it.name == "routine.changed" || it.name == "routine.removed" || it.name == "routine.run"
                }.collectLatest {
                    // A run and its new schedule usually arrive together. Read their common snapshot.
                    delay(100)
                    loadHost(host)
                }
            }
        }
    }
    val selected = hostIdFilter ?: globalFilter
    val shown = computers.filter { selected == null || it.host.id == selected }
    val entries = mutableMapOf<Pair<String, String>, ListEntry>()
    for (computer in shown) {
        for (routine in computer.routines) {
            val entry = key(computer.host.id, routine.id) { rememberEntry(app, computer, routine, requests) }
            entries[entry.key] = entry
        }
    }
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            now = System.currentTimeMillis()
        }
    }
    val zone = ZoneId.systemDefault()
    val use24 = DateFormat.is24HourFormat(LocalContext.current)
    val clock = remember(now, zone, zh, use24) { ListClock(now, zone, zh, use24) }
    val sources = shown.map { RoutineListHost(it.host.id, it.online) }
    val inputs = entries.values.map { it.item() }
    val plan = remember(now, zone, sources, inputs) { routineListPlan(now, zone, sources, inputs) }
    val anyReading = shown.any { it.reading }
    val showSkeleton = entries.isEmpty() && anyReading
    val preferred = shown.firstOrNull { it.online && !it.needsNotice }
    val empty = entries.isEmpty() && !anyReading && preferred != null
    val summary = if (entries.isNotEmpty()) {
        clock.summary(plan)
    } else {
        routineListEmptySummary(
            zh = zh,
            hasHosts = hosts.isNotEmpty(),
            anyReading = anyReading,
            hasReadyOnline = preferred != null,
            anyOnline = shown.any { it.online },
        )
    }
    val scope = rememberCoroutineScope()
    val listState = rememberLazyListState()
    val scrolled by rememberLazyListScrolledState(listState)
    val reporter = if (onBack == null) LocalTopBarScrollReporter.current else null
    LaunchedEffect(scrolled, reporter) { reporter?.invoke(scrolled) }
    val top = if (onBack == null) LocalTopBarOverlayPadding.current else 0.dp
    val safe = rememberClosedBottomSafeClearanceDp(minBottomWhenNoNavBar = 10.dp)
    val bottom = safe + if (onBack == null) 98.dp + requests.barHeightDp.dp else 28.dp
    val busy = remember { mutableStateMapOf<Pair<String, String>, Boolean>() }
    var deleting by remember { mutableStateOf<ListEntry?>(null) }

    fun perform(entry: ListEntry, action: ListAction) {
        val host = entry.host
        val routine = entry.routine
        if (!host.isOnline || busy[entry.key] == true) return
        val drafts = app.routineDrafts
        busy[entry.key] = true
        scope.launch {
            try {
                when (action) {
                    ListAction.RUN -> {
                        host.client.runNow(routine.id)
                        app.showToast(tr(zh, "Started “${routine.name}”", "已启动「${routine.name}」"))
                    }
                    ListAction.TOGGLE -> {
                        val updated = host.client.updateRoutine(routine.id, listOf(RoutineChange.Enabled(!routine.enabled)))
                        lists.applyReceipt(host.id, entry.computer.routines, routine.id, updated)
                    }
                    ListAction.DELETE -> {
                        host.client.deleteRoutine(routine.id)
                        drafts.remove(host.id, routine.id)
                        lists.applyReceipt(host.id, entry.computer.routines, routine.id, updated = null)
                        app.showToast(tr(zh, "Routine deleted", "已删除定时任务"))
                    }
                }
                loadHost(host)
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (error: Exception) {
                val fallback = when (action) {
                    ListAction.RUN -> YuyuStrings.t("Could not start run")
                    ListAction.TOGGLE -> tr(zh, "Couldn’t update routine", "更新定时任务失败")
                    ListAction.DELETE -> YuyuStrings.t("Failed to delete routine")
                }
                app.showToast(error.message?.takeIf { it.isNotBlank() } ?: fallback)
            } finally {
                busy.remove(entry.key)
            }
        }
    }

    Box(Modifier.fillMaxSize().background(colors.desk), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxSize()) {
            if (onBack != null) {
                Row(
                    Modifier.fillMaxWidth().topSafeInsetPadding().padding(horizontal = 12.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    YuyuGlassIconButton(YuyuIcon.Back, YuyuStrings.t("Back"), onBack, visualSize = 44.dp)
                    Spacer(Modifier.weight(1f))
                    if (shown.any { it.online }) {
                        YuyuGlassIconButton(
                            YuyuIcon.Plus, YuyuStrings.t("New routine"),
                            { onNavigate(AppRoute.NewRoutine(selected)) }, visualSize = 44.dp,
                        )
                    }
                }
            }
            PullToRefresh(topPadding = top, onRefresh = { loading.reloadAll(shown.map { it.host }) }) {
                LazyColumn(
                    state = listState,
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = top, bottom = bottom),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    item(key = "title") {
                        ListHeader(
                            computers, selected, summary, plan.next?.let { clock.time(it) },
                            showHost = onBack != null, fixed = hostIdFilter != null,
                            onSelect = { app.setHostFilter(it) },
                        )
                    }
                    when {
                        hosts.isEmpty() -> item(key = "add") {
                            AddComputerCard(zh) { onNavigate(AppRoute.AddComputer) }
                        }
                        showSkeleton -> item(key = "skeleton") { LoadingRows() }
                        empty && preferred != null -> item(key = "examples") {
                            RoutineExamples(clock, preferred, onNavigate)
                        }
                    }
                    plan.sections.forEach { section ->
                        val offline = section.offlineHost
                        val label = when (section.group) {
                            Group.NEEDS -> tr(zh, "Needs you", "要你处理")
                            Group.TODAY -> YuyuStrings.t("Today")
                            Group.TOMORROW -> tr(zh, "Tomorrow", "明天")
                            Group.LATER -> tr(zh, "Later", "以后")
                            Group.OFF -> tr(zh, "Off", "关着")
                            Group.OFFLINE -> {
                                val name = shown.first { it.host.id == offline }.state.name
                                tr(zh, "$name is offline. This is what was last seen.", "${name}离线了，这是上次看到的")
                            }
                        }
                        item("section:${section.group}:$offline") { SectionTitle(label) }
                        itemsIndexed(
                            items = section.rows,
                            key = { _, row -> "routine:${row.host}:${row.id}" },
                            contentType = { _, row -> row.card ?: "routine" },
                        ) { index, row ->
                            val entry = entries.getValue(row.host to row.id)
                            if (index > 0) Spacer(Modifier.height(if (row.card == null) 8.dp else 10.dp))
                            RoutineListCard(
                                app, entry, row, clock, busy[entry.key] == true, onNavigate,
                                onRun = { perform(entry, ListAction.RUN) },
                                onToggle = { perform(entry, ListAction.TOGGLE) },
                                onDelete = { deleting = entry },
                            )
                        }
                    }
                    if (entries.isNotEmpty()) {
                        item("limits") { LimitNote(entries.values.map { it.routine.pausePercent }, zh) }
                    }
                    shown.filter { it.needsNotice && !(showSkeleton && it.reading) }.forEach { computer ->
                        item("notice:${computer.host.id}") {
                            ComputerNotice(computer, zh) { scope.launch { loadHost(computer.host) } }
                        }
                    }
                }
            }
        }
    }

    deleting?.let { entry ->
        val current = entries[entry.key]
        val routine = entry.routine
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = {
                Text(
                    YuyuStrings.tf("Delete %@?", routine.name.ifBlank { YuyuStrings.t("Routine") }),
                    style = YuyuType.navTitle, color = colors.ink,
                )
            },
            text = { Text(routineDeleteConfirmationMessage(routine.sessions, zh), style = YuyuType.facts, color = colors.ink2) },
            confirmButton = {
                TextButton(
                    enabled = current?.computer?.online == true,
                    onClick = {
                        deleting = null
                        if (current == null || current.host !== entry.host || current.routine.sessions != routine.sessions ||
                            current.routine.name != routine.name
                        ) {
                            app.showToast(tr(zh, "The routine changed. Review it again.", "任务已被修改，请重新确认。"))
                        } else {
                            perform(entry, ListAction.DELETE)
                        }
                    },
                ) { Text(YuyuStrings.t("Delete"), color = colors.dangerStrong) }
            },
            dismissButton = {
                TextButton(onClick = { deleting = null }) { Text(YuyuStrings.t("Cancel"), color = colors.ink2) }
            },
        )
    }
}

private enum class ListAction { RUN, TOGGLE, DELETE }

@Composable
private fun cardShape(radius: Dp = 20.dp): RoundedCornerShape {
    val radii = Palette.radii
    return RoundedCornerShape(if (radii.hasCustomRadius) radii.card.dp else radius)
}

internal fun routineListEmptySummary(
    zh: Boolean,
    hasHosts: Boolean,
    anyReading: Boolean,
    hasReadyOnline: Boolean,
    anyOnline: Boolean,
): String? = when {
    !hasHosts -> null
    anyReading -> tr(zh, "Reading…", "正在读…")
    hasReadyOnline -> tr(
        zh,
        "Write a prompt and set a time for an agent to run it. Keep Yuyu Code open on the computer.",
        "写一段话，定个时间，到点就有智能体去做。电脑上的鱼鱼 Code 需要开着。",
    )
    !anyOnline -> null
    else -> tr(zh, "Couldn’t read routines", "没读到")
}

internal fun showRoutineComputerPicker(
    showHost: Boolean,
    fixed: Boolean,
    computers: Int,
    computersWithRoutines: Int,
    hasSelection: Boolean,
): Boolean = showHost && !fixed && (computersWithRoutines >= 2 || (hasSelection && computers >= 2))

@Composable
private fun ListHeader(
    computers: List<Computer>,
    selected: String?,
    summary: String?,
    nextTime: String?,
    showHost: Boolean,
    fixed: Boolean,
    onSelect: (String?) -> Unit,
) {
    val colors = Palette.colors
    // The tab already has the app bar's computer picker.
    val current = if (showHost) computers.firstOrNull { it.host.id == selected } else null
    val picker = showRoutineComputerPicker(
        showHost = showHost,
        fixed = fixed,
        computers = computers.size,
        computersWithRoutines = computers.count { it.routines.isNotEmpty() },
        hasSelection = current != null,
    )
    val large = LocalDensity.current.fontScale >= 1.3f
    val scope: @Composable () -> Unit = {
        if (picker) {
            ComputerPicker(computers, current, onSelect)
        } else if (current != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                HostSystemIcon(current.state.platform, size = 14.dp, tint = colors.ink2)
                Text(
                    current.state.name, style = YuyuType.facts.copy(fontSize = 14.sp), color = colors.ink2,
                    maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(
                YuyuStrings.t("Routines"), modifier = Modifier.weight(1f), color = colors.ink,
                style = YuyuType.pageTitle.copy(fontSize = 30.sp, lineHeight = 38.sp, fontWeight = FontWeight.Bold),
            )
            if (!large && (picker || current != null)) {
                Box(Modifier.fillMaxWidth(0.48f), contentAlignment = Alignment.CenterEnd) { scope() }
            }
        }
        if (large) scope()
        if (summary != null) {
            val label = buildAnnotatedString {
                if (nextTime == null) append(summary) else {
                    append(summary.removeSuffix(nextTime))
                    withStyle(SpanStyle(color = colors.ink, fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum")) {
                        append(nextTime)
                    }
                }
            }
            Text(label, style = YuyuType.body.copy(fontSize = 15.sp, lineHeight = 21.sp), color = colors.ink2)
        }
    }
}

@Composable
private fun ComputerPicker(computers: List<Computer>, current: Computer?, onSelect: (String?) -> Unit) {
    val colors = Palette.colors
    val pill = RoundedCornerShape(Palette.radii.pill.dp)
    var expanded by remember { mutableStateOf(false) }
    val all = YuyuStrings.t("All computers")
    Box {
        Row(
            Modifier.clip(pill).clickable(role = Role.Button) { expanded = true }
                .heightIn(min = 48.dp).padding(vertical = 7.dp)
                .background(colors.card, pill).border(0.5.dp, colors.line, pill)
                .heightIn(min = 34.dp).padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            if (current == null) YuyuIconView(YuyuIcon.Laptop, size = 16.dp, tint = colors.ink2)
            else HostSystemIcon(current.state.platform, size = 16.dp, tint = colors.ink2)
            Text(
                current?.state?.name ?: all, modifier = Modifier.weight(1f, fill = false),
                style = YuyuType.pill.copy(fontSize = 14.sp), color = colors.ink,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            YuyuIconView(YuyuIcon.ChevronDown, size = 12.dp, tint = colors.ink3)
        }
        DropdownMenu(expanded, { expanded = false }, modifier = Modifier.widthIn(min = 232.dp), shape = cardShape(24.dp)) {
            (listOf<Computer?>(null) + computers).forEach { computer ->
                val chosen = computer?.host?.id == current?.host?.id
                val count = computer?.routines?.size ?: computers.sumOf { it.routines.size }
                DropdownMenuItem(
                    text = {
                        Text(
                            computer?.state?.name ?: all, color = colors.ink,
                            style = if (chosen) YuyuType.navTitle else YuyuType.body,
                        )
                    },
                    leadingIcon = {
                        val tint = if (chosen) colors.control else colors.ink2
                        if (computer == null) YuyuIconView(YuyuIcon.Laptop, size = 20.dp, tint = tint)
                        else HostSystemIcon(computer.state.platform, size = 20.dp, tint = tint)
                    },
                    trailingIcon = {
                        val unknown = computer != null && count == 0 && computer.needsNotice
                        Text(if (unknown) "—" else count.toString(), style = YuyuType.body, color = colors.ink3)
                    },
                    onClick = { expanded = false; onSelect(computer?.host?.id) },
                    modifier = Modifier.heightIn(min = 48.dp).semantics { selected = chosen },
                )
            }
        }
    }
}

@Composable
private fun SectionTitle(label: String) {
    Text(
        label, color = Palette.colors.ink2,
        style = YuyuType.section.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold, lineHeight = 20.sp),
        modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 24.dp, bottom = 10.dp).semantics { heading() },
    )
}

@Composable
private fun LimitNote(values: List<Double?>, zh: Boolean) {
    val limits = values.map { (it ?: 90.0).roundToInt() }.distinct().sorted().map { "$it%" }
    val text = limits.joinToString(if (zh) "、" else " or ")
    Text(
        tr(zh, "Routines pause at $text of the plan limit and resume when it resets.", "套餐额度用到 $text 时先停着，恢复后接着跑。"),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 18.dp),
        style = YuyuType.facts, color = Palette.colors.ink3, textAlign = TextAlign.Center,
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun RoutineListCard(
    app: AppModel,
    entry: ListEntry,
    row: RoutineListPlan.Row,
    clock: ListClock,
    busy: Boolean,
    onNavigate: (AppRoute) -> Unit,
    onRun: () -> Unit,
    onToggle: () -> Unit,
    onDelete: () -> Unit,
) {
    val colors = Palette.colors
    val routine = entry.routine
    val online = entry.computer.online
    val haptic = LocalHapticFeedback.current
    var menu by remember(online) { mutableStateOf(false) }
    val hold: (() -> Unit)? = if (online) {
        {
            haptic.performHapticFeedback(HapticFeedbackType.LongPress)
            menu = true
        }
    } else null
    val shape = cardShape(if (row.card == null) 20.dp else 24.dp)
    val background = when (row.card) {
        null -> colors.card
        Card.FAILED -> colors.dangerTint
        else -> colors.attTint
    }
    val modifier = Modifier.fillMaxWidth().alpha(if (online) 1f else 0.62f)
        .clip(shape).background(background).border(0.5.dp, colors.line, shape)
        .combinedClickable(
            onLongClick = hold,
            onClick = { onNavigate(AppRoute.RoutineDetail(entry.host.id, routine.id)) },
        )
    Box {
        if (row.card == null) {
            StandardRow(entry, row, clock, modifier, busy, onToggle)
        } else {
            AttentionRow(app, entry, row, clock, modifier, busy, onRun, onNavigate)
        }
        if (menu) {
            Box(Modifier.align(Alignment.BottomEnd)) {
                RoutineMenu(entry, clock, busy, { menu = false }, onNavigate, onRun, onToggle, onDelete)
            }
        }
    }
}

private fun Routine.nameOrFallback(zh: Boolean) = name.ifBlank { tr(zh, "Untitled routine", "未命名定时任务") }

@Composable
private fun EntryAvatar(entry: ListEntry, faded: Boolean = false) {
    val bot = entry.routine.botId?.let { entry.computer.state.bot(it) }
    val appearance = if (!faded) Modifier else Modifier.drawWithCache {
        val bounds = size.toRect()
        val paint = Paint().apply {
            colorFilter = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) })
            alpha = 0.55f
        }
        onDrawWithContent {
            drawContext.canvas.withSaveLayer(bounds, paint) { drawContent() }
        }
    }
    RoutineAvatar(entry.routine.agentId, bot, entry.host, modifier = appearance.clearAndSetSemantics {})
}

@Composable
private fun StandardRow(
    entry: ListEntry,
    row: RoutineListPlan.Row,
    clock: ListClock,
    modifier: Modifier,
    busy: Boolean,
    onToggle: () -> Unit,
) {
    val colors = Palette.colors
    val zh = clock.zh
    val routine = entry.routine
    val line = resultLine(entry, row.line, clock)
    val faded = routine.state == Routine.State.Off || routine.state == Routine.State.Done
    val working = row.side == Side.WORKING
    val time = when (row.side) {
        Side.TIME -> routine.nextRunAt?.toLong()
        Side.RESUMES -> routine.pause?.resetsAt?.toLong()
        else -> null
    }
    val day = time?.let(clock::day)
    val clockText = time?.let { clock.time(it) }
    val caption = when (row.side) {
        Side.TIME -> clock.cadence(routine.schedule)
        Side.RESUMES -> tr(zh, "resumes", "恢复")
        Side.WORKING -> entry.active?.takeIf { it.status == RunStatus.Running }?.startedAt?.let {
            clock.elapsed(it.toLong() + entry.computer.state.clockOffsetMs)
        }
        Side.ONCE -> tr(zh, "once", "只一次")
        Side.DONE -> YuyuStrings.t("Done")
        else -> null
    }
    val captionColor = when (row.side) {
        Side.RESUMES -> colors.warning
        Side.WORKING -> colors.att
        else -> colors.ink3
    }
    val whenText = if (time != null && day != null && day != tr(zh, "tomorrow", "明天")) {
        "$day $clockText"
    } else clockText
    val large = LocalDensity.current.fontScale >= 1.3f
    val name = routine.nameOrFallback(zh)
    val spoken = listOfNotNull(
        name,
        when {
            !entry.computer.online -> tr(zh, "Offline", "离线")
            row.side == Side.SWITCH -> tr(zh, "Off", "关着")
            row.line == Line.DOING -> tr(zh, "Running", "运行中")
            else -> null
        },
        routineFreshText(row.fresh, zh).takeIf { row.fresh > 0 },
        line, if (row.side == Side.TIME) tr(zh, "Next", "下一次") else null,
        day, clockText, caption,
    ).distinct().joinToString(if (zh) "，" else ", ")
    val details: @Composable () -> Unit = {
        RoutineTimeSlot(whenText, caption, working, captionColor, inline = large)
    }
    Row(
        modifier.heightIn(min = 74.dp).padding(start = 14.dp, end = 16.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        EntryAvatar(entry, faded || !entry.computer.online)
        Column(
            Modifier.weight(1f).clearAndSetSemantics { contentDescription = spoken },
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(
                name, color = if (faded) colors.ink2 else colors.ink, style = YuyuType.navTitle,
                maxLines = if (large) 2 else 1, overflow = TextOverflow.Ellipsis,
            )
            if (large && row.side != Side.SWITCH && row.side != Side.NONE) details()
            RoutineSecondLine(
                line, row.fresh, zh,
                color = if (row.line == Line.PAUSED || row.line == Line.OWED) colors.warning else colors.ink3,
            )
        }
        if (row.side == Side.SWITCH) {
            Box(
                Modifier.size(48.dp)
                    .toggleable(value = false, enabled = !busy, role = Role.Switch) { onToggle() }
                    .semantics { contentDescription = name },
                contentAlignment = Alignment.Center,
            ) {
                YuyuSwitch(
                    checked = false, onCheckedChange = { onToggle() },
                    modifier = Modifier.clearAndSetSemantics {}, enabled = !busy,
                )
            }
        } else if (!large && row.side != Side.NONE) {
            Box(Modifier.widthIn(max = 126.dp).clearAndSetSemantics {}) { details() }
        }
    }
}

internal fun routineOwedListLine(routine: Routine, zh: Boolean): String = when (routine.owedWait) {
    Routine.Wait.OVERLAP -> YuyuStrings.t("Waiting for last run")
    Routine.Wait.BOT_SLOTS -> YuyuStrings.t("Waiting for its Bot")
    Routine.Wait.BOT_DAILY -> YuyuStrings.t("Waiting for the Bot’s daily limit to reset")
    Routine.Wait.PLAN_LIMIT, Routine.Wait.OTHER, null -> tr(zh, "Waiting for plan limits", "等待套餐额度")
}

@Composable
private fun resultLine(entry: ListEntry, line: Line?, clock: ListClock): String {
    val zh = clock.zh
    val routine = entry.routine
    return when (line) {
        Line.DOING -> entry.session?.let { entry.computer.state.session(it)?.currentWorkText() }
            ?: tr(zh, "Running", "运行中")
        Line.STARTING -> tr(zh, "Starting…", "正在启动…")
        Line.QUEUED -> tr(zh, "Queued", "排队等待中")
        Line.WAITING -> tr(zh, "Waiting for your reply", "等待你的回复")
        Line.OWED -> routineOwedListLine(routine, zh)
        Line.PAUSED -> {
            val used = routine.pause?.usedPercent?.roundToInt()
            if (used != null) tr(zh, "$used% used, paused", "额度用了 $used%，先停着")
            else tr(zh, "Near the plan limit, paused", "额度快用完了，先停着")
        }
        Line.LAST_RAN, Line.SAID -> {
            val last = entry.last ?: return ""
            val said = runResult(last, zh)
            val date = (last.endedAt ?: last.time)?.toLong()?.let(clock::date)
            if (line == Line.LAST_RAN && date != null) tr(zh, "Last on $date: $said", "上次 $date：$said") else said
        }
        Line.NEVER_RAN, null -> tr(zh, "Hasn’t run yet", "还没跑过")
    }
}

internal fun failureReason(run: RoutineRun, zh: Boolean, includeStatus: Boolean = false): String {
    val status = if (run.status == RunStatus.TimedOut) tr(zh, "Timed out", "超时") else tr(zh, "Failed", "没跑成")
    val reason = run.error?.message?.takeIf { it.isNotBlank() } ?: run.reason?.takeIf { it.isNotBlank() } ?: return status
    return if (includeStatus && reason != status) "$status · $reason" else reason
}

@Composable
private fun runResult(run: RoutineRun, zh: Boolean): String = when (run.status) {
    RunStatus.Skipped -> when {
        run.reason != "plan_limit" -> YuyuStrings.t("Skipped · The last run was still working")
        run.pausePercent == null -> YuyuStrings.t("Paused near plan limit")
        else -> {
            val percent = run.pausePercent?.roundToInt()
            tr(zh, "On hold · $percent% of the plan limit used", "先停着 · 套餐额度用了 $percent%")
        }
    }
    RunStatus.Interrupted -> tr(zh, "Interrupted", "已中断")
    RunStatus.Cancelled -> tr(zh, "Cancelled", "已取消")
    RunStatus.Failed, RunStatus.TimedOut -> failureReason(run, zh)
    is RunStatus.Other -> YuyuStrings.t("Unknown")
    else -> {
        val output = run.output
        var firstLine by remember(run.id, output) { mutableStateOf<String?>(null) }
        LaunchedEffect(run.id, output) {
            firstLine = withContext(Dispatchers.Default) {
                output.orEmpty().lineSequence().map { it.trim() }.filter { it.isNotEmpty() }
                    .map { stripMarkdownToPlainText(it.take(2048)) }
                    .firstOrNull { it.isNotEmpty() }.orEmpty()
            }
        }
        firstLine?.ifBlank { tr(zh, "Finished without leaving a message.", "已完成，没有留下内容。") }.orEmpty()
    }
}

internal class RoutineFailureStreak(private val lastId: String) {
    var count by mutableIntStateOf(0)
        private set

    suspend fun load(read: suspend (Double?) -> RunPage?) {
        if (count > 0) return
        val seen = hashSetOf<String>()
        var before: Double? = null
        var failures = 0
        pages@ while (true) {
            val page = read(before) ?: return
            if (page.runs.isEmpty()) break
            for (run in page.runs.sortedByDescending { it.time ?: it.endedAt }) {
                if (!seen.add(run.id) || run.status.isActive || run.status == RunStatus.Skipped) continue
                if (failures == 0 && run.id != lastId) return
                if (!run.status.isFailed) break@pages
                failures++
            }
            val older = page.older ?: break
            if (older >= (before ?: Double.POSITIVE_INFINITY)) return
            before = older
        }
        // Never cache an interrupted read, a stale page or any run's output.
        count = failures
    }
}

@Composable
private fun AttentionRow(
    app: AppModel,
    entry: ListEntry,
    row: RoutineListPlan.Row,
    clock: ListClock,
    modifier: Modifier,
    busy: Boolean,
    onRun: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val zh = clock.zh
    val colors = Palette.colors
    val last = entry.last
    val failed = row.card == Card.FAILED && last != null
    val large = LocalDensity.current.fontScale >= 1.3f
    val streak = entry.streak?.count ?: 0
    if (failed && last != null && entry.streak != null) {
        LaunchedEffect(entry.streak) {
            try {
                entry.streak.load { before ->
                    if (entry.host.isOnline) entry.host.client.runs(last.routineId, before) else null
                }
            } catch (cancel: CancellationException) {
                throw cancel
            } catch (_: Exception) {
                // A missing history page cannot establish a streak. The latest failure is still known.
            }
        }
    }
    val elapsed = entry.since?.let { clock.elapsed(it + entry.computer.state.clockOffsetMs) }
    val note = when {
        failed && streak > 1 -> tr(
            zh, CountForms.english("Failed %lld {time|times} in a row", streak), "连着 $streak 次没跑成",
        )
        failed -> tr(zh, "Failed", "没跑成")
        elapsed != null -> tr(zh, "Waiting $elapsed", "等了 $elapsed")
        else -> tr(zh, "Waiting for your reply", "等待你的回复")
    }
    val badge: @Composable () -> Unit = {
        Text(note, style = YuyuType.facts, color = if (failed) colors.dangerStrong else colors.att)
    }
    Column(modifier.padding(start = 14.dp, top = 14.dp, end = 14.dp, bottom = 9.dp)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 48.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            EntryAvatar(entry)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        entry.routine.nameOrFallback(zh), modifier = Modifier.weight(1f),
                        style = YuyuType.navTitle, color = colors.ink,
                        maxLines = if (large) 2 else 1, overflow = TextOverflow.Ellipsis,
                    )
                    if (!large) badge()
                }
                if (large) badge()
                if (failed && last != null) {
                    Text(
                        failureReason(last, zh), style = YuyuType.facts.copy(fontSize = 14.sp), color = colors.ink2,
                        maxLines = if (large) 2 else 1, overflow = TextOverflow.Ellipsis,
                    )
                } else {
                    AskLine(entry.waiting, zh)
                }
            }
        }
        Spacer(Modifier.height(4.dp))
        val quick = entry.waiting?.quick
        val sid = entry.session
        when {
            failed && last != null -> {
                val agent = entry.computer.state.agentName(entry.computer.state.runAgentId(entry.routine))
                RoutineCardActions(
                    tr(zh, "Run again", "再跑一次"), onRun,
                    tr(zh, "Ask $agent to fix it", "让 $agent 修复"),
                    { if (entry.host.isOnline) onNavigate(fixRoute(entry.host.id, entry.computer.state, entry.routine, last, zh)) },
                    enabled = !busy,
                )
            }
            row.card == Card.ANSWER && quick != null && sid != null -> key(sid, quick) {
                RoutineAnswerButtons(app, entry.host, sid, quick)
            }
            else -> RoutineCardActions(tr(zh, "Review", "去处理"), { onNavigate(entry.runRoute()) })
        }
    }
}

@Composable
private fun AskLine(waiting: Waiting?, zh: Boolean) {
    val colors = Palette.colors
    val request = waiting?.request
    val count = waiting?.count ?: 0
    val mono = YuyuType.mono
    val style = YuyuType.facts.copy(fontSize = 14.sp, lineHeight = 20.sp)
    val text = buildAnnotatedString {
        when {
            count > 1 -> append(YuyuStrings.tf("^[%lld request](inflect: true) need your OK", count))
            request is ThreadRequest.Permission -> {
                val shown = buildPermissionRequestPresentation(request)
                if (resolvePermissionRisk(request.permission, request.tool.toolKind) == PermissionRisk.DESTRUCTIVE) {
                    withStyle(SpanStyle(color = colors.dangerStrong, background = colors.dangerTint, fontSize = 12.sp)) {
                        append(YuyuStrings.t("Destructive"))
                    }
                    append("  ")
                }
                when (shown.toolKind) {
                    ToolEntry.Kind.EXECUTE -> append(tr(zh, "Wants to run ", "想运行 "))
                    ToolEntry.Kind.FETCH -> append(tr(zh, "Wants to open ", "想打开 "))
                    else -> Unit
                }
                withStyle(
                    SpanStyle(fontFamily = mono.fontFamily, color = colors.ink, background = colors.attDot.copy(alpha = 0.11f)),
                ) {
                    append(if (shown.toolKind == ToolEntry.Kind.FETCH) shown.line else shown.headline)
                }
            }
            request is ThreadRequest.Questions -> {
                val question = request.questions.firstOrNull()?.question ?: requestHeadline(request)
                append(tr(zh, "Asks: $question", "问你：$question"))
            }
            request != null -> append(requestHeadline(request))
            else -> append(tr(zh, "Waiting for your reply", "等待你的回复"))
        }
    }
    Text(
        text, color = colors.ink2, style = style, softWrap = true,
        maxLines = if (waiting?.quick != null) Int.MAX_VALUE else 2,
        overflow = if (waiting?.quick != null) TextOverflow.Clip else TextOverflow.Ellipsis,
    )
}

internal fun fixRoute(
    hostId: String,
    hostState: HostUiState,
    routine: Routine,
    last: RoutineRun,
    zh: Boolean,
): AppRoute {
    val why = listOfNotNull(failureReason(last, zh), last.error?.detail).joinToString("\n")
    val draft = tr(
        zh,
        "The routine “${routine.name}” failed. Find out why and fix it.\n\nWhat it was told:\n${routine.prompt}\n\nWhy it stopped:\n$why",
        "定时任务“${routine.name}”没跑成。请找出原因并修复。\n\n它收到的提示词：\n${routine.prompt}\n\n停止的原因：\n$why",
    )
    return AppRoute.NewSession(
        NewSessionTarget(
            hostId = hostId, projectPath = routine.projectPath, noProject = routine.projectPath == null,
            agentId = hostState.runAgentId(routine), draft = draft,
        ),
    )
}

private fun openDraft(hostId: String, draft: RoutineDraft, navigate: (AppRoute) -> Unit) {
    RoutineDraftTransfer.stage(draft, hostId)
    navigate(AppRoute.NewRoutine(hostId))
}

@Composable
private fun RoutineMenu(
    entry: ListEntry,
    clock: ListClock,
    busy: Boolean,
    dismiss: () -> Unit,
    navigate: (AppRoute) -> Unit,
    run: () -> Unit,
    toggle: () -> Unit,
    delete: () -> Unit,
) {
    val colors = Palette.colors
    val routine = entry.routine
    val zh = clock.zh

    @Composable
    fun Action(icon: YuyuIcon, label: String, tint: Color = colors.ink, action: () -> Unit) {
        DropdownMenuItem(
            text = { Text(label, color = tint, style = YuyuType.body) },
            leadingIcon = { YuyuIconView(icon, size = 19.dp, tint = tint) },
            modifier = Modifier.heightIn(min = 48.dp),
            enabled = !busy,
            onClick = {
                dismiss()
                if (entry.host.isOnline) action()
            },
        )
    }

    DropdownMenu(
        expanded = true, onDismissRequest = dismiss, shape = cardShape(24.dp),
        modifier = Modifier.widthIn(min = 232.dp, max = 320.dp),
    ) {
        val project = routine.projectPath?.let { path ->
            entry.computer.state.projects.firstOrNull { it.path == path }?.name
                ?: path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\')
        }
        val schedule = when (val spec = routine.schedule) {
            is Schedule.CronExpr -> spec.describe(clock.locale)
            is Schedule.Weekly -> listOfNotNull(
                clock.cadence(spec), runCatching { clock.time(spec.time) }.getOrNull(),
            ).joinToString(" ")
            else -> clock.cadence(spec)
        }
        Text(
            listOfNotNull(entry.computer.state.name, project, schedule).joinToString(" · "),
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            style = YuyuType.facts, color = colors.ink3,
        )
        Action(YuyuIcon.Play, YuyuStrings.t("Run now"), action = run)
        if (entry.session != null) {
            Action(YuyuIcon.Chat, tr(zh, "Open active session", "打开运行中的会话")) { navigate(entry.runRoute()) }
        }
        Action(
            YuyuIcon.Power,
            if (routine.enabled) tr(zh, "Turn off", "停用") else tr(zh, "Turn on", "开启"),
            action = toggle,
        )
        Action(YuyuIcon.Copy, tr(zh, "Duplicate", "复制一份")) {
            openDraft(
                entry.host.id,
                routine.duplicateDraft { "$it (${tr(zh, "copy", "副本")})" },
                navigate,
            )
        }
        HorizontalDivider(Modifier.padding(horizontal = 16.dp), thickness = 0.5.dp, color = colors.line)
        Action(YuyuIcon.Trash, tr(zh, "Delete…", "删除…"), colors.dangerStrong, delete)
    }
}

@Composable
private fun RoutinePrimaryButton(label: String, icon: YuyuIcon? = null, onClick: () -> Unit) {
    val colors = Palette.colors
    val shape = RoundedCornerShape(Palette.radii.pill.dp)
    Row(
        Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(shape).background(colors.control)
            .clickable(role = Role.Button, onClick = onClick).padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
    ) {
        if (icon != null) YuyuIconView(icon, size = 18.dp, tint = colors.onFill)
        Text(label, style = YuyuType.buttonLarge, color = colors.onFill, textAlign = TextAlign.Center)
    }
}

@Composable
private fun NoticeCard(content: @Composable ColumnScope.() -> Unit) {
    val colors = Palette.colors
    val shape = cardShape(24.dp)
    Column(
        Modifier.fillMaxWidth().padding(top = 24.dp).background(colors.card, shape)
            .border(0.5.dp, colors.line, shape).padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp), content = content,
    )
}

@Composable
private fun AddComputerCard(zh: Boolean, onAdd: () -> Unit) {
    val colors = Palette.colors
    val label = YuyuStrings.t("Add a computer")
    NoticeCard {
        Box(
            Modifier.align(Alignment.CenterHorizontally).size(56.dp).background(colors.subtle, cardShape(18.dp)),
            contentAlignment = Alignment.Center,
        ) {
            YuyuIconView(YuyuIcon.Laptop, size = 28.dp, tint = colors.ink2)
        }
        Text(label, Modifier.fillMaxWidth(), color = colors.ink, style = YuyuType.navTitle, textAlign = TextAlign.Center)
        Text(
            tr(zh, "Routines run on a computer. They send a prompt to an agent on schedule.",
                "定时任务在电脑上运行，按时把一段提示词发给智能体。"),
            Modifier.fillMaxWidth(), color = colors.ink2, style = YuyuType.body, textAlign = TextAlign.Center,
        )
        RoutinePrimaryButton(label, onClick = onAdd)
    }
}

@Composable
private fun ComputerNotice(computer: Computer, zh: Boolean, retry: () -> Unit) {
    val colors = Palette.colors
    val name = computer.state.name
    NoticeCard {
        val title = when {
            !computer.online -> tr(zh, "$name is offline", "$name 离线了")
            computer.reading -> tr(zh, "Reading routines on $name…", "正在读 $name 上的定时任务…")
            else -> tr(zh, "Couldn’t read routines on $name", "没读到 $name 上的定时任务")
        }
        Text(title, style = YuyuType.navTitle, color = colors.ink)
        if (!computer.online) {
            Text(
                tr(zh, "Computer is offline. Connect it to view and run routines.", "该电脑当前离线，连接后即可查看与运行定时任务。"),
                style = YuyuType.facts, color = colors.ink3,
            )
        }
        computer.problem?.let { reason ->
            SelectionContainer { Text(reason, style = YuyuType.facts, color = colors.warning) }
        }
        computer.error?.let { reason ->
            SelectionContainer { Text(reason, style = YuyuType.facts, color = colors.ink2) }
        }
        if (computer.online && !computer.reading) {
            RoutinePrimaryButton(tr(zh, "Try again", "再试一次"), onClick = retry)
        }
    }
}

@Composable
private fun LoadingRows() {
    val colors = Palette.colors
    SectionTitle(YuyuStrings.t("Today"))
    val shape = cardShape()
    repeat(5) { index ->
        if (index > 0) Spacer(Modifier.height(8.dp))
        Row(
            Modifier.fillMaxWidth().height(74.dp).background(colors.card, shape)
                .border(0.5.dp, colors.line, shape).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Spacer(Modifier.size(44.dp).background(colors.subtle, RoundedCornerShape(12.dp)))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Spacer(Modifier.width(120.dp).height(15.dp).background(colors.subtle, RoundedCornerShape(8.dp)))
                Spacer(Modifier.width(210.dp).height(12.dp).background(colors.subtle, RoundedCornerShape(8.dp)))
            }
        }
    }
}

private data class Example(val icon: YuyuIcon, val draft: RoutineDraft)

private fun examples(zh: Boolean): List<Example> = listOf(
    Example(
        YuyuIcon.Inbox,
        RoutineDraft(
            name = tr(zh, "Morning triage", "晨间巡检"),
            prompt = tr(zh,
                "Review new issues, open PRs, and failing CI runs since yesterday. Summarize what needs my attention first.",
                "检查昨天以来的新 Issue、待审核 PR 和失败的 CI 构建，按优先级总结今天最需要我处理的事项。",
            ),
            schedule = Schedule.Weekly(listOf(1, 2, 3, 4, 5), "09:00"),
            scope = PermissionScope(PermissionScope.Level.READ, web = true),
        ),
    ),
    Example(
        YuyuIcon.Flask,
        RoutineDraft(
            name = tr(zh, "Nightly test sweep", "夜间测试巡查"),
            prompt = tr(zh,
                "Run the full test suite, inspect any flaky or failing tests, and leave a concise summary of root causes.",
                "运行完整测试套件，排查不稳定或失败的用例，并整理一份简明的根因摘要。",
            ),
            schedule = Schedule.Weekly((0..6).toList(), "02:00"),
            scope = PermissionScope(PermissionScope.Level.COMMANDS),
        ),
    ),
    Example(
        YuyuIcon.Package,
        RoutineDraft(
            name = tr(zh, "Dependency audit", "依赖安全审计"),
            prompt = tr(zh,
                "Check outdated dependencies and known security advisories in this project. List safe upgrades and breaking risks.",
                "检查项目中过期的依赖包与已知安全公告，列出可安全升级项和存在破坏性变更的风险项。",
            ),
            schedule = Schedule.Weekly(listOf(1), "10:00"),
            scope = PermissionScope(PermissionScope.Level.READ, web = true),
        ),
    ),
    Example(
        YuyuIcon.BookOpen,
        RoutineDraft(
            name = tr(zh, "Weekly review", "每周进展复盘"),
            prompt = tr(zh,
                "Summarize merged commits, major refactors, and open TODOs from this week into a clean changelog digest.",
                "汇总本周已合并提交、重要重构与遗留 TODO，生成一份清晰可读的周报变更摘要。",
            ),
            schedule = Schedule.Weekly(listOf(5), "17:00"),
            scope = PermissionScope(PermissionScope.Level.READ),
        ),
    ),
)

@Composable
private fun RoutineExamples(clock: ListClock, preferred: Computer, navigate: (AppRoute) -> Unit) {
    val zh = clock.zh
    val colors = Palette.colors
    val all = remember(zh) { examples(zh) }
    val columns = if (LocalDensity.current.fontScale >= 1.3f) 1 else 2
    SectionTitle(tr(zh, "Start with an example", "从例子开始"))
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        all.chunked(columns).forEach { group ->
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                group.forEach { example ->
                    val draft = example.draft
                    val shape = cardShape(24.dp)
                    val schedule = draft.schedule as Schedule.Weekly
                    val tint = when (example.icon) {
                        YuyuIcon.Inbox -> colors.control
                        YuyuIcon.Flask -> colors.violet
                        YuyuIcon.Package -> colors.att
                        else -> colors.success
                    }
                    Column(
                        Modifier.weight(1f).fillMaxHeight().heightIn(min = 156.dp)
                            .clip(shape).background(colors.card).border(0.5.dp, colors.line, shape)
                            .clickable(role = Role.Button) {
                                if (preferred.host.isOnline) {
                                    val agent = preferred.state.agents.menuAgents().firstOrNull()?.id ?: "claude-code"
                                    openDraft(preferred.host.id, draft.copy(agentId = agent), navigate)
                                }
                            }.padding(14.dp),
                    ) {
                        Box(
                            Modifier.size(40.dp).background(tint.copy(alpha = 0.1f), RoundedCornerShape(12.dp)),
                            contentAlignment = Alignment.Center,
                        ) {
                            YuyuIconView(example.icon, size = 21.dp, tint = tint)
                        }
                        Spacer(Modifier.height(10.dp))
                        Text(draft.name, style = YuyuType.navTitle, color = colors.ink)
                        Text(
                            "${clock.cadence(schedule)} ${clock.time(schedule.time)}",
                            style = YuyuType.facts, color = colors.ink2,
                        )
                        Spacer(Modifier.weight(1f))
                        val level = when {
                            draft.scope.level == PermissionScope.Level.COMMANDS ->
                                tr(zh, "Edit the project and run commands", "可以改项目并运行命令")
                            draft.scope.web -> tr(zh, "Read only · Network", "只读 · 联网")
                            else -> YuyuStrings.t("Read only")
                        }
                        Text(level, Modifier.padding(top = 12.dp), style = YuyuType.pill, color = colors.ink3)
                    }
                }
            }
        }
        RoutinePrimaryButton(tr(zh, "Write your own", "自己写一个"), YuyuIcon.Edit) {
            navigate(AppRoute.NewRoutine(preferred.host.id))
        }
    }
}
