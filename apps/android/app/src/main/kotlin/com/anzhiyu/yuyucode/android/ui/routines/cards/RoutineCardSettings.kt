package com.anzhiyu.yuyucode.android.ui.routines.cards

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.canOpenBotOnHost
import com.anzhiyu.yuyucode.android.app.YuyuStrings.t
import com.anzhiyu.yuyucode.android.app.YuyuStrings.tf
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.routines.AgentPickerSheet
import com.anzhiyu.yuyucode.android.ui.routines.RoutinePageState
import com.anzhiyu.yuyucode.android.ui.routines.DeleteRoutineDialog
import com.anzhiyu.yuyucode.android.ui.routines.sameSettings
import com.anzhiyu.yuyucode.android.ui.routines.LabeledTextField
import com.anzhiyu.yuyucode.android.ui.routines.ProjectPickerSheet
import com.anzhiyu.yuyucode.kit.model.*
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter

internal enum class Editor { TIME, AGENT, MODEL, PROJECT, LEVEL, PROMPT, NAME, DELETE }

internal fun Routine.projectLabel(state: HostUiState): String? = projectPath?.let { path ->
    state.projects.firstOrNull { it.path == path }?.name
        ?: path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifEmpty { path }
}

internal fun Schedule.label(clock: RoutineClock): String = when (this) {
    is Schedule.Weekly -> {
        val value = runCatching { LocalTime.parse(time).format(clock.timeFormat) }.getOrDefault(time)
        when {
            days.toSet().size == 7 -> tf("Every day at %@", value)
            days.sorted() == listOf(1, 2, 3, 4, 5) -> tf("Weekdays at %@", value)
            else -> {
                val formatted = describe(clock.locale).removeSuffix(time) + value
                if (clock.zh) tf("Every %@ (routine)", formatted) else formatted
            }
        }
    }
    is Schedule.Once -> runCatching {
        val local = LocalDateTime.parse(at)
        t("Once (routine)") + " · " + local.format(DateTimeFormatter.ofPattern(
            if (clock.zh) "M月d日 " else "MMM d ", clock.locale,
        )) + local.format(clock.timeFormat)
    }.getOrElse { describe(clock.locale) }
    is Schedule.Unknown -> t("Unknown")
    else -> describe(clock.locale)
}

internal data class RoutineRunnerState(
    val routine: Routine,
    val bot: BotView?,
    val ownRunner: Boolean,
)

internal fun resolveRoutineRunner(state: HostUiState, routine: Routine): RoutineRunnerState {
    val botId = routine.botId?.takeIf { it.isNotBlank() }
    val bot = botId?.let(state::bot) ?: return RoutineRunnerState(routine = routine, bot = null, ownRunner = false)
    val targetAgent = if (routine.inheritBotAgent == true) bot.agentId else routine.agentId
    val agentOpts = state.agentOptions.firstOrNull { it.agentId == targetAgent }
    val resolved = routineRunAgent(
        botAgentId = bot.agentId,
        botModel = bot.model,
        botEffort = bot.effort,
        routineAgentId = routine.agentId,
        routineOptions = routine.options,
        inheritBotAgent = routine.inheritBotAgent,
        agentOptions = agentOpts,
    )
    return RoutineRunnerState(
        routine = routine.copy(agentId = resolved.agentId, options = resolved.options),
        bot = bot,
        ownRunner = !resolved.followsBot,
    )
}

internal class ModelOptions(val state: HostUiState, val routine: Routine) {
    private val agent = routine.agentId
    private val entry = state.agentOptions.firstOrNull { it.agentId == agent }
    private val config = entry?.config?.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    private fun chosen(option: ConfigOption?): String? = option?.let { cfg ->
        (routine.options.firstOrNull { it.id == cfg.id }?.value as? ConfigValue.Text)?.value
            ?: (cfg.value as? ConfigValue.Text)?.value
    }

    val model = chosen(config)
    val models = if (config != null) state.selectableModelChoices(agent, model) else emptyList()
    val effort = state.selectableEffortOption(agent, model)
    val thought = chosen(effort)
    val available get() = models.isNotEmpty() || !effort?.choices.isNullOrEmpty()
    val label: String get() = listOfNotNull(
        models.firstOrNull { it.value == model }?.name ?: state.formatModelChoiceLabel(agent, model),
        effort?.choices?.firstOrNull { it.value == thought }?.name ?: thought,
    ).joinToString(" · ").ifEmpty { t("Default") }

