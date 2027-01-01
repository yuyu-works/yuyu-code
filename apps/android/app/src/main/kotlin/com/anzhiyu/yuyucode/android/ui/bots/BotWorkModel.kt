package com.anzhiyu.yuyucode.android.ui.bots

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.ModelLabel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.modelLabel
import com.anzhiyu.yuyucode.android.app.selectableModels
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ModelMenuText
import com.anzhiyu.yuyucode.android.ui.common.ModelWithOrigin
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWorkModel
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.menuAgents

internal fun botWorkModelAgentName(hostState: HostUiState, agentId: String): String =
    hostState.agents.firstOrNull { it.id == agentId }?.name
        ?: hostState.enabledAgents.firstOrNull { it.id == agentId }?.name
        ?: agentId

/** One-line summary for the Bot settings "Dispatched work" row. */
internal fun botWorkModelSummary(hostState: HostUiState, work: BotWorkModel?): String {
    if (work == null) return YuyuStrings.t("Same as main chat")
    val agentName = botWorkModelAgentName(hostState, work.agentId)
    val modelText = hostState.modelLabel(work.agentId, work.model)?.text
    val effortText = work.effort?.trim()
        ?.takeIf { it.isNotEmpty() && !it.equals("default", ignoreCase = true) }
        ?.let { hostState.formatEffortChoiceLabel(work.agentId, work.model, it) ?: it }
    return listOfNotNull(agentName, modelText, effortText).joinToString(" · ")
}

/** Clears `Bot.work` so dispatched work follows the dispatching conversation again. */
internal fun botWorkModelResetChanges(current: BotWorkModel?): BotChanges? =
    if (current == null) null else BotChanges(clearWork = true)

/** Sets `Bot.work` to a specific agent with agent-default model and effort. */
internal fun botWorkModelAgentSelectionChanges(current: BotWorkModel?, agentId: String): BotChanges? =
    if (current?.agentId == agentId) {
        null
    } else {
        BotChanges(work = BotWorkModel(agentId = agentId, model = null, effort = null))
    }

/** Updates `Bot.work.model`, clearing effort when returning to default or unsupported by the new model. */
internal fun botWorkModelModelSelectionChanges(
    current: BotWorkModel,
    model: String?,
    nextEffortOption: ConfigOption?,
): BotChanges? {
    val cleanModel = model?.trim()?.takeIf { it.isNotEmpty() }
    val existingModel = current.model?.trim()?.takeIf { it.isNotEmpty() }
    val existingEffort = current.effort?.trim()?.takeIf { it.isNotEmpty() && !it.equals("default", ignoreCase = true) }
    if (cleanModel == null) {
        if (existingModel == null && existingEffort == null) return null
        return BotChanges(work = BotWorkModel(agentId = current.agentId, model = null, effort = null))
    }
    if (cleanModel == existingModel) return null
    val keptEffort = existingEffort?.takeIf { effort ->
        nextEffortOption?.choices.orEmpty().any { it.value == effort }
    }
    return BotChanges(work = BotWorkModel(agentId = current.agentId, model = cleanModel, effort = keptEffort))
}

/** Updates `Bot.work.effort`, preserving agent and model in the full work payload. */
internal fun botWorkModelEffortSelectionChanges(current: BotWorkModel, effort: String?): BotChanges? {
    val cleanEffort = effort?.trim()?.takeIf { it.isNotEmpty() && !it.equals("default", ignoreCase = true) }
    val existingEffort = current.effort?.trim()?.takeIf { it.isNotEmpty() && !it.equals("default", ignoreCase = true) }
    if (cleanEffort == existingEffort) return null
    val existingModel = current.model?.trim()?.takeIf { it.isNotEmpty() }
    return BotChanges(work = BotWorkModel(agentId = current.agentId, model = existingModel, effort = cleanEffort))
}

