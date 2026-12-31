package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CornerSize
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.ui.requests.requestHeadline
import com.anzhiyu.yuyucode.android.ui.requests.buildPermissionRequestPresentation
import com.anzhiyu.yuyucode.android.app.RoutineRunRef
import com.anzhiyu.yuyucode.android.app.YuyuStrings.formatAppleTemplate
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.collectSliceAsState
import com.anzhiyu.yuyucode.android.ui.home.cards.currentWorkText
import com.anzhiyu.yuyucode.android.ui.routines.formatDurationMs
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.cancelRun
import com.anzhiyu.yuyucode.kit.client.markSeen
import com.anzhiyu.yuyucode.kit.client.runs
import com.anzhiyu.yuyucode.kit.model.*
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal data class RoutineClock(val now: Long, val zone: ZoneId, val zh: Boolean, val use24: Boolean) {
    val locale = if (zh) Locale.SIMPLIFIED_CHINESE else Locale.US
    val timeFormat: DateTimeFormatter = DateTimeFormatter.ofPattern(
        if (use24) "HH:mm" else if (zh) "ah:mm" else "h:mm a", locale,
    )
    private val monthDay = DateTimeFormatter.ofPattern(if (zh) "M月d日" else "MMM d", locale)
    private val weekday = DateTimeFormatter.ofPattern("EEE", locale)
    private val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()

    fun time(ms: Double): String = Instant.ofEpochMilli(ms.toLong()).atZone(zone).format(timeFormat)

    fun day(date: LocalDate?): String = when (date) {
        null -> t("Unknown")
        today -> t("Today")
        today.minusDays(1) -> t("Yesterday")
        else -> when (date.toEpochDay() - today.toEpochDay()) {
            in -6L..-2L, in 2L..6L -> date.format(weekday)
            else -> date.format(monthDay)
        }
    }

    fun dateTime(ms: Double, includeToday: Boolean = true): String {
        val date = Instant.ofEpochMilli(ms.toLong()).atZone(zone).toLocalDate()
        return when (date) {
            today -> if (includeToday) tf("Today %@", time(ms)) else time(ms)
            today.plusDays(1) -> tf("Tomorrow %@", time(ms))
            else -> "${day(date)} ${time(ms)}"
        }
    }

    fun interval(ms: Long, future: Boolean = false): String {
        val (amount, hours) = routineTimeLeft(ms, 0L)
        return when {
            hours -> tf(if (future) "in %lld h" else "%lld h", amount)
            amount > 0 -> tf(if (future) "in %lld min" else "%lld min", amount)
            else -> t(if (future) "in <1 min" else "<1 min")
        }
    }
}

/** Pages scanned for unread IDs stay private to one open routine until the user requests them. */
internal class RoutineRunPages(private val load: suspend (Double?) -> RunPage) {
    private val pending = mutableMapOf<Double, RunPage>()

    suspend fun prefetch(before: Double): RunPage =
        pending[before] ?: load(before).also { pending[before] = it }

    // A whole-routine mark also covers unseen results on pages the user has not opened.
    // Only IDs from this scan count toward the summary, never events or a retained tail.
    suspend fun scanAndMarkSeen(
        routineId: String, first: RunPage, expected: Int,
        onPrefetched: (List<String>) -> Unit, markSeen: suspend () -> Unit,
    ): Boolean {
        fun unreadIds(page: RunPage) = page.runs.filter { it.routineId == routineId && it.isUnseenResult() }.map { it.id }

        val unread = unreadIds(first).toMutableSet()
        val visited = mutableSetOf<Double>()
        var cursor = first.older
        while (unread.size < expected) {
            if (cursor == null || !visited.add(cursor)) return false
            val more = prefetch(cursor)
            val ids = unreadIds(more)
            unread += ids
            onPrefetched(ids)
            cursor = more.older
        }
        if (unread.isNotEmpty()) markSeen()
        return true
    }