    fun select(value: String, reasoning: Boolean): RoutineChange.Options {
        val next = if (reasoning) effort else state.selectableEffortOption(agent, value)
        val ids = buildSet {
            addAll(entry?.thoughtLevelIds.orEmpty())
            AgentProviderRouting.effortOptionId(agent)?.let(::add)
            next?.id?.let(::add)
        }
        val key = requireNotNull(if (reasoning) effort else config).id
        val kept = routine.options.filterNot { option ->
            option.id == key || (option.id in ids &&
                (reasoning || next == null || option.id != next.id || !next.takes(option.value)))
        }
        return RoutineChange.Options(kept + RoutineOption(key, ConfigValue.Text(value)))
    }
}

@Composable
internal fun RoutineDetailSwitch(label: String, checked: Boolean, enabled: Boolean, toggle: (Boolean) -> Unit) {
    Box(
        Modifier.size(48.dp)
            .toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = toggle)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        YuyuSwitch(checked, toggle, modifier = Modifier.clearAndSetSemantics {}, enabled = enabled)
    }
}

@Composable
internal fun RoutineCardSettings(
    page: RoutinePageState, state: HostUiState, routine: Routine, clock: RoutineClock,
    editable: Boolean, navigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val botId = routine.botId?.takeIf { it.isNotBlank() }
    val runner = resolveRoutineRunner(state, routine)
    val bot = runner.bot
    val ownRunner = runner.ownRunner
    val effective = runner.routine
    val botName = bot?.name ?: t("Bot")
    val openBot: (() -> Unit)? = botId?.takeIf { state.canOpenBotOnHost(it) }?.let { id -> { navigate(AppRoute.BotPage(page.host.id, id)) } }
    val model = ModelOptions(state, effective)
    val modelName = if (botId == null || ownRunner) model.label else
        listOfNotNull(bot?.let { state.formatModelChoiceLabel(it.agentId, it.model) }, bot?.effort)
            .joinToString(" · ").ifEmpty { model.label }
    val inherited = botId != null && page.coordinator.displayedBotFullAccess(routine, page.host.isOnline) == null
    val preset = routine.standalonePermissionMode
    val level = when {
        inherited -> tf("What %@ can do", botName)
        preset != null -> permissionModeLabel(preset)
        else -> levelLabel(routine.scope.level, routine.hasBotFullAccess)
    }
    var limits by remember { mutableStateOf(false) }
    Column(Modifier.padding(top = 16.dp)) {
        SettingsGroup {
            Setting(t("Time"), routine.schedule.label(clock), YuyuIcon.Clock, editable, { page.edit(Editor.TIME) })
        }
        RoutineSection(t("Who runs it"))
        SettingsGroup {
            if (botId != null) {
                Setting(t("Bot"), botName, YuyuIcon.Robot, editable, openBot, avatar = {
                    RoutineAvatar(routine.agentId, bot, page.host, size = 22.dp)
                })
                if (ownRunner) {
                    Setting(t("Agent"), state.agentName(effective.agentId), null, editable, { page.edit(Editor.AGENT) },
                        leading = { AgentMark(effective.agentId, size = 20.dp) })
                }
            } else {
                Setting(t("Agent"), state.agentName(routine.agentId), null, editable, { page.edit(Editor.AGENT) },
                    leading = { AgentMark(routine.agentId, size = 20.dp) })
            }
            val chooseModel: (() -> Unit)? = if (model.available) ({ page.edit(Editor.MODEL) }) else null
            Setting(t("Model"), modelName, YuyuIcon.Cpu, editable, if (botId != null && !ownRunner) openBot else chooseModel)
            Setting(t("Project"), routine.projectLabel(state) ?: t("No project"), YuyuIcon.Folder, editable,
                { page.edit(Editor.PROJECT) })
            Setting(t("Computer"), state.name, YuyuIcon.Laptop, false, null)
        }
        Footnote(t("A routine lives on its computer, so the computer can’t be changed."))
        RoutineSection(t("What it can do"))
        SettingsGroup {
            Setting(t("Permissions"), level, YuyuIcon.Shield, editable,
                if (inherited) openBot else ({ page.edit(Editor.LEVEL) }))
            val webLabel = t("Use the web")
            Setting(webLabel, "", YuyuIcon.Globe, editable, null, trailing = {
                RoutineDetailSwitch(webLabel, routine.scope.web, editable) {
                    page.save(routine, RoutineChange.Scope(routine.scope.copy(web = it)))
                }
            })
            Box {
                Setting(t("Time limit"), limitLabel(routine.timeLimitMinutes), YuyuIcon.Timer, editable, { limits = true })
                DropdownMenu(expanded = limits, onDismissRequest = { limits = false }) {
                    Routine.TIME_LIMITS.forEach { minutes ->
                        DropdownMenuItem(
                            text = { Text(limitLabel(minutes), color = colors.ink) },
                            trailingIcon = {
                                if (routine.timeLimitMinutes == minutes) YuyuIconView(YuyuIcon.Check, tint = colors.control)
                            },
                            enabled = editable,
                            onClick = {
                                limits = false
                                if (minutes != routine.timeLimitMinutes) page.save(routine, RoutineChange.TimeLimitMinutes(minutes))
                            },
                        )
                    }
                }
            }
        }
        if (routine.hasStandaloneFullAccess) {
            Footnote(
                com.anzhiyu.yuyucode.android.ui.routines.fullAccessWarning(clock.zh),
                color = colors.dangerStrong,
            )
            Footnote(t("A run stops at its time limit, including time spent waiting for approval."))
        } else {
            Footnote(t("Anything else needs your approval. The run stops at the time limit, including time spent waiting for approval."))
            if (routine.hasBotFullAccess) {
                Footnote(com.anzhiyu.yuyucode.android.ui.routines.fullAccessWarning(clock.zh))
            }
        }
        RoutineSection(t("Prompt"))
        SettingsGroup {
            Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
                .clickable(enabled = editable, role = Role.Button) { page.edit(Editor.PROMPT) }
                .padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(routine.prompt, Modifier.weight(1f), style = YuyuType.body.copy(fontSize = 16.sp, lineHeight = 23.sp),
                    color = colors.ink)
                YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
            }
        }
        Footnote(t("Sent as written each time the routine runs."))
    }
}

