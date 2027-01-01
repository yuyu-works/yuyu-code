package com.anzhiyu.yuyucode.android.ui.newsession
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key as compositionKey
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.AppSection
import com.anzhiyu.yuyucode.android.app.HostManagePage
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.formatModelChoiceLabel
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SESSION_CREATE_SCOPE
import com.anzhiyu.yuyucode.android.app.sessionCreateSent
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.TaskRef
import com.anzhiyu.yuyucode.android.theme.AgentMark
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ImageViewerDialog
import com.anzhiyu.yuyucode.android.ui.common.ViewerImage
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.shareImage
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.LazyListKeyUtils
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuTag
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.common.yuyuPressScale
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.composer.AttachmentPickMode
import com.anzhiyu.yuyucode.android.ui.composer.ComposerAttachmentCardsStrip
import com.anzhiyu.yuyucode.android.ui.composer.ComposerBottomBackdrop
import com.anzhiyu.yuyucode.android.ui.composer.ComposerImagePreviewSelection
import com.anzhiyu.yuyucode.android.ui.composer.ComposerModeAndModel
import com.anzhiyu.yuyucode.android.ui.composer.ComposerModeIconButton
import com.anzhiyu.yuyucode.android.ui.composer.ComposerPlusButton
import com.anzhiyu.yuyucode.android.ui.composer.ComposerSendFace
import com.anzhiyu.yuyucode.android.ui.composer.DraftDocuments
import com.anzhiyu.yuyucode.android.ui.composer.HorizontalFitOrCompact
import com.anzhiyu.yuyucode.android.ui.composer.InlineSlashCommandPopup
import com.anzhiyu.yuyucode.android.ui.composer.YuyuGlassComposerTray
import com.anzhiyu.yuyucode.android.ui.composer.MAX_ATTACHMENTS_PER_MESSAGE
import com.anzhiyu.yuyucode.android.ui.composer.MAX_PROMPT_BYTES
import com.anzhiyu.yuyucode.android.ui.composer.ModelComposerPill
import com.anzhiyu.yuyucode.android.ui.composer.ModelPickerSheet
import com.anzhiyu.yuyucode.android.ui.composer.PermissionModeSheet
import com.anzhiyu.yuyucode.android.ui.composer.PluginMentionGroup
import com.anzhiyu.yuyucode.android.ui.composer.PlusSheetActionRow
import com.anzhiyu.yuyucode.android.ui.composer.SendFace
import com.anzhiyu.yuyucode.android.ui.composer.SlashCommandsSheet
import com.anzhiyu.yuyucode.android.ui.composer.SlashTrigger
import com.anzhiyu.yuyucode.android.ui.composer.WrittenNotSent
import com.anzhiyu.yuyucode.android.ui.composer.applySlashCommandSelection
import com.anzhiyu.yuyucode.android.ui.composer.ComposerViewerState
import com.anzhiyu.yuyucode.android.ui.composer.buildCameraUploadRequest
import com.anzhiyu.yuyucode.android.ui.composer.buildComposerViewerState
import com.anzhiyu.yuyucode.android.ui.composer.buildPickedUriUploadRequests
import com.anzhiyu.yuyucode.android.ui.composer.reconcileComposerViewerState
import com.anzhiyu.yuyucode.android.ui.composer.estimatePromptBytes
import com.anzhiyu.yuyucode.android.ui.composer.filterSlashCommands
import com.anzhiyu.yuyucode.android.ui.composer.findActiveSlashTrigger
import com.anzhiyu.yuyucode.android.ui.composer.pickMode
import com.anzhiyu.yuyucode.android.ui.composer.insertVoiceTranscript
import com.anzhiyu.yuyucode.android.ui.composer.programmaticDraftValue
import com.anzhiyu.yuyucode.android.ui.composer.readUriPreviewBytes
import com.anzhiyu.yuyucode.android.ui.composer.rememberCameraAttachmentPicker
import com.anzhiyu.yuyucode.android.ui.composer.rememberMultiAttachmentPickers
import com.anzhiyu.yuyucode.android.ui.projects.ImportSessionsSheet
import com.anzhiyu.yuyucode.android.ui.projects.ProjectFolderBrowserSheet
import com.anzhiyu.yuyucode.android.ui.projects.ProjectRpcActions
import com.anzhiyu.yuyucode.android.voice.VoiceMicButton
import com.anzhiyu.yuyucode.android.voice.VoiceRecordingBar
import com.anzhiyu.yuyucode.android.voice.rememberVoiceInput
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.addAttachment
import com.anzhiyu.yuyucode.kit.client.addProject
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.dismissStar
import com.anzhiyu.yuyucode.kit.client.files
import com.anzhiyu.yuyucode.kit.client.gitBranches
import com.anzhiyu.yuyucode.kit.client.gitStatus
import com.anzhiyu.yuyucode.kit.client.kettuRoles
import com.anzhiyu.yuyucode.kit.client.removeAttachment
import com.anzhiyu.yuyucode.kit.client.searchMentions
import com.anzhiyu.yuyucode.kit.client.star
import com.anzhiyu.yuyucode.kit.client.starOpened
import com.anzhiyu.yuyucode.kit.client.starState
import com.anzhiyu.yuyucode.kit.client.startTask
import com.anzhiyu.yuyucode.kit.client.workflows
import com.anzhiyu.yuyucode.kit.client.worktreeSettings
import com.anzhiyu.yuyucode.kit.model.AgentDefaultProviderChoice
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.BranchList
import com.anzhiyu.yuyucode.kit.model.BranchName
import com.anzhiyu.yuyucode.kit.model.BotPermissionMode
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.GitHubStarState
import com.anzhiyu.yuyucode.kit.model.GitStatus
import com.anzhiyu.yuyucode.kit.model.YuyuRole
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.NewSessionMode
import com.anzhiyu.yuyucode.kit.model.NewSessionPlace
import com.anzhiyu.yuyucode.kit.model.NewSessionWorkspace
import com.anzhiyu.yuyucode.kit.model.NewWorktree
import com.anzhiyu.yuyucode.kit.model.PathFilter
import com.anzhiyu.yuyucode.kit.model.PluginMentionItem
import com.anzhiyu.yuyucode.kit.model.PluginMentionRef
import com.anzhiyu.yuyucode.kit.model.PluginMentionResult
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.ProjectWorktreeSettings
import com.anzhiyu.yuyucode.kit.model.ReturnKeyAction
import com.anzhiyu.yuyucode.kit.model.ReturnKeyModifiers
import com.anzhiyu.yuyucode.kit.model.ReturnKeyPolicy
import com.anzhiyu.yuyucode.kit.model.RoleSuggests
import com.anzhiyu.yuyucode.kit.model.SlashCommand
import com.anzhiyu.yuyucode.kit.model.StepBy
import com.anzhiyu.yuyucode.kit.model.StepPick
import com.anzhiyu.yuyucode.kit.model.TaskStart
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.harnessOf
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.model.modelWords
import com.anzhiyu.yuyucode.kit.model.phoneStepPick
import com.anzhiyu.yuyucode.kit.model.workflowStartOptions
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand

/** Top-level creation mode: single agent Session vs multi-step Workflow task. */
internal enum class ComposeKind { Session, Workflow }

/** Modal sheets opened from New Session. */
internal enum class NewSessionSheetKind {
    None,
    Computer,
    Project,
    FolderBrowser,
    Worktree,
    Agent,
    Attach,
    Commands,
    Mode,
    Model,
}

private fun NewSessionComposerPillsState.usesPermissionSwitch(pick: ConfigValue? = null): Boolean =
    (pick is ConfigValue.Bool || mode?.choices.isNullOrEmpty()) &&
        modelSheetOptions.any { it.category == ConfigOption.Category.MODE && it.isBoolean }

/** The sheet that holds the permission [pick] was for: its switch, or the list of modes. */
internal fun NewSessionComposerPillsState.permissionSheet(pick: ConfigValue? = null): NewSessionSheetKind =
    if (usesPermissionSwitch(pick)) NewSessionSheetKind.Model else NewSessionSheetKind.Mode

private sealed interface NewSessionError {
    val text: String

    data class Message(override val text: String) : NewSessionError

    data class UnavailableMode(val pick: ConfigValue?) : NewSessionError {
        override val text: String
            get() = YuyuStrings.t("The permission mode you chose is unavailable. Choose again.")
    }
}

/**
 * Stable state holder for New Session form selections, async metadata, mentions, and sheets.
 * Keeping mutable fields on a `@Stable` holder avoids monolithic local-variable state inside a
 * single `@Composable` body and simplifies cross-computer state transitions.
 */