    suspend fun read(before: Double?, visible: List<RoutineRun>): RunPage {
        val cached = before?.let { pending.remove(it) } ?: return load(before)
        // A run event or a refresh may have delivered a newer copy since the scan.
        // Keep its position in the computer's page even when the visible copy wins.
        val current = visible.associateBy { it.id }
        return cached.copy(runs = cached.runs.map { current[it.id] ?: it })
    }

    fun accept(run: RoutineRun) {
        // A refresh can remove the event from the visible list before this page is opened.
        for (entry in pending.entries) {
            val page = entry.value
            if (page.runs.none { it.id == run.id }) continue
            entry.setValue(page.copy(runs = page.runs.map { if (it.id == run.id) run else it }))
        }
    }

    fun reset() = pending.clear()
}

internal data class RoutineRunMerge(
    val runs: List<RoutineRun>,
    val older: Double?,
    val pagedIds: List<String>,
    val reset: Boolean,
)

internal fun mergeRoutineRunPage(
    previous: RunPage,
    pagedIds: List<String>,
    page: RunPage,
    live: List<RoutineRun>,
    earlier: Boolean,
): RoutineRunMerge {
    // The computer pages by descending sequence, not by time. Events move rows to
    // the front of the visible list, so only IDs read in page order prove continuity.
    val incomingIds = page.runs.map { it.id }
    if (earlier) {
        return RoutineRunMerge(
            (live + page.runs + previous.runs).distinctBy { it.id }, page.older,
            (pagedIds + incomingIds).distinct(), reset = false,
        )
    }

    val byId = previous.runs.associateBy { it.id }
    val oldest = page.runs.lastOrNull { !it.status.isActive }
    val boundary = oldest?.takeIf { byId[it.id]?.status?.isActive == false }
        ?.let { pagedIds.indexOf(it.id) } ?: -1
    val tailIds = if (boundary < 0) emptyList() else pagedIds.drop(boundary + 1)
    val refreshed = live.mapTo(incomingIds.toMutableSet()) { it.id }
    // An older run can finish behind a skipped tick. Dropping its stale active
    // copy while keeping the old cursor would make the result unreachable.
    if (boundary < 0 || tailIds.any { it !in refreshed && byId[it]?.status?.isActive != false }) {
        return RoutineRunMerge(
            (live + page.runs).distinctBy { it.id }, page.older, incomingIds.distinct(), reset = true,
        )
    }
    val tail = tailIds.mapNotNull { byId[it] }
    return RoutineRunMerge(
        (live + page.runs + tail).distinctBy { it.id }, previous.older,
        (incomingIds + tailIds).distinct(), reset = false,
    )
}

internal class RoutineRunActions(run: RoutineRun?) {
    enum class Card { REPLY_ONLY, RUN_CONTROLS }

    val menuStopId = run?.takeIf { it.status.isActive }?.id
    val card = when {
        run?.status == RunStatus.Waiting -> Card.REPLY_ONLY
        menuStopId != null -> Card.RUN_CONTROLS
        else -> null
    }

    fun canStop(targetId: String, online: Boolean, stopping: String?): Boolean =
        online && stopping == null && targetId == menuStopId
}

internal class RoutineResults(val app: AppModel, val host: HostModel, private val id: String) {
    var runs by mutableStateOf(emptyList<RoutineRun>())
        private set
    var artifacts by mutableStateOf(emptyMap<String, List<ArtifactSummary>>())
        private set
    var older by mutableStateOf<Double?>(null)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var loaded by mutableStateOf(false)
        private set
    var stopping by mutableStateOf<String?>(null)
        private set
    var fresh by mutableStateOf<Int?>(null)
        private set
    private val pages = RoutineRunPages { before -> host.client.runs(id, before) }
    private var pagedIds = emptyList<String>()
    private val blue = mutableSetOf<String>()
    private val expanded = mutableStateMapOf<String, Boolean>()
    private var marked = false
    private var artifactsRevision = 0
    private var revision = 0

