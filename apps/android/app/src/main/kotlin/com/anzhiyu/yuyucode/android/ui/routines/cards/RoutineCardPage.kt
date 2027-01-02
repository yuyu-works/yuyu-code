package com.anzhiyu.yuyucode.android.ui.routines

import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.PullToRefresh
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.rememberClosedBottomSafeClearanceDp
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding
import com.anzhiyu.yuyucode.android.ui.routines.cards.*
import com.anzhiyu.yuyucode.kit.client.deleteRoutine
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.client.runNow
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.*
import java.time.ZoneId
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.decodeFromJsonElement

internal fun Routine.sameSettings(other: Routine): Boolean =
    id == other.id && updatedAt == other.updatedAt && botId == other.botId && agentId == other.agentId &&
        name == other.name && prompt == other.prompt && trigger == other.trigger && options == other.options &&
        projectPath == other.projectPath && enabled == other.enabled && scope == other.scope &&
        botFullAccess == other.botFullAccess && permissionMode == other.permissionMode &&
        timeLimitMinutes == other.timeLimitMinutes

internal class RoutinePageState(
    val app: AppModel, val host: HostModel, val id: String, private val scope: CoroutineScope,
) {
    val coordinator = RoutineDetailAutoSaveCoordinator(host, id, scope)
    val results = RoutineResults(app, host, id)
    val drafts = app.routineDrafts.forRoutine(host.id, id)
    var hostTimeZone by mutableStateOf<String?>(null)
        private set
    var routine by mutableStateOf(app.requests.state.value.routinesByHost[host.id]?.firstOrNull { it.id == id })
        private set
    var editing by mutableStateOf<Pair<Editor, Routine>?>(null)
    var busy by mutableStateOf(false)
        private set
    var starting by mutableStateOf(false)
        private set
    var loadError by mutableStateOf<String?>(null)
        private set
    var saveError by mutableStateOf<String?>(null)
        private set
    var deleted by mutableStateOf(false)
        private set
    private var revision = 0L
    private var reads = 0L

    init {
        routine?.let { coordinator.onRoutineSnapshot(it) }
    }

    fun accept(next: Routine) {
        if (deleted || next.id != id || next.updatedAt < (routine?.updatedAt ?: 0.0)) return
        revision++
        routine = next
        coordinator.onRoutineSnapshot(next)
    }

    fun acceptRun(run: RoutineRun) {
        if (run.routineId != id || deleted) return
        results.accept(run)
        val current = routine ?: return
        accept(if (run.status.isActive) current.copy(activeRun = run) else current.copy(
            activeRun = current.activeRun?.takeUnless { it.id == run.id },
            lastRun = run,
        ))
    }

    fun remove() {
        if (deleted) return
        deleted = true
        drafts.remove()
        coordinator.markDeleted()
        app.showToast(t("Routine deleted"))
    }

    suspend fun reload() {
        if (deleted || !host.isOnline) return
        val token = ++reads
        val version = revision
        try {
            val list = host.client.routines()
            if (token != reads || deleted) return
            if (list.problem != null) {
                loadError = list.problem?.reason ?: t("Failed to load")
                return
            }
            hostTimeZone = list.timeZone
            val item = list.routines.firstOrNull { it.id == id }
            if (revision == version) {
                if (item == null) {
                    drafts.remove()
                    loadError = t("Routine no longer exists")
                    routine = null
                    return
                }
                accept(item)
            }
            loadError = null
            routine?.let { results.read(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (token == reads) loadError = e.message ?: t("Failed to load")
        }
    }

    fun edit(editor: Editor) {
        if (busy || !host.isOnline || deleted) return
        saveError = null
        routine?.let { editing = editor to drafts.base(editor, it) }
    }

    private fun failed(message: String) {
        saveError = message
        app.showToast(message)
    }

    // Snapshot the field's target when its editor opens. Re-read before sending a single
    // delta, keeping both an outstanding write and its failure notice tied to this host.
    fun save(base: Routine, change: RoutineChange, previewZone: ZoneId? = null) {
        if (busy) return
        val submittedDraft = drafts.submission(change)
        val text = change is RoutineChange.Prompt || change is RoutineChange.Name
        if (!text) editing = null
        if (!host.isOnline || deleted || app.lock.locked.value) {
            failed(t("The change wasn’t saved."))
            return
        }
        val epoch = host.state.value.connectionEpoch
        busy = true
        saveError = null
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            var submitted = false
            try {
                val list = host.client.routines()
                val fresh = list.routines.firstOrNull { it.id == id }
                if (list.problem != null || !host.isOnline || deleted || app.lock.locked.value ||
                    epoch != host.state.value.connectionEpoch
                ) {
                    failed(t("The change wasn’t saved."))
                    return@launch
                }
                hostTimeZone = list.timeZone
                if (fresh == null || !base.sameSettings(fresh) || routine?.sameSettings(base) != true) {
                    if (fresh != null && routine?.sameSettings(base) == true) accept(fresh)
                    failed(changedRoutineMessage())
                    return@launch
                }
                val zone = fresh.trigger.scheduleZone(list.timeZone, ZoneId.systemDefault()).id
                if (change is RoutineChange.ScheduleChange && previewZone != zone) {
                    failed(changedRoutineMessage())
                    return@launch
                }
                // Cron was already validated off the main thread. Only a one-off date
                // can expire between the preview and the host re-read.
                val once = (change as? RoutineChange.ScheduleChange)?.schedule as? Schedule.Once
                if (once != null) {
                    val problem = once.problem(System.currentTimeMillis().toDouble(), zone)
                    if (problem != null) {
                        failed(describeScheduleProblem(problem, YuyuStrings.isChinese()))
                        return@launch
                    }
                }
                val pending = host.updateRoutine(id, listOf(change), t("Failed to save routine"))
                submitted = true
                pending.invokeOnCompletion { cause ->
                    if (cause != null) app.showToast(t("The change wasn’t saved."))
                }
                // The RPC outlives the page. Its receipt must outlive the page as well.
                if (submittedDraft != null) app.launchPersistentAction {
                    drafts.finish(submittedDraft, pending.await().isSuccess)
                }
                val outcome = pending.await()
                outcome.onSuccess { saved ->
                    accept(saved)
                    editing = null
                }.onFailure { err ->
                    saveError = err.message ?: t("Failed to save routine")
                }
            } catch (e: CancellationException) {
                if (!submitted) app.showToast(t("The change wasn’t saved."))
                throw e
            } catch (e: Exception) {
                failed(t("Failed to save routine") + " · " + (e.message ?: t("Failed to load")))
            } finally {
                busy = false
            }
        }
    }

    fun grant(target: Routine) {
        if (busy) return
        editing = null
        busy = true
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                coordinator.confirmAccess(app, target)
                coordinator.state.value.routine?.let(::accept)
            } catch (e: CancellationException) {
                if (!coordinator.state.value.saving) app.showToast(t("Full access was not saved."))
                throw e
            } finally {
                busy = false
            }
        }
    }

    fun stop(targetId: String) {
        scope.launch {
            if (!deleted) results.stop(targetId, routine?.activeRun)
        }
    }

    fun runNow() {
        if (starting || !host.isOnline || busy || deleted || routine?.activeRun?.status?.isActive == true) return
        starting = true
        scope.launch {
            try {
                val version = revision
                val run = host.client.runNow(id)
                if (revision == version || results.runs.none { it.id == run.id }) acceptRun(run)
                app.showToast(t("Run started"))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                app.showToast(e.message ?: t("Could not start run"))
            } finally {
                starting = false
            }
        }
    }

    fun delete(target: Routine) {
        if (busy || !host.isOnline || deleted) return
        editing = null
        busy = true
        scope.launch {
            try {
                val list = host.client.routines()
                val fresh = list.routines.firstOrNull { it.id == id }
                if (list.problem != null || fresh == null || !target.sameSettings(fresh) ||
                    fresh.sessions != target.sessions || routine?.sameSettings(target) != true || !host.isOnline
                ) {
                    failed(changedRoutineMessage())
                    reload()
                    return@launch
                }
                host.client.deleteRoutine(id)
                remove()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                app.showToast(e.message ?: t("Failed to delete routine"))
            } finally {
                busy = false
            }
        }
    }
}