@Stable
internal class NewSessionFormState(
    initialHostId: String?,
    initialProjectPath: String?,
    initialNoProject: Boolean,
    initialAgentId: String?,
    initialAccountChoice: SessionAccountChoice?,
    initialDraft: String,
    initialPluginMentions: List<PluginMentionRef>,
    initialDocuments: List<NewSessionDraftDocument>,
    initialMode: NewSessionMode? = null,
) {
    var nowMs by mutableLongStateOf(System.currentTimeMillis())
    var selectedHostId by mutableStateOf(initialHostId)
        private set

    fun settleHost(
        candidate: String?, paired: Set<String>? = null, firstOnline: HostModel? = null,
        target: NewSessionTarget = NewSessionTarget(),
        attachments: NewSessionAttachmentsState = NewSessionAttachmentsState(),
    ) {
        val current = selectedHostId
        if (current == null) {
            selectedHostId = candidate
            return
        }
        if (paired == null || current in paired || firstOnline == null) return
        if (candidate == null || candidate !in paired || target.requiresExplicitHostSwitch) return
        // The opening draft does not track edits or a later manual choice of computer.
        if (draftFieldValue.text.isNotEmpty() || documents.isNotEmpty() || pendingPluginMentions.isNotEmpty() ||
            attachments.isBusy || attachments.isNotEmpty
        ) return
        switchHost(firstOnline, null, null, firstOnline.state.value)
    }

    /** Null only without a computer, or once it is removed. One [saved] but not [visible] now keeps its draft. */
    fun draftPlace(visible: Set<String>, saved: Set<String> = emptySet()): NewSessionPlace? {
        val hostId = selectedHostId?.takeIf { it in visible || it in saved } ?: return null
        return NewSessionPlace(hostId = hostId, projectPath = effectiveProjectPath, noProject = noProject,
            agentId = effectiveAgentId?.takeIf { agentUserSelected }, accountId = accountChoice?.accountId,
            agentNeedsChoice = agentNeedsChoice)
    }

    /** What a reopened page picks up again, or still waits to pick up. */
    fun draftMode(): NewSessionMode? {
        val (optionId, value) = manualMode ?: return keptMode
        return NewSessionMode(selectedHostId ?: return null, effectiveAgentId ?: return null, optionId, value)
    }

    /**
     * Picks the draft's permission again once the computer offers it. It is forgotten on another
     * computer or agent. When what it offers is [settled] without it, or it is full access and that is
     * [verified] before it is picked, the user has to pick again; no other one stands in for it.
     */
    fun restoreMode(
        state: HostUiState?, options: List<ConfigOption>, settled: Boolean, verified: Boolean = false,
    ): Pair<String, ConfigValue>? {
        val kept = keptMode ?: return null
        val agentId = startAgent(state)
        if (submitting || state == null || agentId == null || options.isEmpty()) return null
        val modes = options.filter { it.category == ConfigOption.Category.MODE }
        val offered = modes.firstOrNull { it.id == kept.optionId && it.takes(kept.value) }
        if (offered == null && !settled) return null
        if (state.id != kept.hostId || agentId != kept.agentId) {
            keptMode = null
            return null
        }
        // With no permission left to pick, sending says once that it is gone.
        if (modes.isEmpty()) return null
        keptMode = null
        val choice = offered?.choices?.firstOrNull { ConfigValue.Text(it.value) == kept.value }
        if (offered == null ||
            verified && choice != null && BotPermissionMode.isFullAccess(choice.value, agentId, choice.name)
        ) {
            manualMode = kept.optionId to kept.value
            modeLapsed = true
            return null
        }
        val shown = state.agents.firstOrNull { it.id == agentId } ?: return null
        return if (selectMode(state, shown, kept.optionId, kept.value)) manualMode else null
    }

    /** The draft's own full access, not picked up yet and so not verified either. */
    fun keptFullAccess(options: List<ConfigOption>): Boolean {
        val kept = keptMode ?: return false
        return options.any { option ->
            option.category == ConfigOption.Category.MODE && option.id == kept.optionId &&
                option.choices.orEmpty().any {
                    ConfigValue.Text(it.value) == kept.value &&
                        BotPermissionMode.isFullAccess(it.value, kept.agentId, it.name)
                }
        }
    }

    var noProject by mutableStateOf(initialNoProject)
    var projectNeedsChoice by mutableStateOf(false)
    var projectSwitchNote by mutableStateOf<String?>(null)
    var selectedProjectPath by mutableStateOf(initialProjectPath)

    var agentNeedsChoice by mutableStateOf(false)
    var agentSwitchNote by mutableStateOf<String?>(null)
    var selectedAgentId by mutableStateOf(initialAgentId)
    var accountChoice by mutableStateOf(initialAccountChoice)
        private set
    val agentUserSelected: Boolean get() = accountChoice != null
    // Acknowledging or dropping a prepared option must not change what the user chose.
    var manualMode by mutableStateOf<Pair<String, ConfigValue>?>(null)
        private set
    private var keptMode by mutableStateOf(initialMode)

    /** [manualMode] came back with a draft and has to be picked again by hand. */
    var modeLapsed by mutableStateOf(false)
        private set
    var draftProvider by mutableStateOf<SessionProviderArg?>(null)

    var hostRoles by mutableStateOf<List<YuyuRole>>(emptyList())
    var activeRole by mutableStateOf<YuyuRole?>(null)
    var roleHints by mutableStateOf<RoleSuggests?>(null)

    var latestArtifacts by mutableStateOf<List<NewSessionArtifactItem>>(emptyList())

    var worktree by mutableStateOf(WorktreeChoice())
    var worktreeSettings by mutableStateOf(ProjectWorktreeSettings())
    var branchList by mutableStateOf<BranchList?>(null)
    var gitStatus by mutableStateOf<GitStatus?>(null)
    var loadingBranches by mutableStateOf(false)
    var gitTarget: NewSessionGitTarget? = null

    var composeKind by mutableStateOf(ComposeKind.Session)
    var workflows by mutableStateOf<NewSessionWorkflows?>(null)
    var selectedWorkflowId by mutableStateOf<String?>(null)
    var stepPinsExpanded by mutableStateOf(false)
    val stepPins = mutableStateMapOf<String, StepPick>()

    var draftFieldValue by mutableStateOf(programmaticDraftValue(initialDraft))
    var pendingPluginMentions by mutableStateOf(initialPluginMentions)
    var documents by mutableStateOf(initialDocuments)
    var projectFiles by mutableStateOf<List<String>>(emptyList())
    var loadingProjectFiles by mutableStateOf(false)
    var projectFilesLoadedKey by mutableStateOf<String?>(null)
    var pluginMentionGroups by mutableStateOf<List<PluginMentionGroup>>(emptyList())
    var loadingPluginMentions by mutableStateOf(false)

    var starState by mutableStateOf<GitHubStarState?>(null)
    var starring by mutableStateOf(false)

    var submitting by mutableStateOf(false)
    private var error by mutableStateOf<NewSessionError?>(null)
    var errorText: String?
        get() = error?.text
        set(value) { error = value?.let { NewSessionError.Message(it) } }
    val uploadedAttachments = NewSessionUploadedAttachments()

    var activeSheet by mutableStateOf(NewSessionSheetKind.None)
    var importingProject by mutableStateOf<Project?>(null)
    var bottomTrayHeightPx by mutableIntStateOf(0)

    val effectiveProjectPath: String?
        get() = if (noProject || projectNeedsChoice) null else selectedProjectPath

    val effectiveAgentId: String?
        get() = if (agentNeedsChoice) null else selectedAgentId

    fun startAgent(state: HostUiState?): String? {
        val id = effectiveAgentId ?: return null
        if (state == null) return null
        val resolved = sessionStartAgent(state, id.takeIf { agentUserSelected }, accountChoice)
        return id.takeIf { resolved == id }
    }

    fun resetGitState() {
        worktree = WorktreeChoice()
        worktreeSettings = ProjectWorktreeSettings()
        branchList = null
        gitStatus = null
    }

    fun selectProject(path: String?) {
        if (submitting) return
        val changed = path != effectiveProjectPath
        selectedProjectPath = path
        noProject = path == null
        projectNeedsChoice = false
        projectSwitchNote = null
        if (changed) {
            gitTarget = null
            resetGitState()
        }
    }

    fun selectAgent(status: AgentStatus) {
        if (submitting) return
        if (status.id != selectedAgentId || agentNeedsChoice || accountChoice?.matches(status) == false) {
            manualMode = null
            keptMode = null
            if (error is NewSessionError.UnavailableMode) error = null
            selectedAgentId = status.id
            draftProvider = null
            activeRole = null
            roleHints = null
        }
        accountChoice = SessionAccountChoice(status)
        agentNeedsChoice = false
        agentSwitchNote = null
    }

    fun markAgentUserSelected(agents: List<AgentStatus>) {
        if (agentNeedsChoice || agentUserSelected) return
        agents.firstOrNull { it.id == selectedAgentId }?.let { accountChoice = SessionAccountChoice(it) }
    }

    fun selectMode(state: HostUiState, shown: AgentStatus, key: String, value: ConfigValue): Boolean {
        if (submitting || selectedHostId != state.id || startAgent(state) != shown.id ||
            state.agents.none { shown.sameRegistration(it) }
        ) return false
        markAgentUserSelected(state.agents)
        if (!agentUserSelected) return false
        manualMode = key to value
        modeLapsed = false
        keptMode = null
        if (error is NewSessionError.UnavailableMode) error = null
        return true
    }

    /** The permission picked by hand lapsed or is gone from [mode], so nothing is sent until one is picked. */
    fun modeNeedsChoice(mode: ConfigOption?): Boolean =
        mode != null && manualMode?.let { (id, value) -> modeLapsed || id != mode.id || !mode.takes(value) } == true

    /** Value already confirmed on [mode], or null while the draft still requires a fresh choice. */
    fun confirmedModeValue(mode: ConfigOption): String? =
        mode.stringValue.takeUnless { modeNeedsChoice(mode) }

    fun errorSheet(pills: NewSessionComposerPillsState): NewSessionSheetKind? =
        (error as? NewSessionError.UnavailableMode)?.let { pills.permissionSheet(it.pick) }

    fun showUnavailableMode(pills: NewSessionComposerPillsState) {
        val pick = draftMode()?.value
        val kept = keptMode
        // One the computer never offered has nothing to pick again, so it is asked for only once.
        keptMode = null
        if (pills.usesPermissionSwitch(pick)) {
            // A switch cannot reselect its current value. After the warning, another send accepts it.
            manualMode = null
        } else if (kept != null && pills.mode != null) {
            // Sent before the draft's permission was picked up: nothing goes until one is picked by hand.
            manualMode = kept.optionId to kept.value
            modeLapsed = true
        }
        error = NewSessionError.UnavailableMode(pick)
    }

    fun pickModelOption(
        host: HostModel,
        shown: AgentStatus,
        option: ConfigOption,
        value: ConfigValue,
        controller: NewSessionPreparedSessionController,
        draftEffort: Boolean = false,
    ) {
        if (submitting) return
        if (option.category == ConfigOption.Category.MODE) {
            if (!option.isBoolean || value !is ConfigValue.Bool) return
            if (!selectMode(host.state.value, shown, option.id, value)) return
        } else {
            markAgentUserSelected(host.state.value.agents)
            when (option.category) {
                ConfigOption.Category.MODEL -> roleHints = roleHints?.copy(model = null)
                ConfigOption.Category.THOUGHT_LEVEL -> roleHints = roleHints?.copy(effort = null)
                else -> Unit
            }
        }
        controller.pickOption(host, shown.id, option.id, value, draftEffort)
    }

    fun applyReconciledAgent(reconciled: NewSessionAgentReconciliation) {
        if (reconciled.agentChanged) {
            selectedAgentId = reconciled.agentId
            draftProvider = null
            if (activeRole?.suggests?.agent != null) {
                activeRole = null
                roleHints = null
            }
        }
        if (!reconciled.agentUserSelected) accountChoice = null
    }

    fun selectRole(role: YuyuRole, usableAgents: List<AgentStatus>, order: List<String>) {
        if (submitting) return
        if (activeRole?.ref == role.ref) {
            activeRole = null
            roleHints = null
            return
        }
        val suggested = role.suggests.agent?.let { aid ->
            val candidates = usableAgents.filter {
                it.uninstalled != true && it.cli?.installed?.problem?.kind != "too-old"
            }
            candidates.firstOrNull { it.id == aid }
                ?: candidates.filter { harnessOf(it.id) == aid }.minWithOrNull(
                    compareBy<AgentStatus> { order.indexOf(it.id).takeIf { rank -> rank >= 0 } ?: Int.MAX_VALUE }
                        .thenBy { it.id },
                )
        }
        if (suggested != null) selectAgent(suggested)
        activeRole = role
        roleHints = role.suggests.takeIf { it.agent == null || suggested != null }
    }

    fun switchHost(
        nextHost: HostModel,
        prevHostId: String?,
        prevHostState: HostUiState?,
        nextHostState: HostUiState,
    ) {
        if (submitting || nextHost.id == (prevHostId ?: selectedHostId)) return
        val prevProjPath = if (projectNeedsChoice || noProject) null else selectedProjectPath
        val prevProjName = prevProjPath?.let { p ->
            prevHostState?.projects?.firstOrNull { it.path == p }?.name ?: ProjectRpcActions.folderName(p)
        }
        val prevAid = if (agentNeedsChoice) null else selectedAgentId
        val prevAgentName = prevAid?.let { aid ->
            prevHostState?.agents?.firstOrNull { it.id == aid }?.name ?: aid
        }

        pendingPluginMentions = emptyList()
        documents = emptyList()
        draftProvider = null
        activeRole = null
        roleHints = null
        stepPins.clear()
        stepPinsExpanded = false
        gitTarget = null
        resetGitState()
        uploadedAttachments.discardAll()
        errorText = null

        val resolved = resolveCrossComputerSwitch(
            prevNoProject = noProject,
            prevProjectPath = prevProjPath,
            prevProjectName = prevProjName,
            prevAgentId = prevAid,
            prevAgentName = prevAgentName,
            targetHostName = nextHostState.name,
            targetProjects = nextHostState.projects,
            targetUsableAgents = nextHostState.agents.menuAgents(),
            prevAgentExplicit = agentUserSelected,
            targetDefaultAgentId = nextHostState.newSessionStartingAgentId(),
            targetDisabledAgentIds = nextHostState.disabledAgentIds,
            requireAccountChoice = agentNeedsChoice || (agentUserSelected &&
                (prevHostState == null || sessionStartAgent(prevHostState, prevAid, accountChoice) == null)),
        )
        manualMode = null
        keptMode = null
        selectedHostId = nextHost.id
        selectedProjectPath = resolved.projectPath
        noProject = resolved.noProject
        projectNeedsChoice = resolved.projectNeedsChoice
        projectSwitchNote = resolved.projectSwitchNote
        selectedAgentId = resolved.agentId
        agentNeedsChoice = resolved.agentNeedsChoice
        agentSwitchNote = resolved.agentSwitchNote
        accountChoice = if (resolved.agentUserSelected) {
            nextHostState.agents.firstOrNull { it.id == resolved.agentId }?.let { SessionAccountChoice(it) }
        } else null
    }
}