/** Picker sheet for a Bot's dispatched-work agent, model, and reasoning effort. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BotWorkModelPickerSheet(
    hostState: HostUiState,
    bot: BotView,
    isOnline: Boolean,
    onUpdate: (BotChanges, String?) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val work = bot.work
    var modelMenuOpen by remember(work?.agentId) { mutableStateOf(false) }
    var effortMenuOpen by remember(work?.agentId, work?.model) { mutableStateOf(false) }

    val availableAgents = remember(hostState.agents) {
        val listed = hostState.agents.menuAgents()
        if (listed.isNotEmpty()) listed else hostState.agents
    }
    val showSavedAgentFallback = work != null && availableAgents.none { it.id == work.agentId }

    val workAgentEntry = remember(hostState.agentOptions, work?.agentId) {
        work?.let { w -> hostState.agentOptions.firstOrNull { it.agentId == w.agentId } }
    }
    val workModelChoices = remember(hostState.agentOptions, hostState.providers, hostState.agentProviders, work?.agentId) {
        work?.let { hostState.selectableModels(it.agentId) }.orEmpty()
    }
    val workEffectiveModelId = work?.model?.takeIf { it.isNotBlank() }
        ?: (workAgentEntry?.config?.firstOrNull { it.category == ConfigOption.Category.MODEL }?.value as? ConfigValue.Text)?.value
    val workEffortOption = remember(hostState.agentOptions, hostState.providers, work?.agentId, workEffectiveModelId) {
        work?.let { hostState.selectableEffortOption(it.agentId, workEffectiveModelId) }
    }
    val workEffortChoices = workEffortOption?.choices.orEmpty()
        .filterNot { it.value.equals("default", ignoreCase = true) }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.app,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .heightIn(max = 640.dp)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 16.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = YuyuStrings.t("Dispatched work (Bot)"),
                    style = YuyuType.navTitle.copy(fontSize = 16.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    modifier = Modifier.weight(1f),
                )
                TextButton(onClick = onDismiss) {
                    Text(
                        text = YuyuStrings.t("Done"),
                        color = colors.control,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }

            BotFormSectionCard(
                footer = YuyuStrings.t("Same as main chat by default. Pick a cheaper one to save."),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable(enabled = isOnline) {
                            botWorkModelResetChanges(work)?.let { onUpdate(it, null) }
                        }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Same as main chat"),
                        style = YuyuType.facts.copy(
                            fontWeight = if (work == null) FontWeight.Medium else FontWeight.Normal,
                        ),
                        color = colors.ink,
                        modifier = Modifier.weight(1f),
                    )
                    if (work == null) {
                        YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control)
                    }
                }

                availableAgents.forEach { agent ->
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    val selected = work?.agentId == agent.id
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(enabled = isOnline) {
                                botWorkModelAgentSelectionChanges(work, agent.id)?.let { onUpdate(it, null) }
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = agent.name,
                            style = YuyuType.facts.copy(
                                fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
                            ),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (selected) {
                            YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control)
                        }
                    }
                }

                if (showSavedAgentFallback && work != null) {
                    HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            text = botWorkModelAgentName(hostState, work.agentId),
                            style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control)
                    }
                }
            }

            if (work != null) {
                BotFormSectionCard {
                    Box {
                        val modelLabel = hostState.modelLabel(work.agentId, work.model)
                            ?: ModelLabel(null, YuyuStrings.t("Agent default"))
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = isOnline && workModelChoices.isNotEmpty()) { modelMenuOpen = true }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Text(text = YuyuStrings.t("Model"), style = YuyuType.facts, color = colors.ink3)
                            Spacer(Modifier.weight(1f))
                            ModelWithOrigin(
                                origin = modelLabel.origin,
                                name = modelLabel.name,
                                nameStyle = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                quietStyle = YuyuType.facts,
                                quietColor = colors.ink3,
                            )
                            if (workModelChoices.isNotEmpty()) {
                                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                            }
                        }
                        DropdownMenu(
                            expanded = modelMenuOpen,
                            onDismissRequest = { modelMenuOpen = false },
                            containerColor = colors.raised,
                        ) {
                            DropdownMenuItem(
                                text = { Text(YuyuStrings.t("Agent default"), style = YuyuType.facts, color = colors.ink) },
                                trailingIcon = if (work.model.isNullOrBlank()) {
                                    { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                } else null,
                                onClick = {
                                    modelMenuOpen = false
                                    botWorkModelModelSelectionChanges(work, model = null, nextEffortOption = null)
                                        ?.let { onUpdate(it, null) }
                                },
                            )
                            workModelChoices.forEach { ch ->
                                DropdownMenuItem(
                                    text = { ModelMenuText(ch) },
                                    trailingIcon = if (ch.value == work.model) {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        modelMenuOpen = false
                                        val nextEffort = hostState.selectableEffortOption(work.agentId, ch.value)
                                        botWorkModelModelSelectionChanges(work, model = ch.value, nextEffortOption = nextEffort)
                                            ?.let { onUpdate(it, null) }
                                    },
                                )
                            }
                        }
                    }

                    if (workEffortChoices.isNotEmpty()) {
                        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                        Box {
                            val effortLabel = hostState.formatEffortChoiceLabel(work.agentId, work.model, work.effort)
                                ?: YuyuStrings.t("Model default")
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable(enabled = isOnline) { effortMenuOpen = true }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text(text = YuyuStrings.t("Reasoning effort"), style = YuyuType.facts, color = colors.ink3)
                                Spacer(Modifier.weight(1f))
                                Text(
                                    text = effortLabel,
                                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink,
                                )
                                YuyuIconView(icon = YuyuIcon.ChevronDown, size = 14.dp, tint = colors.ink3)
                            }
                            DropdownMenu(
                                expanded = effortMenuOpen,
                                onDismissRequest = { effortMenuOpen = false },
                                containerColor = colors.raised,
                            ) {
                                DropdownMenuItem(
                                    text = { Text(YuyuStrings.t("Model default"), style = YuyuType.facts, color = colors.ink) },
                                    trailingIcon = if (work.effort.isNullOrBlank() || work.effort == "default") {
                                        { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                    } else null,
                                    onClick = {
                                        effortMenuOpen = false
                                        botWorkModelEffortSelectionChanges(work, effort = null)
                                            ?.let { onUpdate(it, null) }
                                    },
                                )
                                workEffortChoices.forEach { ch ->
                                    DropdownMenuItem(
                                        text = { Text(ch.name, style = YuyuType.facts, color = colors.ink) },
                                        trailingIcon = if (ch.value == work.effort) {
                                            { YuyuIconView(icon = YuyuIcon.Check, size = 14.dp, tint = colors.control) }
                                        } else null,
                                        onClick = {
                                            effortMenuOpen = false
                                            botWorkModelEffortSelectionChanges(work, effort = ch.value)
                                                ?.let { onUpdate(it, null) }
                                        },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