    fun blue(run: RoutineRun) = run.id in blue || run.isUnseenResult()
    fun expanded(run: RoutineRun, history: RoutineHistory) = expanded[run.id] ?: (run.id == history.latestSuccess)
    fun toggle(run: RoutineRun, history: RoutineHistory) {
        expanded[run.id] = !expanded(run, history)
    }

    fun accept(run: RoutineRun) {
        if (run.routineId != id) return
        pages.accept(run)
        revision++
        if (run.isUnseenResult()) blue += run.id
        runs = listOf(run) + runs.filterNot { it.id == run.id }
    }

    suspend fun read(routine: Routine, earlier: Boolean = false) {
        if (loading || !host.isOnline) return
        val before = if (earlier) older ?: return else null
        loading = true
        error = null
        try {
            val version = revision
            val previous = runs
            val page = pages.read(before, previous)
            val incoming = page.runs.filter { it.routineId == id }
            // A live run event can overtake the page that was read before it.
            val live = if (version == revision) emptyList() else {
                val baseline = previous.associateBy { it.id }
                runs.filter { baseline[it.id] !== it }
            }
            val merged = mergeRoutineRunPage(
                RunPage(previous, older), pagedIds, page.copy(runs = incoming), live, earlier,
            )
            if (merged.reset) pages.reset()
            pagedIds = merged.pagedIds
            older = merged.older
            merged.runs.filter { it.isUnseenResult() }.forEach { blue += it.id }
            runs = merged.runs
            loaded = true
            if (!marked && !earlier) {
                val expected = routine.unseen.ended
                if (fresh == null) fresh = expected
                marked = pages.scanAndMarkSeen(id, page, expected, onPrefetched = { blue += it }) {
                    try {
                        host.client.markSeen(id)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        app.showToast(e.message?.takeIf { it.isNotBlank() } ?: t("Failed to load"))
                        throw e
                    }
                }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            error = e.message?.takeIf { it.isNotBlank() } ?: t("Failed to load")
        } finally {
            loading = false
        }
    }

    suspend fun readArtifacts() {
        if (!host.isOnline) return
        val token = ++artifactsRevision
        try {
            val all = host.client.artifacts()
            val grouped = withContext(Dispatchers.Default) {
                all.filter { it.sessionId.isNotBlank() && it.deletedAt == null }.groupBy { it.sessionId }
            }
            if (token == artifactsRevision) artifacts = grouped
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            app.showToast(t("Couldn’t load artifacts"))
        }
    }

    suspend fun stop(targetId: String, active: RoutineRun?) {
        if (active?.routineId != id || !RoutineRunActions(active).canStop(targetId, host.isOnline, stopping)) return
        stopping = targetId
        try {
            host.client.cancelRun(targetId)
            app.showToast(t("Stop requested"))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            app.showToast(e.message ?: t("Failed to stop run"))
        } finally {
            stopping = null
        }
    }
}

@Composable
internal fun routineShape(radius: Dp = 20.dp): RoundedCornerShape {
    val radii = Palette.radii
    return RoundedCornerShape(if (radii.hasCustomRadius) radii.card.dp else radius)
}

@Composable
internal fun RoutineSection(label: String) {
    Text(
        label, Modifier.padding(start = 8.dp, top = 20.dp, bottom = 8.dp).semantics { heading() },
        color = Palette.colors.ink2, style = YuyuType.facts.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
    )
}

private fun RoutineHistory.summary(): String {
    val parts = buildList {
        if (succeeded > 0) add(tf("%lld succeeded", succeeded))
        if (failed > 0) add(tf("%lld failed (routine)", failed))
        if (skipped > 0) add(tf("%lld skipped", skipped))
    }
    val count = tf("Last ^[%lld run](inflect: true)", total)
    return if (parts.isEmpty()) count else tf("%@: %@", count, parts.reduce { a, b -> tf("%@, %@", a, b) })
}

private fun skipReason(run: RoutineRun): String {
    val n = run.count.coerceAtLeast(1)
    val percent = run.pausePercent?.roundToInt()
    return when {
        run.reason == "plan_limit" && percent != null ->
            tf("Skipped ^[%lld time](inflect: true), %@ of the plan limit used", n, "$percent%")
        run.reason == "plan_limit" -> tf("Skipped ^[%lld time](inflect: true), near the plan limit", n)
        n > 1 -> tf("Skipped %lld times · The last run was still working", n)
        else -> t("Skipped · The last run was still working")
    }
}

internal fun routineRepairDraft(name: String, prompt: String, failure: String): String {
    // Localize the template only. Locale.ROOT skips the Chinese typography pass on user text.
    val template = t("The routine “%@” failed. Find out why and fix it.\n\nPrompt\n%@\n\nFailure\n%@")
    return formatAppleTemplate(template, Locale.ROOT, name, prompt, failure)
}

internal fun RoutineRun.failure(): String = error?.message?.takeIf { it.isNotBlank() }
    ?: reason?.takeIf { it.isNotBlank() } ?: t(if (status == RunStatus.TimedOut) "Timed out" else "Failed (routine)")

internal fun RoutineRun.failureDetail(): String? {
    val why = failure()
    return (error?.detail?.takeIf { it.isNotBlank() } ?: output)
        ?.takeIf { it.isNotBlank() && it != why }
}

internal fun RunTrigger.resultLabel(): String? = when (this) {
    RunTrigger.Manual -> t("By hand")
    RunTrigger.CatchUp -> t("Catch-up")
    RunTrigger.ScheduleTrigger -> null
    is RunTrigger.Other -> t("Other")
}

internal fun RoutineRun.bodyText(): String = when (status) {
    RunStatus.Cancelled -> t("Cancelled")
    RunStatus.Interrupted -> t("Interrupted")
    is RunStatus.Other -> t("Unknown")
    else -> null
}?.let { listOfNotNull(it, error?.message, output).joinToString("\n") }
    ?: if (status.isFailed) failure() else output?.takeIf { it.isNotBlank() } ?: t("Finished without leaving a message.")

internal fun LazyListScope.routineResults(
    results: RoutineResults,
    routine: Routine,
    history: RoutineHistory,
    clock: RoutineClock,
    online: Boolean,
    onMore: () -> Unit,
    onStop: (String) -> Unit,
    navigate: (AppRoute) -> Unit,
    attention: @Composable (RoutineRun, (() -> Unit)?) -> Unit,
) {
    val host = results.host
    for ((day, rows) in history.days) {
        item("day:$day") { RoutineSection(clock.day(day)) }
        for ((index, run) in rows.withIndex()) {
            val sid = run.sessionId?.takeIf { it.isNotBlank() }
            val open: (() -> Unit)? = sid?.let {
                { navigate(AppRoute.RoutineRun(RoutineRunRef(host.id, routine.id, it, routine.name, run.time, routine.scope.level))) }
            }
            val gap = if (index == 0) 0.dp else 8.dp
            val actions = RoutineRunActions(run)
            val special = actions.card == RoutineRunActions.Card.REPLY_ONLY || run.id == history.latestFailure
            val expanded = results.expanded(run, history)
            val showFullBody = expanded && !special && !run.status.isActive
            val earlierFailure = showFullBody && run.status.isFailed
            val long = showFullBody && !run.status.isFailed && (run.output?.length ?: 0) > CHUNK
            val openLink = if (showFullBody && !earlierFailure) open else null
            val bottomPadding = if (openLink != null) 4.dp else 14.dp
            item("run:${run.id}") {
                val colors = Palette.colors
                val time = (run.time ?: run.endedAt)?.let(clock::time).orEmpty()
                if (run.status == RunStatus.Skipped) {
                    Text(
                        "$time  ${skipReason(run)}", Modifier.padding(start = 16.dp, top = gap + 4.dp, bottom = 4.dp),
                        color = colors.ink3, style = YuyuType.facts,
                    )
                    return@item
                }
                val shape = routineShape()
                val tint = when {
                    run.status == RunStatus.Waiting -> colors.attTint
                    special -> colors.dangerTint
                    else -> colors.card
                }
                val cardShape = if (long) shape.copy(bottomStart = CornerSize(0.dp),
                    bottomEnd = CornerSize(0.dp)) else shape
                val toggle = if (run.status.isActive || special) Modifier else Modifier.clickable(
                    onClickLabel = t(if (expanded) "Show less" else "Show more"),
                ) { results.toggle(run, history) }
                Column(
                    Modifier.padding(top = gap).fillMaxWidth().clip(cardShape).background(tint)
                        .then(if (special || long) Modifier else Modifier.border(0.5.dp, colors.line, shape))
                        .then(toggle).padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = if (long) 0.dp else bottomPadding),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (special) {
                        attention(run, open)
                    } else {
                        val elapsed = run.startedAt?.let { start ->
                            if (run.status.isActive) clock.now - host.state.value.clockOffsetMs - start.toLong()
                            else run.endedAt?.let { (it - start).toLong() }
                        }
                        val duration = when {
                            run.status.isActive -> elapsed?.let { clock.interval(it) }
                            run.workingMs > 0 -> formatDurationMs(run.workingMs, clock.zh)
                            else -> elapsed?.let { formatDurationMs(it.toDouble(), clock.zh) }
                        }
                        ResultHeading(run, time, results.blue(run), duration)
                        if (actions.card == RoutineRunActions.Card.RUN_CONTROLS) {
                            val session by host.state.collectSliceAsState(sid) { state -> sid?.let { state.session(it) } }
                            ResultText(when (run.status) {
                                RunStatus.Queued -> t("Queued")
                                RunStatus.Starting -> t("Starting…")
                                else -> session?.currentWorkText() ?: t("running")
                            })
                            val stop = t(if (results.stopping == run.id) "Stopping…" else "Stop")
                            RoutineCardActions(
                                if (open == null) stop else t("Open this run"), open ?: { onStop(run.id) },
                                if (open != null) stop else null, { onStop(run.id) },
                                enabled = actions.canStop(run.id, online, results.stopping), buttonHeight = 44.dp,
                                firstStyle = if (open == null) RoutineActionStyle.DANGER else RoutineActionStyle.SECONDARY,
                                secondStyle = RoutineActionStyle.DANGER, secondaryFill = colors.subtle,
                            )
                        } else if (!long) {
                            val body = remember(run, clock.zh) { run.bodyText() }
                            ResultText(if (expanded) body else body.take(CHUNK), if (expanded) Int.MAX_VALUE else 4)
                            if (earlierFailure) {
                                run.failureDetail()?.let { ResultText(it.take(CHUNK), 8) }
                            }
                        }
                    }
                    if (!long) ResultLinks(results, run, online, openLink, navigate)
                    if (earlierFailure) FailedRunActions(host, routine, run, online, open, navigate, colors.subtle)
                }
            }
            // Lay out long replies a screenful at a time, including the auto-expanded first success.
            if (long) {
                val output = run.bodyText()
                itemsIndexed(outputChunks(output), key = { i, _ -> "body:${run.id}:$i" }) { _, range ->
                    Box(Modifier.fillMaxWidth().background(Palette.colors.card)
                        .clickable { results.toggle(run, history) }.padding(horizontal = 16.dp)) {
                        ResultText(output.substring(range))
                    }
                }
                item("links:${run.id}") {
                    val bottom = routineShape().copy(topStart = CornerSize(0.dp), topEnd = CornerSize(0.dp))
                    Column(Modifier.fillMaxWidth().background(Palette.colors.card, bottom)
                        .padding(start = 16.dp, end = 16.dp, bottom = bottomPadding)) {
                        ResultLinks(results, run, online, openLink, navigate)
                    }
                }
            }
        }
    }
    item("historyFooter") {
        Column(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            when {
                results.error != null -> Text(results.error.orEmpty(), style = YuyuType.facts, color = Palette.colors.danger)
                results.loading -> Text(t(if (results.loaded) "Loading earlier runs…" else "Loading…"), color = Palette.colors.ink3)
                results.loaded && history.days.isEmpty() -> {
                    val first = routine.nextRunAt
                    val message = when {
                        !online -> t("Hasn’t run yet")
                        first != null -> tf("First run %@. Tap Run now to try it first.", clock.dateTime(first))
                        else -> t("No runs yet. Run now tries it.")
                    }
                    Text(message, style = YuyuType.body, color = Palette.colors.ink2, textAlign = TextAlign.Center)
                }
            }
            if (results.older != null && !results.loading) {
                val olderTint = if (online) Palette.colors.ink2 else Palette.colors.faint
                Row(Modifier.heightIn(min = 48.dp).clickable(enabled = online, role = Role.Button, onClick = onMore)
                    .padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(t("Earlier runs"), color = olderTint, style = YuyuType.facts)
                    YuyuIconView(YuyuIcon.ChevronDown, size = 16.dp, tint = olderTint)
                }
            }
            if (history.total > 0) Text(history.summary(), style = YuyuType.facts, color = Palette.colors.ink3)
        }
    }
}