/**
 * New Session & New Task screen aligned 1:1 with the approved v21 block layout (`g2-new` & iOS PR #222).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewSessionScreen(
    app: AppModel,
    target: NewSessionTarget,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val ui by app.state.collectAsState()
    val drafts = app.newSessionDrafts
    val owner = drafts.accountId
    val originalOwner by rememberSaveable(ui.activeInstance.key, target) { mutableStateOf(owner) }
    var original by rememberSaveable(ui.activeInstance.key, target) { mutableStateOf(true) }
    val useTarget = original && owner == originalOwner
    if (!useTarget) SideEffect { original = false }
    compositionKey(drafts, owner, target) {
        NewSessionEditor(app, if (useTarget) target else NewSessionTarget(), onBack, onNavigate)
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NewSessionEditor(
    app: AppModel,
    target: NewSessionTarget,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val context = LocalContext.current
    val appContext = context.applicationContext
    val haptic = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val ui by app.state.collectAsState()
    val regionSnapshot by app.regionSnapshot.collectAsState()
    val accountStatus by app.account.status.collectAsState()
    val colors = Palette.colors

    val hostStates = ui.hosts.associate { it.id to it.state.collectAsState().value }
    val onlineHosts = remember(ui.hosts, hostStates) {
        ui.hosts.filter { hostStates[it.id]?.effectiveLinkVisual() == HostLinkVisual.Online }
    }

    val drafts = app.newSessionDrafts
    val savedDraftId = rememberSaveable(ui.activeInstance.key, drafts.accountId, target) { mutableStateOf<String?>(null) }
    val opened = remember(drafts, drafts.accountId, target) {
        drafts.open(savedDraftId.value, target).also { savedDraftId.value = it.draft.id }
    }

    val hostFilterAtOpen = remember(opened) { ui.hostFilter }
    val firstOnline = onlineHosts.firstOrNull()
    val candidate = newSessionHostId(
        target, hostStates.keys, ui.visibleHostsInitialized, firstOnline?.id, opened.draft, hostFilterAtOpen,
    )
    val form = remember(opened) {
        val draftPlace = opened.draft.place.takeIf { opened.restored }
        val initHostState = candidate?.let { hostStates[it] }
        val initProjects = initHostState?.projects?.filterNot { it.missing || it.archivedAt != null }.orEmpty()
        val initProjPath = when {
            draftPlace?.noProject == true -> null
            draftPlace?.projectPath != null -> draftPlace.projectPath
            target.noProject -> null
            target.projectPath != null -> target.projectPath
            initProjects.isNotEmpty() -> initProjects.maxByOrNull { it.lastOpenedAt }?.path
            else -> null
        }
        val initNoProj = (draftPlace?.noProject ?: target.noProject) || (initProjPath == null && initHostState?.loaded == true && initProjects.isEmpty())
        val initAgents = initHostState?.agents?.menuAgents().orEmpty()
        val explicitTargetAgent = (draftPlace?.agentId ?: target.agentId)?.trim()?.takeIf { it.isNotEmpty() }
        val selection = reconcileNewSessionAgent(
            currentAgentId = null,
            agentNeedsChoice = false,
            agentUserSelected = false,
            usableAgents = initAgents,
            configuredDefaultAgentId = initHostState?.newSessionStartingAgentId(),
            disabledAgentIds = initHostState?.disabledAgentIds.orEmpty(),
            explicitTargetAgentId = explicitTargetAgent,
        )
        NewSessionFormState(
            initialHostId = candidate,
            initialProjectPath = initProjPath,
            initialNoProject = initNoProj,
            initialAgentId = selection.agentId,
            initialAccountChoice = when {
                !selection.agentUserSelected -> null
                draftPlace?.agentId != null -> SessionAccountChoice(draftPlace.accountId)
                else -> target.initialAccountChoice(initAgents.firstOrNull { it.id == selection.agentId })
            },
            initialDraft = opened.draft.text,
            initialPluginMentions = opened.draft.pluginMentions,
            initialDocuments = opened.draft.documents,
            initialMode = opened.draft.mode,
        ).apply { agentNeedsChoice = draftPlace?.agentNeedsChoice == true }
    }

    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000L)
            form.nowMs = System.currentTimeMillis()
        }
    }

    val attachmentsController = remember(opened) { drafts.attachments(opened.draft.id).also { it.dismissErrors() } }
    val paired = hostStates.keys.takeIf { ui.visibleHostsInitialized }
    LaunchedEffect(form, candidate, paired, firstOnline, form.submitting) {
        form.settleHost(candidate, paired, firstOnline, target, attachmentsController.state.value)
    }
    val selectedHost = ui.hosts.firstOrNull { it.id == form.selectedHostId }
    val selectedHostState = selectedHost?.let { hostStates[it.id] }
    val isOnline = selectedHostState?.effectiveLinkVisual(form.nowMs) == HostLinkVisual.Online
    val effectiveProjectPath = form.effectiveProjectPath
    val usableAgents = remember(selectedHostState?.agents) {
        selectedHostState?.agents?.menuAgents().orEmpty()
    }
    val pickerAgents = remember(selectedHostState?.agents, selectedHostState?.agentOrder) {
        NewSessionAgentGroups(selectedHostState?.agents.orEmpty(), selectedHostState?.agentOrder.orEmpty())
    }
    val effectiveAgentId = form.startAgent(selectedHostState)
    val selectedAgent = remember(usableAgents, effectiveAgentId) {
        usableAgents.firstOrNull { it.id == effectiveAgentId }
    }

    // Reconcile initial/removed project & agent selections
    LaunchedEffect(selectedHost?.id, selectedHostState?.loaded, selectedHostState?.projects) {
        val st = selectedHostState ?: return@LaunchedEffect
        if (!st.loaded || form.projectNeedsChoice || form.noProject) return@LaunchedEffect
        val available = st.projects.filterNot { it.missing || it.archivedAt != null }
        val current = form.selectedProjectPath
        if (current == null) {
            val first = available.maxByOrNull { it.lastOpenedAt }?.path
            if (first != null) form.selectedProjectPath = first else form.noProject = true
        } else if (available.none { it.path == current }) {
            form.selectedProjectPath = available.maxByOrNull { it.lastOpenedAt }?.path
            if (form.selectedProjectPath == null) form.noProject = true
        }
    }
    LaunchedEffect(selectedHost?.id, isOnline, selectedHostState?.hostSettingsLoaded) {
        val h = selectedHost ?: return@LaunchedEffect
        if (isOnline && selectedHostState?.hostSettingsLoaded != true) {
            h.refreshHostSettings()
        }
    }
    LaunchedEffect(
        selectedHost?.id,
        selectedHostState?.loaded,
        form.submitting,
        usableAgents,
        selectedHostState?.defaultAgentId,
        selectedHostState?.defaultAgentUnset,
        selectedHostState?.lastUsedAgentId,
        selectedHostState?.disabledAgentIds,
        form.agentNeedsChoice,
    ) {
        if (form.submitting) return@LaunchedEffect
        val reconciled = reconcileNewSessionAgent(
            currentAgentId = form.selectedAgentId,
            agentNeedsChoice = form.agentNeedsChoice,
            agentUserSelected = form.agentUserSelected,
            usableAgents = usableAgents,
            configuredDefaultAgentId = selectedHostState?.newSessionStartingAgentId(),
            disabledAgentIds = selectedHostState?.disabledAgentIds.orEmpty(),
        )
        if (reconciled.agentChanged || reconciled.agentUserSelected != form.agentUserSelected) {
            form.applyReconciledAgent(reconciled)
        }
    }

    // Roles
    LaunchedEffect(selectedHost?.id, isOnline) {
        val h = selectedHost ?: return@LaunchedEffect
        if (!isOnline) {
            form.hostRoles = emptyList()
            return@LaunchedEffect
        }
        form.hostRoles = runCatching { h.client.kettuRoles() }.getOrDefault(emptyList())
    }

    // Latest artifacts across online hosts
    val onlineHostIdsKey = onlineHosts.joinToString(",") { it.id }
    LaunchedEffect(onlineHostIdsKey) {
        if (onlineHosts.isEmpty()) {
            form.latestArtifacts = emptyList()
            return@LaunchedEffect
        }
        val fetched = coroutineScope {
            onlineHosts.map { host ->
                async {
                    val st = host.state.value
                    runCatching { host.client.artifacts(deleted = false) }
                        .getOrDefault(emptyList())
                        .filter { it.deletedAt == null }
                        .map { art -> NewSessionArtifactItem(host = host, hostState = st, artifact = art) }
                }
            }.awaitAll().flatten()
        }
        form.latestArtifacts = fetched.sortedByDescending { it.artifact.updatedAt }.take(6)
    }

    // Prepared-session lifecycle
    val preparedController = remember(scope) { NewSessionPreparedSessionController(scope) }
    val preparedState by preparedController.state.collectAsState()
    val loginId = remember(selectedAgent) { selectedAgent?.sessionLoginId() }
    val startKey = newSessionStartKey(selectedHost?.id, effectiveAgentId, effectiveProjectPath, loginId)
    val settingsReadFinished = selectedHostState?.settingsReadFinished == true
    LaunchedEffect(selectedHost, startKey, form.accountChoice, isOnline, selectedHostState?.connectionEpoch, settingsReadFinished) {
        preparedController.syncTarget(
            host = selectedHost,
            agentId = effectiveAgentId,
            projectPath = effectiveProjectPath,
            isOnline = isOnline,
            connectionEpoch = selectedHostState?.connectionEpoch ?: 0L,
            loginId = loginId,
            choice = form.accountChoice,
            settingsReadFinished = settingsReadFinished,
        )
    }
    DisposableEffect(preparedController) { onDispose { preparedController.dispose() } }

    val startProvider = remember(
        form.draftProvider,
        effectiveAgentId,
        selectedHostState?.providers,
        selectedHostState?.agentProviders,
    ) {
        val state = selectedHostState
        if (state != null && effectiveAgentId != null) {
            newSessionProvider(form.draftProvider, state, effectiveAgentId)
        } else {
            null
        }
    }
    val hints = form.roleHints.takeIf { form.composeKind == ComposeKind.Session }
    val activeOptions = remember(
        selectedHostState?.prepared,
        selectedHostState?.agentOptions,
        selectedHostState?.providers,
        selectedHostState?.agentProviders,
        startProvider,
        effectiveAgentId,
        preparedState.preparedForKey,
        preparedState.optionPicks,
        preparedState.manualPicks,
        preparedState.targetKey,
        preparedState.draftEffortId,
        startKey,
        hints,
    ) {
        resolveDraftOptions(
            selectedHostState, preparedState, startKey, effectiveAgentId, startProvider, hints,
        ).config
    }
    LaunchedEffect(
        form, selectedHost, effectiveAgentId, activeOptions, isOnline, preparedState.optionsSettled, form.submitting,
    ) {
        val settled = isOnline && preparedController.state.value.optionsSettled
        val verified = app.lock.confirmFullAccess.value
        form.restoreMode(selectedHostState, activeOptions, settled, verified)?.let { (optionId, value) ->
            preparedController.pickOption(selectedHost, effectiveAgentId, optionId, value)
        }
    }

    // Attachment previews and pickers
    val attachmentsState by attachmentsController.state.collectAsState()
    val editorFocusRequester = remember { FocusRequester() }
    var viewingComposerImages by remember(attachmentsController) { mutableStateOf<ComposerViewerState?>(null) }
    LaunchedEffect(
        attachmentsState.items,
        attachmentsState.uploadingItems,
        attachmentsState.previewUris,
        viewingComposerImages,
    ) {
        val open = viewingComposerImages ?: return@LaunchedEffect
        val next = reconcileComposerViewerState(
            current = open,
            attachments = attachmentsState.previewAttachments,
            uploading = attachmentsState.uploadingItems,
            localPreviewUris = attachmentsState.previewUris,
            resolveCompletedAttachment = { localId ->
                attachmentsController.completedAttachmentForUpload(localId)
            },
        )
        if (next != open) {
            viewingComposerImages = next
        }
    }
    LaunchedEffect(opened) {
        if (!opened.restored) attachmentsController.importSharedFiles(target.sharedFiles)
    }
    val stagedItemIds = remember(attachmentsState.items) { attachmentsState.items.map { it.id } }
    LaunchedEffect(stagedItemIds) {
        form.uploadedAttachments.onStagedItemsChanged(stagedItemIds)
    }
    LaunchedEffect(selectedHost?.id) {
        form.uploadedAttachments.onHostChanged(selectedHost?.id)
    }
    DisposableEffect(form) { onDispose { form.uploadedAttachments.dispose() } }

    // Keep the draft with the place it is written for
    val draftText = form.draftFieldValue.text
    val savedHosts by app.knownHostStore.hostsFlow.collectAsState()
    val draftPlace = form.draftPlace(hostStates.keys, savedHosts.mapTo(HashSet()) { it.id })
    val draftMode = form.draftMode()
    val adding = attachmentsState.isBusy || attachmentsState.isNotEmpty
    fun keepDraft() {
        drafts.keep(
            opened.draft.id, target, form.draftFieldValue.text, form.pendingPluginMentions, form.documents, draftPlace, adding,
            draftMode,
        )
    }
    LaunchedEffect(opened, draftText, form.pendingPluginMentions, form.documents, draftPlace, adding, draftMode) {
        keepDraft()
    }
    val saveOnClose by rememberUpdatedState(::keepDraft)
    DisposableEffect(opened) {
        val unregister = drafts.beforeAccountChange { saveOnClose() }
        onDispose {
            unregister()
            if (drafts.accountId == opened.draft.ownerId) saveOnClose()
            drafts.store.flush()
        }
    }

    val attachmentPickers = rememberMultiAttachmentPickers(
        onImagesPicked = { uris ->
            stagePickedUris(uris, AttachmentPickMode.IMAGE, appContext, attachmentsController, form) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            }
        },
        onFilesPicked = { uris ->
            stagePickedUris(uris, AttachmentPickMode.FILE, appContext, attachmentsController, form) {
                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            }
        },
        onLauncherUnavailable = { msg -> attachmentsController.reportError(msg) },
    )
    val cameraPicker = rememberCameraAttachmentPicker(
        onPhotoCaptured = { uri, cleanup ->
            val cur = attachmentsController.state.value
            if (cur.items.size + cur.processing >= MAX_ATTACHMENTS_PER_MESSAGE) {
                cleanup()
                attachmentsController.reportError(
                    YuyuStrings.tf("Up to %lld attachments per message.", MAX_ATTACHMENTS_PER_MESSAGE),
                )
                return@rememberCameraAttachmentPicker
            }
            attachmentsController.addPickedRequests(
                requests = listOf(buildCameraUploadRequest(appContext, uri, cleanup)),
                onAdded = { haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove) },
            )
        },
        onError = { msg -> attachmentsController.reportError(msg) },
    )

    // Slash commands `/`
    val availableSlashCommands = remember(
        selectedHostState?.prepared,
        selectedHostState?.kettuCommands,
        preparedState.preparedForKey,
        startKey,
        effectiveAgentId,
        form.composeKind,
    ) {
        resolveNewSessionSlashCommands(
            prepared = selectedHostState?.prepared,
            preparedForKey = preparedState.preparedForKey,
            expectedKey = startKey,
            agentId = effectiveAgentId,
            kettuCommands = selectedHostState?.kettuCommands.orEmpty(),
            isWorkflowMode = form.composeKind == ComposeKind.Workflow,
        )
    }
    LaunchedEffect(selectedHost?.id, isOnline, form.composeKind) {
        val h = selectedHost ?: return@LaunchedEffect
        if (isOnline && form.composeKind == ComposeKind.Session) h.refreshYuyuCommands()
    }
    val activeSlashTrigger = remember(form.draftFieldValue, availableSlashCommands, form.composeKind) {
        if (form.composeKind != ComposeKind.Session) null
        else findActiveSlashTrigger(form.draftFieldValue, availableSlashCommands)
    }
    val inlineSlashCommands = remember(activeSlashTrigger, availableSlashCommands) {
        val trigger = activeSlashTrigger ?: return@remember emptyList()
        filterSlashCommands(availableSlashCommands, trigger.query, limit = 8)
    }

    // `@` mentions (files + plugin mention sources)
    val pluginMentionSources = selectedHostState?.pluginMentionSources.orEmpty()
    val canMention = form.composeKind == ComposeKind.Session && isOnline &&
        (effectiveProjectPath != null || pluginMentionSources.isNotEmpty())
    val activeAtTrigger = remember(form.draftFieldValue, inlineSlashCommands, canMention) {
        if (!canMention || inlineSlashCommands.isNotEmpty()) null
        else findActiveAtTrigger(form.draftFieldValue)
    }
    val filesScopeKey = "${selectedHost?.id.orEmpty()}|${effectiveProjectPath.orEmpty()}"
    LaunchedEffect(activeAtTrigger != null, filesScopeKey, isOnline) {
        val h = selectedHost ?: return@LaunchedEffect
        val path = effectiveProjectPath ?: return@LaunchedEffect
        if (activeAtTrigger == null || !isOnline || form.projectFilesLoadedKey == filesScopeKey) return@LaunchedEffect
        form.loadingProjectFiles = true
        runCatching { h.client.files(path) }
            .onSuccess { list ->
                form.projectFiles = list.paths
                form.projectFilesLoadedKey = filesScopeKey
            }
        form.loadingProjectFiles = false
    }
    val inlineMentionFiles = remember(activeAtTrigger?.query, form.projectFiles, effectiveProjectPath) {
        val trigger = activeAtTrigger ?: return@remember emptyList()
        if (effectiveProjectPath == null || form.projectFiles.isEmpty()) return@remember emptyList()
        val q = trigger.query.trim()
        if (q.isEmpty()) form.projectFiles.take(8) else PathFilter.filter(q, form.projectFiles, 8).matches.map { it.path }
    }
    LaunchedEffect(activeAtTrigger?.query, selectedHost?.id, pluginMentionSources, isOnline) {
        val h = selectedHost
        val trigger = activeAtTrigger
        if (h == null || trigger == null || !isOnline || pluginMentionSources.isEmpty()) {
            form.pluginMentionGroups = emptyList()
            form.loadingPluginMentions = false
            return@LaunchedEffect
        }
        delay(120L)
        form.loadingPluginMentions = true
        val results = coroutineScope {
            pluginMentionSources.map { (pluginRef, decl) ->
                async {
                    runCatching {
                        h.client.searchMentions(
                            pluginId = pluginRef.pluginId,
                            source = decl.id,
                            query = trigger.query,
                        )
                    }.fold(
                        onSuccess = { res ->
                            when (res) {
                                is PluginMentionResult.Found -> PluginMentionGroup(pluginRef, decl, res.items)
                                is PluginMentionResult.Failed -> PluginMentionGroup(
                                    pluginRef,
                                    decl,
                                    emptyList(),
                                    res.error.detail ?: res.error.code,
                                )
                            }
                        },
                        onFailure = { err -> PluginMentionGroup(pluginRef, decl, emptyList(), err.message) },
                    )
                }
            }.awaitAll()
        }
        form.pluginMentionGroups = results
        form.loadingPluginMentions = false
    }

    LaunchedEffect(form.draftFieldValue.text) {
        val text = form.draftFieldValue.text
        if (form.pendingPluginMentions.isNotEmpty()) {
            form.pendingPluginMentions = form.pendingPluginMentions.filter { text.contains("@${it.word}") }
        }
    }

    // Git metadata & workflows & star state
    LaunchedEffect(selectedHost?.id, effectiveProjectPath, isOnline) {
        val h = selectedHost ?: return@LaunchedEffect
        syncNewSessionGitMetadata(
            host = h,
            projectPath = effectiveProjectPath,
            isOnline = isOnline,
            previousTarget = form.gitTarget,
            onTargetChanged = { form.gitTarget = it },
            resetGitState = { form.resetGitState() },
            onLoadingChanged = { form.loadingBranches = it },
            onWorktreeSettings = { form.worktreeSettings = it },
            onGitStatus = { form.gitStatus = it },
            onBranchList = { form.branchList = it },
            currentWorktree = { form.worktree },
            onWorktree = { form.worktree = it },
        )
    }

    var workflowReloadToken by remember { mutableIntStateOf(0) }
    SyncNewSessionWorkflowsEffect(
        composeKind = form.composeKind,
        selectedHost = selectedHost,
        isOnline = isOnline,
        onlineEpoch = selectedHostState?.onlineEpoch,
        reloadToken = workflowReloadToken,
        currentComposeKind = { form.composeKind },
        currentSelectedHostId = { form.selectedHostId },
        currentWorkflows = { form.workflows },
        currentSelectedWorkflowId = { form.selectedWorkflowId },
        onWorkflows = { form.workflows = it },
        onSelectedWorkflowId = { form.selectedWorkflowId = it },
    )

    LaunchedEffect(selectedHost?.id, isOnline, ui.starDismissed) {
        val h = selectedHost ?: return@LaunchedEffect
        if (ui.starDismissed || !isOnline) return@LaunchedEffect
        runCatching { h.client.starState() }.onSuccess { form.starState = it }
    }

    LaunchedEffect(form.composeKind, selectedHost?.id, effectiveAgentId) {
        form.errorText = null
    }
    LaunchedEffect(preparedState.error) {
        preparedState.error?.let { form.errorText = it }
    }
    LaunchedEffect(form.composeKind) {
        if (form.composeKind == ComposeKind.Workflow && form.activeSheet in setOf(
                NewSessionSheetKind.Attach,
                NewSessionSheetKind.Commands,
                NewSessionSheetKind.Mode,
                NewSessionSheetKind.Model,
            )
        ) {
            form.activeSheet = NewSessionSheetKind.None
        }
    }

    val pillsState = remember(activeOptions, effectiveAgentId, selectedAgent?.name, form.composeKind) {
        resolveNewSessionComposerPills(
            options = activeOptions,
            agentId = effectiveAgentId,
            agentName = selectedAgent?.name,
            includeMode = form.composeKind == ComposeKind.Session,
        )
    }
    val currentWorkflows = remember(form.workflows, selectedHost?.id) {
        form.workflows.forHost(selectedHost?.id)
    }
    val selectedWorkflow = remember(currentWorkflows, form.selectedWorkflowId) {
        currentWorkflows?.entries?.firstOrNull { it.id == form.selectedWorkflowId }
    }
    val selectedProject = remember(selectedHostState?.projects, form.effectiveProjectPath) {
        val path = form.effectiveProjectPath ?: return@remember null
        selectedHostState?.projects?.firstOrNull { it.path == path }
    }
    val inWorktree = remember(
        form.worktree.picked,
        selectedProject?.worktreeDefault,
        selectedHostState?.newSessionWorkspace,
        selectedHost?.id,
        form.effectiveProjectPath,
        form.gitStatus,
    ) {
        val path = form.effectiveProjectPath ?: return@remember false
        val hostId = selectedHost?.id ?: return@remember false
        val wanted = NewSessionWorkspace.inWorktree(
            picked = form.worktree.picked,
            project = selectedProject?.worktreeDefault,
            computer = selectedHostState?.newSessionWorkspace,
            remembered = app.newSessionWorkspaces.remembered(hostId, path),
        )
        startsInWorktree(wanted, form.gitStatus?.takeIf { it.projectPath == path })
    }
    val customFullBranch = remember(form.worktree.customSlug, form.worktreeSettings.branchTemplate) {
        BranchName.named(form.worktree.customSlug.trim().ifEmpty { null }, form.worktreeSettings.branchTemplate)
    }
    val worktreeBranchActive = if (form.composeKind == ComposeKind.Workflow) {
        form.worktree.picked == true
    } else {
        inWorktree
    }
    val branchError = remember(worktreeBranchActive, customFullBranch) {
        if (worktreeBranchActive && customFullBranch != null) BranchName.problem(customFullBranch) else null
    }
    val hasNoUsableAgent = selectedHost != null && isOnline && usableAgents.isEmpty()
    val noAgent = hasNoUsableAgent && form.composeKind == ComposeKind.Session
    val readyToSend = selectedHost?.isOnline == true && !attachmentsState.isBusy &&
        !form.submitting &&
        isOnline &&
        !form.projectNeedsChoice &&
        effectiveAgentId != null &&
        branchError == null &&
        (
            form.composeKind == ComposeKind.Session ||
                (
                    selectedWorkflow != null && effectiveProjectPath != null && attachmentsState.isEmpty &&
                        form.documents.isEmpty()
                    )
            )

    val onSubmit: () -> Unit = {
        val submitted = drafts.submission(opened.draft.id, ::keepDraft)
        submitNewSession(
            scope = scope,
            host = selectedHost,
            isCurrentHost = {
                drafts === app.newSessionDrafts && drafts.accountId == opened.draft.ownerId &&
                    selectedHost != null && app.hostById(selectedHost.id) === selectedHost
            },
            selectedAgent = selectedAgent,
            isOnline = isOnline,
            form = form,
            inWorktree = inWorktree,
            selectedWorkflow = selectedWorkflow,
            customFullBranch = customFullBranch,
            branchError = branchError,
            preparedController = preparedController,
            attachmentsController = attachmentsController,
            verifyFullAccess = app.lock.confirmFullAccess.value,
            onSent = {
                drafts.sent(opened.draft.id, submitted) {
                    form.draftFieldValue = programmaticDraftValue("")
                    form.pendingPluginMentions = emptyList()
                    form.documents = emptyList()
                    form.worktree = form.worktree.copy(picked = null, customSlug = "")
                }
            },
            onNavigate = onNavigate,
        )
    }

    val hazeState = rememberYuyuHazeState()
    val density = LocalDensity.current
    val listBottomPadding = with(density) { form.bottomTrayHeightPx.toDp() } + 14.dp

    CompositionLocalProvider(LocalYuyuHazeState provides hazeState) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .background(colors.app)
                .topSafeInsetPadding(),
        ) {
            // Top bar: circular glass Close + centered Session | Workflow segmented control
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(54.dp)
                    .padding(horizontal = 8.dp),
            ) {
                YuyuGlassIconButton(
                    icon = YuyuIcon.Close,
                    contentDescription = YuyuStrings.t("Close"),
                    onClick = onBack,
                    iconSize = 17.dp,
                    hazeState = null,
                    modifier = Modifier.align(Alignment.CenterStart),
                )
                if (onlineHosts.isNotEmpty()) {
                    YuyuSegmentedControl(
                        options = listOf(
                            ComposeKind.Session to YuyuStrings.t("Session"),
                            ComposeKind.Workflow to YuyuStrings.t("Workflow"),
                        ),
                        selected = form.composeKind,
                        onSelect = { form.composeKind = it },
                        modifier = Modifier
                            .align(Alignment.Center)
                            .widthIn(min = 176.dp, max = 210.dp),
                    )
                } else {
                    Text(
                        text = YuyuStrings.t("New session"),
                        style = YuyuType.navTitle,
                        color = colors.ink,
                        modifier = Modifier.align(Alignment.Center),
                    )
                }
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) {
                NewSessionBodyList(
                    app = app,
                    form = form,
                    goesOn = target.carried != null,
                    hosts = ui.hosts,
                    onlineHosts = onlineHosts,
                    hostStates = hostStates,
                    selectedHost = selectedHost,
                    selectedHostState = selectedHostState,
                    isOnline = isOnline,
                    usableAgents = pickerAgents.usable,
                    allVisibleAgentsCount = pickerAgents.all.size,
                    noAgent = noAgent,
                    inWorktree = inWorktree,
                    customFullBranch = customFullBranch,
                    branchError = branchError,
                    profileName = accountStatus.accountOrNull?.profile?.name,
                    starDismissed = ui.starDismissed,
                    attachmentsEmpty = attachmentsState.isEmpty,
                    regionSnapshot = regionSnapshot,
                    listBottomPadding = listBottomPadding,
                    onSwitchHost = { next ->
                        val nextState = hostStates[next.id] ?: next.state.value
                        form.switchHost(next, selectedHost?.id, selectedHostState, nextState)
                    },
                    onRetryWorkflows = {
                        val h = selectedHost
                        if (h != null && isOnline) {
                            if (form.workflows?.hostId == h.id && form.workflows?.entries == null) {
                                form.workflows = null
                            }
                            workflowReloadToken++
                        }
                    },
                    onBack = onBack,
                    onNavigate = onNavigate,
                    modifier = Modifier
                        .fillMaxSize()
                        .imePadding()
                        .yuyuHazeSource(hazeState),
                )

                NewSessionComposerBar(
                    form = form,
                    keepDraft = ::keepDraft,
                    selectedHost = selectedHost,
                    selectedHostState = selectedHostState,
                    onlineHosts = onlineHosts,
                    isOnline = isOnline,
                    returnToSend = ui.returnToSend,
                    noAgent = hasNoUsableAgent,
                    readyToSend = readyToSend,
                    pillsState = pillsState,
                    modeNeedsChoice = isOnline && preparedState.optionsSettled && form.modeNeedsChoice(pillsState.mode),
                    attachmentsState = attachmentsState,
                    availableSlashCommands = availableSlashCommands,
                    activeSlashTrigger = activeSlashTrigger,
                    inlineSlashCommands = inlineSlashCommands,
                    activeAtTrigger = activeAtTrigger,
                    inlineMentionFiles = inlineMentionFiles,
                    editorFocusRequester = editorFocusRequester,
                    onOpenAttachmentImage = { selection ->
                        viewingComposerImages = buildComposerViewerState(
                            selection = selection,
                            readUriBytes = { uri ->
                                withContext(Dispatchers.IO) { readUriPreviewBytes(appContext, uri) }
                            },
                            readAttachmentBytes = { att ->
                                attachmentsController.readPreviewBytes(att.id)
                            },
                            resolveCompletedAttachment = { localId ->
                                attachmentsController.completedAttachmentForUpload(localId)
                            },
                        )
                    },
                    onRemoveAttachment = { id ->
                        form.errorText = null
                        attachmentsController.remove(id)
                        form.uploadedAttachments.onStagedItemsChanged(
                            attachmentsController.state.value.items.map { it.id },
                        )
                    },
                    onDismissAttachmentErrors = { attachmentsController.dismissErrors() },
                    onRetryPreparing = {
                        form.errorText = null
                        preparedController.retry()
                    }.takeIf { isOnline && preparedState.outOfTime && form.errorText == preparedState.error },
                    asWritten = target.carried != null && draftText.isNotEmpty() && draftText == target.draft,
                    onOpenDocument = { selectedHost?.let { host -> onNavigate(AppRoute.Artifact(host.id, it.id)) } },
                    onSubmit = onSubmit,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .imePadding()
                        .onSizeChanged { form.bottomTrayHeightPx = it.height },
                )
            }
        }
    }

    NewSessionModalSheets(
        app = app,
        scope = scope,
        form = form,
        hosts = ui.hosts,
        hostStates = hostStates,
        selectedHost = selectedHost,
        selectedHostState = selectedHostState,
        selectedProject = selectedProject,
        inWorktree = inWorktree,
        isOnline = isOnline,
        usableAgents = usableAgents,
        pickerAgents = pickerAgents,
        canMention = canMention,
        availableSlashCommands = availableSlashCommands,
        pillsState = pillsState,
        preparedState = preparedState,
        preparedController = preparedController,
        regionSnapshot = regionSnapshot,
        hasCamera = cameraPicker.isAvailable,
        editorFocusRequester = editorFocusRequester,
        onPickImages = { attachmentPickers.pickImages() },
        onTakePhoto = { cameraPicker.capturePhoto() },
        onPickFiles = { attachmentPickers.pickFiles() },
        onNavigate = onNavigate,
    )

    viewingComposerImages?.let { viewer ->
        ImageViewerDialog(
            images = viewer.images,
            startIndex = viewer.startIndex,
            title = YuyuStrings.t("Image"),
            onShare = { bytes, mimeType ->
                scope.launch { shareImage(context, bytes, mimeType) }
            },
            onCurrentImageChange = { imageId ->
                if (imageId != null && viewingComposerImages?.activeImageId != imageId) {
                    viewingComposerImages = viewingComposerImages?.copy(activeImageId = imageId)
                }
            },
            onDismiss = { viewingComposerImages = null },
        )
    }
}

private fun stagePickedUris(
    uris: List<Uri>,
    mode: AttachmentPickMode,
    appContext: android.content.Context,
    attachmentsController: NewSessionAttachmentsController,
    form: NewSessionFormState,
    onAdded: () -> Unit,
) {
    if (uris.isEmpty()) return
    form.errorText = null
    val requests = buildPickedUriUploadRequests(appContext, uris, mode)
    attachmentsController.addPickedRequests(requests = requests, onAdded = onAdded)
}

private const val GIT_STATUS_WAIT_MS = 5_000L

/**
 * What the page says and the send does. Until the folder's status is read, the choice stands. A
 * folder known to have no repository or no commit is worked in as it is.
 */