@Composable
internal fun RoutineCardPage(
    app: AppModel, host: HostModel, routineId: String, onBack: () -> Unit, onNavigate: (AppRoute) -> Unit,
) {
    key(host, routineId, app.routineDrafts) {
        val scope = rememberCoroutineScope()
        val page = remember { RoutinePageState(app, host, routineId, scope) }
        val state by host.state.collectAsState()
        val online = state.isRoutineHostOnline()
        val zh = remember(LocalLanguageVersion.current) { YuyuStrings.isChinese() }
        var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
        val zone = ZoneId.systemDefault()
        val use24 = DateFormat.is24HourFormat(LocalContext.current)
        val clock = remember(now, zone, zh, use24) { RoutineClock(now, zone, zh, use24) }
        LaunchedEffect(page) {
            while (true) {
                delay(15_000)
                now = System.currentTimeMillis()
            }
        }
        DisposableEffect(page) {
            onDispose { page.coordinator.flushOnDispose() }
        }
        LaunchedEffect(page, online, state.connectionEpoch) {
            if (online) {
                launch { page.results.readArtifacts() }
                page.reload()
            }
        }
        LaunchedEffect(page, host.channel) {
            host.channel.events.collect { event ->
                when (event.name) {
                    "routine.changed" -> event.payload.obj("routine")?.let {
                        runCatching { YuyuJson.decodeFromJsonElement<Routine>(it) }.getOrNull()?.let(page::accept)
                    }
                    "routine.run" -> event.payload.obj("run")?.let {
                        runCatching { YuyuJson.decodeFromJsonElement<RoutineRun>(it) }.getOrNull()?.let(page::acceptRun)
                    }
                    "routine.removed" -> if (event.payload.str("routineId") == routineId) page.remove()
                    "artifacts.changed" -> launch { page.results.readArtifacts() }
                }
            }
        }
        if (page.deleted) {
            LaunchedEffect(page) { onBack() }
        } else {
            RoutinePageContent(page, state, clock, online, onBack, onNavigate)
        }
    }
}