private const val CHUNK = 2048

private fun outputChunks(text: String): List<IntRange> = buildList {
    var start = 0
    while (start < text.length) {
        var end = minOf(start + CHUNK, text.length)
        if (end < text.length) {
            val newline = (end - 1 downTo start + CHUNK / 2).firstOrNull { text[it] == '\n' } ?: -1
            if (newline >= start + CHUNK / 2) end = newline + 1
            if (text[end - 1].isHighSurrogate()) end--
        }
        add(start until end)
        start = end
    }
}

@Composable
internal fun ResultHeading(
    run: RoutineRun, time: String, blue: Boolean, duration: String?,
    status: String? = if (run.status.isFailed) t("Failed (routine)") else null,
    accent: Color = Palette.colors.ink3,
) {
    val colors = Palette.colors
    val large = LocalDensity.current.fontScale >= 1.3f
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(time, style = YuyuType.navTitle.copy(fontSize = 16.sp, fontFeatureSettings = "tnum"),
            color = if (blue) colors.control else colors.ink)
        val trigger = run.trigger.resultLabel()
        if (trigger != null) Text(
            trigger, Modifier.background(colors.subtle, routineShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
            color = colors.ink2, style = YuyuType.pill,
        )
        Box(Modifier.weight(1f)) {
            if (!large && status != null) Text(status, color = if (run.status.isFailed) colors.danger else colors.att, style = YuyuType.facts)
        }
        if (run.status.isActive && run.status != RunStatus.Waiting) DotMatrix(size = 13.dp, color = colors.att)
        if (!large && duration != null) Text(duration, color = if (run.status.isActive) colors.att else accent, style = YuyuType.facts)
    }
    if (large) {
        if (status != null) Text(status, color = if (run.status.isFailed) colors.danger else colors.att, style = YuyuType.facts)
        if (duration != null) Text(duration, color = if (run.status.isActive) colors.att else accent, style = YuyuType.facts)
    }
}