internal fun startsInWorktree(wanted: Boolean, status: GitStatus?): Boolean =
    wanted && NewSessionWorkspace.base(status) != null

internal suspend fun newSessionWorktree(
    inWorktree: Boolean,
    choice: WorktreeChoice,
    branch: String?,
    knownStatus: GitStatus?,
    readStatus: suspend () -> GitStatus?,
): NewWorktree? {
    if (!inWorktree) return null
    val status = knownStatus ?: withTimeoutOrNull(GIT_STATUS_WAIT_MS) {
        runCatching { readStatus() }
            .onFailure { if (it is CancellationException) throw it }
            .getOrNull()
    }
    val defaultBase = NewSessionWorkspace.base(status) ?: return null
    return NewWorktree(base = choice.base ?: defaultBase, branch = branch)
}

internal fun submitNewSession(
    scope: CoroutineScope,
    host: HostModel?,
    selectedAgent: AgentStatus?,
    isOnline: Boolean,
    form: NewSessionFormState,
    inWorktree: Boolean,
    selectedWorkflow: WorkflowEntry?,
    customFullBranch: String?,
    branchError: String?,
    preparedController: NewSessionPreparedSessionController,
    attachmentsController: NewSessionAttachmentsController,
    onSent: suspend () -> Unit,
    isCurrentHost: () -> Boolean = { true },
    verifyFullAccess: Boolean = false,
    onNavigate: (AppRoute) -> Unit,
) {
    val h = host ?: return
    val submittedField = form.draftFieldValue
    val promptText = submittedField.text.trim()
    val stagedSnapshot = attachmentsController.state.value
    val documents = form.documents
    if ((promptText.isEmpty() && stagedSnapshot.isEmpty && documents.isEmpty()) || stagedSnapshot.isBusy || form.submitting) return
    if (form.composeKind == ComposeKind.Workflow && (stagedSnapshot.isNotEmpty || documents.isNotEmpty())) return
    if (!isOnline || !h.isOnline || !isCurrentHost()) {
        form.errorText = YuyuStrings.t("This computer is offline.")
        return
    }
    if (form.projectNeedsChoice) {
        form.errorText = YuyuStrings.t("Choose a project")
        return
    }
    val agentId = form.effectiveAgentId
    if (agentId == null || selectedAgent == null || selectedAgent.id != agentId) {
        form.errorText = YuyuStrings.t("Choose an agent first.")
        return
    }
    if (branchError != null) {
        form.errorText = YuyuStrings.tf("Invalid branch name: %@", branchError)
        return
    }
    if (form.composeKind == ComposeKind.Session &&
        estimatePromptBytes(promptText, stagedSnapshot.previewAttachments) > MAX_PROMPT_BYTES
    ) {
        form.errorText = YuyuStrings.t("The message is over 20 MB with its attachments. Remove some to send.")
        return
    }

    val submittingHost = form.selectedHostId
    val choice = form.accountChoice
    val submission = SessionSubmission(selectedAgent, choice)
    val epoch = h.state.value.connectionEpoch
    fun submitStop(): NewSessionSubmitStop? = newSessionSubmitStop(
        isOnline = h.isOnline && isCurrentHost(),
        state = h.state.value,
        expectedEpoch = epoch,
        hostId = h.id,
        selectedHostId = form.selectedHostId,
        expectedHostId = submittingHost,
        accountChoice = form.accountChoice,
        expectedChoice = choice,
        effectiveAgentId = form.effectiveAgentId,
        expectedAgentId = agentId,
        submission = submission,
    )
    submitStop()?.let {
        form.errorText = it.message()
        return
    }
    val effectiveProjectPath = form.effectiveProjectPath
    val composeKind = form.composeKind
    val worktreeSnapshot = form.worktree
    val inWorktreeSnapshot = inWorktree
    val gitStatusSnapshot = form.gitStatus?.takeIf { effectiveProjectPath != null && it.projectPath == effectiveProjectPath }
    val pinsSnapshot = form.stepPins.toMap().takeIf { it.isNotEmpty() }
    val pluginRefsSnapshot = form.pendingPluginMentions
    val roleRef = form.activeRole?.ref
    val hints = form.roleHints.takeIf { composeKind == ComposeKind.Session }
    val draftProvider = form.draftProvider

    suspend fun finishSubmission() {
        val attachments = attachmentsController.state.value
        if (form.draftFieldValue === submittedField && form.pendingPluginMentions == pluginRefsSnapshot &&
            form.documents == documents && !attachments.isBusy && attachments.items == stagedSnapshot.items &&
            form.selectedHostId == submittingHost && form.accountChoice === choice &&
            form.effectiveAgentId == agentId && form.effectiveProjectPath == effectiveProjectPath
        ) onSent()
    }

    form.submitting = true
    form.errorText = null
    scope.launch {
        val latestKey = newSessionStartKey(h.id, agentId, effectiveProjectPath, selectedAgent.sessionLoginId())
        val start = preparedController.optionsForStart(h, latestKey, agentId, draftProvider, roleRef, hints)
        if (start == null) {
            form.errorText = YuyuStrings.t("Could not prepare session")
            form.submitting = false
            return@launch
        }
        val (startOpts, candidateId, pickedOpts, usedConfig) = start
        val mode = form.draftMode()?.takeIf { it.agentId == agentId && it.hostId == h.id }
        if (composeKind == ComposeKind.Session && mode != null &&
            (form.modeLapsed || startOpts[mode.optionId] != mode.value || (verifyFullAccess && form.keptFullAccess(usedConfig)))
        ) {
            form.showUnavailableMode(resolveNewSessionComposerPills(usedConfig, agentId, selectedAgent.name))
            form.submitting = false
            return@launch
        }
        val sessionWorktree = if (composeKind == ComposeKind.Session && effectiveProjectPath != null) {
            newSessionWorktree(
                inWorktree = inWorktreeSnapshot,
                choice = worktreeSnapshot,
                branch = customFullBranch,
                knownStatus = gitStatusSnapshot,
                readStatus = { h.client.gitStatus(effectiveProjectPath) },
            )
        } else null
        submitStop()?.let { stop ->
            form.submitting = false
            form.errorText = stop.message()
            return@launch
        }
        val preparedId = candidateId?.takeIf { id ->
            val held = h.state.value.prepared
            held?.agentId == agentId && held.id == id
        }

        if (composeKind == ComposeKind.Workflow) {
            if (selectedWorkflow == null || effectiveProjectPath == null) {
                form.errorText = YuyuStrings.t("Workflow tasks require a project and a workflow.")
                form.submitting = false
                return@launch
            }
            val wt = if (worktreeSnapshot.picked == true && worktreeSnapshot.base != null) {
                TaskStart.Worktree(base = worktreeSnapshot.base, branch = customFullBranch)
            } else null
            val hostState = h.state.value
            val givenConfig = hostState.agentOptions.firstOrNull { it.agentId == agentId }?.startConfig().orEmpty()
            val workflowOpts = workflowStartOptions(
                options = startOpts,
                picked = pickedOpts,
                givenConfig = givenConfig,
                agentId = agentId,
                hostVersion = hostState.version,
                usedConfig = usedConfig,
            )
            val req = TaskStart(
                projectPath = effectiveProjectPath,
                workflowId = selectedWorkflow.id,
                text = promptText,
                agentId = agentId,
                options = workflowOpts,
                pins = pinsSnapshot,
                worktree = wt,
            )
            // Once asked for, its answer is waited for though the page is closed, so what was sent is not kept.
            runCatching {
                withContext(NonCancellable) {
                    submitStop()?.let { error(it.message()) }
                    h.client.startTask(req).also { finishSubmission() }
                }
            }
                .onSuccess { created ->
                    h.refreshAll()
                    form.submitting = false
                    onNavigate(AppRoute.Task(TaskRef(h.id, created.id)))
                }
                .onFailure { err ->
                    form.errorText = err.message ?: YuyuStrings.t("Could not start task")
                    form.submitting = false
                }
        } else {
            val wt = sessionWorktree
            val pendingItems = stagedSnapshot.items
            val effectiveDraftProvider = draftProvider?.takeUnless {
                it is SessionProviderArg.Official && h.isOfficialDisabled(agentId)
            }
            val providerArg = effectiveDraftProvider
                ?: h.defaultProviderView(agentId)?.let { SessionProviderArg.Provider(it) }
            var createAttempted = false
            runCatching {
                createNewSessionOnce(
                    host = h,
                    agentId = agentId,
                    projectPath = effectiveProjectPath,
                    promptText = promptText,
                    documents = documents,
                    pluginMentions = pluginRefsSnapshot,
                    options = startOpts,
                    pickedOptions = pickedOpts,
                    preparedId = preparedId,
                    worktree = wt,
                    pickedWorktreeBase = worktreeSnapshot.base.takeIf { worktreeSnapshot.basePicked },
                    role = roleRef,
                    provider = providerArg,
                    pickedProvider = draftProvider,
                    pendingAttachments = pendingItems,
                    attachmentsController = attachmentsController,
                    uploadedAttachments = form.uploadedAttachments,
                    submitStop = ::submitStop,
                    onCreateAttempt = { createAttempted = true },
                    onCreated = { finishSubmission() },
                )
            }.onSuccess { created ->
                if (preparedId != null && created.id == preparedId) {
                    preparedController.markAdopted(h, created.id)
                }
                h.refreshAll()
                form.submitting = false
                onNavigate(AppRoute.Session(SessionRef(h.id, created.id)))
            }.onFailure { err ->
                form.submitting = false
                if (err is CancellationException) throw err
                form.errorText = (if (createAttempted) h.sendFailureWords(err) else err.message)
                    ?: YuyuStrings.t("Could not create session")
            }
        }
    }
}

