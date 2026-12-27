package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DatePicker
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DatePickerDialog
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.routines.LabeledTextField
import com.anzhiyu.yuyucode.android.ui.routines.TimeOfDayPicker
import com.anzhiyu.yuyucode.android.ui.routines.describeScheduleProblem
import com.anzhiyu.yuyucode.kit.model.Schedule
import com.anzhiyu.yuyucode.kit.model.ScheduledRun
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun RoutineCircle(
    icon: YuyuIcon, label: String, enabled: Boolean = true, primary: Boolean = false,
    onCard: Boolean = false, onClick: () -> Unit,
) {
    val colors = Palette.colors
    Box(Modifier.size(48.dp).clip(CircleShape).alpha(if (enabled) 1f else 0.45f)
        .clickable(enabled = enabled, role = Role.Button, onClick = onClick), contentAlignment = Alignment.Center) {
        val fill = when {
            primary -> colors.control
            onCard -> colors.subtle
            else -> colors.card
        }
        Box(Modifier.size(44.dp).background(fill, CircleShape)
            .then(if (onCard) Modifier else Modifier.border(0.5.dp, colors.line, CircleShape)),
            contentAlignment = Alignment.Center) {
            YuyuIconView(icon, size = 20.dp, tint = if (primary) colors.onFill else colors.ink, contentDescription = label)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RoutineEditSheet(
    title: String, online: Boolean, onDismiss: () -> Unit, onSave: (() -> Unit)?,
    valid: Boolean = true, content: @Composable ColumnScope.() -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        shape = routineShape(34.dp).copy(bottomStart = androidx.compose.foundation.shape.CornerSize(0.dp),
            bottomEnd = androidx.compose.foundation.shape.CornerSize(0.dp)),
        sheetMaxWidth = 760.dp, containerColor = colors.desk,
    ) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            RoutineCircle(YuyuIcon.Close, t("Close"), onClick = onDismiss)
            Text(title, Modifier.weight(1f), color = colors.ink, style = YuyuType.navTitle, textAlign = TextAlign.Center)
            if (onSave != null) RoutineCircle(YuyuIcon.Check, t("Save"), online && valid, primary = true, onClick = onSave)
            else Spacer(Modifier.width(48.dp))
        }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
            .padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally) {
            if (!online) Text(t("This computer is offline. Changes can’t be saved."), color = colors.danger)
            content()
        }
    }
}

private val intervalSteps = listOf(5, 10, 15, 20, 30, 60, 120, 180, 240, 360, 480, 720)

internal fun adjacentRoutineInterval(minutes: Int, increase: Boolean): Int? =
    if (increase) intervalSteps.firstOrNull { it > minutes } else intervalSteps.lastOrNull { it < minutes }

internal fun limitLabel(minutes: Int) = when {
    minutes == 60 -> t("1 hour")
    minutes % 60 == 0 -> tf("%lld hours", minutes / 60)
    else -> tf("%lld min", minutes)
}

// The host zone can arrive after the sheet opens from cache. Keep user choices in
// calendar units, but leave an existing interval's absolute start untouched until edited.
internal class RoutineTimeSelection(initial: Schedule, openedAt: Long) {
    private val opened = Instant.ofEpochMilli(openedAt)
    private val originalFrom = (initial as? Schedule.Every)?.from
    var chosenDate by mutableStateOf((initial as? Schedule.Once)?.let {
        runCatching { LocalDate.parse(it.at.substringBefore('T')) }.getOrNull()
    })
    var chosenFrom by mutableStateOf<LocalTime?>(null)

    fun date(zone: ZoneId): LocalDate = chosenDate ?: opened.atZone(zone).toLocalDate().plusDays(1)

    fun from(zone: ZoneId): Double {
        val time = chosenFrom
        if (time == null && originalFrom != null) return originalFrom
        val start = opened.atZone(zone)
        val anchor = if (time == null) start else start.with(time)
        return anchor.withSecond(0).withNano(0).toInstant().toEpochMilli().toDouble()
    }
}