@Composable
internal fun ResultText(text: String, lines: Int = Int.MAX_VALUE) {
    Text(text, style = YuyuType.body.copy(fontSize = 15.5.sp, lineHeight = 23.sp), color = Palette.colors.ink,
        maxLines = lines, overflow = TextOverflow.Ellipsis)
}

@Composable
private fun ResultLinks(
    results: RoutineResults, run: RoutineRun, online: Boolean, open: (() -> Unit)?, navigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    if (run.changedFiles.isNotEmpty()) {
        Text(tf("^[%lld file](inflect: true) changed", run.changedFiles.size), style = YuyuType.facts, color = colors.ink3)
    }
    val interactive = online
    run.sessionId?.let { results.artifacts[it] }.orEmpty().forEach { artifact ->
        Row(
            Modifier.padding(top = 6.dp).fillMaxWidth().heightIn(min = 48.dp).clip(routineShape(16.dp))
                .background(colors.subtle).clickable(enabled = interactive, role = Role.Button) {
                    navigate(AppRoute.Artifact(results.host.id, artifact.id, sourceHostId = results.host.id,
                        sourceSessionId = run.sessionId, sourceTitle = artifact.title, sourceArtifactType = artifact.type))
                }.padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            YuyuIconView(YuyuIcon.File, size = 18.dp, tint = if (interactive) colors.ink2 else colors.ink3)
            Text(
                artifact.title.ifBlank { t("Artifact") },
                Modifier.weight(1f),
                style = YuyuType.body,
                color = if (interactive) colors.ink else colors.ink3,
            )
            YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = if (interactive) colors.ink3 else colors.faint)
        }
    }
    if (open != null) {
        val linkTint = if (interactive) colors.control else colors.ink3
        Row(Modifier.heightIn(min = 48.dp).clickable(enabled = interactive, role = Role.Button, onClick = open),
            verticalAlignment = Alignment.CenterVertically) {
            Text(t("Open this run"), color = linkTint, style = YuyuType.body)
            YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = linkTint)
        }
    }
}