internal data class NewSessionGitTarget(
    val hostId: String,
    val projectPath: String,
)

/**
 * Syncs worktree selection and fetched git metadata with `(host.id, projectPath, isOnline)`.
 *
 * Keeps the user's worktree toggle, base branch, and custom branch name untouched while offline
 * on the same host and project so a reconnect retry sends the exact same worktree and `requestId`.
 * Clears git state only when there is no project or when the host or project changes, and on
 * reconnect only updates `worktree.base` when it was not manually picked.
 */
internal suspend fun syncNewSessionGitMetadata(
    host: HostModel,
    projectPath: String?,
    isOnline: Boolean,
    previousTarget: NewSessionGitTarget?,
    onTargetChanged: (NewSessionGitTarget?) -> Unit,
    resetGitState: () -> Unit,
    onLoadingChanged: (Boolean) -> Unit,
    onWorktreeSettings: (ProjectWorktreeSettings) -> Unit,
    onGitStatus: (GitStatus) -> Unit,
    onBranchList: (BranchList) -> Unit,
    currentWorktree: () -> WorktreeChoice,
    onWorktree: (WorktreeChoice) -> Unit,
) {
    if (projectPath == null) {
        onTargetChanged(null)
        resetGitState()
        return
    }
    val nextTarget = NewSessionGitTarget(host.id, projectPath)
    if (previousTarget != null && previousTarget != nextTarget) {
        resetGitState()
    }
    onTargetChanged(nextTarget)
    if (!isOnline) {
        onLoadingChanged(false)
        return
    }
    onLoadingChanged(true)
    var filledBase = false
    try {
        runCatching { host.client.worktreeSettings(projectPath) }
            .onSuccess { onWorktreeSettings(it) }
            .onFailure { if (it is CancellationException) throw it }
        runCatching { host.client.gitStatus(projectPath) }
            .onSuccess { status ->
                onGitStatus(status)
                val base = status.head.branch ?: status.defaultBranch
                val cur = currentWorktree()
                if (base != null && !cur.basePicked) {
                    onWorktree(cur.copy(base = base))
                    filledBase = true
                }
            }
            .onFailure { if (it is CancellationException) throw it }
        runCatching { host.client.gitBranches(projectPath) }
            .onSuccess { list ->
                onBranchList(list)
                val cur = currentWorktree()
                if (!filledBase && !cur.basePicked) {
                    val branch = list.branches.firstOrNull { it.current }?.name
                        ?: list.branches.firstOrNull()?.name
                    if (branch != null) onWorktree(cur.copy(base = branch))
                }
            }
            .onFailure { if (it is CancellationException) throw it }
    } finally {
        onLoadingChanged(false)
    }
}

internal suspend fun createNewSessionOnce(
    host: HostModel,
    agentId: String,
    projectPath: String?,
    promptText: String,
    documents: List<NewSessionDraftDocument> = emptyList(),
    pluginMentions: List<PluginMentionRef> = emptyList(),
    options: Map<String, ConfigValue> = emptyMap(),
    pickedOptions: Map<String, ConfigValue> = emptyMap(),
    preparedId: String? = null,
    worktree: NewWorktree? = null,
    pickedWorktreeBase: String? = null,
    role: String? = null,
    provider: SessionProviderArg? = null,
    pickedProvider: SessionProviderArg? = null,
    pendingAttachments: List<NewSessionPendingAttachment> = emptyList(),
    attachmentsController: NewSessionAttachmentsController? = null,
    uploadedAttachments: NewSessionUploadedAttachments = NewSessionUploadedAttachments(),
    submitStop: () -> NewSessionSubmitStop? = { null },
    onCreateAttempt: () -> Unit = {},
    onCreated: suspend (SessionSummary) -> Unit = {},
): SessionSummary {
    var createAttempted = false
    var sentForCreate: List<String>? = null
    try {
        val uploaded = if (pendingAttachments.isEmpty()) {
            uploadedAttachments.discardAll()
            emptyList()
        } else {
            val controller = requireNotNull(attachmentsController) {
                "attachmentsController is required when pendingAttachments is non-empty"
            }
            uploadedAttachments.resolveForSubmit(
                targetHost = host,
                items = pendingAttachments,
                uploadMissing = { missing ->
                    controller.uploadAll(
                        items = missing,
                        upload = { bytes, mimeType, name, thumb ->
                            submitStop()?.let { error(it.message()) }
                            host.client.addAttachment(bytes = bytes, mimeType = mimeType, name = name, thumb = thumb)
                        },
                        rollback = { attId -> host.client.removeAttachment(attId) },
                    )
                },
            )
        }
        val content = buildList {
            if (promptText.isNotEmpty()) add(UserContent.Text(promptText))
            uploaded.forEach { add(UserContent.Ref(ContentRef.AttachmentRef(it))) }
            documents.forEach { add(UserContent.Ref(ContentRef.Link("kettu://artifact/${it.id}", it.title))) }
            pluginMentions.forEach { add(UserContent.Ref(ContentRef.Plugin(it))) }
        }
        val sent = sessionCreateSent(
            agentId = agentId,
            projectPath = projectPath,
            prompt = content,
            role = role,
            pickedOptions = pickedOptions,
            pickedProvider = pickedProvider,
            worktree = worktree,
            pickedWorktreeBase = pickedWorktreeBase,
        )
        return withContext(NonCancellable) {
            submitStop()?.let { error(it.message()) }
            sentForCreate = sent
            createAttempted = true
            onCreateAttempt()
            host.sendOnce.send(
                place = "new-session",
                to = SESSION_CREATE_SCOPE,
                sent = sent,
                untilAnswered = true,
            ) { requestId ->
                host.client.createSession(
                    agentId = agentId,
                    projectPath = projectPath,
                    options = options,
                    prompt = content,
                    preparedId = preparedId,
                    worktree = worktree,
                    role = role,
                    provider = provider,
                    requestId = requestId,
                )
            }.also { created ->
                uploadedAttachments.markSent()
                onCreated(created)
            }
        }
    } catch (err: Throwable) {
        val stillUnsure = sentForCreate?.let {
            host.sendOnce.isUnsure("new-session", SESSION_CREATE_SCOPE, it)
        } == true
        uploadedAttachments.onSubmitFailure(
            error = err,
            createAttempted = createAttempted,
            keepUnsure = stillUnsure,
        )
        throw err
    }
}