@Composable
private fun Footnote(label: String, color: Color = Palette.colors.ink3) {
    Text(label, Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp), color = color, style = YuyuType.facts)
}

@Composable
private fun SettingsGroup(content: @Composable ColumnScope.() -> Unit) {
    val shape = routineShape(22.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(Palette.colors.card)
        .border(0.5.dp, Palette.colors.line, shape), content = content)
}

@Composable
private fun Setting(
    label: String, value: String, icon: YuyuIcon?, enabled: Boolean, click: (() -> Unit)?,
    leading: (@Composable () -> Unit)? = null, avatar: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null, chosen: Boolean? = null,
) {
    val colors = Palette.colors
    val large = LocalDensity.current.fontScale >= 1.3f
    val style = YuyuType.body.copy(fontSize = 16.sp)
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
        .then(if (chosen == null) Modifier else Modifier.semantics { selected = chosen })
        .then(if (click == null) Modifier else Modifier.clickable(
            enabled = enabled, role = if (chosen == null) Role.Button else Role.RadioButton, onClick = click,
        ))
        .padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        if (leading != null) leading() else if (icon != null) YuyuIconView(icon, size = 20.dp, tint = colors.ink2)
        if (large || trailing != null) {
            Column(Modifier.weight(1f)) {
                Text(label, style = style, color = colors.ink)
                if (value.isNotEmpty()) Text(value, style = style, color = colors.ink3)
            }
        } else {
            Text(label, style = style, color = colors.ink)
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
                avatar?.invoke()
                Text(value, Modifier.padding(start = 4.dp), style = style, color = colors.ink3, maxLines = 2,
                    overflow = TextOverflow.Ellipsis, textAlign = TextAlign.End)
            }
        }
        trailing?.invoke()
        if (click != null) YuyuIconView(YuyuIcon.ChevronRight, size = 14.dp, tint = colors.ink3)
    }
}