@Composable
private fun FailedRunActions(
    host: HostModel, routine: Routine, run: RoutineRun, online: Boolean,
    open: (() -> Unit)?, navigate: (AppRoute) -> Unit, secondaryFill: Color = Palette.colors.card,
) {
    val why = run.failure()
    val fix = tf("Ask %@ to fix it", host.state.value.agentName(host.state.value.runAgentId(routine)))
    val repair: () -> Unit = {
        if (host.isOnline) {
            val draft = routineRepairDraft(
                routine.name, routine.prompt, listOfNotNull(why, run.error?.detail).joinToString("\n"),
            )
            navigate(AppRoute.NewSession(NewSessionTarget(
                hostId = host.id, projectPath = routine.projectPath, noProject = routine.projectPath == null,
                agentId = host.state.value.runAgentId(routine), draft = draft,
            )))
        }
    }
    RoutineCardActions(
        if (open == null) fix else t("Open this run"), open ?: repair,
        if (open != null) fix else null, repair, enabled = online, buttonHeight = 44.dp,
        firstStyle = if (open == null) RoutineActionStyle.PRIMARY else RoutineActionStyle.SECONDARY,
        secondaryFill = secondaryFill,
    )
}

@Composable
internal fun AttentionResult(
    results: RoutineResults, routine: Routine, run: RoutineRun, history: RoutineHistory, clock: RoutineClock,
    online: Boolean, open: (() -> Unit)?, navigate: (AppRoute) -> Unit,
) {
    val time = (run.time ?: run.endedAt)?.let(clock::time).orEmpty()
    val host = results.host
    val colors = Palette.colors
    if (run.status.isFailed) {
        val label = if (history.failureStreak > 1) tf("Failed ^[%lld time](inflect: true) in a row", history.failureStreak)
            else t("Failed (routine)")
        val duration = run.workingMs.takeIf { it > 0.0 } ?: run.startedAt?.let { start -> run.endedAt?.minus(start) }
        ResultHeading(run, time, results.blue(run), duration?.let { formatDurationMs(it, clock.zh) }, label, colors.danger)
        val why = run.failure()
        Text(why, color = colors.ink, style = YuyuType.body.copy(fontWeight = FontWeight.SemiBold))
        run.failureDetail()?.let { ResultText(it.take(CHUNK), 8) }
        FailedRunActions(host, routine, run, online, open, navigate)
        return
    }

    val sid = run.sessionId?.takeIf { it.isNotBlank() }
    val app = results.app
    val state by host.state.collectAsState()
    val requests by app.requests.state.collectAsState()
    val active = routine.activeRun
    val current = online && active != null && active.id == run.id &&
        active.sessionId == sid && active.status == RunStatus.Waiting
    LaunchedEffect(host, sid, run.id, state.connectionEpoch, current) {
        if (current && sid != null) app.requests.rereadSession(host, sid)
    }
    val snapshot = sid?.let { requests.asksByKey["${host.id}/$it"] }
    val asks = remember(snapshot, sid, state.botRequests) {
        if (sid == null) emptyList() else requests.waitingRequestsFor(host.id, sid, botRequests = state.botRequests)
    }
    val reported = sid?.let { state.session(it)?.permissionCount } ?: 0
    val count = maxOf(reported, asks.size, snapshot?.entries.orEmpty().size + snapshot?.suggestions.orEmpty().size)
    val keepsAnswers by app.requests.answerSessions.collectSliceAsState(host.id, sid) { "${host.id}/$sid" in it }
    val quick = if (current && keepsAnswers && count == 1 && snapshot?.entries?.size == 1) {
        routineQuickPermission(asks)
    } else null
    val since = sid?.let { requests.askedAtFor(host.id, it) } ?: run.startedAt?.plus(run.workingMs)
    val waited = since?.let { tf("Waiting %@", clock.interval(clock.now - state.phoneTime(it).toLong())) }
    val openRun = if (online && open != null) {
        Modifier.clickable(onClickLabel = t("Open this run"), role = Role.Button) {
            if (host.isOnline) open()
        }
    } else Modifier
    Column(Modifier.fillMaxWidth().then(openRun), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        ResultHeading(run, time, results.blue(run), waited, t("Needs you"))
        val request = asks.singleOrNull()
        val reason = when {
            count > 1 -> {
                ResultText(tf("^[%lld request](inflect: true) need your OK", count))
                null
            }
            request is ThreadRequest.Permission -> {
                val shown = buildPermissionRequestPresentation(request)
                if (resolvePermissionRisk(request.permission, request.tool.toolKind) == PermissionRisk.DESTRUCTIVE) {
                    Text(t("Destructive"), Modifier.background(colors.dangerTint, routineShape(6.dp)).padding(4.dp),
                        color = colors.dangerStrong, style = YuyuType.pill)
                }
                val template = when (shown.toolKind) {
                    ToolEntry.Kind.EXECUTE -> t("Wants to run %@")
                    ToolEntry.Kind.FETCH -> t("Wants to open %@")
                    else -> null
                }
                // tf normalizes spaces between Han characters, including inside its arguments.
                // Append the exact line checked by routineQuickPermission without formatting it.
                val mono = YuyuType.mono
                val line = buildAnnotatedString {
                    if (template == null) append(shown.headline) else {
                        append(template.substringBefore("%@"))
                        withStyle(SpanStyle(fontFamily = mono.fontFamily, background = colors.attDot.copy(alpha = 0.11f))) {
                            append(shown.line)
                        }
                        append(template.substringAfter("%@"))
                    }
                }
                Text(line, style = YuyuType.body.copy(fontSize = 15.5.sp, lineHeight = 23.sp), color = colors.ink,
                    softWrap = true, maxLines = if (quick == null) 4 else Int.MAX_VALUE,
                    overflow = if (quick == null) TextOverflow.Ellipsis else TextOverflow.Clip)
                request.permission.reason ?: shown.agentWords.firstOrNull()
            }
            request is ThreadRequest.Questions -> {
                ResultText(tf("Asks: %@ (routine)", request.questions.firstOrNull()?.question ?: requestHeadline(request)))
                request.permission.reason
            }
            request != null -> {
                ResultText(requestHeadline(request), 4)
                null
            }
            else -> null
        }
        val explanation = reason?.takeIf { it.isNotBlank() } ?: sid?.let { requests.lastAgentTextFor(host.id, it) }
            ?: run.output
        if (!explanation.isNullOrBlank()) ResultText(explanation.take(CHUNK), 4)
    }
    if (quick != null && sid != null) {
        key(sid, quick) { RoutineAnswerButtons(app, host, sid, quick, enabled = online, buttonHeight = 44.dp) }
    } else {
        RoutineCardActions(t("Review (routine)"), open ?: {}, enabled = online && open != null, buttonHeight = 44.dp)
    }
}