@Composable
private fun NewSessionBodyList(
    app: AppModel,
    form: NewSessionFormState,
    goesOn: Boolean,
    hosts: List<HostModel>,
    onlineHosts: List<HostModel>,
    hostStates: Map<String, HostUiState>,
    selectedHost: HostModel?,
    selectedHostState: HostUiState?,
    isOnline: Boolean,
    usableAgents: List<AgentStatus>,
    allVisibleAgentsCount: Int,
    noAgent: Boolean,
    inWorktree: Boolean,
    customFullBranch: String?,
    branchError: String?,
    profileName: String?,
    starDismissed: Boolean,
    attachmentsEmpty: Boolean,
    regionSnapshot: RelayRegionService.Snapshot,
    listBottomPadding: Dp,
    onSwitchHost: (HostModel) -> Unit,
    onRetryWorkflows: () -> Unit,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val draft = form.draftFieldValue.text

    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(top = 4.dp, bottom = listBottomPadding),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        if (form.composeKind == ComposeKind.Session) {
            item(key = "hero") {
                if (goesOn) {
                    Text(
                        text = YuyuStrings.t("Carry on with the results"),
                        style = YuyuType.hello.copy(fontSize = 24.sp),
                        color = colors.ink,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 24.dp, vertical = 28.dp)
                            .semantics { heading() },
                    )
                } else {
                    NewSessionHero(
                        hosts = hosts,
                        hostStates = hostStates,
                        profileName = profileName,
                        nowMs = form.nowMs,
                    )
                }
            }
        }

        if (onlineHosts.isEmpty()) {
            item(key = "no_host") {
                NewSessionNoHostCard(
                    pairedHosts = hosts,
                    hostStates = hostStates,
                    regionSnapshot = regionSnapshot,
                    relayMain = app.regions.main,
                    nowMs = form.nowMs,
                    onAddComputer = { onNavigate(AppRoute.AddComputer) },
                )
            }
        } else {
            if (form.composeKind == ComposeKind.Session && draft.isBlank()) {
                item(key = "pick_up") {
                    NewSessionPickUpRow(
                        hosts = hosts,
                        hostStates = hostStates,
                        nowMs = form.nowMs,
                        onOpenSession = { hid, sid -> onNavigate(AppRoute.Session(SessionRef(hid, sid))) },
                    )
                }
                if (form.latestArtifacts.isNotEmpty()) {
                    item(key = "latest_artifacts") {
                        NewSessionLatestArtifactsRow(
                            artifacts = form.latestArtifacts,
                            nowMs = form.nowMs,
                            onOpenArtifact = { hid, artId -> onNavigate(AppRoute.Artifact(hid, artId)) },
                            onViewAll = {
                                app.setSection(AppSection.Artifacts)
                                onBack()
                            },
                        )
                    }
                }
            }

            if (hosts.size > 1 || selectedHost == null) {
                item(key = "computer_block") {
                    NewSessionComputerBlock(
                        pairedHosts = hosts,
                        hostStates = hostStates,
                        selectedHostId = selectedHost?.id,
                        onSelectHost = onSwitchHost,
                        onOpenAllComputers = { form.activeSheet = NewSessionSheetKind.Computer },
                    )
                }
            }

            if (selectedHost == null || selectedHostState == null) return@LazyColumn
            item(key = "project_block") {
                NewSessionProjectBlock(
                    hostState = selectedHostState,
                    projectPath = form.effectiveProjectPath,
                    noProject = form.noProject,
                    projectNeedsChoice = form.projectNeedsChoice,
                    workflowMode = form.composeKind == ComposeKind.Workflow,
                    gitStatus = form.gitStatus,
                    inWorktree = inWorktree,
                    worktreeBase = form.worktree.base,
                    customFullBranch = customFullBranch,
                    branchError = branchError,
                    switchNote = form.projectSwitchNote,
                    onOpenProject = { form.activeSheet = NewSessionSheetKind.Project },
                    // A session being started keeps the place it was sent with.
                    onOpenWorktree = { if (!form.submitting) form.activeSheet = NewSessionSheetKind.Worktree },
                )
            }

            if (form.composeKind == ComposeKind.Session) {
                if (noAgent) {
                    item(key = "agent_guide") {
                        NewSessionAgentGuideCard(
                            host = selectedHost,
                            hostState = selectedHostState,
                            onOpenAgentDetail = { aid -> onNavigate(AppRoute.AgentDetail(selectedHost.id, aid)) },
                            onOpenManageAgents = {
                                onNavigate(AppRoute.HostManage(selectedHost.id, HostManagePage.Harnesses))
                            },
                        )
                    }
                } else {
                    item(key = "agent_block") {
                        NewSessionAgentBlock(
                            hostState = selectedHostState,
                            usableAgents = usableAgents,
                            allVisibleAgentsCount = allVisibleAgentsCount,
                            selectedAgentId = form.startAgent(selectedHostState),
                            agentNeedsChoice = form.agentNeedsChoice,
                            activeRole = form.activeRole,
                            hasRoles = form.hostRoles.isNotEmpty(),
                            switchNote = form.agentSwitchNote,
                            onSelectAgent = { form.selectAgent(it) },
                            onSignInAgent = { status ->
                                onNavigate(AppRoute.AgentDetail(selectedHost.id, status.id))
                            },
                            onOpenAllAgents = { form.activeSheet = NewSessionSheetKind.Agent },
                        )
                    }
                }
            } else {
                if (form.effectiveProjectPath == null) {
                    item(key = "wf_need_project") {
                        Text(
                            text = YuyuStrings.t("Choose a project above to run a workflow."),
                            style = YuyuType.facts,
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 20.dp),
                        )
                    }
                } else {
                    item(key = "workflow_section") {
                        WorkflowTaskConfigSection(
                            host = selectedHost,
                            hostUi = selectedHostState,
                            isOnline = isOnline,
                            workflows = form.workflows.forHost(selectedHost.id),
                            selectedWorkflowId = form.selectedWorkflowId,
                            onSelectWorkflow = { form.selectedWorkflowId = it },
                            onRetryWorkflows = onRetryWorkflows,
                            agents = usableAgents,
                            pinsExpanded = form.stepPinsExpanded,
                            onTogglePins = { form.stepPinsExpanded = !form.stepPinsExpanded },
                            stepPins = form.stepPins,
                            onNavigateMarketplace = {
                                onNavigate(
                                    AppRoute.Marketplace(
                                        selectedHost.id,
                                        MarketTabKind.Discover,
                                        initialFilter = "workflows",
                                    ),
                                )
                            },
                        )
                    }
                }
                val switchNote = form.agentSwitchNote
                if (!switchNote.isNullOrBlank()) {
                    item(key = "wf_agent_switch_note") {
                        Text(
                            text = switchNote,
                            style = YuyuType.facts.copy(fontSize = 12.5.sp),
                            color = colors.ink3,
                            modifier = Modifier.padding(horizontal = 20.dp),
                        )
                    }
                }
            }

            val shouldShowStar = form.composeKind == ComposeKind.Session &&
                !starDismissed &&
                draft.isBlank() &&
                attachmentsEmpty &&
                form.starState != null &&
                form.starState?.starred == false
            if (shouldShowStar) {
                item(key = "star_card") {
                    GitHubStarPromptCard(
                        starring = form.starring,
                        canStarViaGh = form.starState?.gh == true,
                        onStar = {
                            form.starring = true
                            scope.launch {
                                if (form.starState?.gh == true) {
                                    runCatching { selectedHost.client.star() }
                                        .onSuccess {
                                            form.starState = GitHubStarState(gh = true, starred = true)
                                            app.dismissStar()
                                            app.showToast(YuyuStrings.t("Thank you for starring Kettu!"))
                                        }
                                        .onFailure {
                                            if (openExternalUrl(context, YuyuBrand.REPOSITORY_URL, inAppTab = true)) {
                                                runCatching { selectedHost.client.starOpened() }
                                            }
                                        }
                                } else {
                                    if (openExternalUrl(context, YuyuBrand.REPOSITORY_URL, inAppTab = true)) {
                                        runCatching { selectedHost.client.starOpened() }
                                    }
                                    app.dismissStar()
                                }
                                form.starring = false
                            }
                        },
                        onDismiss = {
                            app.dismissStar()
                            scope.launch { runCatching { selectedHost.client.dismissStar() } }
                        },
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun NewSessionComposerBar(
    form: NewSessionFormState,
    keepDraft: () -> Unit,
    selectedHost: HostModel?,
    selectedHostState: HostUiState?,
    onlineHosts: List<HostModel>,
    isOnline: Boolean,
    returnToSend: Boolean,
    noAgent: Boolean,
    readyToSend: Boolean,
    pillsState: NewSessionComposerPillsState,
    modeNeedsChoice: Boolean,
    attachmentsState: NewSessionAttachmentsState,
    availableSlashCommands: List<SlashCommand>,
    activeSlashTrigger: SlashTrigger?,
    inlineSlashCommands: List<SlashCommand>,
    activeAtTrigger: AtMentionTrigger?,
    inlineMentionFiles: List<String>,
    editorFocusRequester: FocusRequester,
    onOpenAttachmentImage: ((ComposerImagePreviewSelection) -> Unit)? = null,
    onRemoveAttachment: (String) -> Unit,
    onDismissAttachmentErrors: () -> Unit,
    onRetryPreparing: (() -> Unit)?,
    /** The draft is still what the app wrote for the user to send. */
    asWritten: Boolean,
    onOpenDocument: (NewSessionDraftDocument) -> Unit,
    onSubmit: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val draft = form.draftFieldValue.text
    val effectiveAgentId = form.effectiveAgentId
    val canSend = readyToSend && (draft.isNotBlank() || attachmentsState.isNotEmpty || form.documents.isNotEmpty())
    val voice = compositionKey(form, selectedHost, form.composeKind, form.effectiveProjectPath, effectiveAgentId) {
        rememberVoiceInput(
            selectedHost?.app, isSample = selectedHost?.channel is FixtureChannel,
            draftHostOnline = isOnline, draftHost = selectedHost,
        ) { text, send ->
            form.draftFieldValue = insertVoiceTranscript(form.draftFieldValue, text) ?: return@rememberVoiceInput
            form.errorText = null
            // A departing page will not recompose to run its draft effect again.
            if (send && readyToSend) onSubmit() else keepDraft()
        }
    }

    ComposerBottomBackdrop(
        modifier = modifier,
        fadeHeight = 16.dp,
        surfaceColor = colors.app,
        applyBottomInsets = true,
    ) {
        if (!isOnline && form.selectedHostId != null) {
            Text(
                text = selectedHostState?.name?.takeIf { it.isNotBlank() && it != form.selectedHostId }
                    ?.let { YuyuStrings.tf("%@ is offline.", it) }
                    ?: YuyuStrings.t("Choose a computer"),
                style = YuyuType.facts,
                color = colors.primaryInk,
                modifier = Modifier.fillMaxWidth().clickable { form.activeSheet = NewSessionSheetKind.Computer }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            )
        } else if (form.agentUserSelected && selectedHostState?.loaded == true && !selectedHostState.changingAccount &&
            selectedHostState.settingsReadFinished && form.startAgent(selectedHostState) == null
        ) {
            Text(
                text = YuyuStrings.t("This account is unavailable. Choose another account."),
                style = YuyuType.facts,
                color = colors.primaryInk,
                modifier = Modifier.fillMaxWidth().clickable { form.activeSheet = NewSessionSheetKind.Agent }
                    .padding(horizontal = 16.dp, vertical = 10.dp),
            )
        }
        form.errorText?.takeIf { it.isNotBlank() }?.let { err ->
            val action = form.errorSheet(pillsState)?.let { sheet ->
                Modifier.clickable { form.activeSheet = sheet }
            } ?: Modifier
            Row(
                modifier = action
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(colors.dangerTint)
                    .border(0.5.dp, colors.dangerBorder, RoundedCornerShape(10.dp))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.AlertCircle, size = 15.dp, tint = colors.dangerStrong)
                SelectionContainer(modifier = Modifier.weight(1f)) {
                    Text(text = err, style = YuyuType.facts, color = colors.dangerStrong)
                }
                if (onRetryPreparing != null) {
                    YuyuButton(
                        text = YuyuStrings.t("Retry"),
                        style = YuyuButtonStyle.Subtle,
                        compact = true,
                        onClick = onRetryPreparing,
                    )
                }
            }
        }

        selectedHostState?.slowNotice?.takeIf { form.submitting }?.let { notice ->
            Text(
                text = notice,
                style = YuyuType.facts,
                color = colors.ink3,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
            )
        }

        if (form.composeKind == ComposeKind.Workflow && (attachmentsState.isNotEmpty || form.documents.isNotEmpty())) {
            Text(
                text = YuyuStrings.t("A task takes text only: remove the attachments to send it."),
                style = YuyuType.facts,
                color = colors.ink3,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
            )
        }

        AnimatedVisibility(
            visible = inlineSlashCommands.isNotEmpty(),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            InlineSlashCommandPopup(
                commands = inlineSlashCommands,
                onPick = { cmd ->
                    form.draftFieldValue = applySlashCommandSelection(
                        current = form.draftFieldValue,
                        chosen = cmd,
                        availableCommands = availableSlashCommands,
                        trigger = activeSlashTrigger,
                    )
                    form.errorText = null
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                },
            )
        }

        val showMentionPopup = activeAtTrigger != null &&
            inlineSlashCommands.isEmpty() &&
            (
                inlineMentionFiles.isNotEmpty() ||
                    form.pluginMentionGroups.any { it.items.isNotEmpty() || !it.failure.isNullOrBlank() } ||
                    form.loadingProjectFiles ||
                    form.loadingPluginMentions
                )
        AnimatedVisibility(
            visible = showMentionPopup,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            NewSessionMentionPopup(
                files = inlineMentionFiles,
                pluginGroups = form.pluginMentionGroups,
                loading = form.loadingProjectFiles || form.loadingPluginMentions,
                onPickFile = { path ->
                    form.draftFieldValue = applyAtMentionSelection(
                        current = form.draftFieldValue,
                        token = path,
                        trigger = activeAtTrigger,
                    )
                    form.errorText = null
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                },
                onPickPlugin = { group, item ->
                    val ref = group.toRef(item)
                    form.draftFieldValue = applyAtMentionSelection(
                        current = form.draftFieldValue,
                        token = ref.word,
                        trigger = activeAtTrigger,
                    )
                    form.pendingPluginMentions = (form.pendingPluginMentions + ref).distinctBy {
                        "${it.pluginId}:${it.source}:${it.item}"
                    }
                    form.errorText = null
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                },
            )
        }

        YuyuGlassComposerTray(
            modifier = Modifier
                .padding(top = 4.dp)
                .alpha(if (onlineHosts.isEmpty()) 0.45f else 1f),
            footer = if (asWritten) {
                {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 34.dp)
                            .padding(horizontal = 18.dp),
                        contentAlignment = Alignment.CenterEnd,
                    ) {
                        WrittenNotSent()
                    }
                }
            } else {
                null
            },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 8.dp, end = 8.dp, top = 12.dp, bottom = 5.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                ComposerAttachmentCardsStrip(
                    attachments = attachmentsState.previewAttachments,
                    uploadingCount = attachmentsState.processing,
                    errors = attachmentsState.errors,
                    onRemoveAttachment = onRemoveAttachment,
                    onDismissErrors = onDismissAttachmentErrors,
                    uploadingAttachments = attachmentsState.uploadingItems,
                    localPreviewUris = attachmentsState.previewUris,
                    onOpenImage = onOpenAttachmentImage,
                    modifier = Modifier.padding(horizontal = 4.dp),
                )

                if (form.documents.isNotEmpty()) {
                    DraftDocuments(
                        documents = form.documents,
                        onOpen = onOpenDocument,
                        onRemove = { gone -> form.documents = form.documents.filterNot { it.id == gone.id } },
                    )
                }

                if (form.pendingPluginMentions.isNotEmpty()) {
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        items(
                            items = form.pendingPluginMentions,
                            key = { "${it.pluginId}:${it.source}:${it.item}" },
                        ) { ref ->
                            Row(
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .background(colors.controlTint)
                                    .border(0.5.dp, colors.control.copy(alpha = 0.3f), CircleShape)
                                    .padding(horizontal = 9.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                YuyuIconView(icon = YuyuIcon.At, size = 11.dp, tint = colors.control)
                                Text(
                                    text = ref.name.ifBlank { ref.word },
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.control,
                                    maxLines = 1,
                                )
                                Box(
                                    modifier = Modifier
                                        .size(16.dp)
                                        .clip(CircleShape)
                                        .clickable {
                                            form.pendingPluginMentions = form.pendingPluginMentions.filterNot {
                                                it.pluginId == ref.pluginId &&
                                                    it.source == ref.source &&
                                                    it.item == ref.item
                                            }
                                        },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    YuyuIconView(icon = YuyuIcon.Close, size = 10.dp, tint = colors.control)
                                }
                            }
                        }
                    }
                }

                if (voice.active) {
                    VoiceRecordingBar(voice, canSend = readyToSend)
                    return@Column
                }

                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp)
                        .heightIn(min = 38.dp, max = 140.dp),
                ) {
                    if (draft.isEmpty()) {
                        Text(
                            text = if (form.composeKind == ComposeKind.Workflow) {
                                YuyuStrings.t("Describe the requirement for this workflow…")
                            } else {
                                YuyuStrings.t("Describe a task…")
                            },
                            style = YuyuType.body,
                            color = colors.faint,
                        )
                    }
                    BasicTextField(
                        value = form.draftFieldValue,
                        onValueChange = {
                            form.draftFieldValue = it
                            form.errorText = null
                        },
                        enabled = onlineHosts.isNotEmpty(),
                        textStyle = YuyuType.body.copy(color = colors.ink),
                        cursorBrush = SolidColor(colors.control),
                        maxLines = 6,
                        keyboardOptions = KeyboardOptions(
                            imeAction = if (returnToSend) ImeAction.Send else ImeAction.Default,
                        ),
                        keyboardActions = KeyboardActions(
                            onSend = {
                                if (returnToSend && canSend) {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onSubmit()
                                }
                            },
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .focusRequester(editorFocusRequester)
                            .onPreviewKeyEvent { keyEvent ->
                                if (keyEvent.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                                if (keyEvent.key != Key.Enter && keyEvent.key != Key.NumPadEnter) {
                                    return@onPreviewKeyEvent false
                                }
                                val action = ReturnKeyPolicy.resolveHardwareReturn(
                                    returnToSend = returnToSend,
                                    hasSubmitHandler = canSend,
                                    isComposing = form.draftFieldValue.composition != null,
                                    modifiers = ReturnKeyModifiers(
                                        shift = keyEvent.isShiftPressed,
                                        alt = keyEvent.isAltPressed,
                                        meta = keyEvent.isMetaPressed,
                                        ctrl = keyEvent.isCtrlPressed,
                                    ),
                                )
                                if (action == ReturnKeyAction.SUBMIT) {
                                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onSubmit()
                                    true
                                } else {
                                    false
                                }
                            },
                    )
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (form.composeKind == ComposeKind.Session) {
                        ComposerPlusButton(
                            contentDescription = YuyuStrings.t("Add attachments"),
                            enabled = !form.submitting && isOnline,
                            onClick = {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                form.activeSheet = NewSessionSheetKind.Attach
                            },
                        )
                    } else {
                        Spacer(Modifier.width(4.dp))
                    }

                    val agentOfficialDisabled = effectiveAgentId != null &&
                        selectedHostState?.isOfficialDisabled(effectiveAgentId) == true
                    val agentBoundProviders = if (effectiveAgentId != null) {
                        selectedHostState?.boundProviders(effectiveAgentId).orEmpty()
                    } else {
                        emptyList()
                    }
                    val showModelPill = effectiveAgentId != null && (
                        pillsState.model != null ||
                            (form.composeKind == ComposeKind.Session && (agentBoundProviders.isNotEmpty() || agentOfficialDisabled))
                        )
                    ComposerModeAndModel(
                        modifier = Modifier.weight(1f),
                        mode = { showLabel ->
                            if (modeNeedsChoice) {
                                Text(
                                    text = YuyuStrings.t("Choose permission"),
                                    style = YuyuType.buttonSmall.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                                    color = colors.control,
                                    maxLines = 1,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable(enabled = !form.submitting) { form.activeSheet = NewSessionSheetKind.Mode }
                                        .padding(horizontal = 8.dp, vertical = 6.dp),
                                )
                            } else pillsState.mode?.let { modePill ->
                                ComposerModeIconButton(
                                    agentId = effectiveAgentId,
                                    option = modePill,
                                    open = form.activeSheet == NewSessionSheetKind.Mode,
                                    enabled = !form.submitting && isOnline,
                                    showShortLabel = showLabel,
                                    onClick = { form.activeSheet = NewSessionSheetKind.Mode },
                                )
                            }
                        },
                        model = { compact ->
                            when {
                                form.agentNeedsChoice ||
                                    (selectedHostState?.settingsReadFailed == true && !form.agentUserSelected &&
                                        form.startAgent(selectedHostState) == null) -> {
                                    Text(
                                        text = YuyuStrings.t("Choose agent"),
                                        style = YuyuType.buttonSmall.copy(fontSize = 14.sp, fontWeight = FontWeight.Medium),
                                        color = colors.control,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(8.dp))
                                            .clickable { form.activeSheet = NewSessionSheetKind.Agent }
                                            .padding(horizontal = 8.dp, vertical = 6.dp),
                                    )
                                }
                                noAgent -> {
                                    Text(
                                        text = YuyuStrings.t("No agent"),
                                        style = YuyuType.buttonSmall,
                                        color = colors.faint,
                                        modifier = Modifier.padding(horizontal = 8.dp),
                                    )
                                }
                                showModelPill -> {
                                    val activeNewProv = selectedHostState?.let {
                                        newSessionProvider(form.draftProvider, it, effectiveAgentId!!)
                                    }
                                    val display = resolveNewSessionModelDisplay(
                                        hostState = selectedHostState,
                                        agentId = effectiveAgentId!!,
                                        options = pillsState.modelSheetOptions,
                                        provider = activeNewProv,
                                        pillsState = pillsState,
                                    )
                                    ModelComposerPill(
                                        agentId = display.agentId,
                                        modelName = display.modelName,
                                        origin = display.origin,
                                        activeSpeed = display.activeSpeed,
                                        effortLabel = display.effortLabel,
                                        ultracodeOn = display.ultracodeOn,
                                        compactSpeed = compact,
                                        online = isOnline,
                                        open = form.activeSheet == NewSessionSheetKind.Model,
                                        enabled = !form.submitting && isOnline,
                                        onClick = { form.activeSheet = NewSessionSheetKind.Model },
                                    )
                                }
                            }
                        },
                    )

                    VoiceMicButton(voice, enabled = !form.submitting && isOnline)

                    val sendLabel = if (form.composeKind == ComposeKind.Workflow) {
                        YuyuStrings.t("Start task")
                    } else {
                        YuyuStrings.t("Start session")
                    }
                    val sendInteraction = remember { MutableInteractionSource() }
                    Box(
                        modifier = Modifier
                            .size(width = 40.dp, height = 40.dp)
                            .semantics {
                                contentDescription = sendLabel
                                role = Role.Button
                            }
                            .clip(CircleShape)
                            .clickable(
                                interactionSource = sendInteraction,
                                indication = null,
                                enabled = canSend,
                            ) {
                                haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                onSubmit()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        if (form.submitting) {
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .clip(CircleShape)
                                    .background(colors.inkFill),
                                contentAlignment = Alignment.Center,
                            ) {
                                DotMatrix(size = 14.dp, color = colors.onFill, animated = true)
                            }
                        } else {
                            ComposerSendFace(
                                face = if (canSend) SendFace.Send else SendFace.Idle,
                                modifier = Modifier.yuyuPressScale(
                                    pressedScale = 0.90f,
                                    enabled = canSend,
                                    interactionSource = sendInteraction,
                                ),
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NewSessionModalSheets(
    app: AppModel,
    scope: CoroutineScope,
    form: NewSessionFormState,
    hosts: List<HostModel>,
    hostStates: Map<String, HostUiState>,
    selectedHost: HostModel?,
    selectedHostState: HostUiState?,
    selectedProject: Project?,
    inWorktree: Boolean,
    isOnline: Boolean,
    usableAgents: List<AgentStatus>,
    pickerAgents: NewSessionAgentGroups,
    canMention: Boolean,
    availableSlashCommands: List<SlashCommand>,
    pillsState: NewSessionComposerPillsState,
    preparedState: NewSessionPreparedState,
    preparedController: NewSessionPreparedSessionController,
    regionSnapshot: RelayRegionService.Snapshot,
    hasCamera: Boolean,
    editorFocusRequester: FocusRequester,
    onPickImages: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    val colors = Palette.colors
    val haptic = LocalHapticFeedback.current
    val currentPills by rememberUpdatedState(pillsState)
    val dismissSheet = { form.activeSheet = NewSessionSheetKind.None }

    when (form.activeSheet) {
        NewSessionSheetKind.None -> Unit
        NewSessionSheetKind.Computer -> {
            NewSessionComputerSheet(
                pairedHosts = hosts,
                hostStates = hostStates,
                selectedHostId = selectedHost?.id,
                regionSnapshot = regionSnapshot,
                relayMain = app.regions.main,
                nowMs = form.nowMs,
                onSelect = { next ->
                    val nextState = hostStates[next.id] ?: next.state.value
                    form.switchHost(next, selectedHost?.id, selectedHostState, nextState)
                },
                onDismiss = dismissSheet,
            )
        }
        NewSessionSheetKind.Project -> {
            if (selectedHost != null && selectedHostState != null) {
                NewSessionProjectSheet(
                    hostState = selectedHostState,
                    selectedPath = form.effectiveProjectPath,
                    noProject = form.noProject,
                    projectNeedsChoice = form.projectNeedsChoice,
                    allowNoProject = form.composeKind == ComposeKind.Session,
                    canBrowseHost = isOnline,
                    onSelect = { form.selectProject(it) },
                    onOpenFolder = { form.activeSheet = NewSessionSheetKind.FolderBrowser },
                    onImportSessions = {
                        val targetProj = form.effectiveProjectPath?.let { p ->
                            selectedHostState.projects.firstOrNull { it.path == p }
                        } ?: selectedHostState.projects.firstOrNull { !it.missing && it.archivedAt == null }
                        form.activeSheet = NewSessionSheetKind.None
                        form.importingProject = targetProj
                    },
                    onDismiss = dismissSheet,
                )
            }
        }
        NewSessionSheetKind.FolderBrowser -> {
            if (selectedHost != null && selectedHostState != null) {
                val h = selectedHost
                ProjectFolderBrowserSheet(
                    host = h,
                    actionLabel = YuyuStrings.t("Open"),
                    verbLabel = YuyuStrings.t("Opens"),
                    note = YuyuStrings.tf(
                        "The project stays on %@ and is not copied to this device; the agent reads and writes it there.",
                        selectedHostState.name,
                    ),
                    onDismiss = dismissSheet,
                    onChoose = { pickedPath ->
                        val added = h.client.addProject(pickedPath)
                        form.selectProject(added.path)
                        scope.launch { h.refreshAll() }
                    },
                )
            }
        }
        NewSessionSheetKind.Worktree -> {
            val path = form.effectiveProjectPath
            if (selectedHost != null && path != null) {
                ModalBottomSheet(
                    onDismissRequest = dismissSheet,
                    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
                    containerColor = colors.card,
                ) {
                    val sheetInWorktree = if (form.composeKind == ComposeKind.Workflow) {
                        form.worktree.picked == true
                    } else {
                        inWorktree
                    }
                    NewSessionWorktreeSheetContent(
                        choice = form.worktree,
                        inWorktree = sheetInWorktree,
                        settings = form.worktreeSettings,
                        branchList = form.branchList,
                        gitStatus = form.gitStatus,
                        loading = form.loadingBranches,
                        onChange = { next ->
                            val prevPicked = form.worktree.picked
                            form.worktree = next
                            if (form.composeKind == ComposeKind.Session &&
                                next.picked != null &&
                                next.picked != prevPicked &&
                                NewSessionWorkspace.keepsPick(
                                    project = selectedProject?.worktreeDefault,
                                    computer = selectedHostState?.newSessionWorkspace,
                                )
                            ) {
                                app.newSessionWorkspaces.keep(selectedHost.id, path, next.picked)
                            }
                        },
                        onOpenWorktreeSettings = {
                            dismissSheet()
                            onNavigate(AppRoute.ProjectWorktreeSettings(selectedHost.id, path))
                        },
                        onDone = dismissSheet,
                    )
                }
            }
        }
        NewSessionSheetKind.Agent -> {
            if (selectedHost != null && selectedHostState != null) {
                NewSessionAgentSheet(
                    groups = pickerAgents,
                    host = selectedHost,
                    hostState = selectedHostState,
                    selectedAgentId = form.startAgent(selectedHostState),
                    agentNeedsChoice = form.agentNeedsChoice,
                    roles = if (form.composeKind == ComposeKind.Session) form.hostRoles else emptyList(),
                    activeRoleRef = if (form.composeKind == ComposeKind.Session) form.activeRole?.ref else null,
                    onSelectAgent = { form.selectAgent(it) },
                    onSelectRole = {
                        if (!form.agentNeedsChoice && (!form.agentUserSelected || form.startAgent(selectedHostState) != null)) {
                            form.selectRole(it, usableAgents, selectedHostState.agentOrder)
                        }
                    },
                    onSignIn = { status -> onNavigate(AppRoute.AgentDetail(selectedHost.id, status.id)) },
                    onOpenAgentDetail = { status -> onNavigate(AppRoute.AgentDetail(selectedHost.id, status.id)) },
                    onManageAgents = { onNavigate(AppRoute.HostManage(selectedHost.id, HostManagePage.Harnesses)) },
                    onDismiss = dismissSheet,
                )
            }
        }
        NewSessionSheetKind.Attach -> {
            NewSessionAttachmentSheet(
                hasCamera = hasCamera,
                canMention = canMention,
                hasCommands = availableSlashCommands.isNotEmpty(),
                onPickImages = {
                    dismissSheet()
                    onPickImages()
                },
                onTakePhoto = {
                    dismissSheet()
                    onTakePhoto()
                },
                onPickFiles = {
                    dismissSheet()
                    onPickFiles()
                },
                onInsertMention = {
                    dismissSheet()
                    val cur = form.draftFieldValue
                    val caret = cur.selection.end.coerceIn(0, cur.text.length)
                    val before = cur.text.substring(0, caret)
                    val after = cur.text.substring(caret)
                    val sep = if (before.isEmpty() || before.last().isWhitespace()) "" else " "
                    form.draftFieldValue = programmaticDraftValue("$before$sep@$after", cursor = before.length + sep.length + 1)
                    runCatching { editorFocusRequester.requestFocus() }
                },
                onOpenCommands = {
                    selectedHost?.takeIf { isOnline }?.let { h ->
                        scope.launch { h.refreshYuyuCommands() }
                    }
                    form.activeSheet = NewSessionSheetKind.Commands
                },
                onSwitchToWorkflow = {
                    dismissSheet()
                    form.composeKind = ComposeKind.Workflow
                },
                onDismiss = dismissSheet,
            )
        }
        NewSessionSheetKind.Commands -> {
            SlashCommandsSheet(
                commands = availableSlashCommands,
                onPick = { cmd ->
                    form.draftFieldValue = applySlashCommandSelection(
                        current = form.draftFieldValue,
                        chosen = cmd,
                        availableCommands = availableSlashCommands,
                    )
                    form.errorText = null
                    dismissSheet()
                    haptic.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    runCatching { editorFocusRequester.requestFocus() }
                },
                onDismiss = dismissSheet,
            )
        }
        NewSessionSheetKind.Mode -> {
            val modeOption = pillsState.mode
            PermissionModeSheet(
                agentId = form.effectiveAgentId,
                option = modeOption,
                running = false,
                footerNote = if (modeOption?.choices.isNullOrEmpty()) {
                    YuyuStrings.t("No permission modes are available right now.")
                } else null,
                onSelect = select@{ chosen ->
                    val host = selectedHost ?: return@select
                    val shown = usableAgents.firstOrNull { it.id == form.effectiveAgentId } ?: return@select
                    val option = modeOption ?: return@select
                    val choice = option.choices.orEmpty().firstOrNull { it.value == chosen } ?: return@select
                    scope.pickMode(app.lock, shown.id, choice, form.confirmedModeValue(option)) {
                        val value = ConfigValue.Text(chosen)
                        if (app.hostById(host.id) === host && currentPills.mode == option &&
                            form.selectMode(host.state.value, shown, option.id, value)
                        ) {
                            preparedController.pickOption(host, shown.id, option.id, value)
                        }
                    }
                },
                onDismiss = dismissSheet,
            )
        }
        NewSessionSheetKind.Model -> {
            val aid = form.startAgent(selectedHostState)
            val sheetOfficialDisabled = aid != null && selectedHostState?.isOfficialDisabled(aid) == true
            val sheetHasBoundProviders = aid != null && selectedHostState?.boundProviders(aid).orEmpty().isNotEmpty()
            if (selectedHost != null && aid != null &&
                (pillsState.modelSheetOptions.isNotEmpty() || sheetHasBoundProviders || sheetOfficialDisabled)
            ) {
                val activeNewProv = selectedHostState?.let { newSessionProvider(form.draftProvider, it, aid) }
                ModelPickerSheet(
                    newSessionAgents = pickerAgents.usable,
                    agentId = aid,
                    host = selectedHost,
                    options = pillsState.modelSheetOptions,
                    running = false,
                    isOnline = isOnline,
                    loading = preparedState.isRefreshingOptions,
                    activeProvider = activeNewProv,
                    baseProvider = activeNewProv,
                    hasTurns = false,
                    onPickProvider = pickProvider@{ selection ->
                        if (form.submitting) return@pickProvider
                        val officialDisabled = selectedHost.isOfficialDisabled(aid)
                        if (selection.provider != null || !officialDisabled) {
                            form.markAgentUserSelected(usableAgents)
                            val nextArg = if (selection.provider != null) {
                                SessionProviderArg.Provider(
                                    SessionProviderView(
                                        providerId = selection.provider.id,
                                        model = selection.modelId,
                                        protocol = selection.protocol,
                                    ),
                                )
                            } else {
                                SessionProviderArg.Official
                            }
                            form.roleHints = form.roleHints?.copy(model = null)
                            form.draftProvider = nextArg
                            // Ahead of the model: the prepared session lists its account's models only once on it.
                            preparedController.setProvider(selectedHost, nextArg)
                            val agentCfg = selectedHost.agentProviderConfig(aid)
                            if (selection.provider != null) {
                                if (agentCfg.bindings.any { it.providerId == selection.provider.id }) {
                                    selectedHost.rememberAgentModelSelection(
                                        aid,
                                        AgentDefaultProviderChoice.provider(selection.provider.id, selection.modelId),
                                    )
                                }
                            } else {
                                val modelOpt = pillsState.modelSheetOptions
                                    .firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
                                if (modelOpt != null) {
                                    preparedController.pickOption(
                                        selectedHost,
                                        aid,
                                        modelOpt.id,
                                        ConfigValue.Text(selection.modelId),
                                    )
                                }
                                if (!officialDisabled && (agentCfg.defaultSelection?.isProvider == true || agentCfg.bindings.isNotEmpty())) {
                                    selectedHost.rememberAgentModelSelection(
                                        aid,
                                        AgentDefaultProviderChoice.official(selection.modelId),
                                    )
                                }
                            }
                        }
                    },
                    onSetOption = setOption@{ optId, value ->
                        val opt = pillsState.modelSheetOptions.firstOrNull { it.id == optId } ?: return@setOption
                        val shown = usableAgents.firstOrNull { it.id == aid } ?: return@setOption
                        if (app.hostById(selectedHost.id) !== selectedHost || opt !in currentPills.modelSheetOptions) return@setOption
                        val draftEffort = opt.category == ConfigOption.Category.THOUGHT_LEVEL &&
                            form.composeKind == ComposeKind.Session && form.roleHints?.model != null && activeNewProv == null
                        form.pickModelOption(selectedHost, shown, opt, value, preparedController, draftEffort)
                    },
                    onSwitchAgent = { nextAgentId ->
                        usableAgents.firstOrNull { it.id == nextAgentId }?.let { form.selectAgent(it) }
                        dismissSheet()
                    },
                    onDismiss = dismissSheet,
                )
            }
        }
    }

    form.importingProject?.let { proj ->
        val h = selectedHost
        if (h != null) {
            ImportSessionsSheet(
                host = h,
                project = proj,
                onDismiss = { form.importingProject = null },
                onImported = { count ->
                    app.showToast(YuyuStrings.tf("Imported %d sessions", count))
                },
            )
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NewSessionAttachmentSheet(
    hasCamera: Boolean,
    canMention: Boolean,
    hasCommands: Boolean,
    onPickImages: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickFiles: () -> Unit,
    onInsertMention: () -> Unit,
    onOpenCommands: () -> Unit,
    onSwitchToWorkflow: () -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.raised,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 14.dp)
                .padding(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = YuyuStrings.t("Add to message"),
                style = YuyuType.section,
                color = colors.ink3,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            )
            PlusSheetActionRow(
                icon = YuyuIcon.Image,
                title = YuyuStrings.t("Photo library"),
                subtitle = YuyuStrings.t("Attach photos from this device"),
                onClick = onPickImages,
            )
            if (hasCamera) {
                PlusSheetActionRow(
                    icon = YuyuIcon.Camera,
                    title = YuyuStrings.t("Take photo"),
                    subtitle = YuyuStrings.t("Capture a new photo with the camera"),
                    onClick = onTakePhoto,
                )
            }
            PlusSheetActionRow(
                icon = YuyuIcon.Attach,
                title = YuyuStrings.t("Choose files"),
                subtitle = YuyuStrings.t("Upload files to the host"),
                onClick = onPickFiles,
            )
            if (canMention || hasCommands) {
                HorizontalDivider(
                    thickness = 0.5.dp,
                    color = colors.lineSubtle,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }
            if (canMention) {
                PlusSheetActionRow(
                    icon = YuyuIcon.At,
                    title = YuyuStrings.t("Mention"),
                    subtitle = YuyuStrings.t("Reference project files or plugin items"),
                    onClick = onInsertMention,
                )
            }
            if (hasCommands) {
                PlusSheetActionRow(
                    icon = YuyuIcon.Slash,
                    title = YuyuStrings.t("Slash commands"),
                    subtitle = YuyuStrings.t("Browse available session commands"),
                    onClick = onOpenCommands,
                )
            }
            HorizontalDivider(
                thickness = 0.5.dp,
                color = colors.lineSubtle,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            )
            PlusSheetActionRow(
                icon = YuyuIcon.Workflow,
                title = YuyuStrings.t("Workflow"),
                subtitle = YuyuStrings.t("Run a multi-step task on a new worktree"),
                onClick = onSwitchToWorkflow,
            )
        }
    }
}

internal fun workflowStepDefaultChipLabel(
    workflowPin: StepPick?,
    agents: List<AgentStatus>,
    formatModel: (agentId: String, model: String?) -> String?,
    autoLabel: String,
): String {
    if (workflowPin == null) return autoLabel
    val agentName = agents.firstOrNull { it.id == workflowPin.agentId }?.name ?: workflowPin.agentId
    val modelLabel = workflowPin.model?.takeIf { it.isNotBlank() }?.let { formatModel(workflowPin.agentId, it) ?: it }
    return modelWords(agentName, modelLabel)
}

internal fun newSessionStepPin(agentId: String, workflowPin: StepPick?): StepPick =
    phoneStepPick(StepPick(agentId = agentId), own = null, workflow = workflowPin)
        ?: StepPick(agentId = agentId)

@Composable
internal fun WorkflowTaskConfigSection(
    host: HostModel?,
    hostUi: HostUiState?,
    isOnline: Boolean,
    workflows: NewSessionWorkflows?,
    selectedWorkflowId: String?,
    onSelectWorkflow: (String) -> Unit,
    onRetryWorkflows: () -> Unit,
    agents: List<AgentStatus>,
    pinsExpanded: Boolean,
    onTogglePins: () -> Unit,
    stepPins: MutableMap<String, StepPick>,
    onNavigateMarketplace: () -> Unit,
) {
    val colors = Palette.colors
    val entries = workflows?.entries
    val selectedEntry = entries?.firstOrNull { it.id == selectedWorkflowId }
    val agentSteps = selectedEntry?.workflow?.steps?.filter { it.by == StepBy.AGENT }.orEmpty()

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = YuyuStrings.t("Workflow"),
            style = YuyuType.section.copy(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink3,
            modifier = Modifier.padding(horizontal = 2.dp),
        )

        if (workflows == null && !isOnline) {
            val hostName = hostUi?.name?.takeIf { it.isNotBlank() }
                ?: host?.state?.value?.name?.takeIf { it.isNotBlank() }
            Text(
                text = if (hostName != null) YuyuStrings.tf("%@ is offline", hostName) else YuyuStrings.t("Offline"),
                style = YuyuType.facts,
                color = colors.ink3,
                modifier = Modifier.padding(vertical = 8.dp, horizontal = 2.dp),
            )
        } else if (workflows == null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(vertical = 8.dp),
            ) {
                DotMatrix(size = 13.dp, color = colors.ink3, animated = true)
                Text(text = YuyuStrings.t("Loading workflows…"), style = YuyuType.facts, color = colors.ink3)
            }
        } else if (entries == null) {
            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = YuyuStrings.t("Couldn't read the workflows"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                val problem = workflows.problem
                if (!problem.isNullOrBlank()) {
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = problem,
                        style = YuyuType.facts,
                        color = colors.ink3,
                    )
                }
                Spacer(Modifier.height(12.dp))
                YuyuButton(
                    text = YuyuStrings.t("Try again"),
                    style = YuyuButtonStyle.Subtle,
                    enabled = isOnline,
                    onClick = onRetryWorkflows,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        } else if (entries.isEmpty()) {
            YuyuCard(modifier = Modifier.fillMaxWidth()) {
                Text(
                    text = YuyuStrings.t("No workflows installed yet"),
                    style = YuyuType.rowTitle,
                    color = colors.ink,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = YuyuStrings.t("Install a workflow from Marketplace to run multi-step tasks."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
                if (host != null) {
                    Spacer(Modifier.height(12.dp))
                    YuyuButton(
                        text = YuyuStrings.t("Browse Marketplace"),
                        icon = YuyuIcon.Marketplace,
                        onClick = onNavigateMarketplace,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                entries.forEach { entry ->
                    val active = entry.id == selectedWorkflowId
                    val (wfName, wfDesc) = entry.workflow?.text() ?: (entry.name to "")
                    YuyuCard(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onSelectWorkflow(entry.id) },
                        backgroundColor = if (active) colors.controlTint else colors.card,
                        borderColor = if (active) colors.control else colors.line,
                        padding = PaddingValues(12.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            YuyuIconView(
                                icon = YuyuIcon.Workflow,
                                size = 18.dp,
                                tint = if (active) colors.control else colors.ink2,
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Text(text = wfName, style = YuyuType.rowTitle, color = colors.ink)
                                if (wfDesc.isNotBlank()) {
                                    Text(
                                        text = wfDesc,
                                        style = YuyuType.facts,
                                        color = colors.ink3,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            YuyuTag(
                                text = YuyuStrings.tf("%lld steps", entry.workflow?.steps?.size ?: 0),
                                color = colors.ink2,
                                background = colors.subtle,
                            )
                        }
                    }
                }
            }

            if (agentSteps.isNotEmpty() && agents.isNotEmpty()) {
                YuyuCard(modifier = Modifier.fillMaxWidth(), padding = PaddingValues(0.dp)) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable(onClick = onTogglePins)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = YuyuStrings.t("Who does each step"),
                            style = YuyuType.rowTitle,
                            color = colors.ink,
                            modifier = Modifier.weight(1f),
                        )
                        val pinnedCount = agentSteps.count { stepPins.containsKey(it.id) || selectedEntry?.pins?.containsKey(it.id) == true }
                        Text(
                            text = if (pinnedCount == 0) YuyuStrings.t("Auto") else YuyuStrings.tf("%lld pinned", pinnedCount),
                            style = YuyuType.facts,
                            color = if (pinnedCount == 0) colors.violet else colors.control,
                        )
                        YuyuIconView(
                            icon = if (pinsExpanded) YuyuIcon.ChevronUp else YuyuIcon.ChevronDown,
                            size = 15.dp,
                            tint = colors.faint,
                        )
                    }
                    AnimatedVisibility(visible = pinsExpanded) {
                        Column(
                            modifier = Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
                            agentSteps.forEach { step ->
                                val picked = stepPins[step.id]
                                val workflowPin = selectedEntry?.pins?.get(step.id)
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    Text(text = step.name, style = YuyuType.buttonSmall, color = colors.ink)
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                        item(key = "auto:${step.id}") {
                                            val isDefault = picked == null
                                            val pinnedAgent = workflowPin?.let { pin -> agents.firstOrNull { it.id == pin.agentId } }
                                            val defaultLabel = workflowStepDefaultChipLabel(
                                                workflowPin = workflowPin,
                                                agents = agents,
                                                formatModel = { agId, model -> hostUi?.formatModelChoiceLabel(agId, model) },
                                                autoLabel = YuyuStrings.t("Auto"),
                                            )
                                            Row(
                                                modifier = Modifier
                                                    .clip(CircleShape)
                                                    .background(if (isDefault) colors.violetTint else colors.subtle)
                                                    .border(0.5.dp, if (isDefault) colors.violet else colors.line, CircleShape)
                                                    .clickable { stepPins.remove(step.id) }
                                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(if (workflowPin != null) 5.dp else 4.dp),
                                            ) {
                                                if (workflowPin != null) {
                                                    AgentMark(
                                                        agentId = workflowPin.agentId,
                                                        size = 14.dp,
                                                        color = pinnedAgent?.color,
                                                        dotRingColor = if (isDefault) {
                                                            colors.violetTint.compositeOver(colors.card)
                                                        } else {
                                                            colors.subtle
                                                        },
                                                    )
                                                } else {
                                                    YuyuIconView(icon = YuyuIcon.Sparkles, size = 12.dp, tint = colors.violet)
                                                }
                                                Text(
                                                    text = defaultLabel,
                                                    style = YuyuType.pill,
                                                    color = if (isDefault) colors.violet else colors.ink2,
                                                )
                                            }
                                        }
                                        items(
                                            LazyListKeyUtils.deduplicateByKey(agents) { it.id },
                                            key = { "agent:${step.id}:${it.id}" },
                                        ) { agent ->
                                            val isChosen = picked?.agentId == agent.id
                                            Row(
                                                modifier = Modifier
                                                    .clip(CircleShape)
                                                    .background(if (isChosen) colors.controlTint else colors.subtle)
                                                    .border(0.5.dp, if (isChosen) colors.control else colors.line, CircleShape)
                                                    .clickable { stepPins[step.id] = newSessionStepPin(agent.id, workflowPin) }
                                                    .padding(horizontal = 10.dp, vertical = 5.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                                            ) {
                                                AgentMark(
                                                    agentId = agent.id,
                                                    size = 14.dp,
                                                    color = agent.color,
                                                    dotRingColor = if (isChosen) {
                                                        colors.controlTint.compositeOver(colors.card)
                                                    } else {
                                                        colors.subtle
                                                    },
                                                )
                                                Text(
                                                    text = agent.name,
                                                    style = YuyuType.pill,
                                                    color = if (isChosen) colors.control else colors.ink,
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
        }
    }
}

@Composable
private fun GitHubStarPromptCard(
    starring: Boolean,
    canStarViaGh: Boolean,
    onStar: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = Palette.colors
    YuyuCard(modifier = modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.Top,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(colors.warningTint),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.StarFill, size = 18.dp, tint = colors.limitWarn)
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(text = YuyuStrings.t("Enjoying Kettu?"), style = YuyuType.rowTitle, color = colors.ink)
                Text(
                    text = YuyuStrings.t("A star on GitHub helps others discover the project."),
                    style = YuyuType.facts,
                    color = colors.ink3,
                )
            }
            Box(
                modifier = Modifier
                    .size(26.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onDismiss),
                contentAlignment = Alignment.Center,
            ) {
                YuyuIconView(icon = YuyuIcon.Close, size = 14.dp, tint = colors.faint)
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            YuyuButton(
                text = if (starring) YuyuStrings.t("Starring…") else if (canStarViaGh) YuyuStrings.t("Star on GitHub") else YuyuStrings.t("Open GitHub"),
                icon = YuyuIcon.Github,
                compact = true,
                enabled = !starring,
                onClick = onStar,
            )
            YuyuButton(
                text = YuyuStrings.t("Not now"),
                style = YuyuButtonStyle.Ghost,
                compact = true,
                onClick = onDismiss,
            )
        }
    }
}