@Composable
internal fun RoutinePageContent(
    page: RoutinePageState, state: HostUiState, clock: RoutineClock, online: Boolean,
    back: () -> Unit, navigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val routine = page.routine
    val scope = rememberCoroutineScope()
    val results = page.results
    val runs = remember(results.runs, routine?.lastRun, routine?.activeRun, results.loaded) {
        val cached = listOfNotNull(routine?.activeRun, routine?.lastRun)
        // A changed summary can finish or replace the active run before its run event.
        val current = results.runs.filterNot { it.status.isActive && it.id != routine?.activeRun?.id }
        if (results.loaded) current + cached.filter { r -> current.none { it.id == r.id } }
        else cached + current
    }
    val history = remember(runs, clock.zone) { routineHistory(runs, clock.zone) }
    var settings by remember { mutableStateOf(false) }
    val list = rememberLazyListState()
    val scrolled by remember { derivedStateOf { list.firstVisibleItemIndex > 0 } }
    val safe = rememberClosedBottomSafeClearanceDp()
    val editable = online && !page.busy && page.loadError == null
    val showRun = routine != null && routine.activeRun?.status?.isActive != true &&
        runs.none { it.status.isActive }
    val separateButton = showRun && LocalDensity.current.fontScale >= 1.3f
    val details: @Composable (Modifier) -> Unit = { modifier ->
        Column(modifier.widthIn(max = 760.dp).fillMaxSize()) {
            PageBar(page, scrolled, editable, online, back, navigate)
            PullToRefresh(topPadding = 0.dp, onRefresh = {
                page.reload()
                results.readArtifacts()
            }) {
                LazyColumn(
                    state = list, modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 12.dp, end = 12.dp,
                        bottom = if (separateButton) 12.dp else safe + if (showRun) 100.dp else 24.dp),
                ) {
                    if (routine == null) {
                        item("loading") {
                            Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                val error = page.loadError ?: if (!online) tf("%@ is offline", state.name) else null
                                if (error == null) DotMatrix(size = 22.dp, color = colors.ink3)
                                else {
                                    Text(error, style = YuyuType.body, color = colors.ink2)
                                    TextButton(enabled = online, onClick = { scope.launch { page.reload() } }) { Text(t("Reload")) }
                                }
                            }
                        }
                        return@LazyColumn
                    }
                    item("identity") {
                        val bot = routine.botId?.let(state::bot)
                        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 10.dp)
                            .semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            RoutineAvatar(routine.agentId, bot, page.host, 56.dp)
                            Column(Modifier.weight(1f)) {
                                Text(routine.name.ifBlank { t("Routine") }, style = YuyuType.navTitle.copy(
                                    fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.Bold),
                                    color = colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                val subtitle = listOfNotNull(bot?.name ?: state.agentName(routine.agentId),
                                    routine.projectLabel(state), state.name).joinToString(" · ")
                                if (LocalDensity.current.fontScale >= 1.3f) {
                                    Text(subtitle, color = colors.ink2, style = YuyuType.facts.copy(fontSize = 14.sp))
                                } else {
                                    RoutineSecondLine(subtitle, fresh = 0, isZh = clock.zh, color = colors.ink2)
                                }
                            }
                        }
                    }
                    item("next") {
                        NextCard(routine, clock, state.clockOffsetMs, editable) { page.save(routine, RoutineChange.Enabled(it)) }
                        if (!online) Text(tf("%@ is offline · Read-only until reconnected", state.name),
                            Modifier.padding(8.dp), style = YuyuType.facts, color = colors.warning)
                        listOfNotNull(page.loadError, page.saveError).forEach {
                            Text(it, Modifier.padding(8.dp), style = YuyuType.facts, color = colors.danger)
                        }
                        RoutineTabs(settings, results.fresh ?: routine.unseen.ended) { settings = it }
                    }
                    if (settings) {
                        item("settings") { RoutineCardSettings(page, state, routine, clock, editable, navigate) }
                    } else {
                        routineResults(results, routine, history, clock, online,
                            onMore = { scope.launch { results.read(routine, earlier = true) } },
                            onStop = page::stop, navigate = navigate) { run, open ->
                            AttentionResult(results, routine, run, history, clock, online, open, navigate)
                        }
                    }
                }
            }
        }
    }
    val runButton: @Composable (Modifier) -> Unit = { modifier ->
        Box(modifier.fillMaxWidth()
            .background(Brush.verticalGradient(listOf(colors.desk.copy(alpha = 0f), colors.desk)))
            .padding(top = if (separateButton) 8.dp else 24.dp, bottom = maxOf(34.dp, safe)),
            contentAlignment = Alignment.Center) {
            Row(Modifier.heightIn(min = 50.dp).clip(CircleShape).background(colors.card)
                .border(0.5.dp, colors.line, CircleShape)
                .clickable(enabled = editable && !page.starting, role = Role.Button, onClick = page::runNow)
                .padding(horizontal = 22.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val tint = if (editable) colors.control else colors.ink3
                YuyuIconView(YuyuIcon.Play, size = 18.dp, tint = tint)
                Text(t(if (page.starting) "Starting…" else "Run now"), color = tint, style = YuyuType.button)
            }
        }
    }
    Box(Modifier.fillMaxSize().background(colors.desk), contentAlignment = Alignment.TopCenter) {
        if (separateButton) {
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                details(Modifier.weight(1f))
                runButton(Modifier)
            }
        } else {
            details(Modifier)
            if (showRun) runButton(Modifier.align(Alignment.BottomCenter))
        }
        RoutineEditors(page, state, clock, online)
    }
}