private enum class Frequency(val label: String) {
    ONCE("Once"), DAILY("Daily"), WEEKLY("Weekly"), EVERY("Every…"), CRON("Cron")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun RoutineTimeSheet(
    initial: Schedule, clock: RoutineClock, zoneLabel: String, online: Boolean,
    onDismiss: () -> Unit, onSave: (Schedule) -> Unit,
) {
    val colors = Palette.colors
    val selection = remember(initial) { RoutineTimeSelection(initial, clock.now) }
    val weekly = initial as? Schedule.Weekly
    val once = initial as? Schedule.Once
    val every = initial as? Schedule.Every
    var mode by remember { mutableStateOf(when (initial) {
        is Schedule.Once -> Frequency.ONCE
        is Schedule.Every -> Frequency.EVERY
        is Schedule.Weekly -> if (initial.days.distinct().size == 7) Frequency.DAILY else Frequency.WEEKLY
        else -> Frequency.CRON
    }) }
    val date = selection.date(clock.zone)
    var time by remember { mutableStateOf(
        runCatching { LocalTime.parse(weekly?.time ?: once?.at?.substringAfter('T') ?: "09:00") }
            .getOrDefault(LocalTime.of(9, 0)),
    ) }
    var days by remember { mutableStateOf(weekly?.days?.toSet()?.takeIf { it.isNotEmpty() } ?: (1..5).toSet()) }
    var minutes by remember { mutableIntStateOf(every?.minutes ?: 30) }
    val from = selection.from(clock.zone)
    var cron by remember { mutableStateOf(when (initial) {
        is Schedule.Unknown -> ""
        is Schedule.CronExpr -> initial.expression
        else -> "0 9 * * 1-5"
    }) }
    var pickingDate by remember { mutableStateOf(false) }
    var pickingFrom by remember { mutableStateOf(false) }
    val hhmm = time.format(DateTimeFormatter.ofPattern("HH:mm", Locale.US))
    val draft = when (mode) {
        Frequency.ONCE -> Schedule.Once("${date}T$hhmm")
        Frequency.DAILY -> Schedule.Weekly((0..6).toList(), hhmm)
        Frequency.WEEKLY -> Schedule.Weekly(days.sorted(), hhmm)
        Frequency.EVERY -> Schedule.Every(minutes, from)
        Frequency.CRON -> Schedule.CronExpr(cron.trim())
    }
    val now = clock.now.toDouble()
    // Invalidate the previous preview immediately, even while a complex cron is still being checked.
    val preview = key(draft, now, clock.zone) {
        produceState<Pair<String?, List<ScheduledRun>>?>(null) {
            value = withContext(Dispatchers.Default) {
                val problem = draft.problem(now, clock.zone)
                problem?.let { describeScheduleProblem(it, clock.zh) } to
                    if (problem == null) draft.nextThreeRuns(now, clock.zone) else emptyList()
            }
        }.value
    }
    val error = preview?.first
    val next = preview?.second.orEmpty()
    val use24 = clock.use24
    var movingHour by remember(mode, pickingFrom) { mutableStateOf(false) }
    var movingMinute by remember(mode, pickingFrom) { mutableStateOf(false) }
    RoutineEditSheet(t("Time"), online, onDismiss, { onSave(draft) },
        valid = next.isNotEmpty() && !movingHour && !movingMinute) {
        ChoiceStrip(Frequency.entries.map { t(it.label) }, mode.ordinal, joined = true) {
            mode = Frequency.entries[it]
        }
        Spacer(Modifier.height(14.dp))
        when (mode) {
            Frequency.ONCE -> {
                Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clip(routineShape()).background(colors.card)
                    .clickable { pickingDate = true }.padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(t("Date"), Modifier.weight(1f), color = colors.ink)
                    Text(date.format(DateTimeFormatter.ofPattern(if (clock.zh) "yyyy年M月d日 EEE" else "EEE, MMM d, yyyy",
                        clock.locale)), color = colors.ink2)
                    YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
                }
                Spacer(Modifier.height(12.dp))
            }
            Frequency.EVERY -> {
                val shorter = adjacentRoutineInterval(minutes, increase = false)
                val longer = adjacentRoutineInterval(minutes, increase = true)
                Row(Modifier.fillMaxWidth().background(colors.card, routineShape()).padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    RoutineCircle(YuyuIcon.Minus, t("Decrease interval"), shorter != null, onCard = true) {
                        if (shorter != null) minutes = shorter
                    }
                    Text(limitLabel(minutes), Modifier.weight(1f), textAlign = TextAlign.Center,
                        style = YuyuType.navTitle.copy(fontSize = 30.sp, lineHeight = 38.sp), color = colors.ink)
                    RoutineCircle(YuyuIcon.Plus, t("Increase interval"), longer != null, onCard = true) {
                        if (longer != null) minutes = longer
                    }
                }
                val presets = listOf(15, 30, 60, 120, 360)
                ChoiceStrip(presets.map(::limitLabel), presets.indexOf(minutes), fillRow = true) { minutes = presets[it] }
                Column(Modifier.fillMaxWidth().clip(routineShape()).background(colors.card).padding(horizontal = 16.dp)) {
                    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable { pickingFrom = !pickingFrom },
                        verticalAlignment = Alignment.CenterVertically) {
                        Text(t("Counted from"), Modifier.weight(1f), color = colors.ink)
                        Text(clock.time(from), color = colors.ink2)
                        YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
                    }
                    if (pickingFrom && use24) {
                        val local = Instant.ofEpochMilli(from.toLong()).atZone(clock.zone)
                        Box(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 12.dp)) {
                            TimeOfDayPicker(local.hour, local.minute, clock.zh, { h, m ->
                                selection.chosenFrom = LocalTime.of(h, m)
                            }, showPresets = false)
                        }
                    }
                }
            }
            Frequency.CRON -> {
                LabeledTextField(t("Cron expression"), cron, { cron = it }, "0 9 * * 1-5", true, monospace = true)
                Text(t("minute hour day month weekday · * any · a-b range · a,b list · */n every n"),
                    Modifier.padding(top = 8.dp), style = YuyuType.facts, color = colors.ink3)
            }
            else -> Unit
        }
        val intervalClock = mode == Frequency.EVERY && pickingFrom && !use24
        if (intervalClock || mode == Frequency.WEEKLY || mode == Frequency.DAILY || mode == Frequency.ONCE) {
            val selectedTime = if (intervalClock) Instant.ofEpochMilli(from.toLong()).atZone(clock.zone).toLocalTime() else time
            fun pick(next: LocalTime) {
                if (intervalClock) {
                    if (next != selectedTime) selection.chosenFrom = next
                } else time = next
            }
            val hourFormat = DateTimeFormatter.ofPattern(if (use24) "HH" else if (clock.zh) "ah" else "h a", clock.locale)
            key(intervalClock, if (intervalClock) clock.zone else null) {
                ClockWheels(selectedTime, hourFormat, { movingHour = it }, { movingMinute = it }, ::pick)
            }
        }
        if (mode == Frequency.WEEKLY) {
            Spacer(Modifier.height(14.dp))
            val week = listOf(1, 2, 3, 4, 5, 6, 0)
            val labels = week.map { DayOfWeek.of(if (it == 0) 7 else it).getDisplayName(
                if (clock.zh) TextStyle.NARROW else TextStyle.SHORT, clock.locale,
            ) }
            ChoiceStrip(labels, selected = { week[it] in days }, last = { days == setOf(week[it]) }) {
                val day = week[it]
                if (day !in days) days += day else if (days.size > 1) days -= day
            }
        }
        if (preview != null && next.isEmpty()) {
            Text(error ?: t("No run coming"), Modifier.padding(12.dp), style = YuyuType.body, color = colors.danger)
        } else if (next.isNotEmpty()) {
            Box(Modifier.fillMaxWidth()) { RoutineSection(t(if (draft is Schedule.Once) "Runs once" else "Next three runs")) }
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                next.forEach { run ->
                    val shift = if (run.shift == ScheduledRun.Shift.GAP) " · " + t("DST") else ""
                    Text(clock.dateTime(run.at) + shift, Modifier.weight(1f).background(colors.card, routineShape(14.dp))
                        .padding(vertical = 12.dp, horizontal = 4.dp), style = YuyuType.body, color = colors.ink,
                        textAlign = TextAlign.Center)
                }
            }
        }
        Text(zoneLabel, Modifier.padding(top = 16.dp), color = colors.ink3, style = YuyuType.facts)
        Text(t("A run missed while the computer sleeps starts when it wakes."),
            style = YuyuType.facts, color = colors.ink3, textAlign = TextAlign.Center)
    }
    if (pickingDate) {
        val picker = rememberDatePickerState(initialSelectedDateMillis = date.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
        DatePickerDialog(onDismissRequest = { pickingDate = false }, confirmButton = {
            TextButton(onClick = {
                picker.selectedDateMillis?.let {
                    selection.chosenDate = Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()
                }
                pickingDate = false
            }) { Text(t("OK")) }
        }, dismissButton = { TextButton(onClick = { pickingDate = false }) { Text(t("Cancel")) } }) {
            DatePicker(state = picker)
        }
    }
}