@Composable
internal fun RoutineEditors(page: RoutinePageState, state: HostUiState, clock: RoutineClock, online: Boolean) {
    val edit = page.editing ?: return
    val base = edit.second
    val enabled = online && !page.busy
    val close = { page.editing = null }
    val save = { change: RoutineChange -> page.save(base, change) }
    when (edit.first) {
        Editor.TIME -> {
            val zone = base.trigger.scheduleZone(page.hostTimeZone, clock.zone)
            val zoneLabel = when (zone.source) {
                RoutineScheduleZone.Source.TASK -> tf("In %@’s time zone.", base.trigger.timeZone.orEmpty())
                RoutineScheduleZone.Source.HOST -> tf("In %@’s time zone.", state.name)
                RoutineScheduleZone.Source.PHONE -> t("In local time.")
            }
            val scheduleClock = remember(clock, zone.id) { clock.copy(zone = zone.id) }
            RoutineTimeSheet(base.schedule, scheduleClock, zoneLabel, online, close) {
                if (it == base.schedule) close() else page.save(base, base.trigger.changeSchedule(it), zone.id)
            }
        }
        Editor.LEVEL -> RoutineLevelSheet(base, page.coordinator, clock.zh, online, close, save, page::grant)
        Editor.PROJECT -> ProjectPickerSheet(state.projects, base.projectPath, clock.zh, {
            if (it == base.projectPath) close() else save(RoutineChange.ProjectPath(it))
        }, close)
        Editor.AGENT -> AgentPickerSheet(state.agents, base.agentId, clock.zh, {
            if (it == base.agentId) close() else save(RoutineChange.Agent(it, emptyList()))
        }, close)
        Editor.MODEL -> {
            val options = ModelOptions(state, resolveRoutineRunner(state, base).routine)
            RoutineEditSheet(t("Model"), online, close, null) {
                @Composable
                fun Choices(list: List<ConfigOption.Choice>, selected: String?, effort: Boolean) {
                    if (list.isEmpty()) return
                    SettingsGroup {
                        list.forEach { choice ->
                            val active = choice.value == selected
                            Setting(choice.name, "", if (active) YuyuIcon.Check else null, enabled, {
                                if (active) close() else save(options.select(choice.value, effort))
                            }, chosen = active)
                        }
                    }
                }
                Choices(options.models, options.model, false)
                options.effort?.let {
                    RoutineSection(it.name.ifBlank { t("Effort") })
                    Choices(it.choices.orEmpty(), options.thought, true)
                }
            }
        }
        Editor.NAME, Editor.PROMPT -> {
            val name = edit.first == Editor.NAME
            val label = t(if (name) "Name" else "Prompt")
            val original = if (name) base.name else base.prompt
            val text = page.drafts[edit.first]?.text ?: original
            val discard = {
                page.drafts.discard(edit.first)
                close()
            }
            val latest = page.routine
            val changed = latest != null && !base.sameSettings(latest)
            val dismissText = {
                if (!page.busy && text != original) {
                    page.app.showToast(t("The change wasn’t saved."))
                }
                close()
            }
            RoutineEditSheet(label, online, dismissText, {
                val trimmed = text.trim()
                when {
                    trimmed == original -> discard()
                    else -> save(if (name) RoutineChange.Name(trimmed) else RoutineChange.Prompt(trimmed))
                }
            }, valid = enabled && text.isNotBlank() && !changed) {
                if (page.busy) {
                    Text(text, style = YuyuType.body, color = Palette.colors.ink)
                    Text(t("Saving…"), color = Palette.colors.ink2)
                } else {
                    LabeledTextField(label, text, { page.drafts.write(edit.first, base, it) }, label,
                        singleLine = name, minHeightDp = if (name) 52 else 160)
                    if (page.drafts[edit.first] != null) {
                        androidx.compose.material3.TextButton(onClick = discard) {
                            Text(t("Discard"), color = Palette.colors.danger)
                        }
                    }
                }
                if (changed && latest != null && !page.busy) {
                    Text(changedRoutineMessage(), color = Palette.colors.danger)
                    Text(t("Current value on the computer"), style = YuyuType.facts, color = Palette.colors.ink2)
                    Text(if (name) latest.name else latest.prompt, color = Palette.colors.ink)
                    androidx.compose.material3.TextButton(enabled = enabled, onClick = {
                        page.drafts.keepMine(edit.first, latest)
                        page.edit(edit.first)
                    }) { Text(t("Keep mine")) }
                }
                page.saveError?.let { Text(it, style = YuyuType.facts, color = Palette.colors.danger) }
            }
        }
        Editor.DELETE -> DeleteRoutineDialog(page, base, clock.zh, enabled, close)
    }
}