@Composable
private fun PageBar(
    page: RoutinePageState, scrolled: Boolean, editable: Boolean, online: Boolean,
    back: () -> Unit, navigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val routine = page.routine
    // Keep the run targeted when the menu opened, even if another starts before the tap.
    var menu by remember { mutableStateOf<RoutineRunActions?>(null) }
    val scope = rememberCoroutineScope()
    Row(Modifier.fillMaxWidth().topSafeInsetPadding().padding(horizontal = 12.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically) {
        YuyuGlassIconButton(YuyuIcon.Back, t("Back"), back, visualSize = 44.dp)
        Text(if (scrolled) routine?.name.orEmpty() else "", Modifier.weight(1f), style = YuyuType.navTitle,
            textAlign = TextAlign.Center, color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (page.busy) DotMatrix(size = 14.dp, color = colors.ink3)
        Box {
            YuyuGlassIconButton(YuyuIcon.More, t("More"), {
                menu = RoutineRunActions(page.routine?.activeRun)
            }, enabled = routine != null, visualSize = 44.dp)
            if (routine != null) DropdownMenu(
                expanded = menu != null, onDismissRequest = { menu = null }, shape = routineShape(24.dp),
            ) {
                @Composable
                fun Entry(icon: YuyuIcon, label: String, enabled: Boolean = editable, action: () -> Unit) {
                    val tint = if (icon == YuyuIcon.Trash || icon == YuyuIcon.Stop) colors.danger else colors.ink
                    DropdownMenuItem(
                        text = { Text(label, color = tint) }, enabled = enabled,
                        leadingIcon = { YuyuIconView(icon, tint = tint) }, onClick = {
                            menu = null
                            action()
                        },
                    )
                }
                Entry(YuyuIcon.Edit, t("Rename…")) { page.edit(Editor.NAME) }
                Entry(YuyuIcon.Copy, t("Duplicate")) { duplicate(page.host.id, routine, navigate) }
                Entry(YuyuIcon.Refresh, t("Reload"), online) {
                    scope.launch { page.reload() }
                }
                val targetId = menu?.menuStopId
                val actions = RoutineRunActions(routine.activeRun)
                if (targetId != null && targetId == actions.menuStopId) {
                    val stopping = page.results.stopping
                    Entry(
                        YuyuIcon.Stop, t(if (stopping == targetId) "Stopping…" else "Stop"),
                        enabled = actions.canStop(targetId, online, stopping),
                    ) { page.stop(targetId) }
                }
                HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                Entry(YuyuIcon.Trash, t("Delete…")) { page.edit(Editor.DELETE) }
            }
        }
    }
}

private fun duplicate(hostId: String, routine: Routine, navigate: (AppRoute) -> Unit) {
    RoutineDraftTransfer.stage(
        routine.duplicateDraft { tf("%@ (copy)", it) },
        hostId,
    )
    navigate(AppRoute.NewRoutine(hostId))
}

@Composable
internal fun DeleteRoutineDialog(page: RoutinePageState, base: Routine, zh: Boolean, enabled: Boolean, close: () -> Unit) {
    val colors = Palette.colors
    AlertDialog(
        onDismissRequest = close, containerColor = colors.card,
        title = { Text(tf("Delete %@?", base.name.ifBlank { t("Routine") }), color = colors.ink) },
        text = { Text(routineDeleteConfirmationMessage(base.sessions, zh), color = colors.ink2) },
        confirmButton = { TextButton(enabled = enabled, onClick = { page.delete(base) }) {
            Text(t("Delete"), color = colors.dangerStrong)
        } },
        dismissButton = { TextButton(onClick = close) { Text(t("Cancel"), color = colors.ink2) } },
    )
}

internal fun routineWaitTitle(wait: Routine.Wait): String = when (wait) {
    Routine.Wait.PLAN_LIMIT -> t("Waiting for limit")
    Routine.Wait.OVERLAP -> t("Waiting for last run")
    Routine.Wait.BOT_SLOTS -> t("Waiting for its Bot")
    Routine.Wait.BOT_DAILY -> t("Waiting for the Bot’s daily limit to reset")
    Routine.Wait.OTHER -> ""
}

internal fun routineWaitNote(wait: Routine.Wait, pause: Routine.Pause?, clock: RoutineClock): String = when (wait) {
    Routine.Wait.PLAN_LIMIT -> {
        val used = pause?.usedPercent?.roundToInt()?.let { tf("%@ used", "$it%") }
        val reset = pause?.resetsAt?.let { clock.dateTime(it, includeToday = false) }
        val detail = if (reset != null) {
            tf("Runs once after %@.", reset)
        } else {
            t("Runs once when the plan has room again.")
        }
        if (used != null) "$used · $detail" else detail
    }
    Routine.Wait.OVERLAP -> t("Runs once when the run before it ends.")
    Routine.Wait.BOT_SLOTS -> t("Runs once when its Bot has a free slot.")
    Routine.Wait.BOT_DAILY -> t("Runs once when its Bot's daily limit starts over.")
    Routine.Wait.OTHER -> ""
}

@Composable
private fun NextCard(routine: Routine, clock: RoutineClock, offset: Long, enabled: Boolean, toggle: (Boolean) -> Unit) {
    val colors = Palette.colors
    val shape = routineShape(24.dp)
    val owed = routine.owedWait
    val done = owed == null && routine.state == Routine.State.Done
    val paused = owed == null && routine.state == Routine.State.Paused
    val off = owed == null && (routine.state == Routine.State.Off || !routine.enabled)
    val next = routine.nextRunAt
    val cadence = routine.schedule.label(clock)
    val value = when {
        owed != null -> routineWaitTitle(owed)
        done -> t("Done")
        off -> t("Off (routine)")
        paused -> t("On hold (routine)")
        next != null -> clock.dateTime(next, includeToday = false)
        else -> t("No run coming")
    }
    val note = when {
        owed != null -> routineWaitNote(owed, routine.pause, clock)
        done -> routine.lastRun?.time?.let { tf("Once, ran %@", clock.dateTime(it)) } ?: t("Once (routine)")
        off -> tf("Once on, runs %@", cadence)
        paused -> {
            val used = routine.pause?.usedPercent?.roundToInt()?.let { "$it%" }
            val reset = routine.pause?.resetsAt?.let { clock.dateTime(it, includeToday = false) }
            when {
                used != null && reset != null -> tf("%@ used, resumes %@", used, reset)
                used != null -> tf("%@ used, paused", used)
                reset != null -> tf("Near the plan limit until %@", reset)
                else -> t("Paused near plan limit")
            }
        }
        next != null -> clock.interval(next.toLong() + offset - clock.now, future = true) + " · " +
            if (routine.schedule is Schedule.Once) t("Once (routine)") else cadence
        else -> cadence
    }
    Row(Modifier.padding(top = 6.dp).fillMaxWidth().background(colors.card, shape).border(0.5.dp, colors.line, shape)
        .padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            if (owed == null && !off && !paused && !done) Text(t("Next (routine)"), style = YuyuType.facts, color = colors.ink3)
            val label = buildAnnotatedString {
                append(value)
                if (owed == null && !off && !paused && !done && next != null) {
                    val timeStart = value.lastIndexOf(clock.time(next))
                    if (timeStart > 0) addStyle(SpanStyle(fontSize = 20.sp), 0, timeStart)
                }
            }
            Text(label, style = YuyuType.navTitle.copy(fontSize = 30.sp, lineHeight = 36.sp, fontFeatureSettings = "tnum"),
                color = if (owed != null || paused) colors.warning else colors.ink)
            Text(note, style = YuyuType.facts.copy(fontSize = 14.5.sp), color = colors.ink2)
        }
        if (!done) RoutineDetailSwitch(t("Enabled"), routine.enabled, enabled, toggle)
    }
}

@Composable
private fun RoutineTabs(settings: Boolean, fresh: Int, select: (Boolean) -> Unit) {
    val colors = Palette.colors
    val height = if (LocalDensity.current.fontScale > 1.25f) 56.dp else 48.dp
    val selectedFill = if (colors.isDark) colors.selected else colors.card
    Box(Modifier.fillMaxWidth().padding(top = 12.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.fillMaxWidth().height(height - 8.dp).background(colors.selected, CircleShape))
        Row(Modifier.fillMaxWidth()) {
            listOf(false, true).forEach { tab ->
                val active = settings == tab
                Row(Modifier.weight(1f).heightIn(min = height).clip(CircleShape).semantics { selected = active }
                    .clickable(role = Role.Tab) { select(tab) }.padding(horizontal = 3.dp, vertical = 7.dp)
                    .then(if (active) Modifier.background(selectedFill, CircleShape) else Modifier)
                    .padding(vertical = 6.dp), horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(t(if (tab) "Settings" else "Results"), color = if (active) colors.ink else colors.ink2,
                        style = YuyuType.body.copy(fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal))
                    if (!tab && fresh > 0) Text(fresh.toString(), Modifier.padding(start = 6.dp),
                        color = colors.control, style = YuyuType.facts)
                }
            }
        }
    }
}