@Composable
private fun ClockWheels(
    time: LocalTime, hourFormat: DateTimeFormatter, movingHour: (Boolean) -> Unit,
    movingMinute: (Boolean) -> Unit, pick: (LocalTime) -> Unit,
) {
    val colors = Palette.colors
    Box(Modifier.fillMaxWidth().clip(routineShape()).background(colors.card), contentAlignment = Alignment.Center) {
        val cell = 48.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
        Box(Modifier.fillMaxWidth().padding(horizontal = 14.dp).height(cell)
            .background(colors.subtle, routineShape(14.dp)))
        Row(verticalAlignment = Alignment.CenterVertically) {
            ClockWheel(24, time.hour, t("Hour"), { LocalTime.of(it, 0).format(hourFormat) }, movingHour) {
                pick(time.withHour(it))
            }
            Text(":", color = colors.ink, style = YuyuType.navTitle)
            ClockWheel(60, time.minute, t("Minute"), { "%02d".format(Locale.US, it) }, movingMinute) {
                pick(time.withMinute(it))
            }
        }
    }
}

@Composable
private fun ClockWheel(
    count: Int, initial: Int, label: String, format: (Int) -> String,
    moving: (Boolean) -> Unit, pick: (Int) -> Unit,
) {
    val cell = 48.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)
    val pixels = with(LocalDensity.current) { cell.roundToPx() }
    val state = rememberLazyListState(initialFirstVisibleItemIndex = initial)
    val scope = rememberCoroutineScope()
    val busy = state.isScrollInProgress
    LaunchedEffect(busy, pixels) {
        moving(busy)
        if (!busy) {
            val next = (state.firstVisibleItemIndex + if (state.firstVisibleItemScrollOffset * 2 >= pixels) 1 else 0)
                .coerceIn(0, count - 1)
            pick(next)
            if (state.firstVisibleItemScrollOffset != 0) state.scrollToItem(next)
        }
    }
    LazyColumn(Modifier.width(122.dp).height(cell * 4.1f), state = state,
        contentPadding = PaddingValues(vertical = cell * 1.55f)) {
        items(count) { value ->
            val active = initial == value
            Box(Modifier.fillMaxWidth().height(cell).semantics {
                selected = active
                contentDescription = "$label ${format(value)}"
            }.clickable {
                pick(value)
                scope.launch { state.scrollToItem(value) }
            }, contentAlignment = Alignment.Center) {
                Text(format(value), color = if (active) Palette.colors.ink else Palette.colors.ink3,
                    style = YuyuType.navTitle.copy(fontSize = if (active) 24.sp else 20.sp))
            }
        }
    }
}

@Composable
private fun ChoiceStrip(
    labels: List<String>, index: Int = -1, joined: Boolean = false, fillRow: Boolean = false,
    selected: (Int) -> Boolean = { it == index }, last: (Int) -> Boolean = { false }, choose: (Int) -> Unit,
) {
    val colors = Palette.colors
    val shape = routineShape(24.dp)
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
        val scroll = when {
            joined -> maxWidth / labels.size < 48.dp * scale
            fillRow -> {
                val measurer = rememberTextMeasurer()
                val style = YuyuType.facts
                val widest = labels.maxOf { measurer.measure(it, style, softWrap = false).size.width }
                val cell = with(LocalDensity.current) {
                    maxOf(48.dp.roundToPx(), widest + 2 * (3.dp.roundToPx() + 6.dp.roundToPx()))
                }
                cell * labels.size > constraints.maxWidth
            }
            else -> true
        }
        Row(Modifier.fillMaxWidth().then(if (joined) Modifier.background(colors.selected, shape) else Modifier)
            .then(if (scroll) Modifier.horizontalScroll(rememberScrollState()) else Modifier),
            horizontalArrangement = Arrangement.SpaceEvenly) {
            labels.forEachIndexed { i, label ->
                val active = selected(i)
                Box(Modifier.then(if (scroll) Modifier.widthIn(min = 48.dp * scale) else Modifier.weight(1f))
                    .heightIn(min = 48.dp).semantics { this.selected = active
                        if (last(i)) contentDescription = label + ", " + t("Select at least one day")
                    }.clip(shape).clickable(enabled = !last(i), role = Role.RadioButton) { choose(i) }
                    .padding(3.dp), contentAlignment = Alignment.Center) {
                    val fill = when {
                        !joined -> if (active) colors.control else colors.card
                        !active -> Color.Transparent
                        colors.isDark -> colors.selected
                        else -> colors.card
                    }
                    val stretch = joined || (fillRow && !scroll)
                    Text(label, Modifier.then(if (stretch) Modifier.fillMaxWidth() else Modifier.widthIn(min = 42.dp * scale))
                        .background(fill, shape).padding(horizontal = 6.dp, vertical = 10.dp),
                        textAlign = TextAlign.Center, style = YuyuType.facts,
                        fontWeight = if (active && joined) FontWeight.SemiBold else null,
                        color = when {
                            active && !joined -> colors.onFill
                            !active && joined -> colors.ink2
                            else -> colors.ink
                        })
                }
            }
        }
    }
}
