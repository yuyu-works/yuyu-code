package com.anzhiyu.yuyucode.android.ui.bots
import com.anzhiyu.yuyucode.android.app.serverCacheDir
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.session.shownWaitingTitle
import com.anzhiyu.yuyucode.android.ui.common.AnnounceItemByItself
import com.anzhiyu.yuyucode.android.ui.common.AnswerPause
import com.anzhiyu.yuyucode.android.ui.common.AnswerPauseScope
import com.anzhiyu.yuyucode.android.ui.common.AnswerableItem
import com.anzhiyu.yuyucode.android.ui.common.dropsPausedTaps
import com.anzhiyu.yuyucode.android.ui.common.topSafeInsetPadding

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.botWorkReplyRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionModel
import com.anzhiyu.yuyucode.android.app.BotDraftRoute
import com.anzhiyu.yuyucode.android.app.agentBtw
import com.anzhiyu.yuyucode.android.app.botSideChat
import com.anzhiyu.yuyucode.android.app.sendBotDraft
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.MarketTabKind
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.SessionPanelKind
import com.anzhiyu.yuyucode.android.app.shouldApplyDeferredNavigation
import java.util.concurrent.atomic.AtomicBoolean
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.botEffortPicks
import com.anzhiyu.yuyucode.android.app.draftWithQuote
import com.anzhiyu.yuyucode.android.app.failureWords
import com.anzhiyu.yuyucode.android.app.modelOrigin
import com.anzhiyu.yuyucode.android.app.resolveBotActiveModelLabel
import com.anzhiyu.yuyucode.android.app.resolveBotComposerOptions
import com.anzhiyu.yuyucode.android.app.resolveBotModeOption
import com.anzhiyu.yuyucode.android.app.resolvePendingSwitchOptions
import com.anzhiyu.yuyucode.android.share.PendingBotShareState
import com.anzhiyu.yuyucode.android.ui.common.AlertDialog
import com.anzhiyu.yuyucode.android.ui.common.view
import com.anzhiyu.yuyucode.android.ui.composer.ComposerActionControls
import com.anzhiyu.yuyucode.android.ui.composer.ComposerFooterMetric
import com.anzhiyu.yuyucode.android.ui.composer.ComposerFooterMetricsRow
import com.anzhiyu.yuyucode.android.ui.composer.ComposerFooterMetricsTier
import com.anzhiyu.yuyucode.android.ui.composer.ComposerModeAndModel
import com.anzhiyu.yuyucode.android.ui.composer.ComposerModeIconButton
import com.anzhiyu.yuyucode.android.ui.composer.ComposerPlusButton
import com.anzhiyu.yuyucode.android.ui.composer.HandoverBanner
import com.anzhiyu.yuyucode.android.ui.composer.HostSystemIconWithSignal
import com.anzhiyu.yuyucode.android.ui.composer.ModeSwitchBanner
import com.anzhiyu.yuyucode.android.ui.composer.PermissionModeSheet
import com.anzhiyu.yuyucode.android.ui.composer.pickMode
import com.anzhiyu.yuyucode.android.ui.composer.SessionInfoSheet
import com.anzhiyu.yuyucode.android.ui.composer.SuggestionInlineOverlay
import com.anzhiyu.yuyucode.android.ui.composer.SwitchAgentBanner
import com.anzhiyu.yuyucode.android.ui.composer.TrayConnectionBadge
import com.anzhiyu.yuyucode.android.ui.composer.TwoPartTrayPlaceLayout
import com.anzhiyu.yuyucode.android.ui.composer.buildComposerFooterModel
import com.anzhiyu.yuyucode.android.ui.composer.buildPromptCacheFooterIndicator
import com.anzhiyu.yuyucode.android.ui.composer.formatPendingSwitchConfigSummary
import com.anzhiyu.yuyucode.android.ui.composer.nextPromptCacheTickDelayMs
import com.anzhiyu.yuyucode.android.ui.composer.VoiceDraft
import com.anzhiyu.yuyucode.android.ui.composer.insertVoiceTranscript
import com.anzhiyu.yuyucode.android.ui.composer.programmaticDraftValue
import com.anzhiyu.yuyucode.android.ui.composer.reconcileComposerDraft
import com.anzhiyu.yuyucode.android.ui.composer.resolveComposerActionControls
import com.anzhiyu.yuyucode.android.ui.composer.resolveComposerFooterTierPlan
import com.anzhiyu.yuyucode.android.ui.composer.resolveComposerTightestLimitWindow
import com.anzhiyu.yuyucode.android.voice.VoiceMicButton
import com.anzhiyu.yuyucode.android.voice.VoiceRecordingBar
import com.anzhiyu.yuyucode.android.voice.rememberVoiceInput
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.removeMemory
import com.anzhiyu.yuyucode.kit.model.BotChat
import com.anzhiyu.yuyucode.kit.model.BotChatKind
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotPermissionMode
import com.anzhiyu.yuyucode.kit.model.BotReassignParams
import com.anzhiyu.yuyucode.kit.model.BotReassignTarget
import com.anzhiyu.yuyucode.kit.model.BotTargetMode
import com.anzhiyu.yuyucode.kit.model.ComposerTrayFoldPolicy
import com.anzhiyu.yuyucode.kit.model.MemoryScope
import com.anzhiyu.yuyucode.kit.model.ModelOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SlashCommand
import com.anzhiyu.yuyucode.kit.model.resolvePromptCacheSnapshot
import com.anzhiyu.yuyucode.kit.model.showingPendingModel
import java.util.UUID
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.theme.YuyuIconView
import com.anzhiyu.yuyucode.android.theme.YuyuMonoFont
import com.anzhiyu.yuyucode.android.theme.YuyuType
import com.anzhiyu.yuyucode.android.theme.LocalLanguageVersion
import com.anzhiyu.yuyucode.android.theme.Palette
import com.anzhiyu.yuyucode.android.ui.common.AttentionCountBadge
import com.anzhiyu.yuyucode.android.ui.common.AttentionDot
import com.anzhiyu.yuyucode.android.ui.common.DotMatrix
import com.anzhiyu.yuyucode.android.ui.common.DropdownMenu
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHaptics
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.ImageViewerDialog
import com.anzhiyu.yuyucode.android.ui.common.YuyuButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuButtonStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuCard
import com.anzhiyu.yuyucode.android.ui.common.YuyuDialogTextField
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassIconButton
import com.anzhiyu.yuyucode.android.ui.common.YuyuGlassStyle
import com.anzhiyu.yuyucode.android.ui.common.YuyuSegmentedControl
import com.anzhiyu.yuyucode.android.ui.common.YuyuSwitch
import com.anzhiyu.yuyucode.android.ui.common.LinkConfirmationDialog
import com.anzhiyu.yuyucode.android.ui.common.LinkTapDecision
import com.anzhiyu.yuyucode.android.ui.common.LocalYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.ModalBottomSheet
import com.anzhiyu.yuyucode.android.ui.common.ProjectFolderMark
import com.anzhiyu.yuyucode.android.ui.common.ViewerImage
import com.anzhiyu.yuyucode.android.app.buildBotHomeHostSnapshots
import com.anzhiyu.yuyucode.kit.model.BotHomeHostSnapshot
import com.anzhiyu.yuyucode.kit.model.resolveBotHomeHost
import com.anzhiyu.yuyucode.android.ui.common.collectKeyedHostStates
import com.anzhiyu.yuyucode.android.ui.common.createRemoteMediaViewerImage
import com.anzhiyu.yuyucode.android.ui.common.yuyuGlass
import com.anzhiyu.yuyucode.android.ui.common.yuyuHazeSource
import com.anzhiyu.yuyucode.android.ui.common.rememberBottomRowHorizontalPadding
import com.anzhiyu.yuyucode.android.ui.common.rememberImeVisibleState
import com.anzhiyu.yuyucode.android.ui.common.rememberYuyuHazeState
import com.anzhiyu.yuyucode.android.ui.common.routeLinkTap
import com.anzhiyu.yuyucode.android.ui.common.shareImage
import com.anzhiyu.yuyucode.android.ui.composer.AttachmentPickMode
import com.anzhiyu.yuyucode.android.ui.composer.ComposerAttachmentCardsStrip
import com.anzhiyu.yuyucode.android.ui.composer.ComposerBottomBackdrop
import com.anzhiyu.yuyucode.android.ui.composer.ComposerImagePreviewSelection
import com.anzhiyu.yuyucode.android.ui.composer.ComposerContextChips
import com.anzhiyu.yuyucode.android.ui.composer.PendingComposerUpload
import com.anzhiyu.yuyucode.android.ui.composer.YuyuGlassComposerTray
import com.anzhiyu.yuyucode.android.ui.composer.ModelComposerPill
import com.anzhiyu.yuyucode.android.ui.composer.ModelPickerSheet
import com.anzhiyu.yuyucode.android.ui.composer.PlusSheetActionRow
import com.anzhiyu.yuyucode.android.ui.composer.QueuedPromptsStrip
import com.anzhiyu.yuyucode.android.ui.composer.UnsentMessagesStrip
import com.anzhiyu.yuyucode.android.ui.composer.ComposerViewerState
import com.anzhiyu.yuyucode.android.ui.composer.UnsureSendNotice
import com.anzhiyu.yuyucode.android.ui.composer.buildComposerViewerState
import com.anzhiyu.yuyucode.android.ui.composer.buildPickedUriUploadRequests
import com.anzhiyu.yuyucode.android.ui.composer.loadHostComposerAttachmentBytes
import com.anzhiyu.yuyucode.android.ui.composer.readUriPreviewBytes
import com.anzhiyu.yuyucode.android.ui.composer.reconcileComposerViewerState
import com.anzhiyu.yuyucode.android.ui.composer.rememberMultiAttachmentPickers
import com.anzhiyu.yuyucode.android.ui.genui.GenUiTimelineCard
import com.anzhiyu.yuyucode.android.ui.hosts.HostBanner
import com.anzhiyu.yuyucode.android.system.ApkInstaller
import com.anzhiyu.yuyucode.android.ui.hosts.shareOrOpenExportedFile
import com.anzhiyu.yuyucode.android.ui.requests.DecisionCompareSheet
import com.anzhiyu.yuyucode.android.ui.requests.DecisionThreadCard
import com.anzhiyu.yuyucode.android.ui.requests.InlineQuestionsThreadCard
import com.anzhiyu.yuyucode.android.ui.requests.LocalGivenAnswers
import com.anzhiyu.yuyucode.android.ui.requests.PendingDeliveryDock
import com.anzhiyu.yuyucode.android.ui.requests.RequestDock
import com.anzhiyu.yuyucode.android.ui.requests.RequestInteractiveContent
import com.anzhiyu.yuyucode.android.ui.requests.partitionBottomDockRequests
import com.anzhiyu.yuyucode.android.ui.requests.reconcileDeliveryDockState
import com.anzhiyu.yuyucode.android.ui.requests.rememberProblemReportCardController
import com.anzhiyu.yuyucode.android.ui.routines.RoutineChangeTimelineCard
import com.anzhiyu.yuyucode.android.ui.session.AgentReplyBlock
import com.anzhiyu.yuyucode.android.ui.session.ArtifactRow
import com.anzhiyu.yuyucode.android.ui.session.CompactionCard
import com.anzhiyu.yuyucode.android.ui.session.ControlNoteRow
import com.anzhiyu.yuyucode.android.ui.session.ConversationImage
import com.anzhiyu.yuyucode.android.ui.session.ChangesCard
import com.anzhiyu.yuyucode.android.ui.session.FileAccessTimelineRow
import com.anzhiyu.yuyucode.android.ui.session.GitEventRow
import com.anzhiyu.yuyucode.android.ui.session.YuyuDividerRow
import com.anzhiyu.yuyucode.android.ui.session.YuyuEventLine
import com.anzhiyu.yuyucode.android.ui.session.McpChangeTimelineItem
import com.anzhiyu.yuyucode.android.ui.session.NoticeCard
import com.anzhiyu.yuyucode.android.ui.session.NoticeCardActions
import com.anzhiyu.yuyucode.android.ui.session.PluginDenialCard
import com.anzhiyu.yuyucode.android.ui.session.ReaderScroll
import com.anzhiyu.yuyucode.android.ui.session.RemoteDelegationRow
import com.anzhiyu.yuyucode.android.ui.session.RemoteMediaPlayerDialog
import com.anzhiyu.yuyucode.android.ui.session.SessionJumpButton
import com.anzhiyu.yuyucode.android.ui.session.ThreadJumpControl
import com.anzhiyu.yuyucode.android.ui.session.TranscriptFollowScrollMode
import com.anzhiyu.yuyucode.android.ui.session.VisibleTranscriptRow
import com.anzhiyu.yuyucode.android.ui.session.WAITING_CARD_HIGHLIGHT_DURATION_MS
import com.anzhiyu.yuyucode.android.ui.session.WaitingBelowChip
import com.anzhiyu.yuyucode.android.ui.session.WaitingCardHighlightFrame
import com.anzhiyu.yuyucode.android.ui.session.WorkingFooterRow
import com.anzhiyu.yuyucode.android.ui.session.activeWorkGroupSpinnerStepId
import com.anzhiyu.yuyucode.android.ui.session.answerableCards
import com.anzhiyu.yuyucode.android.ui.session.distanceToEnd
import com.anzhiyu.yuyucode.android.ui.session.findFirstWaitingCardTarget
import com.anzhiyu.yuyucode.android.ui.session.LocalSessionActionBridge
import com.anzhiyu.yuyucode.android.ui.session.SessionFindBar
import com.anzhiyu.yuyucode.android.ui.session.SideChatSheet
import com.anzhiyu.yuyucode.android.ui.session.entryMatchesQuery
import com.anzhiyu.yuyucode.android.ui.session.findTranscriptIndexForEntry
import com.anzhiyu.yuyucode.android.ui.session.resolveLocalFindRefreshIndex
import com.anzhiyu.yuyucode.android.ui.session.resolveSessionFindStep
import com.anzhiyu.yuyucode.android.ui.session.searchSessionFind
import com.anzhiyu.yuyucode.android.ui.session.followTailDeltaSync
import com.anzhiyu.yuyucode.android.ui.session.rememberActiveTurnSpinnerOwner
import com.anzhiyu.yuyucode.android.ui.session.resolveHistoryScrollAnchor
import com.anzhiyu.yuyucode.android.ui.session.resolveNoticeCardActionsMap
import com.anzhiyu.yuyucode.android.ui.session.resolveThreadJumpControl
import com.anzhiyu.yuyucode.android.ui.session.resolveTranscriptFollowAction
import com.anzhiyu.yuyucode.android.ui.session.scrollToEnd
import com.anzhiyu.yuyucode.android.ui.session.scrollToWaitingCard
import com.anzhiyu.yuyucode.android.ui.session.settleToBottom
import com.anzhiyu.yuyucode.android.ui.session.shouldAutoLoadOlder
import com.anzhiyu.yuyucode.android.ui.session.showsAgentReplySpinner
import com.anzhiyu.yuyucode.android.ui.session.showsWorkingFooter
import com.anzhiyu.yuyucode.android.ui.session.timelineItemMatchesEntryId
import com.anzhiyu.yuyucode.android.ui.session.waitingCardViewportPosition
import com.anzhiyu.yuyucode.android.ui.session.SessionTimelineItem
import com.anzhiyu.yuyucode.android.ui.session.SshAccessTimelineItem
import com.anzhiyu.yuyucode.android.ui.session.SshAlertCard
import com.anzhiyu.yuyucode.android.ui.session.SshExecTimelineItem
import com.anzhiyu.yuyucode.android.ui.session.SubagentCard
import com.anzhiyu.yuyucode.android.ui.session.TakeoverDivider
import com.anzhiyu.yuyucode.android.ui.session.ThreadRequestTimelineCard
import com.anzhiyu.yuyucode.android.ui.session.TurnEndRow
import com.anzhiyu.yuyucode.android.ui.session.EmptyReplyUnderTurn
import com.anzhiyu.yuyucode.android.ui.session.TurnFooterRow
import com.anzhiyu.yuyucode.android.ui.session.UnsupportedRow
import com.anzhiyu.yuyucode.android.ui.session.UserMessageBubble
import com.anzhiyu.yuyucode.android.ui.session.WorkGroupRow
import com.anzhiyu.yuyucode.android.ui.session.buildViewerGallery
import com.anzhiyu.yuyucode.android.ui.session.groupSessionTimeline
import com.anzhiyu.yuyucode.android.ui.session.withoutHandOuts
import com.anzhiyu.yuyucode.android.ui.session.loadConversationImageBytes
import com.anzhiyu.yuyucode.android.ui.session.relativeToProject
import com.anzhiyu.yuyucode.android.ui.workflow.OutputOpener
import com.anzhiyu.yuyucode.android.ui.workflow.rememberWorkflowThread
import com.anzhiyu.yuyucode.kit.client.dismissFileAccessFallback
import com.anzhiyu.yuyucode.kit.client.downloadMediaToDir
import com.anzhiyu.yuyucode.kit.client.undoMemory
import com.anzhiyu.yuyucode.kit.client.undoSettingsChange
import com.anzhiyu.yuyucode.kit.model.ActiveSpeed
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.SessionProviderArg
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotDispatchEntry
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestSourceKind
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotStatus
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.DecisionEntry
import com.anzhiyu.yuyucode.kit.model.YuyuLink
import com.anzhiyu.yuyucode.kit.model.LocalFileLink
import com.anzhiyu.yuyucode.kit.model.MediaKind
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import java.io.File
import com.anzhiyu.yuyucode.kit.model.PromptSuggestion
import com.anzhiyu.yuyucode.kit.model.QueueMoveOutcome
import com.anzhiyu.yuyucode.kit.model.QueueMovePlan
import com.anzhiyu.yuyucode.kit.model.QueuePresentationState
import com.anzhiyu.yuyucode.kit.model.QueuedPrompt
import com.anzhiyu.yuyucode.kit.model.ReturnKeyAction
import com.anzhiyu.yuyucode.kit.model.ReturnKeyModifiers
import com.anzhiyu.yuyucode.kit.model.ReturnKeyPolicy
import com.anzhiyu.yuyucode.kit.model.RunningSendMode
import com.anzhiyu.yuyucode.kit.model.SshExecPhase
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry
import com.anzhiyu.yuyucode.kit.model.UnsentMessage
import com.anzhiyu.yuyucode.kit.model.botPrompt
import com.anzhiyu.yuyucode.kit.model.activeSpeed
import com.anzhiyu.yuyucode.kit.model.isInterruptedWaiting
import com.anzhiyu.yuyucode.kit.model.shownEffortLabel
import com.anzhiyu.yuyucode.kit.model.switches

/**
 * Contact-style Bot coordinator chat screen:
 * - Top bar with 32dp Squircle avatar, live status + connected channel pills, work ledger button, and Pause/Resume.
 * - Reuses the host's main session thread when created (or clean prompt state before first message).
 * - Renders `bot_dispatch` entries as compact 2-line Dispatch Cards with tap-to-open and detach options.
 * - Floats a thumb-zone Approval Dock above the composer whenever any active `bot_work` request awaits approval.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BotChatScreen(
    app: AppModel,
    host: HostModel,
    botId: String,
    chatId: String = "main",
    draftQuote: String? = null,
    focusRequestId: String? = null,
    onBack: () -> Unit,
    onNavigate: (AppRoute) -> Unit,
) {
    @Suppress("UNUSED_VARIABLE")
    val langVersion = LocalLanguageVersion.current
    val colors = Palette.colors
    val context = LocalContext.current
    val haptics = rememberYuyuHaptics()
    val scope = rememberCoroutineScope()

    val appState by app.state.collectAsState()
    val hostState by host.state.collectAsState()
    val bot = remember(hostState.bots, botId) { hostState.bots.firstOrNull { it.id == botId } }

    if (bot == null) {
        BotMissingView(onBack = onBack)
        return
    }

    val hostChannels = hostState.botChannels
    val isPersonalAgent = hostState.isPersonalBot(bot.id)
    val otherBots = remember(hostState.botsInOrder, bot.id) {
        hostState.botsInOrder.filter { it.id != bot.id }
    }
    val allPendingShares by app.pendingBotShares.items.collectAsState()
    val botPendingShares = remember(allPendingShares, host.id, bot.id) {
        allPendingShares.filter { it.hostId == host.id && it.botId == bot.id }
    }
    val botRequests = remember(hostState.botRequests, bot.id) {
        hostState.botRequests.filter { it.botId == bot.id && it.archivedAt == null }
    }
    val sessionsById = remember(hostState.sessions) { hostState.sessions.associateBy { it.id } }

    // Active conversation ID (supports in-place switching via the title chat switcher).
    var selectedChatId by rememberSaveable(host.id, botId, chatId) { mutableStateOf(chatId) }
    val screenActive = remember { AtomicBoolean(true) }
    DisposableEffect(Unit) {
        onDispose { screenActive.set(false) }
    }
    LaunchedEffect(chatId) {
        selectedChatId = chatId
    }

    // Resolve target conversation (default, parallel user chat, channel DM/group, or blank chat).
    val currentChat: BotChat? = remember(bot, selectedChatId) {
        bot.shownChat(selectedChatId)
    }
    val activeChatId = currentChat?.id ?: selectedChatId
    val isDefaultChat = bot.isDefaultChat(currentChat)
    val isOutsideGroup = currentChat?.isOutsideGroup == true
    val syncingGroup = hostState.waitingForGroupPermissions(currentChat)
    val groupConnection = if (isOutsideGroup) host.botConnection else null
    val activeChats = remember(bot.chats, bot.defaultChatId, bot.mainSessionId) {
        bot.allChats.filterNot { it.archived }
    }
    val isSoleEmptyChat = activeChats.size == 1 && activeChats.first().sessionId == null
    val canDismissCurrentChat = currentChat != null && !currentChat.archived &&
        !(isSoleEmptyChat && currentChat.id == activeChats.first().id)
    val canDeleteCurrentChat = currentChat != null &&
        !(isSoleEmptyChat && currentChat.id == activeChats.first().id)
    val chatTitle = currentChat?.let { chatDisplayTitle(it, bot, sessionsById) } ?: bot.name

    // Resolve backing session model lazily once the chat has its sessionId.
    val mainSessionId = resolveBotChatFindSessionId(bot, currentChat)

    // Visibility tracking: clears unread optimistically and re-registers once a blank chat creates its session.
    val screenUuid = remember(host.id, botId, activeChatId) { UUID.randomUUID() }
    DisposableEffect(host.id, botId, mainSessionId) {
        host.botAppear(screenUuid, botId, mainSessionId)
        onDispose { host.botDisappear(screenUuid) }
    }

    val sessionModel = remember(host, mainSessionId) {
        mainSessionId?.let { host.sessionModel(it) }
    }
    if (sessionModel != null) {
        DisposableEffect(host, mainSessionId) {
            onDispose(sessionModel.retainScreen())
        }
    }
    DisposableEffect(sessionModel) {
        onDispose(retainBotChatFindCleanup(sessionModel))
    }
    val sessionState = sessionModel?.state?.collectAsState()?.value
    val sideChat = sessionState?.botSideChat(currentChat)
    var showSideChat by remember(sessionModel) { mutableStateOf(false) }
    var sideQuote by remember(sessionModel) { mutableStateOf<String?>(null) }
    fun showSideQuestion(quote: String? = null) {
        sideQuote = quote
        showSideChat = true
    }
    val openSideChat: (() -> Unit)? = if (sideChat == null) null else ({ showSideQuestion() })

    // Resolve all paired hosts so cross-computer dispatches and approvals can target remote hosts.
    val allHostPairs = collectKeyedHostStates(appState.hosts)
    fun resolveTargetHost(targetHostId: String?): HostModel? =
        if (targetHostId.isNullOrBlank()) host else app.hostById(targetHostId)

    fun resolveProjectIcon(targetHostId: String?, projectPath: String?): ProjectIcon? {
        if (projectPath.isNullOrBlank()) return null
        val targetHost = resolveTargetHost(targetHostId)
        val matchedState = allHostPairs.firstOrNull { it.first.id == targetHost?.id }?.second
            ?: targetHost?.state?.value
            ?: hostState
        return matchedState.projectIcon(projectPath)
    }

    val mainPendingRequests = sessionState?.pendingRequestsWith(hostState.botRequests).orEmpty()
    val mainDockPartition = remember(mainPendingRequests) {
        partitionBottomDockRequests(mainPendingRequests)
    }
    val dockMainPendingRequests = mainDockPartition.blockingRequests
    val pendingDeliveries = mainDockPartition.deliveries
    val cardsPause = remember(host.id, mainSessionId) { AnswerPause() }
    cardsPause.watch(answerableCards(mainPendingRequests, host.answers, mainSessionId.orEmpty()))
    val cardsPauseView = cardsPause.view()
    val dockPause = remember(host.id, mainSessionId) { AnswerPause() }
    val deliveryPause = remember(host.id, bot.id, activeChatId, mainSessionId) { AnswerPause() }
    val showsRequestDock = dockMainPendingRequests.isNotEmpty() && sessionState?.replyInsteadMode == false
    if (!showsRequestDock && sessionState?.sessionView != null) {
        dockPause.composer(
            draft = sessionState.draft,
            opening = sessionsById[mainSessionId]?.status == SessionStatus.AWAITING_PERMISSION,
        )
    }
    val decisionSelections = remember(host.id, botId, mainSessionId) { mutableStateMapOf<String, String>() }
    var comparingDecision by remember(host.id, botId, mainSessionId) { mutableStateOf<DecisionEntry?>(null) }
    val hostOnline = hostState.effectiveLinkVisual() == HostLinkVisual.Online
    val botMainSessionId = bot.mainSessionId?.takeIf { it.isNotBlank() }
    val isViewingBotMainChat = isDefaultChat || (botMainSessionId != null && mainSessionId == botMainSessionId)

    val waitingWorkApprovals = remember(botRequests, allHostPairs, host, bot.id, hostState.bots, langVersion) {
        val out = mutableListOf<BotWorkApprovalItem>()
        val seenSessions = mutableSetOf<String>()
        for (req in botRequests) {
            if (!isBotRequestAwaitingApproval(req)) continue
            val targetHost = resolveTargetHost(req.targetHostId)
            val sid = req.sessionId
            if (sid != null) seenSessions.add("${targetHost?.id ?: req.targetHostId ?: host.id}/$sid")
            if (isAskedInAnotherBotsChat(req, hostState.bots)) continue
            out.add(
                BotWorkApprovalItem(
                    key = "req:${req.id}",
                    title = req.shownWaitingTitle
                        ?: req.title.ifBlank { req.projectName.ifBlank { YuyuStrings.t("Waiting for approval") } },
                    projectName = req.projectName.ifBlank { req.projectPath.substringAfterLast('/') },
                    hostName = req.targetHostName.ifBlank { targetHost?.state?.value?.name ?: hostState.name },
                    targetHost = targetHost,
                    workSessionId = sid,
                    workHostId = targetHost?.id ?: req.targetHostId,
                    escalatedEntryId = req.escalatedEntryId,
                    escalatedSessionId = req.escalatedSessionId,
                    workRequest = req,
                    sourceKind = req.source.kind,
                    sourceLabel = req.source.badgeLabel,
                    summary = req.summary,
                    interruptedRequestId = req.id.takeIf { req.isInterruptedWaiting },
                ),
            )
        }
        // 同时收集已配对主机上存在未决权限的活跃 bot_work 会话
        val hostStatesById = allHostPairs.associate { (h, st) -> h.id to st }
        var homeHostSnapshots: List<BotHomeHostSnapshot>? = null
        for ((h, st) in allHostPairs) {
            for (s in st.sessions) {
                if (!s.isBotWork || s.bot?.botId != bot.id) continue
                val homeId = resolveBotHomeHost(h.id, s.bot) {
                    homeHostSnapshots ?: buildBotHomeHostSnapshots(hostStatesById).also { homeHostSnapshots = it }
                }
                if (homeId != host.id) continue
                if (s.prepared != null || st.isSessionArchived(s.id)) continue
                if (s.permissionCount <= 0) continue
                val key = "${h.id}/${s.id}"
                if (!seenSessions.add(key)) continue
                val proj = st.projects.firstOrNull { it.path == s.projectPath }?.name
                    ?: s.projectPath.substringAfterLast('/')
                val work = findBotWorkRequest(botRequests, s.id, s.bot?.requestId, workHostId = h.id, botId = bot.id)
                if (work != null && isAskedInAnotherBotsChat(work, hostState.bots)) continue
                out.add(
                    BotWorkApprovalItem(
                        key = "sess:$key",
                        title = s.title?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Waiting for approval"),
                        projectName = proj,
                        hostName = st.name,
                        targetHost = h,
                        workSessionId = s.id,
                        workRequest = work,
                        escalatedEntryId = work?.escalatedEntryId,
                        escalatedSessionId = work?.escalatedSessionId,
                        sourceKind = s.bot?.sourceKind,
                        sourceLabel = s.bot?.let { resolveBotSessionSourceLabel(it, hostState.botRequests) },
                        summary = null,
                    ),
                )
            }
        }
        out
    }

    // What each work waits for, from what the app already read of its session or of the Bot's chats.
    val requestSnapshot by app.requests.state.collectAsState()
    val approvalHosts = (listOf(host) + waitingWorkApprovals.mapNotNull { it.targetHost }).distinctBy { it.id }
    val approvalAnswers = approvalHosts.associate { h ->
        h.id to compositionKey(h.id) { h.answers.state.collectAsState().value }
    }
    val refusedAnswers = remember(host, bot.id) { mutableStateMapOf<Pair<String, String>, Boolean>() }
    val refused = refusedAnswers.keys.toSet()
    val workAsks = remember(
        host,
        waitingWorkApprovals,
        requestSnapshot.asksByKey,
        approvalAnswers,
        hostState.botRequests,
        hostOnline,
        botMainSessionId,
        refused,
    ) {
        waitingWorkApprovals.mapNotNull { item ->
            findBotWorkAsk(
                item = item,
                botHostId = host.id,
                botHostOnline = hostOnline,
                botMainSessionId = botMainSessionId,
                totalApprovalCount = waitingWorkApprovals.size,
                isRefused = { (item.key to it.answerKey) in refused },
                waitingIn = { hostId, sessionId ->
                    val requests = requestSnapshot.waitingRequestsFor(hostId, sessionId, botRequests = hostState.botRequests)
                    val answers = approvalAnswers[hostId]?.get(sessionId)
                    answers?.showing(requests)?.takeIf { it.isNotEmpty() } ?: requests
                },
            )?.let { item.key to it }
        }.toMap()
    }
    var approvalLoading by remember(bot.id, botMainSessionId) { mutableStateOf(false) }
    var approvalReadError by remember(bot.id, botMainSessionId) { mutableStateOf<String?>(null) }
    var approvalRefreshNonce by remember(bot.id, botMainSessionId) { mutableIntStateOf(0) }

    val dockWorkApprovals = remember(
        waitingWorkApprovals,
        mainPendingRequests,
        mainSessionId,
        isViewingBotMainChat,
        sessionState?.replyInsteadMode,
        workAsks,
        approvalAnswers,
    ) {
        filterDockWorkApprovals(
            waitingWorkApprovals = waitingWorkApprovals,
            mainPendingRequests = mainPendingRequests,
            surfacedSessionId = mainSessionId,
            isViewingBotMainChat = isViewingBotMainChat,
            replyInsteadMode = sessionState?.replyInsteadMode == true,
            isAnswered = { item ->
                workAsks[item.key]?.let { approvalAnswers[it.hostId]?.get(it.sessionId)?.hides(it.request) } == true
            },
        )
    }

    val workPause = remember(host.id, bot.id, activeChatId) { AnswerPause() }
    if (dockWorkApprovals.isEmpty()) {
        workPause.composer(
            draft = sessionState?.draft.orEmpty(),
        )
    }

    // Reads only what is missing: the chats a request may have been passed on to, and the work itself.
    val unreadApprovals = dockWorkApprovals.filter { it.interruptedRequestId == null && it.key !in workAsks }
    val unreadKey = unreadApprovals.joinToString(";") {
        "${it.key}/${it.workHostId}/${it.workSessionId}/${it.escalatedSessionId}/${it.escalatedEntryId}/${it.targetHost?.isOnline}"
    }
    LaunchedEffect(bot.id, botMainSessionId, hostOnline, unreadKey, approvalRefreshNonce) {
        approvalReadError = null
        if (unreadApprovals.isEmpty()) {
            approvalLoading = false
            return@LaunchedEffect
        }
        approvalLoading = true
        try {
            // 主对话 ID 尚未同步到本地状态时，主动刷新一次 Bot 视图以获取最新 mainSessionId
            if (botMainSessionId == null && hostOnline) host.refreshBot(bot.id)
            val sessions = unreadApprovals.flatMap { item ->
                listOf(host to item.escalatedSessionId, host to botMainSessionId, item.targetHost to item.workSessionId)
            }.distinctBy { (h, sid) -> h?.id to sid }
            for ((from, sessionId) in sessions) {
                if (from == null || sessionId.isNullOrBlank() || !from.isOnline) continue
                try {
                    app.requests.readSession(from, sessionId)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Throwable) {
                    approvalReadError = failureWords(e, from.state.value.name)
                }
            }
        } finally {
            approvalLoading = false
        }
    }

    var approvalIndex by remember(bot.id) { mutableIntStateOf(0) }
    var showPlusSheet by remember(bot.id) { mutableStateOf(false) }
    var showModelPicker by remember(bot.id) { mutableStateOf(false) }
    var showModePicker by remember(bot.id, activeChatId, groupConnection) { mutableStateOf(false) }
    var showSessionInfo by remember(bot.id, mainSessionId) { mutableStateOf(false) }
    var showProjectsSheet by remember(bot.id) { mutableStateOf(false) }
    var showPausedCalls by remember(bot.id) { mutableStateOf(false) }
    var showChatSwitcher by remember(bot.id) { mutableStateOf(false) }
    var showBotColumn by remember(bot.id) { mutableStateOf(false) }
    var showQuickDispatch by remember(bot.id) { mutableStateOf(false) }
    var reassignRequest by remember(bot.id) { mutableStateOf<ReassignSheetRequest?>(null) }
    var creatingChat by remember(bot.id) { mutableStateOf(false) }
    var renamingOpen by remember(bot.id, activeChatId) { mutableStateOf(false) }
    var renameText by remember(bot.id, activeChatId) { mutableStateOf(currentChat?.title.orEmpty()) }
    var deleteChatConfirm by remember(bot.id, activeChatId) { mutableStateOf(false) }
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    val workflows = if (sessionModel == null || sessionState == null) null else {
        rememberWorkflowThread(
            app = app,
            opener = OutputOpener(
                host = host,
                projectPath = sessionState.sessionView?.projectPath.orEmpty(),
                projectRoots = emptyList(),
                navigate = onNavigate,
                openUrl = { url -> pendingExternalUrl = url },
                toast = { app.showToast(it) },
            ),
            model = sessionModel,
            state = sessionState,
            lists = hostState,
        )
    }
    val chatWrites = currentChat?.archived != true
    var viewingImages by remember(bot.id, activeChatId) { mutableStateOf<Pair<List<ViewerImage>, Int>?>(null) }
    var viewingComposerImages by remember(bot.id, activeChatId) { mutableStateOf<ComposerViewerState?>(null) }
    var playingMediaFile by remember { mutableStateOf<Triple<File, MediaKind, Pair<String, String>>?>(null) }
    var appliedQuote by rememberSaveable(host.id, bot.id, chatId, draftQuote) { mutableStateOf(false) }

    fun handleBotLink(url: String) {
        val botProjectPath = sessionState?.sessionView?.projectPath.orEmpty()
        when (val decision = routeLinkTap(rawUrl = url, projectPath = botProjectPath, allowOutOfProjectMedia = true)) {
            is LinkTapDecision.OpenProjectFile -> {
                if (botProjectPath.isNotBlank()) {
                    onNavigate(AppRoute.FileViewer(host.id, botProjectPath, decision.relativePath, decision.line))
                } else {
                    app.showToast(YuyuStrings.t("Can't open this file link."))
                }
            }
            is LinkTapDecision.OpenMediaImage -> {
                val viewerImage = createRemoteMediaViewerImage(
                    host = host,
                    projectPath = botProjectPath,
                    path = decision.path,
                    title = decision.title,
                    sessionId = mainSessionId,
                )
                viewingImages = listOf(viewerImage) to 0
            }
            is LinkTapDecision.OpenMediaFile -> {
                scope.launch {
                    app.showToast(YuyuStrings.t("Downloading…"))
                    runCatching {
                        host.client.downloadMediaToDir(
                            cacheRoot = File(context.serverCacheDir, "remote-media"),
                            projectPath = botProjectPath,
                            path = decision.path,
                            sessionId = mainSessionId,
                        )
                    }.onSuccess { (file, media) ->
                        val mime = media.mimeType.ifBlank {
                            when (decision.kind) {
                                MediaKind.VIDEO -> "video/mp4"
                                MediaKind.AUDIO -> "audio/mpeg"
                                MediaKind.DOCUMENT -> "application/pdf"
                                else -> "application/octet-stream"
                            }
                        }
                        if (decision.kind == MediaKind.VIDEO || decision.kind == MediaKind.AUDIO) {
                            playingMediaFile = Triple(file, decision.kind, decision.title to mime)
                        } else if (ApkInstaller.isApkFile(file.name, mime)) {
                            app.apkInstaller.presentDownloadedApk(file, displayName = decision.title, mimeType = mime)
                        } else {
                            shareOrOpenExportedFile(context, file, mime, preferOpen = true)
                        }
                    }.onFailure { err ->
                        app.showToast(err.message ?: YuyuStrings.t("Media file is not accessible"))
                    }
                }
            }
            is LinkTapDecision.OpenYuyuUri -> app.handleIncomingUri(Uri.parse(decision.uri), preferredHostId = host.id)
            is LinkTapDecision.ConfirmExternalUrl -> pendingExternalUrl = decision.url
            is LinkTapDecision.ShowNotice -> app.showToast(YuyuStrings.t(decision.messageKey))
            LinkTapDecision.Ignore -> Unit
        }
    }

    // Pre-session composer controller (used before the chat has a backing sessionId).
    // It belongs to the computer's model, so what it holds is still there on the next visit.
    val botComposer = host.botComposer(bot.id, activeChatId)
    LaunchedEffect(botComposer, host.isOnline) {
        botComposer.checkRestoredAttachments()
        botComposer.checkPendingSends()
    }
    val preSessionState by botComposer.state.collectAsState()

    // Put the incoming draftQuote (from "Tell <Bot>" on a read-only work session) in the chat it was
    // brought to, once.
    val quoteChatId = (bot.chat(chatId) ?: bot.defaultChat ?: bot.allChats.firstOrNull())?.id ?: chatId
    LaunchedEffect(draftQuote, sessionModel, botComposer) {
        val quote = draftQuote?.takeIf { it.isNotBlank() } ?: return@LaunchedEffect
        if (activeChatId != quoteChatId || appliedQuote) return@LaunchedEffect
        if (sessionModel == null) {
            botComposer.updateDraft(draftWithQuote(botComposer.state.value.draft, quote))
        } else {
            sessionModel.updateDraft(draftWithQuote(sessionModel.state.value.draft, quote))
        }
        appliedQuote = true
    }

    // Takes what "Save to draft" kept for this Bot: the text now, each file once the computer has it.
    LaunchedEffect(host.id, bot.id, sessionModel, botComposer, isDefaultChat, hostOnline) {
        if (!isDefaultChat) return@LaunchedEffect
        app.pendingBotShares.items.collect {
            app.moveBotDrafts(
                host = host,
                botId = bot.id,
                addText = { text ->
                    val unsent = sessionModel?.state?.value?.draft ?: botComposer.state.value.draft
                    val merged = if (unsent.isBlank()) text else "$unsent\n\n$text"
                    if (sessionModel != null) sessionModel.updateDraft(merged) else botComposer.updateDraft(merged)
                },
                attach = { load ->
                    val error = if (sessionModel != null) sessionModel.attachNow(load) else botComposer.attachNow(load)
                    if (error == null) haptics.contextClick()
                    error
                },
            )
        }
    }

    // Migrate any pre-session draft, attachments, or failed unsent items once a backing session
    // appears (e.g. if a host update arrives before the first-message RPC settles or another
    // device starts the chat).
    LaunchedEffect(
        sessionModel,
        preSessionState.draft,
        preSessionState.attachments,
        preSessionState.uploading,
        preSessionState.unsent,
        preSessionState.sending,
    ) {
        val model = sessionModel ?: return@LaunchedEffect
        if (preSessionState.hasPicks) botComposer.clearPicks()
        if (
            preSessionState.draft.isNotEmpty() ||
            preSessionState.attachments.isNotEmpty() ||
            preSessionState.uploading > 0 ||
            preSessionState.unsent.isNotEmpty()
        ) {
            botComposer.migrateDraftTo(model, armUploadHandoff = true)
        }
    }

    val hasMainSession = sessionModel != null && sessionState != null
    val activeDraft = if (hasMainSession) sessionState!!.draft else preSessionState.draft
    val activeAttachments = if (hasMainSession) sessionState!!.attachments else preSessionState.attachments
    val activeUploading = if (hasMainSession) sessionState!!.uploading + preSessionState.uploading else preSessionState.uploading
    val activeUploadingAttachments = if (hasMainSession) {
        sessionState!!.uploadingAttachments + preSessionState.uploadingAttachments
    } else {
        preSessionState.uploadingAttachments
    }
    val activeLocalPreviewUris = if (hasMainSession) {
        preSessionState.attachmentPreviewUris + sessionState!!.attachmentPreviewUris
    } else {
        preSessionState.attachmentPreviewUris
    }
    val liveViewerAttachments = if (hasMainSession) {
        (sessionState!!.attachments + preSessionState.attachments).distinctBy { it.id }
    } else {
        preSessionState.attachments
    }
    LaunchedEffect(
        liveViewerAttachments,
        activeUploadingAttachments,
        activeLocalPreviewUris,
        viewingComposerImages,
    ) {
        val open = viewingComposerImages ?: return@LaunchedEffect
        val next = reconcileComposerViewerState(
            current = open,
            attachments = liveViewerAttachments,
            uploading = activeUploadingAttachments,
            localPreviewUris = activeLocalPreviewUris,
            resolveCompletedAttachment = { localId ->
                sessionModel?.completedAttachmentForUpload(localId)
                    ?: botComposer.completedAttachmentForUpload(localId)
            },
        )
        if (next != open) {
            viewingComposerImages = next
        }
    }
    val activeAttachmentErrors = if (hasMainSession) sessionState!!.attachmentErrors else preSessionState.attachmentErrors
    val activePendingSend = if (hasMainSession) sessionState!!.pendingSend else preSessionState.pendingSend
    val activeUnsent = if (hasMainSession) sessionState!!.unsent else preSessionState.unsent
    val hasDraftPayload = if (hasMainSession) sessionState!!.hasDraftPayload else preSessionState.hasPayload

    // Session's current agent (for timeline cards, cache, steering) vs composer's effective agent
    // (follows pending agent switch in active chats, or pre-session agent override before first message).
    val sessionAgentId = sessionState?.sessionView?.agentId ?: sessionState?.summary?.agentId ?: bot.agentId
    val switchTargetId = if (hasMainSession) sessionState?.pendingSwitchAgentId?.takeIf { it.isNotBlank() } else null
    val preSessionAgentId = if (!hasMainSession) preSessionState.effectiveAgentId(bot) else null
    val composerAgentId = switchTargetId ?: preSessionAgentId ?: sessionAgentId
    val activeAgentId = sessionAgentId

    var loadingModelOptions by remember(host.id, composerAgentId, host.isOnline) {
        mutableStateOf(
            host.isOnline && hostState.agentOptions.none { it.agentId == composerAgentId },
        )
    }
    var modelOptionsLoadFailed by remember(host.id, composerAgentId, host.isOnline) {
        mutableStateOf(false)
    }

    // Ensure agent options are loaded for pre-session overrides and staged target agent switches.
    LaunchedEffect(host.id, composerAgentId, host.isOnline, hostState.agentOptions) {
        if (host.isOnline && hostState.agentOptions.none { it.agentId == composerAgentId }) {
            loadingModelOptions = true
            modelOptionsLoadFailed = false
            var failed = false
            try {
                failed = host.refreshAgentOptions().isFailure
            } finally {
                if (isActive) {
                    loadingModelOptions = false
                    modelOptionsLoadFailed = failed &&
                        host.isOnline &&
                        host.state.value.agentOptions.none { it.agentId == composerAgentId }
                }
            }
        } else {
            loadingModelOptions = false
            modelOptionsLoadFailed = false
        }
    }

    val composerAgentDisplayName = remember(composerAgentId, hostState.agents) {
        hostState.agents.firstOrNull { it.id == composerAgentId }?.name
    }
    val pendingSwitchConfig = remember(
        switchTargetId,
        sessionState?.pendingSwitchOptions,
        hostState.agentOptions,
    ) {
        if (switchTargetId != null) {
            resolvePendingSwitchOptions(
                targetAgentId = switchTargetId,
                pendingPicks = sessionState?.pendingSwitchOptions.orEmpty(),
                agentOptions = hostState.agentOptions,
            )
        } else {
            emptyList()
        }
    }
    val ownModelOptions = remember(
        bot,
        switchTargetId,
        pendingSwitchConfig,
        sessionState?.configOptions,
        hostState.providers,
        hostState.agentOptions,
        preSessionState.agentId,
        preSessionState.preSessionPicks,
    ) {
        if (switchTargetId != null) {
            pendingSwitchConfig.filterNot { it.category == ConfigOption.Category.MODE }
        } else if (sessionState != null) {
            sessionState.resolvedConfigOptions(hostState.providers, hostState.agentOptions)
                .filterNot { it.category == ConfigOption.Category.MODE }
        } else {
            resolveBotComposerOptions(
                bot = bot,
                sessionOptions = emptyList(),
                agentOptions = hostState.agentOptions,
                preSessionPicks = preSessionState.preSessionPicks,
                preSessionAgentId = preSessionState.agentId,
            )
        }
    }
    val composerOfficialDisabled = hostState.isOfficialDisabled(composerAgentId)
    val activeBotProvider = remember(
        hasMainSession,
        sessionState?.effectiveProvider,
        preSessionState.provider,
        composerAgentId,
        composerOfficialDisabled,
        bot.agentId,
        bot.model,
        hostState.providers,
        hostState.agentProviders,
    ) {
        if (hasMainSession) {
            sessionState?.effectiveProvider
        } else {
            val effectivePreProv = preSessionState.provider?.takeUnless {
                it is SessionProviderArg.Official && composerOfficialDisabled
            }
            when {
                effectivePreProv != null -> effectivePreProv.viewOrNull
                composerAgentId == bot.agentId -> {
                    val decoded = bot.model?.let(AgentProviderRouting::decodeProviderModelChoice)
                    if (decoded != null) {
                        val (provId, modelId) = decoded
                        val record = hostState.providers.firstOrNull { it.id == provId }
                        SessionProviderView(
                            providerId = provId,
                            model = modelId,
                            protocol = AgentProviderRouting.resolveProtocol(composerAgentId, null, record),
                        )
                    } else if (!bot.model.isNullOrBlank() && !composerOfficialDisabled) {
                        null
                    } else {
                        hostState.defaultProviderView(composerAgentId)
                    }
                }
                else -> hostState.defaultProviderView(composerAgentId)
            }
        }
    }
    val activeBotProviderRecord = remember(activeBotProvider, hostState.providers) {
        activeBotProvider?.let { ap -> hostState.providers.firstOrNull { it.id == ap.providerId } }
    }
    val resolvedModelOptions = remember(
        ownModelOptions,
        activeBotProvider,
        composerAgentId,
        switchTargetId,
        hasMainSession,
        bot,
        preSessionState.preSessionPicks,
        sessionState?.pendingSwitchOptions,
        hostState.providers,
        hostState.agentOptions,
    ) {
        when {
            switchTargetId != null -> hostState.served(
                options = ownModelOptions,
                provider = activeBotProvider,
                agentId = composerAgentId,
                picks = sessionState?.pendingSwitchOptions.orEmpty(),
            )
            // A session resolves its own.
            hasMainSession -> ownModelOptions.showingPendingModel()
            else -> hostState.served(
                options = ownModelOptions,
                provider = activeBotProvider,
                agentId = composerAgentId,
                picks = botEffortPicks(bot, composerAgentId, preSessionState.preSessionPicks),
            )
        }
    }
    val activeBotProviderModelName = remember(activeBotProvider, activeBotProviderRecord) {
        activeBotProvider?.let { ap ->
            AgentProviderRouting.displayModelName(
                ap.model,
                activeBotProviderRecord?.models?.firstOrNull { it.id == ap.model }?.name,
            )
        }
    }
    val hideOfficialBotModelLabel = composerOfficialDisabled &&
        activeBotProvider == null &&
        !(hasMainSession && switchTargetId == null && sessionState?.baseProvider == null && sessionState?.hasTurns == true)
    val activeModelOrigin = remember(hostState, composerAgentId, activeBotProvider, resolvedModelOptions) {
        hostState.modelOrigin(composerAgentId, activeBotProvider, resolvedModelOptions)
    }.takeUnless { hideOfficialBotModelLabel }
    val activeModelLabel = remember(
        bot,
        resolvedModelOptions,
        composerAgentDisplayName,
        composerAgentId,
        activeBotProviderModelName,
        hideOfficialBotModelLabel,
        langVersion,
    ) {
        activeBotProviderModelName
            ?: if (hideOfficialBotModelLabel) {
                YuyuStrings.t("No sources")
            } else {
                resolveBotActiveModelLabel(
                    bot = bot,
                    options = resolvedModelOptions,
                    agentDisplayName = composerAgentDisplayName,
                    effectiveAgentId = composerAgentId,
                )
            }
    }
    val activeSpeed = remember(resolvedModelOptions, activeBotProvider, hideOfficialBotModelLabel) {
        if (activeBotProvider != null || hideOfficialBotModelLabel) null else resolvedModelOptions.activeSpeed()
    }
    val effortOption = remember(resolvedModelOptions, hideOfficialBotModelLabel) {
        if (hideOfficialBotModelLabel) {
            null
        } else {
            resolvedModelOptions.firstOrNull { it.category == ConfigOption.Category.THOUGHT_LEVEL && !it.isBoolean }
        }
    }
    val ultracodeOn = remember(resolvedModelOptions, hideOfficialBotModelLabel) {
        if (hideOfficialBotModelLabel) {
            false
        } else {
            resolvedModelOptions.switches().any {
                it.id.contains("ultra", ignoreCase = true) && it.isBooleanOn
            }
        }
    }
    val resolvedModeOption = remember(
        bot,
        currentChat,
        switchTargetId,
        sessionState?.configOptions,
        sessionState?.pendingSwitchOptions,
        hostState.agentOptions,
        hostState.effectiveVersion,
        preSessionState.agentId,
        preSessionState.preSessionPicks,
    ) {
        if (switchTargetId != null) {
            resolveBotModeOption(
                bot = bot,
                chat = currentChat,
                sessionOptions = emptyList(),
                agentOptions = hostState.agentOptions,
                preSessionPicks = sessionState?.pendingSwitchOptions.orEmpty(),
                preSessionAgentId = switchTargetId,
                hostVersion = hostState.effectiveVersion,
            )
        } else {
            resolveBotModeOption(
                bot = bot,
                chat = currentChat,
                sessionOptions = sessionState?.configOptions.orEmpty(),
                agentOptions = hostState.agentOptions,
                preSessionPicks = preSessionState.preSessionPicks,
                preSessionAgentId = preSessionState.agentId,
                hostVersion = hostState.effectiveVersion,
            )
        }
    }
    val effortLabel = if (ultracodeOn) null else effortOption?.let(::shownEffortLabel)

    var queuePresentation by remember(bot.id, mainSessionId) {
        mutableStateOf(QueuePresentationState(expanded = false))
    }
    LaunchedEffect(sessionState?.queuedPrompts?.size ?: 0) {
        queuePresentation = queuePresentation.onQueueSizeChanged(sessionState?.queuedPrompts?.size ?: 0)
    }

    fun uploadPickedUris(uris: List<Uri>, mode: AttachmentPickMode) {
        if (uris.isEmpty()) return
        val appContext = context.applicationContext
        val requests = buildPickedUriUploadRequests(appContext, uris, mode)
        val onAdded = { haptics.contextClick() }
        if (sessionModel != null) {
            sessionModel.attachPicked(requests = requests, onAdded = onAdded)
        } else {
            botComposer.attachPicked(requests = requests, onAdded = onAdded)
        }
    }

    val attachmentPickers = rememberMultiAttachmentPickers(
        onImagesPicked = { uris -> uploadPickedUris(uris, AttachmentPickMode.IMAGE) },
        onFilesPicked = { uris -> uploadPickedUris(uris, AttachmentPickMode.FILE) },
        onLauncherUnavailable = { msg -> app.showToast(msg) },
    )

    val expandedTools = remember(host.id, mainSessionId) { mutableStateMapOf<String, ToolEntry>() }
    var loadingToolIds by remember(host.id, mainSessionId) { mutableStateOf<Set<String>>(emptySet()) }

    val timelineItems = remember(
        sessionState?.entries,
        sessionState?.suggestions,
        sessionState?.turnRunState,
        isPersonalAgent,
    ) {
        if (sessionState == null) {
            emptyList()
        } else {
            groupSessionTimeline(
                entries = if (isPersonalAgent) withoutHandOuts(sessionState.entries) else sessionState.entries,
                suggestions = sessionState.suggestions,
                lastTurnRunState = sessionState.turnRunState,
            )
        }
    }

    val density = LocalDensity.current
    val scrollStateKey = "${host.id}:${bot.id}:${mainSessionId ?: activeChatId}"
    val listState = rememberSaveable(scrollStateKey, saver = LazyListState.Saver) { LazyListState() }
    var initialScrollDone by rememberSaveable(scrollStateKey) { mutableStateOf(false) }
    var followBottom by rememberSaveable(scrollStateKey) { mutableStateOf(true) }
    var hasNewBelow by remember(scrollStateKey) { mutableStateOf(false) }
    var scrollJob by remember(scrollStateKey) { mutableStateOf<Job?>(null) }
    var followScrollJob by remember(scrollStateKey) { mutableStateOf<Job?>(null) }
    var pageAsked by remember(scrollStateKey) { mutableStateOf<Int?>(null) }
    var highlightedWaitingEntryId by remember(scrollStateKey) { mutableStateOf<String?>(null) }
    var highlightedWaitingNonce by remember(scrollStateKey) { mutableIntStateOf(0) }

    LaunchedEffect(highlightedWaitingEntryId, highlightedWaitingNonce) {
        if (highlightedWaitingEntryId != null) {
            delay(WAITING_CARD_HIGHLIGHT_DURATION_MS)
            highlightedWaitingEntryId = null
        }
    }

    val followSlop = with(density) { 24.dp.toPx() }
    val waitingEdgeTolerancePx = with(density) { 24.dp.roundToPx() }
    val readerScroll = remember(scrollStateKey) { ReaderScroll() }

    val isNearBottom by remember(listState, followSlop) {
        derivedStateOf {
            val info = listState.layoutInfo
            val total = info.totalItemsCount
            if (total == 0) return@derivedStateOf true
            info.distanceToEnd() <= followSlop * 2f
        }
    }

    fun detachFromBottom() {
        scrollJob?.cancel()
        scrollJob = null
        followScrollJob?.cancel()
        followScrollJob = null
        readerScroll.clear()
        followBottom = false
    }

    fun jumpToTimelineIndex(index: Int, animated: Boolean = true) {
        if (index < 0) return
        detachFromBottom()
        scrollJob = scope.launch {
            if (animated) {
                listState.animateScrollToItem(index)
            } else {
                listState.scrollToItem(index)
            }
        }
    }

    fun jumpToWaitingCard(lazyIndex: Int, entryId: String, animated: Boolean = true) {
        if (lazyIndex < 0) return
        detachFromBottom()
        highlightedWaitingEntryId = entryId
        highlightedWaitingNonce += 1
        scrollJob = scope.launch {
            listState.scrollToWaitingCard(
                targetIndex = lazyIndex,
                readerScroll = readerScroll,
                animated = animated,
            )
        }
    }

    fun jumpToBottom(animated: Boolean = true) {
        scrollJob?.cancel()
        followScrollJob?.cancel()
        followScrollJob = null
        readerScroll.clear()
        followBottom = true
        hasNewBelow = false
        scrollJob = scope.launch {
            listState.settleToBottom(
                readerScroll = readerScroll,
                animated = animated,
                onCancelled = { followBottom = false },
            )
        }
    }

    // Scroll to the tail once on initial entry; preserved via rememberSaveable when returning from
    // pushed routes (work sessions, panels, artifacts).
    LaunchedEffect(scrollStateKey, timelineItems.isNotEmpty()) {
        if (timelineItems.isEmpty() || initialScrollDone) return@LaunchedEffect
        val targetIndex = listState.layoutInfo.totalItemsCount.let { if (it > 0) it - 1 else timelineItems.lastIndex }
        listState.scrollToItem(targetIndex.coerceAtLeast(0))
        listState.scrollToEnd()
        initialScrollDone = true
        followBottom = true
    }

    LaunchedEffect(sessionState?.threadRevision) {
        if (initialScrollDone && !followBottom && !isNearBottom && pageAsked == null && timelineItems.isNotEmpty()) {
            hasNewBelow = true
        }
    }

    // Follow new messages only while latched to bottom; never snap back after top history paging.
    LaunchedEffect(listState, scrollStateKey) {
        snapshotFlow { listState.layoutInfo to listState.isScrollInProgress }.collect { (info, scrolling) ->
            val update = resolveTranscriptFollowAction(
                followBottom = followBottom,
                userScroll = readerScroll.take(),
                isScrollInProgress = scrolling,
                isLoadingOlderAnchorPending = pageAsked != null,
                distanceToEndPx = info.distanceToEnd(),
                followSlopPx = followSlop,
            )
            if (update.cancelActiveScroll) {
                scrollJob?.cancel()
                scrollJob = null
                followScrollJob?.cancel()
                followScrollJob = null
            }
            followBottom = update.nextFollowBottom
            if (update.clearHasNewBelow) hasNewBelow = false
            when (update.scrollMode) {
                TranscriptFollowScrollMode.NONE -> Unit
                TranscriptFollowScrollMode.RAW_DELTA -> {
                    if (scrollJob?.isActive != true && followScrollJob?.isActive != true) {
                        if (listState.followTailDeltaSync(update.rawDeltaPx)) {
                            followScrollJob = launch { listState.scrollToEnd() }
                        }
                    }
                }
                TranscriptFollowScrollMode.JUMP_TO_END -> {
                    if (scrollJob?.isActive != true && followScrollJob?.isActive != true) {
                        followScrollJob = launch { listState.scrollToEnd() }
                    }
                }
            }
        }
    }

    fun loadOlder() {
        val model = sessionModel ?: return
        val before = model.state.value.olderCursor ?: return
        detachFromBottom()
        pageAsked = before
        val loading = model.loadOlderPage()
        if (loading == null) {
            pageAsked = null
            return
        }
        scope.launch {
            loading.join()
            if (model.state.value.olderCursor == before) pageAsked = null
        }
    }

    val nearTopForAutoLoad by remember(listState, scrollStateKey) {
        derivedStateOf {
            shouldAutoLoadOlder(
                firstVisibleItemIndex = listState.firstVisibleItemIndex,
                canScrollBackward = listState.canScrollBackward,
                followBottom = followBottom,
                initialScrollDone = initialScrollDone,
                hasOlder = true,
            )
        }
    }
    LaunchedEffect(scrollStateKey, nearTopForAutoLoad, sessionState?.olderCursor) {
        if (nearTopForAutoLoad && sessionState?.hasOlder == true) loadOlder()
    }

    // Keep the reader's visible row anchored in place when older messages prepend above it.
    val asked = pageAsked
    if (asked != null && sessionState != null && sessionState.olderCursor != asked) {
        val items = timelineItems
        val headerCount = if (sessionState.hasOlder) 1 else 0
        SideEffect {
            val visibleRows = listState.layoutInfo.visibleItemsInfo.mapNotNull { info ->
                val key = info.key as? String ?: return@mapNotNull null
                VisibleTranscriptRow(key = key, offsetPx = info.offset)
            }
            val anchor = resolveHistoryScrollAnchor(
                visibleRows = visibleRows,
                newItems = items,
                headerCount = headerCount,
            )
            if (anchor != null) {
                listState.requestScrollToItem(anchor.lazyListIndex, anchor.scrollOffsetPx)
            }
            pageAsked = null
        }
    }

    val botHeaderCount = if (sessionState?.hasOlder == true) 1 else 0
    fun findTimelineIndexForEntry(entryId: String): Int =
        findTranscriptIndexForEntry(
            items = timelineItems,
            entryId = entryId,
            headerCount = botHeaderCount,
        )

    // In-session find state (reuses SessionScreen's sessions.find + offline local fallback).
    val isOnline = host.isOnline
    BackHandler(enabled = sessionState?.findOpen == true) {
        sessionModel?.toggleFind(false)
    }
    val sessionActionBridge = LocalSessionActionBridge.current
    DisposableEffect(sessionActionBridge, sessionModel, sideChat != null) {
        if (sessionActionBridge != null && sessionModel != null) {
            sessionActionBridge.openFind = { sessionModel.toggleFind(true) }
            sessionActionBridge.openSideChat = openSideChat
        }
        onDispose {
            if (sessionActionBridge != null) {
                sessionActionBridge.openFind = null
                sessionActionBridge.openSideChat = null
            }
        }
    }
    var findMatchIds by remember(scrollStateKey) { mutableStateOf<List<String>>(emptyList()) }
    var findMatchIndex by rememberSaveable(scrollStateKey) { mutableIntStateOf(0) }
    var lastAutoJumpedFindQuery by rememberSaveable(scrollStateKey) { mutableStateOf<String?>(null) }
    var findingRemote by remember(scrollStateKey) { mutableStateOf(false) }
    var findUsingLocalFallback by remember(scrollStateKey) { mutableStateOf(false) }

    LaunchedEffect(scrollStateKey, mainSessionId, sessionState?.findOpen, sessionState?.findQuery, isOnline, isPersonalAgent) {
        val activeSid = mainSessionId
        val model = sessionModel
        val open = sessionState?.findOpen == true
        val q = sessionState?.findQuery?.trim().orEmpty()
        if (activeSid == null || model == null || !open || q.isEmpty()) {
            findMatchIds = emptyList()
            findMatchIndex = 0
            lastAutoJumpedFindQuery = null
            findingRemote = false
            findUsingLocalFallback = false
            return@LaunchedEffect
        }
        delay(220)
        findingRemote = true
        val rawEntries = model.state.value.entries
        val searchableEntries = if (isPersonalAgent) withoutHandOuts(rawEntries) else rawEntries
        val outcome = searchSessionFind(
            client = host.client,
            sessionId = activeSid,
            query = q,
            isOnline = isOnline,
            loadedEntries = searchableEntries,
        )
        val ids = outcome.matchIds
        findUsingLocalFallback = outcome.usingLocalFallback
        findMatchIds = ids
        findingRemote = false
        if (lastAutoJumpedFindQuery != q) {
            lastAutoJumpedFindQuery = q
            findMatchIndex = 0
            ids.firstOrNull()?.let { firstId ->
                val target = findTimelineIndexForEntry(firstId)
                if (target >= 0) jumpToTimelineIndex(target)
            }
        } else {
            findMatchIndex = if (ids.isEmpty()) 0 else findMatchIndex.coerceIn(0, ids.lastIndex)
        }
    }

    LaunchedEffect(
        scrollStateKey,
        sessionState?.findOpen,
        sessionState?.findQuery,
        sessionState?.entries?.size,
        findUsingLocalFallback,
        isPersonalAgent,
    ) {
        val state = sessionState ?: return@LaunchedEffect
        val q = state.findQuery.trim()
        if (!findUsingLocalFallback || !state.findOpen || q.isEmpty()) return@LaunchedEffect
        val searchableEntries = if (isPersonalAgent) withoutHandOuts(state.entries) else state.entries
        val localIds = searchableEntries.filter { entryMatchesQuery(it, q) }.map { it.id }
        findMatchIndex = resolveLocalFindRefreshIndex(
            previousMatchIds = findMatchIds,
            previousMatchIndex = findMatchIndex,
            nextMatchIds = localIds,
        )
        findMatchIds = localIds
    }

    fun jumpToFindMatch(nextIndex: Int) {
        val step = resolveSessionFindStep(
            matchIds = findMatchIds,
            nextIndex = nextIndex,
            hasOlder = sessionState?.hasOlder == true,
            findTimelineIndexForEntry = ::findTimelineIndexForEntry,
        ) ?: return
        findMatchIndex = step.matchIndex
        if (step.timelineIndex >= 0) {
            jumpToTimelineIndex(step.timelineIndex)
        } else if (step.needsLoadOlder) {
            loadOlder()
            app.showToast(YuyuStrings.t("Loading earlier messages\u2026"))
        }
    }

    // Focus the forwarded request or the delivery that brought the user to this chat.
    val deliveryMotionEnabled = botMotionEnabled()
    var focusedDeliveryConsumed by remember(host.id, bot.id, focusRequestId) { mutableStateOf(false) }
    LaunchedEffect(focusRequestId, timelineItems, botHeaderCount, hostState.botRequests, focusedDeliveryConsumed) {
        val targetReq = focusRequestId?.takeIf { it.isNotBlank() } ?: return@LaunchedEffect
        if (focusedDeliveryConsumed || timelineItems.isEmpty()) return@LaunchedEffect
        val cardId = hostState.botRequests.singleOrNull {
            it.id == targetReq && isBotRequestAwaitingApproval(it) &&
                (it.escalatedSessionId.isNullOrBlank() || it.escalatedSessionId == mainSessionId)
        }?.escalatedEntryId
        if (!cardId.isNullOrBlank()) {
            val index = findTimelineIndexForEntry(cardId)
            if (index >= 0) {
                val dockIndex = dockMainPendingRequests.indexOfFirst { it.id == cardId }
                if (dockIndex >= 0) sessionModel?.setActiveRequestIndex(dockIndex)
                focusedDeliveryConsumed = true
                initialScrollDone = true
                jumpToWaitingCard(index, cardId, animated = deliveryMotionEnabled)
            }
            return@LaunchedEffect
        }
        val match = findDeliveryTimelineTarget(
            items = timelineItems,
            requestId = targetReq,
            headerCount = botHeaderCount,
            botRequests = hostState.botRequests,
        ) ?: return@LaunchedEffect
        focusedDeliveryConsumed = true
        initialScrollDone = true
        jumpToWaitingCard(match.lazyListIndex, match.entryId, animated = deliveryMotionEnabled)
    }

    fun prefillRevisePrompt(deliverableTitle: String) {
        val prompt = YuyuStrings.tf("Revise “%@”: ", deliverableTitle)
        if (sessionModel != null) {
            sessionModel.appendToDraft(prompt)
        } else {
            botComposer.appendToDraft(prompt)
        }
    }

    fun jumpToDeliveryCard(requestId: String) {
        val match = findDeliveryTimelineTarget(
            items = timelineItems,
            requestId = requestId,
            headerCount = botHeaderCount,
            botRequests = hostState.botRequests,
        )
        if (match != null) {
            jumpToWaitingCard(match.lazyListIndex, match.entryId, animated = deliveryMotionEnabled)
        } else {
            onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, requestId))
        }
    }

    fun openWorkSession(targetHostId: String?, workSessionId: String?) {
        if (workSessionId.isNullOrBlank()) return
        val targetHost = resolveTargetHost(targetHostId)
        if (targetHost != null) {
            onNavigate(AppRoute.Session(SessionRef(targetHost.id, workSessionId)))
        } else {
            app.showToast(YuyuStrings.t("Target computer is not paired on this device."))
        }
    }

    fun sendBotMessage(steerNow: Boolean = false) {
        if (host.state.value.waitingForGroupPermissions(currentChat)) return
        val hasPayload = sessionModel?.state?.value?.hasDraftPayload ?: botComposer.state.value.hasPayload
        if (!hasPayload || activeUploading > 0 || preSessionState.sending) return
        if (sessionModel != null) {
            haptics.confirm()
            when (sessionModel.sendBotDraft(currentChat, steerNow)) {
                BotDraftRoute.MAIN -> jumpToBottom(animated = true)
                BotDraftRoute.SIDE -> showSideQuestion()
            }
        } else {
            botComposer.sendFirstChatMessage(
                bot = bot,
                chatId = activeChatId,
                agentOptions = hostState.agentOptions,
                onSuccess = {
                    haptics.confirm()
                },
                onFailure = { msg ->
                    haptics.reject()
                    app.showToast(msg)
                },
            )
        }
    }

    fun openModelPicker() {
        showModelPicker = true
        if (resolvedModelOptions.isEmpty() && host.isOnline && !loadingModelOptions) {
            loadingModelOptions = true
            modelOptionsLoadFailed = false
            scope.launch {
                var failed = false
                try {
                    failed = host.refreshAgentOptions().isFailure
                } finally {
                    loadingModelOptions = false
                    modelOptionsLoadFailed = failed &&
                        host.isOnline &&
                        host.state.value.agentOptions.none { it.agentId == composerAgentId }
                }
            }
        }
    }

    fun openModePicker() {
        if (isOutsideGroup && (groupConnection == null || groupConnection !== host.botConnection)) return
        showModePicker = true
        if (resolvedModeOption == null && host.isOnline) {
            scope.launch { host.refreshAgentOptions() }
        }
    }

    val handedOff = remember(bot, hostState.botRequests) { handedOffJobs(bot, hostState.botRequests) }
    val problemReportController = rememberProblemReportCardController(
        app = app,
        host = host,
        hostState = hostState,
        sessionId = mainSessionId,
        sessionModel = sessionModel,
        agentId = activeAgentId,
        isOnline = hostOnline,
        localMode = appState.localMode,
        pendingRequests = mainPendingRequests,
        onOpenUrl = { url -> pendingExternalUrl = url },
    )
    val isMainRunning = sessionState?.isRunning == true || preSessionState.sending
    val turnSpinnerOwner = rememberActiveTurnSpinnerOwner(
        sessionKey = scrollStateKey,
        timelineItems = timelineItems,
        entries = sessionState?.entries.orEmpty(),
        isRunning = isMainRunning,
        hasPendingRequests = mainPendingRequests.isNotEmpty(),
    )
    val waitingCapsuleCount = waitingWorkApprovals.size +
        handedOff.needsYou.size +
        (bot.grantAsks?.size ?: 0) +
        (bot.channelReplies?.size ?: 0)
    val activeCapsuleCount = maxOf(
        bot.activeCount,
        botRequests.count {
            it.status == BotRequestStatus.Running ||
                it.status == BotRequestStatus.Queued ||
                it.status == BotRequestStatus.Received
        },
    ) + handedOff.running.size
    val hazeState = rememberYuyuHazeState()
    var bottomTrayHeightPx by remember(bot.id, activeChatId) { mutableIntStateOf(0) }
    val threadBottomPadding = with(density) { bottomTrayHeightPx.toDp() } + 10.dp

    val activeAgent = remember(activeAgentId, hostState.agents) {
        hostState.agents.firstOrNull { it.id == activeAgentId }
    }
    val sessionModelOption = remember(sessionState?.configOptions) {
        sessionState?.configOptions?.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    }
    val activeModelOption = remember(resolvedModelOptions) {
        resolvedModelOptions.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
    }
    val promptCacheSnapshot = remember(
        sessionState?.sessionView,
        sessionState?.summary,
        activeAgent?.account,
        hostState.clockOffsetMs,
    ) {
        resolvePromptCacheSnapshot(
            session = sessionState?.sessionView,
            summary = sessionState?.summary,
            account = activeAgent?.account,
            clockOffsetMs = hostState.clockOffsetMs,
        )
    }
    var cacheNowMs by remember(promptCacheSnapshot.expiry) {
        mutableLongStateOf(System.currentTimeMillis())
    }
    LaunchedEffect(promptCacheSnapshot.expiry) {
        val expiry = promptCacheSnapshot.expiry ?: return@LaunchedEffect
        while (true) {
            val now = System.currentTimeMillis()
            cacheNowMs = now
            val waitMs = nextPromptCacheTickDelayMs(expiry, now) ?: break
            delay(waitMs)
        }
    }
    val limitPendingAgentId = switchTargetId ?: preSessionAgentId?.takeIf { it != bot.agentId }
    val pendingModelOption = if (limitPendingAgentId != null) activeModelOption else null
    val tightestLimitWindow = remember(
        activeAgentId,
        limitPendingAgentId,
        hostState.agents,
        sessionModelOption,
        activeModelOption,
        pendingModelOption,
        sessionState?.summary?.model,
        hostState.agentOptions,
        cacheNowMs,
    ) {
        resolveComposerTightestLimitWindow(
            sessionAgentId = activeAgentId,
            pendingSwitchAgentId = limitPendingAgentId,
            agents = hostState.agents,
            sessionModelOption = if (hasMainSession) sessionModelOption else activeModelOption,
            summaryModel = sessionState?.summary?.model,
            agentOptions = hostState.agentOptions,
            nowMs = cacheNowMs.toDouble(),
            pendingModelOption = pendingModelOption,
        )
    }
    val promptCacheIndicator = remember(
        promptCacheSnapshot,
        isMainRunning,
        cacheNowMs,
        YuyuStrings.currentLocale,
    ) {
        buildPromptCacheFooterIndicator(
            snapshot = promptCacheSnapshot,
            running = isMainRunning,
            nowMs = cacheNowMs,
        )
    }
    val botFooterMetrics = remember(
        tightestLimitWindow,
        appState.planLimitDisplayMode,
        sessionState?.sessionUsage,
        promptCacheIndicator,
        YuyuStrings.currentLocale,
    ) {
        buildComposerFooterModel(
            hostName = hostState.name,
            projectFolder = "",
            tightestLimit = tightestLimitWindow,
            planDisplayMode = appState.planLimitDisplayMode,
            usage = sessionState?.sessionUsage,
            promptCache = promptCacheIndicator,
        ).metrics
    }
    val botProjectsLabel = remember(bot, YuyuStrings.currentLocale) {
        botProjectsChipText(bot)
    }

    CompositionLocalProvider(
        LocalYuyuHazeState provides hazeState,
        LocalGivenAnswers provides (sessionState?.answers ?: SessionAnswers()),
    ) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        // 1. Desktop A·V top bar: tappable chat title switcher + top-right status capsule
        BotChatTopBarV2(
            bot = bot,
            host = host,
            hostName = hostState.name,
            chatTitle = chatTitle,
            isPersonalAgent = isPersonalAgent,
            isOnline = host.isOnline,
            waitingCount = waitingCapsuleCount,
            activeCount = activeCapsuleCount,
            onBack = onBack,
            onOpenChatSwitcher = { showChatSwitcher = true },
            onOpenStatusColumn = { showBotColumn = true },
        )

        AnimatedVisibility(
            visible = sessionState?.findOpen == true,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            SessionFindBar(
                query = sessionState?.findQuery.orEmpty(),
                matchIndex = findMatchIndex,
                matchCount = findMatchIds.size,
                searching = findingRemote,
                onQueryChange = { sessionModel?.updateFindQuery(it) },
                onPrev = { jumpToFindMatch(findMatchIndex - 1) },
                onNext = { jumpToFindMatch(findMatchIndex + 1) },
                onClose = { sessionModel?.toggleFind(false) },
            )
        }

        // Offline banner
        if (!host.isOnline) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.subtle)
                    .padding(horizontal = 16.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.WifiOff, size = 14.dp, tint = colors.ink3)
                SelectionContainer(modifier = Modifier.weight(1f)) {
                    Text(
                        text = YuyuStrings.tf("%@ is offline", hostState.name),
                        style = YuyuType.facts,
                        color = colors.ink2,
                    )
                }
                Text(
                    text = YuyuStrings.t("Retry"),
                    style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(7.dp))
                        .clickable { host.remote?.retry() }
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                )
            }
        }

        if (syncingGroup && hostState.botListReadFailed) {
            var retrying by remember(host, activeChatId) { mutableStateOf(false) }
            Row(
                modifier = Modifier.fillMaxWidth().background(colors.subtle).padding(start = 16.dp, end = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    YuyuStrings.t("Couldn’t sync group permissions. Try again."),
                    modifier = Modifier.weight(1f),
                    style = YuyuType.facts,
                    color = colors.ink2,
                )
                TextButton(
                    enabled = !retrying,
                    onClick = {
                        retrying = true
                        scope.launch {
                            try {
                                host.refreshBots()
                            } finally {
                                retrying = false
                            }
                        }
                    },
                ) { Text(YuyuStrings.t("Retry")) }
            }
        }

        // Paused banner with Resume & held calls review
        if (bot.paused) {
            val heldCount = bot.pausedCalls?.size ?: 0
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.warningTint)
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Pause, size = 14.dp, tint = colors.warning)
                SelectionContainer(modifier = Modifier.weight(1f)) {
                    Text(
                        text = if (heldCount > 0) {
                            YuyuStrings.tf("Paused · %lld calls held", heldCount.toLong())
                        } else {
                            YuyuStrings.t("This Bot is paused and won't dispatch new work.")
                        },
                        style = YuyuType.facts,
                        color = colors.warning,
                        maxLines = 2,
                    )
                }
                if (heldCount > 0) {
                    Text(
                        text = YuyuStrings.t("Review"),
                        style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.ink,
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable { showPausedCalls = true }
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                    )
                }
                Text(
                    text = YuyuStrings.t("Resume"),
                    style = YuyuType.buttonSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable(enabled = host.isOnline) { host.setBotPaused(bot.id, false) }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }

        // 2. Main conversation thread (Haze source) + floating glass docks & composer overlay
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .imePadding()
                    .yuyuHazeSource(hazeState),
            ) {
                when {
                    mainSessionId == null -> {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(bottom = threadBottomPadding),
                        ) {
                            BotEmptyChatView(
                                bot = bot,
                                host = host,
                                hostName = hostState.name,
                                hostChannels = hostChannels,
                                isDefaultChat = isDefaultChat,
                                isSoleEmptyChat = isSoleEmptyChat,
                                isPersonalAgent = isPersonalAgent,
                                otherBots = otherBots,
                                isOnline = host.isOnline,
                                sending = preSessionState.sending || syncingGroup,
                                onPickSuggestion = { promptText ->
                                    if (host.state.value.waitingForGroupPermissions(currentChat)) return@BotEmptyChatView
                                    botComposer.sendFirstChatMessage(
                                        suggestion = promptText,
                                        bot = bot,
                                        chatId = activeChatId,
                                        agentOptions = hostState.agentOptions,
                                        onSuccess = { haptics.confirm() },
                                        onFailure = { msg ->
                                            haptics.reject()
                                            app.showToast(msg)
                                        },
                                    )
                                },
                                onAttachPhotos = { attachmentPickers.pickImages() },
                                onAttachFiles = { attachmentPickers.pickFiles() },
                            )
                        }
                    }
                    sessionState == null || (sessionState.thread == null && sessionState.error == null) -> {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(bottom = threadBottomPadding),
                            contentAlignment = Alignment.Center,
                        ) {
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                DotMatrix(size = 20.dp, color = colors.ink3, animated = true)
                                Text(
                                    text = YuyuStrings.t("Opening conversation…"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                    }
                    timelineItems.isEmpty() -> {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .padding(bottom = threadBottomPadding),
                        ) {
                            BotEmptyChatView(
                                bot = bot,
                                host = host,
                                hostName = hostState.name,
                                hostChannels = hostChannels,
                                isDefaultChat = isDefaultChat,
                                isSoleEmptyChat = isSoleEmptyChat,
                                isPersonalAgent = isPersonalAgent,
                                otherBots = otherBots,
                                isOnline = host.isOnline,
                                sending = isMainRunning || syncingGroup,
                                onPickSuggestion = { promptText ->
                                    if (host.state.value.waitingForGroupPermissions(currentChat)) return@BotEmptyChatView
                                    haptics.confirm()
                                    sessionModel.sendSuggestion(promptText)
                                },
                                onAttachPhotos = { attachmentPickers.pickImages() },
                                onAttachFiles = { attachmentPickers.pickFiles() },
                            )
                        }
                    }
                    else -> {
                        val activeSid = mainSessionId
                        val botSessionStatus = sessionState.sessionView?.status ?: sessionState.summary?.status
                        val botSessionOrigin = sessionState.sessionView?.origin ?: sessionState.summary?.origin
                        val sessionBot = sessionState.sessionView?.bot ?: sessionState.summary?.bot
                        val firstEntryId = if (sessionState.hasOlder) null else sessionState.entries.firstOrNull()?.id
                        val botNoticeActionsById = remember(
                            sessionState.entries,
                            sessionState.hasOlder,
                            botSessionStatus,
                            botSessionOrigin,
                            sessionState.summary?.supportsTargetedRetry,
                            hostOnline,
                        ) {
                            resolveNoticeCardActionsMap(
                                entries = sessionState.entries,
                                hasOlder = sessionState.hasOlder,
                                status = botSessionStatus,
                                origin = botSessionOrigin,
                                allowLatePlan = sessionState.summary?.supportsTargetedRetry == true,
                                isOnline = hostOnline,
                                isArchived = false,
                            )
                        }
                        val botMediaProjectPath = sessionState.sessionView?.projectPath.orEmpty()
                        val openImage: (ConversationImage, ByteArray?) -> Unit = { picked, preloadedBytes ->
                            viewingImages = buildViewerGallery(
                                entries = sessionState.entries,
                                expandedTools = expandedTools,
                                picked = picked,
                                preloadedFullBytes = preloadedBytes,
                                loadBytes = { item ->
                                    loadConversationImageBytes(
                                        host = host,
                                        sessionId = activeSid,
                                        image = item,
                                        projectPath = botMediaProjectPath,
                                    )
                                },
                            )
                        }
                        LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxSize().nestedScroll(readerScroll),
                            contentPadding = PaddingValues(top = 8.dp, bottom = threadBottomPadding),
                        ) {
                        if (sessionState.hasOlder) {
                            item(key = "bot_load_older", contentType = "load_older") {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 8.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(colors.subtle)
                                            .clickable(enabled = !sessionState.loadingOlder) {
                                                loadOlder()
                                            }
                                            .padding(horizontal = 14.dp, vertical = 6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        if (sessionState.loadingOlder) {
                                            DotMatrix(size = 10.dp, color = colors.ink3, animated = true)
                                            Text(
                                                text = YuyuStrings.t("Loading earlier\u2026"),
                                                style = YuyuType.tag,
                                                color = colors.ink3,
                                            )
                                        } else {
                                            YuyuIconView(icon = YuyuIcon.ArrowUp, size = 12.dp, tint = colors.ink2)
                                            Text(
                                                text = YuyuStrings.t("Load earlier messages"),
                                                style = YuyuType.tag,
                                                color = colors.ink2,
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        items(
                            items = timelineItems,
                            key = { it.stableKey },
                            contentType = { it.contentType },
                        ) { item ->
                            val isWaitingHighlighted = highlightedWaitingEntryId != null &&
                                timelineItemMatchesEntryId(item, highlightedWaitingEntryId!!)
                            WaitingCardHighlightFrame(
                                highlighted = isWaitingHighlighted,
                                pauseView = cardsPauseView.takeIf {
                                    mainPendingRequests.any { timelineItemMatchesEntryId(item, it.id) }
                                },
                            ) {
                            when (item) {
                                is SessionTimelineItem.WorkGroup -> WorkGroupRow(
                                    group = item,
                                    sessionId = activeSid,
                                    projectFolder = "",
                                    host = host,
                                    expandedTools = expandedTools,
                                    loadingToolIds = loadingToolIds,
                                    onFetchFullTool = { entryId ->
                                        if (entryId !in loadingToolIds && host.isOnline) {
                                            loadingToolIds = loadingToolIds + entryId
                                            scope.launch {
                                                runCatching {
                                                    val json = host.client.entry(activeSid, entryId)
                                                    (ThreadEntry.fromJson(json) as? ThreadEntry.Tool)?.entry
                                                }.onSuccess { full ->
                                                    if (full != null) expandedTools[entryId] = full
                                                }
                                                loadingToolIds = loadingToolIds - entryId
                                            }
                                        }
                                    },
                                    onOpenFile = { _, _ -> },
                                    onOpenImage = openImage,
                                    onUndoMemory = { memId ->
                                        scope.launch {
                                            runCatching { host.client.undoMemory(activeSid, memId) }
                                                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Undo failed")) }
                                        }
                                    },
                                    onOpenBotMemory = {
                                        onNavigate(AppRoute.BotPanel(host.id, bot.id, BotPanelSection.Memory))
                                    },
                                    disclosures = sessionModel.disclosures,
                                    activeSpinnerStepId = turnSpinnerOwner.activeWorkGroupSpinnerStepId(item.id),
                                )

                                is SessionTimelineItem.Changes -> ChangesCard(
                                    item = item,
                                    projectFolder = "",
                                    disclosures = sessionModel.disclosures,
                                    expandedTools = expandedTools,
                                    loadingToolIds = loadingToolIds,
                                    onFetchFullTool = { entryId ->
                                        if (entryId !in loadingToolIds && host.isOnline) {
                                            loadingToolIds = loadingToolIds + entryId
                                            scope.launch {
                                                runCatching {
                                                    val json = host.client.entry(activeSid, entryId)
                                                    (ThreadEntry.fromJson(json) as? ThreadEntry.Tool)?.entry
                                                }.onSuccess { full ->
                                                    if (full != null) expandedTools[entryId] = full
                                                }
                                                loadingToolIds = loadingToolIds - entryId
                                            }
                                        }
                                    },
                                    onOpenFile = { _, _ -> },
                                )

                                is SessionTimelineItem.WorkflowCard -> workflows?.Suggested(item.suggestion, chatWrites)

                                is SessionTimelineItem.TurnFooter -> TurnFooterRow(
                                    item = item,
                                    onCopied = { app.showToast(YuyuStrings.t("Copied")) },
                                )

                                is SessionTimelineItem.Entry -> {
                                    when (val entry = item.entry) {
                                        is ThreadEntry.User -> {
                                            val kettuEv = entry.entry.kettuEvent
                                            val fromHandoff = entry.entry.from?.handoff
                                            if (hostState.supportsPersonalAgent && fromHandoff != null) {
                                                PersonalAgentHandoffResultCard(
                                                    entryId = entry.id,
                                                    handoff = fromHandoff,
                                                    host = host,
                                                    hostState = hostState,
                                                    app = app,
                                                    currentBotId = bot.id,
                                                    parentSessionId = activeSid,
                                                    onOpenArtifact = { deliverable ->
                                                        onNavigate(
                                                            AppRoute.Artifact(
                                                                hostId = host.id,
                                                                artifactId = deliverable.artifactId,
                                                                sourceHostId = deliverable.hostId,
                                                                sourceSessionId = activeSid,
                                                                sourceBotId = bot.id,
                                                                sourceTitle = deliverable.title.takeIf { it.isNotBlank() },
                                                                sourceArtifactType = deliverable.artifactType,
                                                            ),
                                                        )
                                                    },
                                                    onAskForChanges = ::prefillRevisePrompt,
                                                    onRequestReassign = { req -> reassignRequest = req },
                                                    onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                                    onOpenTask = { bid, rid ->
                                                        onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                                    },
                                                )
                                            } else if (kettuEv?.isKettuDivider == true) {
                                                YuyuDividerRow(entry = entry.entry)
                                            } else if (kettuEv != null) {
                                                YuyuEventLine(
                                                    entry = entry.entry,
                                                    currentHostId = host.id,
                                                    onOpenSession = { ref -> openWorkSession(ref.hostId, ref.sessionId) },
                                                )
                                            } else {
                                                UserMessageBubble(
                                                    entry = entry.entry,
                                                    botPrompt = remember(entry.entry, firstEntryId, botSessionOrigin, sessionBot) {
                                                        entry.entry.botPrompt(firstEntryId, botSessionOrigin, sessionBot)
                                                    },
                                                    sessionId = activeSid,
                                                    host = host,
                                                    highlightQuery = if (sessionState.findOpen) sessionState.findQuery else "",
                                                    onOpenFile = {},
                                                    onOpenImage = openImage,
                                                    onLinkClick = ::handleBotLink,
                                                    onOpenSession = { targetSid ->
                                                        onNavigate(AppRoute.Session(SessionRef(host.id, targetSid)))
                                                    },
                                                    onCopied = { app.showToast(YuyuStrings.t("Copied")) },
                                                )
                                            }
                                        }

                                        is ThreadEntry.Agent -> AgentReplyBlock(
                                            entry = entry.entry,
                                            sessionId = activeSid,
                                            sessionModel = sessionModel,
                                            host = host,
                                            highlightQuery = if (sessionState.findOpen) sessionState.findQuery else "",
                                            onLinkClick = ::handleBotLink,
                                            onShellCommand = sessionModel::shellCommand,
                                            onOpenFile = {},
                                            onOpenImage = openImage,
                                            onAnnotated = { app.showToast(YuyuStrings.t("Added to composer")) },
                                            onAskSideChat = if (sideChat == null) null else ::showSideQuestion,
                                            showStreamingSpinner = turnSpinnerOwner.showsAgentReplySpinner(entry.id),
                                            projectPath = botMediaProjectPath,
                                        )

                                        is ThreadEntry.BotDispatch -> BotDispatchCard(
                                            entry = entry.entry,
                                            request = hostState.botRequests.firstOrNull { it.id == entry.entry.requestId },
                                            projectIcon = resolveProjectIcon(
                                                entry.entry.targetHostId,
                                                entry.entry.projectPath,
                                            ),
                                            onOpenSession = entry.entry.sessionId?.let { sid ->
                                                { openWorkSession(entry.entry.targetHostId, sid) }
                                            },
                                            onDetachSession = entry.entry.sessionId?.let { sid ->
                                                {
                                                    val targetHost = resolveTargetHost(entry.entry.targetHostId) ?: host
                                                    targetHost.detachBotSession(sid) {
                                                        app.showToast(YuyuStrings.t("Detached to normal session"))
                                                    }
                                                }
                                            },
                                            onRetry = { host.retryPendingBotRequest(entry.entry.requestId) },
                                            onCancel = { host.cancelBotRequest(entry.entry.requestId) },
                                        )

                                        is ThreadEntry.BotHandoff -> {
                                            val handoff = entry.entry
                                            val usePersonalHandoff = hostState.supportsPersonalAgent && (
                                                isPersonalAgent ||
                                                    !handoff.handoffId.isNullOrBlank() ||
                                                    !handoff.deliverables.isNullOrEmpty() ||
                                                    handoff.reassignedTo != null
                                                )
                                            if (usePersonalHandoff) {
                                                val hasReturnCard = !handoff.handoffId.isNullOrBlank() &&
                                                    timelineItems.any { item ->
                                                        val u = (item as? SessionTimelineItem.Entry)?.entry as? ThreadEntry.User
                                                        u?.entry?.from?.handoff?.id == handoff.handoffId
                                                    }
                                                PersonalAgentHandoffCard(
                                                    entry = handoff,
                                                    host = host,
                                                    hostState = hostState,
                                                    app = app,
                                                    currentBotId = bot.id,
                                                    parentSessionId = activeSid,
                                                    hasSeparateReturnCard = hasReturnCard,
                                                    onOpenBot = {
                                                        onNavigate(AppRoute.BotPage(host.id, handoff.botId))
                                                    },
                                                    onOpenArtifact = { deliverable ->
                                                        onNavigate(
                                                            AppRoute.Artifact(
                                                                hostId = host.id,
                                                                artifactId = deliverable.artifactId,
                                                                sourceHostId = deliverable.hostId,
                                                                sourceSessionId = activeSid,
                                                                sourceBotId = bot.id,
                                                                sourceTitle = deliverable.title.takeIf { it.isNotBlank() },
                                                                sourceArtifactType = deliverable.artifactType,
                                                            ),
                                                        )
                                                    },
                                                    onRequestReassign = { req -> reassignRequest = req },
                                                    onAskForChanges = ::prefillRevisePrompt,
                                                    onJumpToDelivery = ::jumpToDeliveryCard,
                                                    onRetryRequest = { rid -> host.retryPendingBotRequest(rid) },
                                                    onCancelRequest = { rid -> host.cancelBotRequest(rid) },
                                                    onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                                    onOpenTask = { bid, rid ->
                                                        onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                                    },
                                                )
                                            } else {
                                                BotHandoffRow(
                                                    entry = handoff,
                                                    onOpenBot = {
                                                        onNavigate(AppRoute.BotPage(host.id, handoff.botId))
                                                    },
                                                )
                                            }
                                        }

                                        is ThreadEntry.BotChange -> BotChangeTimelineCard(
                                            entry = entry.entry,
                                            sessionId = activeSid,
                                            hostState = hostState,
                                            host = host,
                                            onEditFirst = { prefill ->
                                                onNavigate(AppRoute.NewBot(host.id, prefill))
                                            },
                                            onJumpToPending = if (entry.entry.outcome == null) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                        )

                                        is ThreadEntry.BotReceipt -> {
                                            if (shouldRenderPersonalReceiptCard(entry.entry, hostState, isPersonalAgent)) {
                                                PersonalAgentReceiptCard(
                                                    entry = entry.entry,
                                                    host = host,
                                                    hostState = hostState,
                                                    app = app,
                                                    parentSessionId = activeSid,
                                                    hasSeparateDeliveryCard = { reqId ->
                                                        timelineItems.any { item ->
                                                            val d = (item as? SessionTimelineItem.Entry)?.entry as? ThreadEntry.BotDelivery
                                                            d?.entry?.requestId == reqId
                                                        }
                                                    },
                                                    onOpenArtifact = { deliverable ->
                                                        onNavigate(
                                                            AppRoute.Artifact(
                                                                hostId = host.id,
                                                                artifactId = deliverable.artifactId,
                                                                sourceHostId = deliverable.hostId,
                                                                sourceSessionId = activeSid,
                                                                sourceBotId = bot.id,
                                                                sourceTitle = deliverable.title.takeIf { it.isNotBlank() },
                                                                sourceArtifactType = deliverable.artifactType,
                                                            ),
                                                        )
                                                    },
                                                    onAskForChanges = ::prefillRevisePrompt,
                                                    onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                                    onOpenTask = { bid, rid ->
                                                        onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                                    },
                                                    onRequestReassign = { req -> reassignRequest = req },
                                                    onJumpToDelivery = ::jumpToDeliveryCard,
                                                    onRetryRequest = { rid -> host.retryPendingBotRequest(rid) },
                                                    onCancelRequest = { rid -> host.cancelBotRequest(rid) },
                                                )
                                            } else {
                                                BotReceiptCard(
                                                    entry = entry.entry,
                                                    host = host,
                                                    hostState = hostState,
                                                    onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                                    onOpenTask = { bid, rid ->
                                                        onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                                    },
                                                )
                                            }
                                        }

                                        is ThreadEntry.BotDelivery -> {
                                            val liveReq = hostState.botRequests.firstOrNull { it.id == entry.entry.requestId }
                                            if (shouldRenderPersonalDeliverablesCard(entry.entry, liveReq, hostState.supportsPersonalAgent)) {
                                                PersonalAgentDeliverablesCard(
                                                    entry = entry.entry,
                                                    host = host,
                                                    hostState = hostState,
                                                    app = app,
                                                    currentBotId = bot.id,
                                                    parentSessionId = activeSid,
                                                    onOpenArtifact = { deliverable ->
                                                        onNavigate(
                                                            AppRoute.Artifact(
                                                                hostId = host.id,
                                                                artifactId = deliverable.artifactId,
                                                                sourceHostId = deliverable.hostId,
                                                                sourceSessionId = activeSid,
                                                                sourceBotId = bot.id,
                                                                sourceTitle = deliverable.title.takeIf { it.isNotBlank() },
                                                                sourceArtifactType = deliverable.artifactType,
                                                            ),
                                                        )
                                                    },
                                                    onAskForChanges = ::prefillRevisePrompt,
                                                    onRequestReassign = { req -> reassignRequest = req },
                                                    onRetryRequest = { rid -> host.retryPendingBotRequest(rid) },
                                                    onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                                    onOpenTask = { bid, rid ->
                                                        onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                                    },
                                                )
                                            } else {
                                                BotDeliveryCard(
                                                    entry = entry.entry,
                                                    host = host,
                                                    hostState = hostState,
                                                    onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                                    onOpenTask = { bid, rid ->
                                                        onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                                    },
                                                )
                                            }
                                        }

                                        is ThreadEntry.BotNotice -> BotNoticeCard(
                                            entry = entry.entry,
                                            hostState = hostState,
                                            onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                            onOpenTask = { bid, rid ->
                                                onNavigate(AppRoute.BotTaskDetail(host.id, bid, rid))
                                            },
                                        )

                                        is ThreadEntry.BotEvent -> BotEventLine(entry = entry.entry)

                                        is ThreadEntry.BotTargetAccess -> BotTargetAccessCard(
                                            entry = entry.entry,
                                            sessionId = activeSid,
                                            host = host,
                                        )

                                        is ThreadEntry.BotSshAccess -> BotSshAccessCard(
                                            entry = entry.entry,
                                            sessionId = activeSid,
                                            host = host,
                                        )

                                        is ThreadEntry.BotChannelReply -> BotChannelReplyCard(
                                            entry = entry.entry,
                                            host = host,
                                        )

                                        is ThreadEntry.BotWorkRequest -> BotWorkRequestCard(
                                            entry = entry.entry,
                                            app = app,
                                            host = host,
                                            hostState = hostState,
                                            sessionId = activeSid,
                                            onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                                            onAnswer = { decision, payload ->
                                                sessionModel.answerRequest(
                                                    ThreadRequest.BotWorkRequest(entry.entry),
                                                    decision,
                                                    payload,
                                                )
                                            },
                                            onFocusPending = if (entry.entry.waits) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                        )

                                        is ThreadEntry.RoutineChange -> RoutineChangeTimelineCard(
                                            entry = entry.entry,
                                            agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId,
                                            hostName = hostState.name,
                                            onJumpToPending = if (entry.entry.outcome == null) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                            onOpenRoutine = { routineId ->
                                                onNavigate(AppRoute.RoutineDetail(host.id, routineId))
                                            },
                                        )

                                        is ThreadEntry.McpChange -> McpChangeTimelineItem(
                                            entry = entry.entry,
                                            agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId,
                                            hostState = hostState,
                                            connected = host.isOnline,
                                            answersInDock = true,
                                            onJumpToPending = if (entry.entry.outcome == null) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                            onUndo = { sessionModel.undoMcpChange(entry.id) },
                                            onOpenMarketplace = {
                                                onNavigate(AppRoute.Marketplace(host.id, MarketTabKind.Installed))
                                            },
                                        )

                                        is ThreadEntry.Subagent -> SubagentCard(
                                            entry = entry.entry,
                                            host = host,
                                            sessions = hostState.sessions,
                                            onNavigate = onNavigate,
                                        )

                                        is ThreadEntry.Takeover -> TakeoverDivider(
                                            entry = entry.entry,
                                            agentName = hostState.agents.firstOrNull { it.id == entry.entry.agentId }?.name
                                                ?: entry.entry.agentId,
                                        )

                                        is ThreadEntry.Compaction -> CompactionCard(entry.entry)

                                        is ThreadEntry.Notice -> NoticeCard(
                                            entry = entry.entry,
                                            actions = botNoticeActionsById[entry.entry.id] ?: NoticeCardActions(),
                                            actionBusy = sessionState.noticeActionBusy,
                                            onRetry = { sessionModel?.retryTurn(failure = sessionState.retryFailure) },
                                            onResume = { sessionModel?.resumeTurn() },
                                            onOpenUsage = { onNavigate(AppRoute.Usage(host.id, quota = true)) },
                                            onLinkClick = { url -> handleBotLink(url) },
                                            onOpenMcpServer = { serverId -> onNavigate(AppRoute.McpServerDetail(host.id, serverId)) },
                                        )

                                        is ThreadEntry.ControlNote -> ControlNoteRow(
                                            entry = entry.entry,
                                            agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId,
                                        )

                                        is ThreadEntry.Git -> GitEventRow(
                                            entry = entry.entry,
                                            onOpenUrl = { url -> pendingExternalUrl = url },
                                        )

                                        is ThreadEntry.Artifact -> ArtifactRow(
                                            entry = entry.entry,
                                            host = host,
                                            onNavigate = onNavigate,
                                        )

                                        is ThreadEntry.TaskDelivery -> workflows?.Delivered(entry.entry, chatWrites)

                                        is ThreadEntry.PluginDenial -> PluginDenialCard(entry.entry)
                                        is ThreadEntry.GenUi -> GenUiTimelineCard(
                                            entry = entry.entry,
                                            sessionId = activeSid,
                                            host = host,
                                            isOnline = host.isOnline,
                                            onOpenArtifact = { artifactId ->
                                                onNavigate(AppRoute.Artifact(host.id, artifactId))
                                            },
                                            onToast = { app.showToast(it) },
                                        )

                                        is ThreadEntry.SshAccess -> SshAccessTimelineItem(
                                            entry = entry.entry,
                                            agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId,
                                            hostName = hostState.name,
                                            connected = host.isOnline,
                                            activeLeaseIds = hostState.activeSshLeaseIds,
                                            answersInDock = true,
                                            onJumpToPending = if (entry.entry.outcome == null) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                            onRevokeLease = { leaseId -> host.revokeSshLease(leaseId = leaseId) },
                                            onToast = { app.showToast(it) },
                                        )

                                        is ThreadEntry.SshExec -> SshExecTimelineItem(
                                            entry = entry.entry,
                                            agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId,
                                            hostName = hostState.name,
                                            connected = host.isOnline,
                                            answersInDock = true,
                                            onJumpToPending = if (
                                                entry.entry.phase == SshExecPhase.PENDING_EXEC ||
                                                entry.entry.phase == SshExecPhase.PENDING_ROLLOUT
                                            ) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                            onToast = { app.showToast(it) },
                                        )

                                        is ThreadEntry.SshAlert -> SshAlertCard(
                                            entry = entry.entry,
                                            hostName = hostState.name,
                                        )
                                        is ThreadEntry.SwarmReceipt -> Unit

                                        is ThreadEntry.Decision -> {
                                            val d = entry.entry
                                            val selectedId = decisionSelections[d.id] ?: d.defaultOptionId.orEmpty()
                                            val activeAgentDisplay = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId
                                            DecisionThreadCard(
                                                entry = d,
                                                sessionId = activeSid,
                                                agentId = activeAgentId,
                                                agentName = activeAgentDisplay,
                                                host = host,
                                                selectedOptionId = selectedId,
                                                onSelectOption = { optId -> decisionSelections[d.id] = optId },
                                                onOpenCompare = { comparingDecision = d },
                                                onJumpToDock = if (d.isWaiting && d.blocking && !sessionState.answers.hides(ThreadRequest.Decision(d))) {
                                                    {
                                                        val idx = dockMainPendingRequests.indexOfFirst { it.id == d.id }
                                                        if (idx >= 0) {
                                                            sessionModel.setActiveRequestIndex(idx)
                                                            sessionModel.setReplyInstead(false)
                                                        }
                                                    }
                                                } else {
                                                    null
                                                },
                                                onPick = if (d.isWaiting && !d.blocking) {
                                                    { optId ->
                                                        sessionModel.answerRequest(
                                                            ThreadRequest.Decision(d),
                                                            "pick",
                                                            mapOf("optionId" to optId),
                                                        )
                                                    }
                                                } else {
                                                    null
                                                },
                                                onToast = { app.showToast(it) },
                                            )
                                        }

                                        is ThreadEntry.RemoteDelegation -> RemoteDelegationRow(
                                            entry = entry.entry,
                                            app = app,
                                            currentHost = host,
                                            allEntries = sessionState.entries,
                                            onOpenSession = { targetHostId, targetSessionId ->
                                                onNavigate(AppRoute.Session(SessionRef(targetHostId, targetSessionId)))
                                            },
                                        )

                                        is ThreadEntry.FileAccess -> FileAccessTimelineRow(
                                            entry = entry.entry,
                                            allEntries = sessionState.entries,
                                            agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                ?: activeAgentId,
                                            hostName = hostState.name,
                                            isOnline = host.isOnline,
                                            onDecline = {
                                                sessionModel.answerRequest(
                                                    ThreadRequest.FileAccess(entry.entry),
                                                    "decline",
                                                    emptyMap(),
                                                )
                                            },
                                            onDismissFallback = {
                                                scope.launch {
                                                    runCatching {
                                                        host.client.dismissFileAccessFallback(activeSid, entry.entry.id)
                                                    }.onFailure { err ->
                                                        app.showToast(err.message ?: YuyuStrings.t("Dismiss failed"))
                                                    }
                                                }
                                            },
                                            onJumpToPending = if (entry.entry.isWaiting) {
                                                {
                                                    val idx = dockMainPendingRequests.indexOfFirst { it.id == entry.id }
                                                    if (idx >= 0) {
                                                        sessionModel.setActiveRequestIndex(idx)
                                                        sessionModel.setReplyInstead(false)
                                                    }
                                                }
                                            } else {
                                                null
                                            },
                                        )

                                        is ThreadEntry.TurnEnd -> Column {
                                            EmptyReplyUnderTurn(
                                                endId = entry.id,
                                                state = sessionState,
                                                archived = false,
                                                isOnline = hostOnline,
                                                onRetry = { sessionModel?.retryEmptyReply(it) },
                                            )
                                            TurnEndRow(entry.entry)
                                        }
                                        is ThreadEntry.Unsupported -> UnsupportedRow(
                                            kind = entry.kind,
                                            computerName = hostState.name,
                                        )

                                        is ThreadEntry.Tool -> {
                                            val inlineQuestions = entry.toPendingRequest() as? ThreadRequest.Questions
                                            if (inlineQuestions != null) {
                                                InlineQuestionsThreadCard(
                                                    request = inlineQuestions,
                                                    agentId = activeAgentId,
                                                    agentName = hostState.agents.firstOrNull { it.id == activeAgentId }?.name
                                                        ?: activeAgentId,
                                                    failure = sessionState.answers.failure(inlineQuestions),
                                                    onAnswer = { decision, payload ->
                                                        sessionModel.answerRequest(inlineQuestions, decision, payload)
                                                    },
                                                )
                                            } else {
                                                ThreadRequestTimelineCard(
                                                    entry = entry,
                                                    onJumpToPendingRequest = { reqId ->
                                                        val idx = dockMainPendingRequests.indexOfFirst { it.id == reqId }
                                                        if (idx >= 0) {
                                                            sessionModel.setActiveRequestIndex(idx)
                                                            sessionModel.setReplyInstead(false)
                                                        }
                                                    },
                                                    onUndoMemory = { memId ->
                                                        scope.launch {
                                                            runCatching { host.client.undoMemory(activeSid, memId) }
                                                        }
                                                    },
                                                    onUndoSettings = { entryId ->
                                                        scope.launch {
                                                            runCatching { host.client.undoSettingsChange(activeSid, entryId) }
                                                        }
                                                    },
                                                )
                                            }
                                        }

                                        is ThreadEntry.DeviceAccess,
                                        is ThreadEntry.ExtensionChange,
                                        is ThreadEntry.ProjectMcp,
                                        is ThreadEntry.HostRequest,
                                        is ThreadEntry.Memory,
                                        is ThreadEntry.ControlAsk,
                                        is ThreadEntry.ProjectHooks,
                                        is ThreadEntry.ProblemReport,
                                        is ThreadEntry.MarketPublish,
                                        is ThreadEntry.SettingsChange,
                                        is ThreadEntry.SurfaceAccess,
                                        -> ThreadRequestTimelineCard(
                                            entry = entry,
                                            onJumpToPendingRequest = { reqId ->
                                                val idx = dockMainPendingRequests.indexOfFirst { it.id == reqId }
                                                if (idx >= 0) {
                                                    sessionModel.setActiveRequestIndex(idx)
                                                    sessionModel.setReplyInstead(false)
                                                }
                                            },
                                            onUndoMemory = { memId ->
                                                scope.launch {
                                                    runCatching { host.client.undoMemory(activeSid, memId) }
                                                }
                                            },
                                            onUndoSettings = { entryId ->
                                                scope.launch {
                                                    runCatching { host.client.undoSettingsChange(activeSid, entryId) }
                                                }
                                            },
                                        )

                                        is ThreadEntry.Thought,
                                        is ThreadEntry.Plan,
                                        -> Unit
                                    }
                                }
                            }
                            }
                        }

                        if (turnSpinnerOwner.showsWorkingFooter()) {
                            item(key = "bot_working_footer", contentType = "working_footer") {
                                WorkingFooterRow()
                            }
                        }
                        }
                    }
                }
            }

            // Floating bottom overlay: JumpButton / WaitingBelowChip + measured work approval dock & composer tray
            val firstWaitingTarget = remember(timelineItems, mainPendingRequests, botHeaderCount) {
                findFirstWaitingCardTarget(
                    items = timelineItems,
                    pendingRequests = mainPendingRequests,
                    headerCount = botHeaderCount,
                )
            }
            val waitingTargetPosition by remember(
                listState,
                firstWaitingTarget?.lazyListIndex,
                waitingEdgeTolerancePx,
            ) {
                derivedStateOf {
                    val targetIdx = firstWaitingTarget?.lazyListIndex ?: return@derivedStateOf null
                    listState.layoutInfo.waitingCardViewportPosition(
                        targetLazyIndex = targetIdx,
                        edgeTolerancePx = waitingEdgeTolerancePx,
                    )
                }
            }
            var deliveryExpanded by rememberSaveable(scrollStateKey) { mutableStateOf(false) }
            var selectedDeliveryId by rememberSaveable(scrollStateKey) { mutableStateOf<String?>(null) }
            val deliveryDock = reconcileDeliveryDockState(
                deliveries = if (sessionModel != null && sessionState != null) pendingDeliveries else emptyList(),
                hasBlockingApproval = dockMainPendingRequests.isNotEmpty() || dockWorkApprovals.isNotEmpty(),
                expanded = deliveryExpanded,
                selectedId = selectedDeliveryId,
            )
            LaunchedEffect(deliveryDock.expanded, deliveryDock.selectedId) {
                if (deliveryExpanded != deliveryDock.expanded) deliveryExpanded = deliveryDock.expanded
                if (selectedDeliveryId != deliveryDock.selectedId) selectedDeliveryId = deliveryDock.selectedId
            }
            if (!deliveryDock.visible) {
                deliveryPause.composer(draft = activeDraft)
            }
            BackHandler(enabled = deliveryDock.visible && deliveryDock.expanded) {
                deliveryExpanded = false
            }

            val isFirstWaitingDockedAtBottom = firstWaitingTarget?.request?.let { req ->
                req in dockMainPendingRequests || (deliveryDock.visible && req in pendingDeliveries)
            } ?: false
            val botJumpControl = resolveThreadJumpControl(
                hasTimelineItems = timelineItems.isNotEmpty(),
                isNearBottom = isNearBottom || (followBottom && mainPendingRequests.isEmpty()),
                replyInsteadMode = sessionState?.replyInsteadMode == true,
                hasPendingRequests = mainPendingRequests.isNotEmpty(),
                firstWaitingTarget = firstWaitingTarget,
                targetViewportPosition = waitingTargetPosition,
                isFirstWaitingDockedAtBottom = isFirstWaitingDockedAtBottom,
                lastTurnFailed = false,
                isRunning = isMainRunning,
                hasNewBelow = hasNewBelow,
            )
            var lastVisibleBotJumpControl by remember(scrollStateKey) {
                mutableStateOf<ThreadJumpControl>(ThreadJumpControl.Hidden)
            }
            if (botJumpControl !is ThreadJumpControl.Hidden) {
                lastVisibleBotJumpControl = botJumpControl
            }
            Column(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .imePadding(),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                AnimatedVisibility(
                    visible = botJumpControl !is ThreadJumpControl.Hidden,
                    enter = fadeIn(tween(180)) + scaleIn(initialScale = 0.8f, animationSpec = tween(180)),
                    exit = fadeOut(tween(150)) + scaleOut(targetScale = 0.8f, animationSpec = tween(150)),
                    modifier = Modifier.padding(bottom = 12.dp),
                ) {
                    when (val active = if (botJumpControl !is ThreadJumpControl.Hidden) botJumpControl else lastVisibleBotJumpControl) {
                        is ThreadJumpControl.WaitingPill -> {
                            WaitingBelowChip(
                                direction = active.direction,
                                onClick = {
                                    val id = active.target?.entryId
                                    onNavigate(
                                        AppRoute.OverviewDetail(
                                            host.id,
                                            id?.let { "request:$it" }
                                                ?: mainSessionId?.let { "session:$it" }
                                                ?: "bot:$botId",
                                            mainSessionId,
                                        ),
                                    )
                                },
                            )
                        }
                        is ThreadJumpControl.ScrollToLatest -> {
                            SessionJumpButton(
                                state = active.state,
                                onClick = { jumpToBottom(animated = true) },
                            )
                        }
                        ThreadJumpControl.Hidden -> Unit
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .onSizeChanged { bottomTrayHeightPx = it.height },
                ) {
                // Keep each answer attached to the computer and session its card came from.
                AnimatedVisibility(
                    visible = dockWorkApprovals.isNotEmpty(),
                    enter = expandVertically() + fadeIn(),
                    exit = shrinkVertically() + fadeOut(),
                ) {
                    if (dockWorkApprovals.isNotEmpty()) {
                        val safeIdx = approvalIndex.coerceIn(0, dockWorkApprovals.lastIndex)
                        val currentItem = dockWorkApprovals[safeIdx]
                        val currentAsk = workAsks[currentItem.key]
                        fun approvalHost(id: String): HostModel? =
                            app.pairedBotHomeHostById(id)?.takeIf { current -> approvalHosts.any { it === current } }
                        val answeringHost = when (val route = currentAsk?.route) {
                            is BotWorkApprovalRoute.Direct -> approvalHost(route.targetHostId)
                            else -> null
                        }
                        val dockMode = resolveBotWorkDockMode(
                            isOnline = when {
                                currentItem.interruptedRequestId != null -> hostOnline
                                currentAsk?.route is BotWorkApprovalRoute.Direct ->
                                    answeringHost?.isOnline == true && approvalHost(currentAsk.hostId) != null
                                else -> hostOnline || currentItem.targetHost?.isOnline == true
                            },
                            isViewingBotMainChat = isViewingBotMainChat,
                            bot = bot,
                            ask = currentAsk,
                            isLoading = approvalLoading,
                            fetchError = approvalReadError,
                            interruptedRequestId = currentItem.interruptedRequestId,
                        )
                        val askedHost = currentAsk?.let { approvalHost(it.hostId) } ?: host
                        BotWorkApprovalDock(
                            items = dockWorkApprovals,
                            pause = workPause,
                            opening = transition.isRunning,
                            waitingIds = dockWorkApprovals.map { item ->
                                val ask = workAsks[item.key]
                                "${item.key}/${ask?.hostId}/${ask?.sessionId}/${ask?.request?.answerKey.orEmpty()}"
                            },
                            askedHost = askedHost,
                            activeIndex = safeIdx,
                            mode = dockMode,
                            hostState = allHostPairs.firstOrNull { it.first.id == askedHost.id }?.second ?: hostState,
                            failure = (dockMode as? BotWorkDockMode.DirectAnswer)?.ask
                                ?.let { approvalAnswers[it.hostId]?.get(it.sessionId)?.failure(it.request) },
                            onSelectIndex = { approvalIndex = it },
                            onAnswer = { ask, decision, payload ->
                                val route = ask.route as? BotWorkApprovalRoute.Direct
                                val target = route?.let { approvalHost(it.targetHostId) }
                                if (route != null && target != null && target.isOnline && ask == currentAsk &&
                                    approvalHost(ask.hostId) === askedHost &&
                                    app.requests.state.value.waitingRequestsFor(
                                        ask.hostId, ask.sessionId,
                                        answers = askedHost.answers.of(ask.sessionId),
                                        botRequests = host.state.value.botRequests,
                                    ).any { it == ask.request }
                                ) {
                                    val fallback = route.fallbackHostId?.let { approvalHost(it) }?.takeIf { it.isOnline }
                                    askedHost.answers.answerWithFallback(
                                        trackingSessionId = ask.sessionId,
                                        targetSessionId = route.targetSessionId,
                                        targetClient = target.client,
                                        request = ask.request,
                                        decision = decision,
                                        payload = payload,
                                        fallbackClient = fallback?.client,
                                        fallbackSessionId = route.fallbackSessionId,
                                        botWork = botWorkReplyRoute(
                                            askedHost, ask.sessionId, host, ask.request,
                                            askedHost.state.value.session(ask.sessionId)?.bot,
                                            currentItem.workRequest, route,
                                            taskId = currentItem.workRequest?.id,
                                        ),
                                        onRestrictedFailure = { refusedAnswers[currentItem.key to ask.request.answerKey] = true },
                                        onAnswered = {
                                            app.requests.rereadSession(target, route.targetSessionId)
                                            if (fallback != null && route.fallbackSessionId != null) {
                                                app.requests.rereadSession(fallback, route.fallbackSessionId)
                                            }
                                            if (target.id != host.id) target.scheduleRefresh()
                                            scope.launch { host.refreshBot(bot.id) }
                                        },
                                    )
                                }
                            },
                            onSwitchToMainChat = { targetChatId ->
                                onNavigate(
                                    AppRoute.BotChat(
                                        hostId = host.id,
                                        botId = bot.id,
                                        chatId = targetChatId,
                                    ),
                                )
                            },
                            onRetry = {
                                approvalRefreshNonce += 1
                                scope.launch { host.refreshBot(bot.id) }
                            },
                            onResumeWork = { host.retryPendingBotRequest(it) },
                            onCancelWork = { host.cancelBotRequest(it) },
                            onOpenWorkSession = if (!currentItem.workSessionId.isNullOrBlank()) {
                                { openWorkSession(currentItem.workHostId, currentItem.workSessionId) }
                            } else {
                                null
                            },
                        )
                    }
                }

                // 3.5. Locally queued offline shares waiting for this computer to reconnect
                val shownPendingShares = botPendingShares.filter {
                    it.state != PendingBotShareState.DRAFT || (isDefaultChat && (!hostOnline || it.lastError != null))
                }
                if (shownPendingShares.isNotEmpty()) {
                    PendingBotSharesStrip(
                        items = shownPendingShares,
                        isOnline = host.isOnline,
                        onRetry = { shareId -> app.retryPendingBotShare(shareId) },
                        onCancel = { shareId -> app.cancelPendingBotShare(shareId) },
                    )
                }

                // 4. Main-thread pending RequestDock or Liquid Glass BotComposerBar
                if (showsRequestDock && sessionModel != null && sessionState != null) {
                    ComposerBottomBackdrop(
                        fadeHeight = 14.dp,
                        surfaceColor = colors.app,
                        applyBottomInsets = true,
                    ) {
                        RequestDock(
                            requests = dockMainPendingRequests,
                            pause = dockPause,
                            activeIndex = sessionState.activeRequestIndex.coerceIn(0, dockMainPendingRequests.lastIndex),
                            onSelectIndex = { sessionModel.setActiveRequestIndex(it) },
                            replyInstead = sessionState.replyInsteadMode,
                            onToggleReplyInstead = { sessionModel.setReplyInstead(it) },
                            onAnswer = { req, decision, payload ->
                                sessionModel.answerRequest(req, decision, payload)
                            },
                            failure = { req ->
                                sessionState.answers.failure(req)
                                    ?: problemReportController.failureFor(req)
                            },
                            problemReportSaveOnly = problemReportController.saveOnly,
                            problemReportBusy = problemReportController.busy,
                            onProblemReportSend = { problemReportController.send(it) },
                            onProblemReportSave = { problemReportController.save(it) },
                            onProblemReportEdit = { problemReportController.openEdit(it) },
                            onJumpToEntry = { entryId ->
                                val target = findTimelineIndexForEntry(entryId)
                                if (target >= 0) {
                                    jumpToWaitingCard(target, entryId)
                                } else if (sessionState.hasOlder) {
                                    loadOlder()
                                    app.showToast(YuyuStrings.t("Loading earlier messages\u2026"))
                                }
                            },
                            hostState = hostState,
                            onOpenRoutine = { routineId ->
                                onNavigate(AppRoute.RoutineDetail(host.id, routineId))
                            },
                            onEditBotChange = { prefill ->
                                onNavigate(AppRoute.NewBot(host.id, prefill))
                            },
                            sessionId = mainSessionId,
                            host = host,
                            selectedDecisionOptionId = { entryId -> decisionSelections[entryId] },
                            onSelectDecisionOption = { entryId, optId -> decisionSelections[entryId] = optId },
                            onOpenDecisionCompare = { entry -> comparingDecision = entry },
                            onOpenWorkSession = { thid, sid -> openWorkSession(thid, sid) },
                        )
                    }
                } else {
                    val switchTargetName = remember(switchTargetId, hostState.agents) {
                        switchTargetId?.let { tid ->
                            hostState.agents.firstOrNull { it.id == tid }?.name ?: tid
                        }
                    }
                    val switchModelSummary = remember(pendingSwitchConfig, activeModelOrigin, activeBotProviderModelName) {
                        formatPendingSwitchConfigSummary(pendingSwitchConfig, activeModelOrigin?.text, activeBotProviderModelName)
                    }
                    BotComposerBar(
                        host = host,
                        composerKey = botComposer to sessionModel,
                        acceptsVoice = { sessionModel?.isScopeActive ?: !botComposer.disposed },
                        botName = bot.name,
                        isPersonalAgent = isPersonalAgent,
                        hostName = hostState.name,
                        hostPlatform = hostState.platform,
                        linkVisual = hostState.linkVisual,
                        slowNotice = hostState.slowNotice,
                        botProjectsLabel = botProjectsLabel,
                        footerMetrics = botFooterMetrics,
                        onOpenSessionInfo = if (sessionModel != null) ({ showSessionInfo = true }) else null,
                        onOpenBotProjects = if (host.isOnline) {
                            {
                                val accessRoute = botChatProjectsRoute(host.id, bot)
                                if (accessRoute != null) onNavigate(accessRoute) else showProjectsSheet = true
                            }
                        } else {
                            null
                        },
                        agentId = composerAgentId,
                        syncingGroup = syncingGroup,
                        modeOption = resolvedModeOption.takeUnless { syncingGroup },
                        modePickerOpen = showModePicker,
                        onOpenModePicker = ::openModePicker,
                        onCancelPendingMode = if (sessionModel != null && resolvedModeOption?.pending != null) {
                            { sessionModel.setConfigOption(resolvedModeOption.id, resolvedModeOption.value) }
                        } else {
                            null
                        },
                        modelLabel = activeModelLabel,
                        modelOrigin = activeModelOrigin,
                        modelPickerOpen = showModelPicker,
                        activeSpeed = activeSpeed,
                        effortLabel = effortLabel,
                        ultracodeOn = ultracodeOn,
                        text = activeDraft,
                        btwCommand = if (sideChat == null) null else sessionState?.agentBtw ?: SlashCommand(
                            "btw",
                            YuyuStrings.t("Ask a quick /btw question without interrupting"),
                        ),
                        latestModelDraft = {
                            if (sessionModel != null) {
                                sessionModel.state.value.draft
                            } else {
                                botComposer.state.value.draft
                            }
                        },
                        saveInterruptedVoice = if (sessionModel != null) {
                            sessionModel::saveInterruptedVoice
                        } else {
                            botComposer::saveInterruptedVoice
                        },
                        onTextChange = { incoming ->
                            if (sessionModel != null) {
                                sessionModel.updateDraft(incoming)
                            } else {
                                botComposer.updateDraft(incoming)
                            }
                        },
                        activeSuggestion = sessionState?.activeSuggestion,
                        suggestionHoldingSend = sessionState?.suggestionHoldingSend == true,
                        isHeldOut = sessionState?.sessionView?.heldOutside == true,
                        isRewound = sessionState?.rewound != null,
                        isChatArchived = currentChat?.archived == true,
                        hasBlockingPendingRequests = dockMainPendingRequests.isNotEmpty() && sessionState?.replyInsteadMode != true,
                        workflowRuns = workflows?.latest?.status == TaskStatus.RUNNING,
                        asks = sessionState?.composerAsks ?: 0,
                        onSendSuggestion = { raw ->
                            sessionModel?.sendSuggestion(raw, runningMode = appState.runningSendMode)
                            jumpToBottom(animated = true)
                        },
                        onDismissSuggestion = { sessionModel?.dismissSuggestion() },
                        pendingSwitchAgentId = switchTargetId,
                        pendingSwitchAgentName = switchTargetName,
                        pendingSwitchModelSummary = switchModelSummary,
                        loadingSwitchOptions = switchTargetId != null && loadingModelOptions,
                        summarizeBeforeSwitch = sessionState?.summarizeBeforeSwitch ?: true,
                        onToggleSummarizeSwitch = { sessionModel?.setSummarizeBeforeSwitch(it) },
                        onCancelAgentSwitch = { sessionModel?.cancelAgentSwitch() },
                        switchWaits = sessionState?.switchWaits == true,
                        switchTaken = sessionState?.switchTaken == true,
                        handingOver = sessionState?.handingOver == true,
                        attachments = activeAttachments,
                        contextChips = if (sessionModel != null && sessionState?.hasContextChips == true) {
                            { ComposerContextChips(sessionState = sessionState, sessionModel = sessionModel) }
                        } else {
                            null
                        },
                        uploadingCount = activeUploading,
                        uploadingAttachments = activeUploadingAttachments,
                        localPreviewUris = activeLocalPreviewUris,
                        attachmentErrors = activeAttachmentErrors,
                        onOpenAttachmentImage = { selection ->
                            val appContext = context.applicationContext
                            viewingComposerImages = buildComposerViewerState(
                                selection = selection,
                                readUriBytes = { uri ->
                                    withContext(Dispatchers.IO) { readUriPreviewBytes(appContext, uri) }
                                },
                                readAttachmentBytes = { att ->
                                    loadHostComposerAttachmentBytes(
                                        host = host,
                                        attachment = att,
                                        sessionId = mainSessionId,
                                    )
                                },
                                resolveCompletedAttachment = { localId ->
                                    sessionModel?.completedAttachmentForUpload(localId)
                                        ?: botComposer.completedAttachmentForUpload(localId)
                                },
                            )
                        },
                        unsureSendWords = if (activePendingSend != null) host.unsureWords else null,
                        onRemoveAttachment = { attId ->
                            if (sessionModel != null) {
                                sessionModel.removeAttachment(attId)
                            } else {
                                botComposer.removeAttachment(attId)
                            }
                        },
                        onDismissAttachmentErrors = {
                            if (sessionModel != null) {
                                sessionModel.dismissAttachmentErrors()
                            } else {
                                botComposer.dismissAttachmentErrors()
                            }
                        },
                        hasMainSession = hasMainSession,
                        hasDraftPayload = hasDraftPayload,
                        sending = preSessionState.sending,
                        isRunning = isMainRunning,
                        isOnline = host.isOnline,
                        replyInsteadBanner = sessionState?.replyInsteadMode == true && dockMainPendingRequests.isNotEmpty(),
                        onBackToRequestCard = { sessionModel?.setReplyInstead(false) },
                        unsentMessages = activeUnsent,
                        slowSends = sessionState?.slowSends.orEmpty(),
                        agentNameOf = { id -> hostState.agents.firstOrNull { it.id == id }?.name ?: id },
                        onSendUnsentNow = {
                            if (sessionModel != null) {
                                sessionModel.flushOfflineOutbox()
                            } else {
                                botComposer.retryNextUnsent(
                                    onSuccess = { haptics.confirm() },
                                    onFailure = { msg ->
                                        haptics.reject()
                                        app.showToast(msg)
                                    },
                                )
                            }
                        },
                        onRetryUnsent = { unsentId ->
                            if (sessionModel != null) {
                                sessionModel.retryUnsent(unsentId)
                            } else {
                                botComposer.retryUnsent(
                                    id = unsentId,
                                    onSuccess = { haptics.confirm() },
                                    onFailure = { msg ->
                                        haptics.reject()
                                        app.showToast(msg)
                                    },
                                )
                            }
                        },
                        onEditUnsent = { unsentId ->
                            if (sessionModel != null) {
                                sessionModel.editUnsent(unsentId)
                            } else {
                                botComposer.editUnsent(unsentId)
                            }
                        },
                        onRemoveUnsent = { unsentId ->
                            if (sessionModel != null) {
                                sessionModel.removeUnsent(unsentId)
                            } else {
                                botComposer.removeUnsent(unsentId)
                            }
                        },
                        queuedPrompts = sessionState?.queuedPrompts.orEmpty(),
                        queuePaused = sessionState?.sessionView?.queuePaused == true,
                        queueExpanded = queuePresentation.expanded,
                        sendingQueuedPromptId = sessionState?.sendingQueuedPromptId,
                        supportsQueueReorder = hostState.supportsQueueReorder,
                        ownDeviceName = hostState.deviceName,
                        sessionTitleLookup = { sid -> host.sessionSummary(sid)?.title },
                        onToggleQueueExpanded = { queuePresentation = queuePresentation.toggle() },
                        onCollapseQueue = { queuePresentation = queuePresentation.collapse() },
                        onResumeQueue = { sessionModel?.resumeQueue() },
                        onSendQueuedNow = { sessionModel?.sendQueuedNow(it) },
                        onEditQueuedPrompt = { sessionModel?.editQueuedPrompt(it) },
                        onRemoveQueuedPrompt = { sessionModel?.removeQueuedPrompt(it) },
                        onReorderQueuedPrompt = { plan, onSettled ->
                            sessionModel?.moveQueuedPrompt(plan, onSettled)
                                ?: onSettled(QueueMoveOutcome.UNCHANGED, null)
                        },
                        onOpenAttachMenu = {
                            if (!host.isOnline) {
                                app.showToast(YuyuStrings.t("Computer is offline"))
                            } else {
                                haptics.contextClick()
                                showPlusSheet = true
                            }
                        },
                        onOpenModelPicker = ::openModelPicker,
                        returnToSend = appState.returnToSend,
                        runningSendMode = appState.runningSendMode,
                        supportsSteering = hostState.agents.firstOrNull { it.id == activeAgentId }?.capabilities?.steering == true,
                        onSend = { steerNow -> sendBotMessage(steerNow = steerNow) },
                        onStop = {
                            if (sessionModel != null) {
                                sessionModel.stopTurn()
                            } else {
                                mainSessionId?.let { sid ->
                                    scope.launch { runCatching { host.client.cancel(sid) } }
                                }
                            }
                        },
                        applyBottomInsets = true,
                        topStrip = if (deliveryDock.visible && sessionModel != null && sessionState != null) {
                            {
                                PendingDeliveryDock(
                                    deliveries = pendingDeliveries,
                                    pause = deliveryPause,
                                    expanded = deliveryDock.expanded,
                                    activeIndex = deliveryDock.activeIndex,
                                    draft = activeDraft,
                                    onToggleExpanded = { deliveryExpanded = it },
                                    onSelectIndex = { idx ->
                                        selectedDeliveryId = pendingDeliveries.getOrNull(idx)?.id
                                    },
                                    onAnswer = { req, decision, payload ->
                                        sessionModel.answerRequest(req, decision, payload)
                                    },
                                    failure = { req -> sessionState.answers.failure(req) },
                                    hostState = hostState,
                                    sessionId = mainSessionId,
                                    host = host,
                                )
                            }
                        } else {
                            null
                        },
                    )
                }
                }
            }
        }
    }
    }

    if (showSideChat && sideChat != null && sessionModel != null) {
        SideChatSheet(
            sessionModel = sessionModel,
            host = host,
            sessionId = sessionModel.ref.sessionId,
            sideChat = sideChat,
            initialQuote = sideQuote,
            projectPath = sessionState?.sessionView?.projectPath.orEmpty(),
            projectRoots = emptyList(),
            isOnline = isOnline,
            onOpenGallery = { viewingImages = it },
            onLinkClick = { url ->
                showSideChat = false
                handleBotLink(url)
            },
            onDismiss = { showSideChat = false },
        )
    }

    if (showPlusSheet) {
        BotAttachmentPlusSheet(
            onPickImages = {
                showPlusSheet = false
                attachmentPickers.pickImages()
            },
            onPickFiles = {
                showPlusSheet = false
                attachmentPickers.pickFiles()
            },
            onOpenSideChat = openSideChat,
            onQuickDispatch = {
                showPlusSheet = false
                showQuickDispatch = true
            },
            onDismiss = { showPlusSheet = false },
        )
    }

    // Model picker sheet (scoped to this Bot conversation; never mutates global Bot settings)
    if (showModelPicker) {
        val usingMainSession = hasMainSession && switchTargetId == null
        val mainSessionView = sessionState?.sessionView
        val modelLoadError = if (usingMainSession) {
            if (mainSessionView == null) sessionState?.error else null
        } else if (modelOptionsLoadFailed && hostState.agentOptions.none { it.agentId == composerAgentId }) {
            YuyuStrings.t("Could not refresh models. Reopen to retry.")
        } else {
            null
        }
        ModelPickerSheet(
            agentId = composerAgentId,
            host = host,
            options = resolvedModelOptions,
            running = if (switchTargetId != null || !hasMainSession) false else isMainRunning,
            isOnline = host.isOnline,
            loading = if (usingMainSession) {
                sessionState?.loading == true ||
                    (mainSessionView == null && sessionState?.error == null) ||
                    mainSessionView?.status == SessionStatus.STARTING
            } else {
                loadingModelOptions
            },
            loadError = modelLoadError,
            footerNote = YuyuStrings.t("Applies to this conversation only"),
            activeSwitchSourceAgentId = if (switchTargetId != null) sessionAgentId else null,
            switchAgentFooterNote = if (!hasMainSession) YuyuStrings.t("Applies to this conversation only") else null,
            activeProvider = activeBotProvider,
            baseProvider = if (sessionModel != null) sessionState?.baseProvider else activeBotProvider,
            hasTurns = if (sessionModel != null && switchTargetId == null) sessionState?.hasTurns == true else false,
            onPickProvider = { selection ->
                if (sessionModel != null) {
                    sessionModel.selectProvider(selection)
                } else {
                    botComposer.pickPreSessionProvider(
                        selection = selection,
                        agentId = composerAgentId,
                        agentOptions = hostState.agentOptions,
                    )
                }
            },
            onSetOption = { optId, value ->
                when {
                    sessionModel != null && switchTargetId != null ->
                        sessionModel.setPendingSwitchOption(optId, value)
                    sessionModel != null ->
                        sessionModel.setConfigOption(optId, value)
                    else ->
                        botComposer.pickPreSessionOption(
                            optionId = optId,
                            value = value,
                            agentId = composerAgentId,
                            agentOptions = hostState.agentOptions,
                        )
                }
            },
            onSwitchAgent = { targetId ->
                if (sessionModel != null) {
                    sessionModel.stageAgentSwitch(targetId)
                } else {
                    botComposer.selectPreSessionAgent(
                        targetAgentId = targetId,
                        bot = bot,
                        agentOptions = hostState.agentOptions,
                    )
                }
            },
            onDismiss = { showModelPicker = false },
        )
    }

    // Native Permission Mode picker (personal chats: any mode; outside group chats: capped at bot.chatCeiling)
    if (showModePicker && resolvedModeOption != null && !syncingGroup) {
        val ceiling = bot.chatCeiling(currentChat)
        val isOutsideCapped = isOutsideGroup && ceiling != BotGrantLevel.FULL
        PermissionModeSheet(
            agentId = composerAgentId,
            option = resolvedModeOption,
            running = if (switchTargetId != null || !hasMainSession) false else isMainRunning,
            isAllowed = if (isOutsideCapped) {
                { mode ->
                    BotPermissionMode.isAllowed(
                        composerAgentId,
                        mode,
                        ceiling,
                        hostVersion = hostState.effectiveVersion,
                    )
                }
            } else {
                null
            },
            footerNote = botChatModeFooterNote(isOutsideGroup = isOutsideGroup, ceiling = ceiling),
            footerActionLabel = if (isOutsideCapped) {
                YuyuStrings.t("Open Settings › Triggers")
            } else {
                YuyuStrings.t("Open Settings › Access")
            },
            onFooterAction = {
                onNavigate(
                    AppRoute.BotSettings(
                        hostId = host.id,
                        botId = bot.id,
                        tab = if (isOutsideCapped) BotSettingsTab.Triggers else BotSettingsTab.Access,
                    ),
                )
            },
            onSelect = { chosen ->
                val choice = resolvedModeOption.choices.orEmpty().firstOrNull { it.value == chosen }
                    ?: ConfigOption.Choice(value = chosen, name = chosen)
                val apply = apply@{
                    if (isOutsideGroup) {
                        val latest = host.state.value.bot(bot.id) ?: return@apply
                        val target = latest.chat(activeChatId) ?: return@apply
                        if (groupConnection == null || groupConnection !== host.botConnection ||
                            target != currentChat || latest.chatCeiling(target) != ceiling
                        ) return@apply
                    }
                    when {
                        sessionModel != null && switchTargetId != null ->
                            sessionModel.setPendingSwitchOption(resolvedModeOption.id, ConfigValue.Text(chosen))
                        sessionModel != null ->
                            sessionModel.setConfigOption(resolvedModeOption.id, ConfigValue.Text(chosen))
                        else ->
                            botComposer.pickPreSessionOption(
                                optionId = resolvedModeOption.id,
                                value = ConfigValue.Text(chosen),
                                agentId = composerAgentId,
                                agentOptions = hostState.agentOptions,
                            )
                    }
                }
                scope.pickMode(
                    host.app?.lock,
                    composerAgentId,
                    choice,
                    (resolvedModeOption.value as? ConfigValue.Text)?.value,
                    apply,
                )
            },
            onDismiss = { showModePicker = false },
        )
    }

    val compareEntry = comparingDecision
    if (compareEntry != null && mainSessionId != null && sessionModel != null) {
        val selectedId = decisionSelections[compareEntry.id] ?: compareEntry.defaultOptionId.orEmpty()
        DecisionCompareSheet(
            entry = compareEntry,
            sessionId = mainSessionId,
            host = host,
            selectedOptionId = selectedId,
            onSelectOption = { optId -> decisionSelections[compareEntry.id] = optId },
            onPick = { optId ->
                sessionModel.answerRequest(
                    ThreadRequest.Decision(compareEntry),
                    "pick",
                    mapOf("optionId" to optId),
                )
            },
            onOpenArtifact = { artifactId -> onNavigate(AppRoute.Artifact(host.id, artifactId)) },
            onDismiss = { comparingDecision = null },
        )
    }

    val retryModeId by botComposer.retryModeId.collectAsState()
    retryModeId?.let { id ->
        val request = preSessionState.unsentStarts[id]
        val agent = request?.agentId ?: request?.start?.agentId ?: bot.agentId
        val option = hostState.agentOptions.singleOrNull { it.agentId == agent }?.config
            ?.firstOrNull { it.category == ConfigOption.Category.MODE && !it.isBoolean }
        if (request == null || request.chatId != activeChatId || option == null ||
            !hostOnline || syncingGroup || sessionModel != null
        ) {
            LaunchedEffect(id) { botComposer.dismissRetryMode() }
        } else {
            val previous = request.start?.mode
            val limit = if (isOutsideGroup) bot.effectiveChatLevel(currentChat) else BotGrantLevel.FULL
            PermissionModeSheet(
                agentId = agent,
                option = option.copy(value = ConfigValue.Text(previous.orEmpty())),
                running = false,
                isAllowed = { BotPermissionMode.isAllowed(agent, it, limit, hostState.effectiveVersion) },
                footerNote = YuyuStrings.t("This choice applies only to the failed message. Tap Retry to send it."),
                onSelect = { chosen ->
                    val choice = option.choices.orEmpty().firstOrNull { it.value == chosen }
                        ?: return@PermissionModeSheet
                    scope.pickMode(host.app?.lock, agent, choice, previous) {
                        if (!isOutsideGroup || groupConnection != null && host.botConnection === groupConnection) {
                            botComposer.pickRetryMode(id, agent, option.id, chosen)
                        }
                    }
                },
                onDismiss = { botComposer.dismissRetryMode() },
            )
        }
    }

    val resend by botComposer.resend.collectAsState()
    val openingRetry = sessionModel?.openingRetry?.collectAsState()?.value
    if (resend != null || openingRetry != null) {
        val prompt = resend
        fun answer(send: Boolean) {
            if (openingRetry != null) {
                sessionModel?.answerOpeningRetry(openingRetry, send)
            } else if (prompt != null) {
                if (send) {
                    botComposer.confirmResend(
                        prompt,
                        onSuccess = { haptics.confirm() },
                        onFailure = { app.showToast(it) },
                    )
                } else botComposer.dismissResend(prompt)
            }
        }
        AlertDialog(
            onDismissRequest = { answer(false) },
            containerColor = colors.card,
            title = {
                Text(
                    YuyuStrings.t("Your last message may not have arrived. Send it again?"),
                    style = YuyuType.navTitle,
                    color = colors.ink,
                )
            },
            dismissButton = {
                TextButton(onClick = { answer(false) }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(onClick = { answer(true) }) { Text(YuyuStrings.t("Send again"), color = colors.control) }
            },
        )
    }

    // Rename chat dialog
    if (renamingOpen && currentChat != null) {
        AlertDialog(
            onDismissRequest = { renamingOpen = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Rename chat"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                YuyuDialogTextField(
                    value = renameText,
                    onValueChange = { renameText = it },
                    placeholder = YuyuStrings.t("Chat title"),
                    singleLine = true,
                )
            },
            dismissButton = {
                TextButton(onClick = { renamingOpen = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val clean = renameText.trim()
                        renamingOpen = false
                        if (clean.isNotEmpty()) {
                            scope.launch {
                                host.renameBotChat(bot.id, currentChat.id, clean)
                                    .onFailure { app.showToast(it.message ?: YuyuStrings.t("Rename failed")) }
                            }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Save"), color = colors.control)
                }
            },
        )
    }

    // Delete chat confirmation
    if (deleteChatConfirm && currentChat != null) {
        AlertDialog(
            onDismissRequest = { deleteChatConfirm = false },
            containerColor = colors.card,
            title = { Text(YuyuStrings.t("Delete chat?"), style = YuyuType.navTitle, color = colors.ink) },
            text = {
                Text(
                    text = YuyuStrings.tf("This permanently deletes “%@”.", chatTitle),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
            },
            dismissButton = {
                TextButton(onClick = { deleteChatConfirm = false }) {
                    Text(YuyuStrings.t("Cancel"), color = colors.ink2)
                }
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        val cid = currentChat.id
                        val originPlace = app.currentNavigationPlace()
                        deleteChatConfirm = false
                        app.launchPersistentAction {
                            host.deleteBotChat(bot.id, cid)
                                .onSuccess {
                                    app.showToast(YuyuStrings.t("Chat deleted"))
                                    if (
                                        shouldApplyDeferredNavigation(
                                            origin = originPlace,
                                            current = app.currentNavigationPlace(),
                                            originStillShowing = screenActive.get() && selectedChatId == cid,
                                        )
                                    ) {
                                        onBack()
                                    }
                                }
                                .onFailure { app.showToast(it.message ?: YuyuStrings.t("Delete failed")) }
                        }
                    },
                ) {
                    Text(YuyuStrings.t("Delete"), color = colors.dangerStrong)
                }
            },
        )
    }

    if (showSessionInfo && sessionModel != null) {
        SessionInfoSheet(
            sessionModel = sessionModel,
            host = host,
            onNavigate = onNavigate,
            onDismiss = { showSessionInfo = false },
        )
    }

    if (showProjectsSheet) {
        BotProjectsSheet(
            app = app,
            host = host,
            mode = BotProjectsSheetMode.Live(bot = bot),
            onDismiss = { showProjectsSheet = false },
        )
    }

    if (showPausedCalls) {
        BotPausedCallsSheet(
            bot = bot,
            isOnline = host.isOnline,
            onResume = {
                showPausedCalls = false
                host.setBotPaused(bot.id, false)
            },
            onDismiss = { showPausedCalls = false },
        )
    }

    if (showChatSwitcher) {
        BotChatSwitcherSheet(
            host = host,
            bot = bot,
            currentChatId = activeChatId,
            sessionsById = sessionsById,
            isOnline = host.isOnline,
            isDefaultChat = isDefaultChat,
            canDismissCurrent = canDismissCurrentChat,
            canDeleteCurrent = canDeleteCurrentChat,
            isEmptyCurrent = mainSessionId == null,
            onSelectChat = { nextId ->
                selectedChatId = nextId
            },
            onNewChat = {
                if (!host.isOnline || creatingChat) return@BotChatSwitcherSheet
                creatingChat = true
                scope.launch {
                    host.newBotChat(bot.id)
                        .onSuccess { res ->
                            creatingChat = false
                            selectedChatId = res.chatId
                        }
                        .onFailure { err ->
                            creatingChat = false
                            app.showToast(err.message ?: YuyuStrings.t("Failed to start chat"))
                        }
                }
            },
            onOpenSideChat = openSideChat,
            onFindInChat = if (sessionModel != null) {
                { sessionModel.toggleFind(true) }
            } else {
                null
            },
            onOpenBotPage = { onNavigate(AppRoute.BotPage(host.id, bot.id)) },
            onRenameCurrent = {
                renameText = currentChat?.title.orEmpty()
                renamingOpen = true
            },
            onSetDefaultCurrent = {
                val cid = currentChat?.id ?: return@BotChatSwitcherSheet
                scope.launch {
                    host.setBotDefaultChat(bot.id, cid)
                        .onSuccess { app.showToast(YuyuStrings.t("Set as default chat")) }
                        .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
                }
            },
            onArchiveCurrent = {
                val cid = currentChat?.id ?: return@BotChatSwitcherSheet
                scope.launch {
                    host.archiveBotChat(bot.id, cid)
                        .onSuccess {
                            app.showAsyncToast(
                                message = if (currentChat.kind == BotChatKind.CHANNEL) {
                                    YuyuStrings.t("Chat closed")
                                } else {
                                    YuyuStrings.t("Chat archived")
                                },
                                actionLabel = YuyuStrings.t("Undo"),
                                onAction = {
                                    host.restoreBotChat(bot.id, cid)
                                        .onFailure { err ->
                                            app.showToast(
                                                err.message?.takeIf { it.isNotBlank() } ?: YuyuStrings.t("Undo failed"),
                                            )
                                        }
                                },
                            )
                            onBack()
                        }
                        .onFailure { app.showToast(it.message ?: YuyuStrings.t("Action failed")) }
                }
            },
            onRestoreCurrent = {
                val cid = currentChat?.id ?: return@BotChatSwitcherSheet
                scope.launch {
                    host.restoreBotChat(bot.id, cid)
                        .onSuccess { app.showToast(YuyuStrings.t("Chat restored")) }
                }
            },
            onDeleteCurrent = { deleteChatConfirm = true },
            onDismiss = { showChatSwitcher = false },
        )
    }

    if (showBotColumn) {
        BotColumnSheet(
            app = app,
            host = host,
            botId = bot.id,
            waitingCount = waitingCapsuleCount,
            activeCount = activeCapsuleCount,
            onOpenSettings = { onNavigate(AppRoute.BotSettings(host.id, bot.id, BotSettingsTab.Brain)) },
            onOpenPanel = { sec -> onNavigate(AppRoute.BotPanel(host.id, bot.id, sec)) },
            // Not shown when the computer keeps its terminals from this device, or is too old to say.
            onOpenTerminal = mainSessionId?.takeIf { hostState.terminalAllowed }?.let { sid ->
                { onNavigate(AppRoute.SessionPanel(SessionRef(host.id, sid), SessionPanelKind.Terminal)) }
            },
            onOpenWorkRecord = { onNavigate(AppRoute.BotWorkRecord(host.id, bot.id)) },
            onOpenTask = { reqId -> onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, reqId)) },
            onOpenChat = { cid -> selectedChatId = cid },
            onOpenSession = { sid -> onNavigate(AppRoute.Session(SessionRef(host.id, sid))) },
            onOpenPausedCalls = { showPausedCalls = true },
            onNavigate = onNavigate,
            onDismiss = { showBotColumn = false },
        )
    }

    if (showQuickDispatch) {
        BotQuickDispatchSheet(
            app = app,
            host = host,
            bot = bot,
            onDispatched = { req ->
                showQuickDispatch = false
                app.showToast(YuyuStrings.tf("Dispatched “%@”", req.title.ifBlank { YuyuStrings.t("Bot task") }))
                onNavigate(AppRoute.BotTaskDetail(host.id, bot.id, req.id))
            },
            onDismiss = { showQuickDispatch = false },
        )
    }

    reassignRequest?.let { req ->
        BotReassignSheet(
            request = req,
            host = host,
            hostState = hostState,
            personalBot = hostState.personalBot ?: bot.takeIf { isPersonalAgent },
            originBotId = bot.id,
            onReassigned = { result, targetName ->
                reassignRequest = null
                val newHandoffId = result.handoff?.id?.takeIf { it.isNotBlank() }
                val newRequestId = result.request?.id?.takeIf { it.isNotBlank() }
                val undoTarget: BotReassignTarget? = when {
                    newHandoffId == null && newRequestId == null -> null
                    req.currentTargetBotId.isNullOrBlank() || req.currentTargetBotId == bot.id ->
                        BotReassignTarget.Self()
                    else -> BotReassignTarget.Bot(req.currentTargetBotId)
                }
                if (undoTarget != null) {
                    app.showAsyncToast(
                        message = YuyuStrings.tf("Reassigned to %@", targetName),
                        actionLabel = YuyuStrings.t("Undo"),
                        onAction = {
                            val undoParams = BotReassignParams(
                                requestId = if (newHandoffId == null) newRequestId else null,
                                handoffId = newHandoffId,
                                target = undoTarget,
                                rememberRule = false,
                            )
                            host.reassignBotWork(undoParams)
                                .onSuccess {
                                    val memId = result.rememberedMemoryId?.takeIf { it.isNotBlank() }
                                    if (memId != null) {
                                        runCatching { host.client.removeMemory(MemoryScope.Bot(bot.id), memId) }
                                    }
                                    app.showToast(YuyuStrings.t("Reassignment undone"))
                                }
                                .onFailure { err ->
                                    app.showToast(localizePersonalAgentError(err, YuyuStrings.t("Action failed")))
                                }
                        },
                    )
                } else {
                    app.showToast(YuyuStrings.tf("Reassigned to %@", targetName))
                }
            },
            onDismiss = { reassignRequest = null },
        )
    }

    problemReportController.EditSheetHost()

    pendingExternalUrl?.let { url ->
        LinkConfirmationDialog(
            url = url,
            onConfirm = {
                pendingExternalUrl = null
                openExternalUrl(context, url) { app.showToast(YuyuStrings.t("Cannot open link")) }
            },
            onDismiss = { pendingExternalUrl = null },
        )
    }

    viewingImages?.let { (gallery, startIdx) ->
        ImageViewerDialog(
            images = gallery,
            startIndex = startIdx,
            title = YuyuStrings.t("Image"),
            onShare = { bytes, mimeType ->
                scope.launch { shareImage(context, bytes, mimeType) }
            },
            onDismiss = { viewingImages = null },
        )
    }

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

    playingMediaFile?.let { (file, kind, meta) ->
        RemoteMediaPlayerDialog(
            file = file,
            kind = kind,
            title = meta.first,
            mimeType = meta.second,
            onDismiss = { playingMediaFile = null },
        )
    }
}

@Composable
private fun BotChatTopBarV2(
    bot: BotView,
    host: HostModel,
    hostName: String,
    chatTitle: String,
    isPersonalAgent: Boolean = false,
    isOnline: Boolean,
    waitingCount: Int,
    activeCount: Int,
    onBack: () -> Unit,
    onOpenChatSwitcher: () -> Unit,
    onOpenStatusColumn: () -> Unit,
) {
    val colors = Palette.colors

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(colors.app)
            .topSafeInsetPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(54.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            YuyuGlassIconButton(
                icon = YuyuIcon.Back,
                contentDescription = YuyuStrings.t("Back"),
                onClick = onBack,
                hazeState = null,
            )

            // Tappable chat title + chevron opening BotChatSwitcherSheet
            Row(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(10.dp))
                    .clickable(onClick = onOpenChatSwitcher)
                    .padding(horizontal = 4.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                BotAvatarView(
                    avatar = bot.avatar,
                    name = bot.name,
                    size = 32.dp,
                    botId = bot.id,
                    host = host,
                    status = bot.effectiveStatus,
                    showStatusDot = true,
                    isPrivate = bot.isPrivate,
                    offline = !isOnline,
                )

                Column(
                    modifier = Modifier.weight(1f),
                    verticalArrangement = Arrangement.spacedBy(1.dp),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Text(
                            text = chatTitle,
                            style = YuyuType.rowTitle.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                            color = colors.ink,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                        )
                        YuyuIconView(icon = YuyuIcon.ChevronDown, size = 12.dp, tint = colors.ink3)
                    }
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        if (isPersonalAgent) {
                            PersonalAgentBadgePill(compact = true)
                        }
                        Text(
                            text = listOfNotNull(
                                bot.name.takeIf { it.isNotBlank() },
                                hostName.takeIf { it.isNotBlank() },
                            ).joinToString(" · "),
                            style = YuyuType.tag,
                            color = colors.ink3,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }

            // Desktop A·V top-right status capsule opening BotColumnSheet
            BotStatusCapsuleButton(
                online = isOnline,
                paused = bot.paused,
                waitingCount = waitingCount,
                activeCount = activeCount,
                onClick = onOpenStatusColumn,
            )
        }
        HorizontalDivider(thickness = 0.5.dp, color = colors.lineSubtle)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun BotEmptyChatView(
    bot: BotView,
    host: HostModel,
    hostName: String,
    hostChannels: List<BotChannelView>,
    isDefaultChat: Boolean,
    isSoleEmptyChat: Boolean,
    isPersonalAgent: Boolean = false,
    otherBots: List<BotView> = emptyList(),
    isOnline: Boolean,
    sending: Boolean,
    onPickSuggestion: (String) -> Unit,
    onAttachPhotos: () -> Unit,
    onAttachFiles: () -> Unit,
) {
    val colors = Palette.colors
    val channels = remember(bot, hostChannels) { resolvedBotChannels(bot, hostChannels) }
    val locale = if (YuyuStrings.isChinese()) "zh-CN" else "en"
    val suggestions = remember(bot, hostName, channels, isDefaultChat, isPersonalAgent, locale) {
        if (isPersonalAgent) {
            listOf(
                YuyuIcon.Table to YuyuStrings.t("Turn a customer chat into a clean quote sheet"),
                YuyuIcon.Doc to YuyuStrings.t("Summarize this week's updates into a weekly report"),
                YuyuIcon.Bolt to YuyuStrings.t("Check why the order export returned 500"),
            )
        } else if (isDefaultChat) {
            val firstProject = bot.targets.firstOrNull()?.let { target ->
                target.projectName?.takeIf { it.isNotBlank() }
                    ?: target.projectPath?.substringAfterLast('/')?.takeIf { it.isNotBlank() }
            }
            val firstChannel = channels.firstOrNull()?.localizedTitle(locale)
            val first = if (!firstProject.isNullOrBlank()) {
                YuyuStrings.tf("Triage open issues and recent changes in %@", firstProject)
            } else {
                YuyuStrings.tf("Summarize active work across %@", hostName)
            }
            val second = if (!firstProject.isNullOrBlank()) {
                YuyuStrings.tf("Run tests on %@ on %@ & report", firstProject, hostName)
            } else {
                YuyuStrings.tf("Check build health across my projects on %@", hostName)
            }
            val third = if (!firstChannel.isNullOrBlank()) {
                YuyuStrings.tf("Summarize today's %@ tasks", firstChannel)
            } else {
                YuyuStrings.t("Review what is pending and suggest next steps")
            }
            listOf(
                YuyuIcon.Sparkles to first,
                YuyuIcon.Bolt to second,
                YuyuIcon.Plug to third,
            )
        } else {
            listOf(
                YuyuIcon.TaskDaily to YuyuStrings.t("Summarize open work across my projects"),
                YuyuIcon.Note to YuyuStrings.t("Draft a weekly engineering recap"),
            )
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 28.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Spacer(Modifier.height(12.dp))
        BotAvatarView(
            avatar = bot.avatar,
            name = bot.name,
            size = 64.dp,
            botId = bot.id,
            host = host,
            status = bot.effectiveStatus,
            showStatusDot = true,
            isPrivate = bot.isPrivate,
            offline = !isOnline,
            motionMode = BotAvatarMotionMode.HERO,
            interactive = true,
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = if (isSoleEmptyChat) bot.name else YuyuStrings.tf("New chat with %@", bot.name),
                style = YuyuType.navTitle.copy(fontSize = 19.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                textAlign = TextAlign.Center,
            )
            if (isPersonalAgent) {
                PersonalAgentBadgePill()
            }
        }
        Text(
            text = if (isPersonalAgent) {
                YuyuStrings.t("Hands matching tasks to your Bots, or runs them in a clean session and brings results back.")
            } else {
                YuyuStrings.tf("Shares %@’s memory, workspace and grants from a clean context.", bot.name)
            },
            style = YuyuType.facts.copy(lineHeight = 19.sp),
            color = colors.ink2,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = 305.dp),
        )
        if (isPersonalAgent) {
            if (otherBots.isNotEmpty()) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(top = 2.dp),
                ) {
                    Text(
                        text = YuyuStrings.t("Can hand off to:"),
                        style = YuyuType.tag,
                        color = colors.ink3,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        otherBots.take(6).forEach { helper ->
                            Row(
                                modifier = Modifier
                                    .clip(CircleShape)
                                    .background(colors.subtle)
                                    .border(0.5.dp, colors.lineSubtle, CircleShape)
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(5.dp),
                            ) {
                                BotAvatarView(
                                    avatar = helper.avatar,
                                    name = helper.name,
                                    size = 16.dp,
                                    botId = helper.id,
                                    host = host,
                                )
                                Text(
                                    text = helper.name,
                                    style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                                    color = colors.ink2,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            } else {
                Text(
                    text = YuyuStrings.t("No other Bots yet — it will handle tasks in clean sessions for you."),
                    style = YuyuType.tag,
                    color = colors.ink3,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.widthIn(max = 290.dp),
                )
            }
        }
        if (channels.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                channels.forEach { channel ->
                    BotChannelPill(
                        shortLabel = channel.displayShortLabel,
                        connectionState = channel.state,
                        showStateDot = true,
                    )
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            suggestions.forEach { (icon, promptText) ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(14.dp))
                        .background(colors.subtle)
                        .border(0.5.dp, colors.lineSubtle, RoundedCornerShape(14.dp))
                        .clickable(enabled = isOnline && !sending) { onPickSuggestion(promptText) }
                        .padding(horizontal = 13.dp, vertical = 11.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    YuyuIconView(icon = icon, size = 15.dp, tint = colors.ink3)
                    Text(
                        text = promptText,
                        style = YuyuType.facts,
                        color = colors.ink,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }
        // Quick initial-chat attachment shortcuts (work before first message is sent)
        Row(
            modifier = Modifier.padding(top = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Surface(
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(enabled = isOnline && !sending, onClick = onAttachPhotos),
                shape = CircleShape,
                color = colors.card,
                border = BorderStroke(0.5.dp, colors.line),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Image, size = 14.dp, tint = colors.ink2)
                    Text(
                        text = YuyuStrings.t("Photo library"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                }
            }
            Surface(
                modifier = Modifier
                    .clip(CircleShape)
                    .clickable(enabled = isOnline && !sending, onClick = onAttachFiles),
                shape = CircleShape,
                color = colors.card,
                border = BorderStroke(0.5.dp, colors.line),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    YuyuIconView(icon = YuyuIcon.Attach, size = 14.dp, tint = colors.ink2)
                    Text(
                        text = YuyuStrings.t("Choose files"),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                    )
                }
            }
        }
    }
}

/**
 * Bot 对话页底部悬浮工作审批停靠区：
 * - 就绪时直接复用 [RequestInteractiveContent] 原地作答，提交路由与其他入口一致（[resolveBotWorkApprovalRoute]）；
 * - 位于非主对话需要完整交互时一键切到 Bot 主对话；
 * - 加载中或待同步时明确提示并支持刷新重试；仅当主机拒绝在此作答时，才提供打开工作会话。
 */
@Composable
private fun BotWorkApprovalDock(
    items: List<BotWorkApprovalItem>,
    pause: AnswerPause,
    /** Whether the dock is still opening above the composer. */
    opening: Boolean,
    /** Tells each of [items] apart by the request it waits on as well. */
    waitingIds: List<String>,
    askedHost: HostModel,
    activeIndex: Int,
    mode: BotWorkDockMode,
    hostState: HostUiState,
    failure: String?,
    onSelectIndex: (Int) -> Unit,
    onAnswer: (ask: BotWorkAsk, decision: String, payload: Map<String, Any?>) -> Unit,
    onSwitchToMainChat: (mainChatId: String) -> Unit,
    onRetry: () -> Unit,
    onResumeWork: (requestId: String) -> Unit,
    onCancelWork: (requestId: String) -> Unit,
    onOpenWorkSession: (() -> Unit)?,
) {
    val colors = Palette.colors
    val item = items[activeIndex.coerceIn(0, items.lastIndex)]

    val direct = mode as? BotWorkDockMode.DirectAnswer
    val density = androidx.compose.ui.platform.LocalDensity.current
    val imeBottomPx = WindowInsets.ime.getBottom(density)
    pause.show(
        item = AnswerableItem(id = waitingIds[activeIndex], group = item.key, loading = direct == null) {
            direct != null && askedHost.answers.answeredHere(direct.ask.sessionId, direct.ask.request)
        },
        waiting = waitingIds,
        keyboardUp = imeBottomPx > 0,
    )
    pause.settle(moving = opening, place = imeBottomPx)
    val pauseView = pause.view()
    AnnounceItemByItself(pauseView, item.title)

    val dockShape = RoundedCornerShape(30.dp)
    val screenHeightDp = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp
    val imeBottomDp = with(density) { imeBottomPx.toDp().value }
    val visibleBudgetDp = (screenHeightDp - imeBottomDp - 140f).coerceAtLeast(200f)
    val preferredMaxHeight = minOf(
        com.anzhiyu.yuyucode.android.ui.requests.resolveRequestDockMaxHeightDp(screenHeightDp),
        visibleBudgetDp,
    ).dp
    val bodyScrollState = rememberScrollState()
    LaunchedEffect(item.key, mode) {
        bodyScrollState.scrollTo(0)
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        val resolvedMaxHeight = if (constraints.hasBoundedHeight && maxHeight > 0.dp) {
            minOf(maxHeight, preferredMaxHeight)
        } else {
            preferredMaxHeight
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = resolvedMaxHeight)
                .yuyuGlass(
                    shape = dockShape,
                    style = YuyuGlassStyle.Tray,
                    borderColor = colors.attRing,
                    borderWidth = 1.dp,
                ),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                // 顶部状态行：提醒圆点 + 主机/项目信息 + 外部来源标 + 次要日志入口 + 多项翻页
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    AttentionDot(size = 8.dp)
                    Text(
                        text = listOfNotNull(
                            YuyuStrings.t(
                                if (item.interruptedRequestId != null) "Interrupted" else "Waiting for approval",
                            ),
                            item.hostName.takeIf { it.isNotBlank() },
                            item.projectName.takeIf { it.isNotBlank() },
                        ).joinToString(" · "),
                        style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.att,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    item.sourceKind?.takeIf { it.isExternal }?.let { src ->
                        BotSourceTag(kind = src, label = item.sourceLabel)
                    }
                    if (onOpenWorkSession != null) {
                        Text(
                            text = YuyuStrings.t("Open"),
                            style = YuyuType.tag.copy(fontWeight = FontWeight.SemiBold),
                            color = colors.control,
                            modifier = Modifier
                                .clip(RoundedCornerShape(7.dp))
                                .background(colors.controlTint)
                                .clickable(onClick = onOpenWorkSession)
                                .padding(horizontal = 7.dp, vertical = 3.dp),
                        )
                    }
                    if (items.size > 1) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(22.dp)
                                    .clip(CircleShape)
                                    .clickable { onSelectIndex((activeIndex - 1 + items.size) % items.size) },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.ChevronLeft, size = 13.dp, tint = colors.ink2)
                            }
                            Text(
                                text = "${activeIndex + 1}/${items.size}",
                                style = YuyuType.tag,
                                color = colors.ink3,
                            )
                            Box(
                                modifier = Modifier
                                    .size(22.dp)
                                    .clip(CircleShape)
                                    .clickable { onSelectIndex((activeIndex + 1) % items.size) },
                                contentAlignment = Alignment.Center,
                            ) {
                                YuyuIconView(icon = YuyuIcon.ChevronRight, size = 13.dp, tint = colors.ink2)
                            }
                        }
                    }
                }

                Text(
                    text = item.title,
                    style = YuyuType.rowTitle.copy(fontSize = 14.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                    softWrap = true,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )

                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .dropsPausedTaps(pause)
                        .verticalScroll(bodyScrollState),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    when (mode) {
                        is BotWorkDockMode.DirectAnswer -> {
                            AnswerPauseScope(pauseView) {
                                RequestInteractiveContent(
                                    request = mode.ask.request,
                                    compact = true,
                                    host = askedHost,
                                    sessionId = mode.ask.sessionId,
                                    onAnswer = { decision, payload -> onAnswer(mode.ask, decision, payload) },
                                    onOpenSession = onOpenWorkSession.takeIf {
                                        when (val request = mode.ask.request) {
                                            is ThreadRequest.BotWorkRequest -> botWorkPermission(request.entry) != null
                                            else -> request is ThreadRequest.Permission
                                        }
                                    },
                                    hostState = hostState,
                                )
                            }
                            if (!failure.isNullOrBlank()) {
                                HostBanner(text = failure)
                            }
                        }
                        is BotWorkDockMode.SwitchToMainChat -> {
                            Text(
                                text = YuyuStrings.t("Respond to this request in the Bot's chat."),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            YuyuButton(
                                text = YuyuStrings.t("Open main chat"),
                                icon = YuyuIcon.Chat,
                                style = YuyuButtonStyle.Primary,
                                maxLines = Int.MAX_VALUE,
                                onClick = { onSwitchToMainChat(mode.mainChatId) },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp),
                            )
                        }
                        BotWorkDockMode.OpenWorkSession -> {
                            Text(
                                text = YuyuStrings.t("This computer doesn’t take the answer from here. Open the session to answer it there."),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            if (onOpenWorkSession != null) {
                                YuyuButton(
                                    text = YuyuStrings.t("Open session"),
                                    style = YuyuButtonStyle.Primary,
                                    maxLines = Int.MAX_VALUE,
                                    onClick = onOpenWorkSession,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 44.dp),
                                )
                            }
                        }
                        BotWorkDockMode.Loading -> {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                DotMatrix(size = 12.dp, color = colors.ink3, animated = true)
                                Text(
                                    text = YuyuStrings.t("Loading approval…"),
                                    style = YuyuType.facts,
                                    color = colors.ink3,
                                )
                            }
                        }
                        is BotWorkDockMode.RetryInMainChat -> {
                            if (!mode.error.isNullOrBlank()) {
                                HostBanner(text = mode.error)
                            } else {
                                Text(
                                    text = YuyuStrings.t("Approval details haven't synced yet. Refresh to retry."),
                                    style = YuyuType.facts,
                                    color = colors.ink2,
                                )
                            }
                            YuyuButton(
                                text = YuyuStrings.t("Refresh"),
                                icon = YuyuIcon.Refresh,
                                style = YuyuButtonStyle.Primary,
                                maxLines = Int.MAX_VALUE,
                                onClick = onRetry,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp),
                            )
                        }
                        BotWorkDockMode.Offline -> {
                            HostBanner(text = YuyuStrings.t("Computer is offline"))
                        }
                        is BotWorkDockMode.Interrupted -> {
                            Text(
                                text = YuyuStrings.t("What it did so far is kept"),
                                style = YuyuType.facts,
                                color = colors.ink2,
                            )
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                YuyuButton(
                                    text = YuyuStrings.t("Cancel"),
                                    style = YuyuButtonStyle.Subtle,
                                    onClick = { onCancelWork(mode.requestId) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 44.dp),
                                )
                                YuyuButton(
                                    text = YuyuStrings.t("Resume"),
                                    icon = YuyuIcon.Play,
                                    style = YuyuButtonStyle.Primary,
                                    onClick = { onResumeWork(mode.requestId) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 44.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/** Compact managed scope summary shown in the Bot composer tray row. */
internal fun botProjectsChipText(bot: BotView): String {
    val auth = bot.authorizedHosts
    // With no project to work in, a Bot still works in the folder of its own.
    val ownWorkspace = YuyuStrings.tf("%@’s workspace", bot.name)
    if (auth != null) {
        if (auth.isEmpty()) return ownWorkspace
        if (auth.size == 1 && auth[0].hostId == null && auth[0].projectMode == BotHostProjectMode.ALL_PROJECTS) {
            return YuyuStrings.t("This computer")
        }
        if (auth.any { it.projectMode == BotHostProjectMode.ALL_PROJECTS }) {
            return YuyuStrings.tf("%lld computers", auth.size)
        }
        val totalProjects = auth.sumOf { it.projects.size }
        return when (totalProjects) {
            0 -> ownWorkspace
            1 -> YuyuStrings.t("1 project")
            else -> YuyuStrings.tf("%lld projects", totalProjects)
        }
    }
    if (bot.targetMode == BotTargetMode.Local) {
        return YuyuStrings.t("This computer")
    }
    if (bot.targetMode == BotTargetMode.Selected && bot.targets.isEmpty()) return ownWorkspace
    val count = bot.targets.size
    return when (count) {
        0 -> YuyuStrings.t("Any project")
        1 -> YuyuStrings.t("1 project")
        else -> YuyuStrings.tf("%lld projects", count)
    }
}

@Composable
private fun BotComposerBar(
    host: HostModel,
    composerKey: Any,
    acceptsVoice: () -> Boolean,
    botName: String,
    isPersonalAgent: Boolean = false,
    hostName: String,
    hostPlatform: String?,
    linkVisual: HostLinkVisual,
    slowNotice: String?,
    botProjectsLabel: String,
    footerMetrics: List<ComposerFooterMetric>,
    onOpenSessionInfo: (() -> Unit)?,
    onOpenBotProjects: (() -> Unit)?,
    agentId: String,
    syncingGroup: Boolean,
    modeOption: ConfigOption?,
    modePickerOpen: Boolean,
    onOpenModePicker: () -> Unit,
    onCancelPendingMode: (() -> Unit)? = null,
    modelLabel: String,
    modelOrigin: ModelOrigin? = null,
    modelPickerOpen: Boolean,
    activeSpeed: ActiveSpeed?,
    effortLabel: String?,
    ultracodeOn: Boolean,
    text: String,
    btwCommand: SlashCommand?,
    latestModelDraft: () -> String,
    saveInterruptedVoice: suspend (String) -> Boolean,
    onTextChange: (String) -> Unit,
    activeSuggestion: String?,
    suggestionHoldingSend: Boolean,
    isHeldOut: Boolean,
    isRewound: Boolean,
    isChatArchived: Boolean,
    hasBlockingPendingRequests: Boolean,
    workflowRuns: Boolean,
    /** Goes up when something on the page asks for the composer to be written in. */
    asks: Int,
    onSendSuggestion: (String) -> Unit,
    onDismissSuggestion: () -> Unit,
    pendingSwitchAgentId: String?,
    pendingSwitchAgentName: String?,
    pendingSwitchModelSummary: String?,
    loadingSwitchOptions: Boolean,
    summarizeBeforeSwitch: Boolean,
    onToggleSummarizeSwitch: (Boolean) -> Unit,
    onCancelAgentSwitch: () -> Unit,
    switchWaits: Boolean,
    switchTaken: Boolean,
    handingOver: Boolean,
    attachments: List<Attachment>,
    contextChips: (@Composable () -> Unit)?,
    uploadingCount: Int,
    uploadingAttachments: List<PendingComposerUpload> = emptyList(),
    localPreviewUris: Map<String, String> = emptyMap(),
    attachmentErrors: List<String>,
    onOpenAttachmentImage: ((ComposerImagePreviewSelection) -> Unit)? = null,
    unsureSendWords: String?,
    onRemoveAttachment: (String) -> Unit,
    onDismissAttachmentErrors: () -> Unit,
    hasMainSession: Boolean,
    hasDraftPayload: Boolean,
    sending: Boolean,
    isRunning: Boolean,
    isOnline: Boolean,
    replyInsteadBanner: Boolean,
    onBackToRequestCard: () -> Unit,
    unsentMessages: List<UnsentMessage>,
    slowSends: List<UnsentMessage>,
    agentNameOf: (String) -> String,
    onSendUnsentNow: () -> Unit,
    onRetryUnsent: (String) -> Unit,
    onEditUnsent: (String) -> Unit,
    onRemoveUnsent: (String) -> Unit,
    queuedPrompts: List<QueuedPrompt>,
    queuePaused: Boolean,
    queueExpanded: Boolean,
    sendingQueuedPromptId: String?,
    supportsQueueReorder: Boolean = false,
    ownDeviceName: String?,
    sessionTitleLookup: (String) -> String?,
    onToggleQueueExpanded: () -> Unit,
    onCollapseQueue: () -> Unit,
    onResumeQueue: () -> Unit,
    onSendQueuedNow: (String) -> Unit,
    onEditQueuedPrompt: (QueuedPrompt) -> Unit,
    onRemoveQueuedPrompt: (QueuedPrompt) -> Unit,
    onReorderQueuedPrompt: (QueueMovePlan, (QueueMoveOutcome, Int?) -> Unit) -> Unit = { _, onSettled ->
        onSettled(QueueMoveOutcome.UNCHANGED, null)
    },
    onOpenAttachMenu: () -> Unit,
    onOpenModelPicker: () -> Unit,
    returnToSend: Boolean = false,
    runningSendMode: RunningSendMode = RunningSendMode.QUEUE,
    supportsSteering: Boolean = false,
    onSend: (steerNow: Boolean) -> Unit,
    onStop: () -> Unit,
    applyBottomInsets: Boolean = true,
    topStrip: (@Composable () -> Unit)? = null,
) {
    val colors = Palette.colors
    val haptics = rememberYuyuHaptics()
    val density = LocalDensity.current
    val imeVisible by rememberImeVisibleState()
    // 底行仅在屏幕底部圆角安全区展示，固定使用收起态水平圆角安全距，防止退场动画期间水平横跳
    val footerHorizontalPadding = rememberBottomRowHorizontalPadding(
        minBottomWhenNoNavBar = 14.dp,
        baseHorizontal = 18.dp,
        imeVisible = false,
    )
    val trayFooterHorizontalPadding = (footerHorizontalPadding - 8.dp).coerceAtLeast(14.dp)
    val foldFooterForSoftIme = ComposerTrayFoldPolicy.shouldFoldFooter(softImeVisible = imeVisible)

    val editorFocusRequester = remember { FocusRequester() }
    var textFieldValue by remember(composerKey) {
        mutableStateOf(programmaticDraftValue(text))
    }
    var asksSeen by remember(composerKey) { mutableIntStateOf(asks) }
    LaunchedEffect(asks) {
        if (asks == asksSeen) return@LaunchedEffect
        asksSeen = asks
        runCatching { editorFocusRequester.requestFocus() }
    }
    val draftSync = reconcileComposerDraft(
        current = textFieldValue,
        composedDraft = text,
        latestModelDraft = latestModelDraft(),
    )
    val effectiveTextFieldValue = draftSync.value
    if (draftSync.shouldCommit) {
        SideEffect {
            textFieldValue = draftSync.value
        }
    }
    val draft = effectiveTextFieldValue.text

    fun applyProgrammaticDraft(nextText: String, requestFocus: Boolean = false) {
        textFieldValue = programmaticDraftValue(nextText)
        onTextChange(nextText)
        if (requestFocus) {
            runCatching { editorFocusRequester.requestFocus() }
        }
    }

    val uploading = uploadingCount > 0
    val readyToSend = !syncingGroup && !uploading && !sending && !handingOver && (hasMainSession || (isOnline && !isRunning))
    val effectiveRunningMode = runningSendMode.effectiveMode(supportsSteering = supportsSteering)
    val steersByDefault = effectiveRunningMode == RunningSendMode.STEER
    val canReturnSubmit = hasDraftPayload && readyToSend
    val voice = compositionKey(host, composerKey, isChatArchived) {
        rememberVoiceInput(
            host.app, isSample = host.channel is FixtureChannel, draftHostOnline = isOnline,
            draft = VoiceDraft(host, latestModelDraft, saveInterruptedVoice),
        ) { text, send ->
            if (!acceptsVoice()) return@rememberVoiceInput
            val next = insertVoiceTranscript(effectiveTextFieldValue, text, latestModelDraft())
                ?: return@rememberVoiceInput
            textFieldValue = next
            onTextChange(next.text)
            if (send && readyToSend && !isChatArchived) onSend(isRunning && steersByDefault)
        }
    }

    ComposerBottomBackdrop(
        modifier = Modifier.fillMaxWidth(),
        fadeHeight = 16.dp,
        surfaceColor = colors.app,
        applyBottomInsets = applyBottomInsets,
    ) {

        // 1. Reply-instead banner to jump back to an active main-thread request card
        AnimatedVisibility(
            visible = replyInsteadBanner,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(colors.attTint)
                    .clickable(onClick = onBackToRequestCard)
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Reply, size = 14.dp, tint = colors.att)
                Text(
                    text = YuyuStrings.t("Replying instead of answering request"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.Medium),
                    color = colors.att,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = YuyuStrings.t("Back to card"),
                    style = YuyuType.facts.copy(fontWeight = FontWeight.SemiBold),
                    color = colors.control,
                )
            }
        }

        // 2. Offline and failed-send unsent outbox strip
        AnimatedVisibility(
            visible = unsentMessages.isNotEmpty() || slowSends.isNotEmpty(),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            UnsentMessagesStrip(
                messages = unsentMessages,
                sending = slowSends,
                agentName = agentNameOf,
                isOnline = isOnline && !syncingGroup,
                onSendNow = onSendUnsentNow,
                onRetry = onRetryUnsent,
                onEdit = onEditUnsent,
                onRemove = onRemoveUnsent,
            )
        }

        // 3. Running turn queue strip (when backing main session has queued prompts)
        AnimatedVisibility(
            visible = queuedPrompts.isNotEmpty(),
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            QueuedPromptsStrip(
                prompts = queuedPrompts,
                paused = queuePaused,
                isRunning = isRunning,
                expanded = queueExpanded,
                imeVisible = imeVisible,
                sendingPromptId = sendingQueuedPromptId,
                supportsQueueReorder = supportsQueueReorder,
                ownDeviceName = ownDeviceName,
                sessionTitleLookup = sessionTitleLookup,
                onToggleExpanded = onToggleQueueExpanded,
                onCollapse = onCollapseQueue,
                onResumeQueue = onResumeQueue,
                onSendNow = onSendQueuedNow,
                onEditPrompt = onEditQueuedPrompt,
                onRemovePrompt = onRemoveQueuedPrompt,
                onReorderPrompt = onReorderQueuedPrompt,
            )
        }

        // 3.5. Pending agent switch banner for active Bot chats (with tappable target model/effort)
        AnimatedVisibility(
            visible = switchWaits,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            if (pendingSwitchAgentId != null) {
                SwitchAgentBanner(
                    targetAgentId = pendingSwitchAgentId,
                    targetAgentName = pendingSwitchAgentName ?: pendingSwitchAgentId,
                    modelSummary = pendingSwitchModelSummary,
                    loadingOptions = loadingSwitchOptions,
                    summarize = summarizeBeforeSwitch,
                    onPickModel = {
                        haptics.contextClick()
                        onOpenModelPicker()
                    },
                    onToggleSummarize = onToggleSummarizeSwitch,
                    onCancel = onCancelAgentSwitch,
                )
            }
        }

        AnimatedVisibility(
            visible = handingOver,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            HandoverBanner(agentId = agentId, name = agentNameOf(agentId), slowNotice = slowNotice)
        }

        // 3.6. Pending permission mode switch banner (matches Desktop ModeSwitchStrip)
        val pendingMode = if (pendingSwitchAgentId == null) modeOption?.pending else null
        AnimatedVisibility(
            visible = pendingMode != null,
            enter = expandVertically() + fadeIn(),
            exit = shrinkVertically() + fadeOut(),
        ) {
            if (pendingMode != null && modeOption != null) {
                ModeSwitchBanner(
                    agentId = agentId,
                    option = modeOption,
                    pending = pendingMode,
                    onCancel = if (pendingMode.wait != ConfigOption.PendingWait.RESTARTING && onCancelPendingMode != null) {
                        {
                            haptics.contextClick()
                            onCancelPendingMode()
                        }
                    } else {
                        null
                    },
                )
            }
        }

        topStrip?.invoke()

        BotSlashCommands(effectiveTextFieldValue, btwCommand) { next ->
            textFieldValue = next
            onTextChange(next.text)
        }

        // 4. Concentric 30dp / 25dp Liquid Glass composer tray with Bot bottom tray row
        YuyuGlassComposerTray(
            modifier = Modifier.padding(top = 4.dp),
            folded = foldFooterForSoftIme,
            footer = {
                BotComposerFooterRow(
                    hostName = hostName,
                    hostPlatform = hostPlatform,
                    linkVisual = linkVisual,
                    isOnline = isOnline,
                    isSlow = slowNotice != null && !handingOver,
                    projectsLabel = botProjectsLabel,
                    metrics = footerMetrics,
                    horizontalPadding = trayFooterHorizontalPadding,
                    onOpenSessionInfo = onOpenSessionInfo,
                    onOpenProjects = onOpenBotProjects,
                )
            },
        ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 8.dp, end = 8.dp, top = 12.dp, bottom = 5.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            // 4.1 Selected image thumbnails, file cards, upload progress, and validation errors
            ComposerAttachmentCardsStrip(
                attachments = attachments,
                uploadingCount = uploadingCount,
                errors = attachmentErrors,
                onRemoveAttachment = onRemoveAttachment,
                onDismissErrors = onDismissAttachmentErrors,
                uploadingAttachments = uploadingAttachments,
                localPreviewUris = localPreviewUris,
                onOpenImage = onOpenAttachmentImage,
                modifier = Modifier.padding(horizontal = 4.dp),
            )
            if (unsureSendWords != null) {
                UnsureSendNotice(words = unsureSendWords, modifier = Modifier.padding(horizontal = 4.dp))
            }

            // 4.1b Notes on replies, long pastes, files, mentions and pages the draft holds
            contextChips?.invoke()

            if (voice.active) {
                VoiceRecordingBar(voice, canSend = readyToSend && !isChatArchived)
                return@Column
            }

            // 4.2 Adaptive multi-line text field with Plan B1 inline next-message suggestion (`→|`)
            val visibleSuggestion = remember(
                hasMainSession,
                activeSuggestion,
                draft,
                attachments.size,
                contextChips != null,
                isRunning,
                isChatArchived,
                isOnline,
                hasBlockingPendingRequests,
                isHeldOut,
                pendingSwitchAgentId,
                isRewound,
                suggestionHoldingSend,
                effectiveTextFieldValue.composition,
            ) {
                if (!hasMainSession) return@remember null
                val input = PromptSuggestion.VisibilityInput(
                    suggestion = activeSuggestion,
                    draftText = draft,
                    hasAttachments = attachments.isNotEmpty() || contextChips != null,
                    isRunning = isRunning,
                    isDisabled = isChatArchived || !isOnline,
                    hasPendingRequests = hasBlockingPendingRequests,
                    isHeldOut = isHeldOut,
                    isSwitchingAgent = pendingSwitchAgentId != null,
                    isRewound = isRewound,
                    isInFlightSend = suggestionHoldingSend,
                    isComposingMarkedText = effectiveTextFieldValue.composition != null,
                )
                if (PromptSuggestion.canDisplay(input)) activeSuggestion else null
            }

            fun acceptVisibleSuggestion() {
                val accepted = PromptSuggestion.acceptedText(visibleSuggestion) ?: return
                applyProgrammaticDraft(accepted, requestFocus = true)
            }

            val swipeAcceptThresholdPx = with(density) { 36.dp.toPx() }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 6.dp)
                    .heightIn(min = 26.dp, max = 148.dp)
                    .then(
                        if (visibleSuggestion != null) {
                            Modifier.pointerInput(visibleSuggestion, swipeAcceptThresholdPx) {
                                var totalDragX = 0f
                                var triggered = false
                                detectHorizontalDragGestures(
                                    onDragStart = {
                                        totalDragX = 0f
                                        triggered = false
                                    },
                                    onHorizontalDrag = { _, dragAmount ->
                                        totalDragX += dragAmount
                                        if (!triggered && totalDragX >= swipeAcceptThresholdPx) {
                                            triggered = true
                                            haptics.threshold()
                                            acceptVisibleSuggestion()
                                        }
                                    },
                                )
                            }
                        } else {
                            Modifier
                        },
                    ),
                contentAlignment = Alignment.TopStart,
            ) {
                BasicTextField(
                    value = effectiveTextFieldValue,
                    onValueChange = { incomingValue ->
                        textFieldValue = incomingValue
                        if (incomingValue.text != latestModelDraft()) {
                            onTextChange(incomingValue.text)
                        }
                    },
                    textStyle = YuyuType.body.copy(color = colors.ink),
                    cursorBrush = SolidColor(colors.control),
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(
                        imeAction = if (returnToSend) ImeAction.Send else ImeAction.Default,
                    ),
                    keyboardActions = KeyboardActions(
                        onSend = {
                            if (returnToSend && canReturnSubmit) {
                                onSend(if (isRunning) steersByDefault else false)
                            }
                        },
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .focusRequester(editorFocusRequester)
                        .onPreviewKeyEvent { keyEvent ->
                            if (keyEvent.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                            if (
                                keyEvent.key == Key.Tab &&
                                visibleSuggestion != null &&
                                !keyEvent.isShiftPressed &&
                                !keyEvent.isCtrlPressed &&
                                !keyEvent.isMetaPressed &&
                                !keyEvent.isAltPressed
                            ) {
                                haptics.contextClick()
                                acceptVisibleSuggestion()
                                return@onPreviewKeyEvent true
                            }
                            if (keyEvent.key != Key.Enter && keyEvent.key != Key.NumPadEnter) {
                                return@onPreviewKeyEvent false
                            }
                            val action = ReturnKeyPolicy.resolveHardwareReturn(
                                returnToSend = returnToSend,
                                hasSubmitHandler = canReturnSubmit,
                                isComposing = effectiveTextFieldValue.composition != null,
                                modifiers = ReturnKeyModifiers(
                                    shift = keyEvent.isShiftPressed,
                                    alt = keyEvent.isAltPressed,
                                    meta = keyEvent.isMetaPressed,
                                    ctrl = keyEvent.isCtrlPressed,
                                ),
                            )
                            if (action == ReturnKeyAction.SUBMIT) {
                                onSend(if (isRunning) steersByDefault else false)
                                true
                            } else {
                                false
                            }
                        },
                )

                if (visibleSuggestion != null) {
                    SuggestionInlineOverlay(
                        rawSuggestion = visibleSuggestion,
                        textStyle = YuyuType.body,
                        onAccept = { acceptVisibleSuggestion() },
                        onSendNow = {
                            haptics.confirm()
                            onSendSuggestion(visibleSuggestion)
                        },
                        onDismiss = {
                            haptics.contextClick()
                            onDismissSuggestion()
                        },
                    )
                } else if (draft.isEmpty()) {
                    val hint = when {
                        !isOnline && hasMainSession -> YuyuStrings.t("Offline — messages queue until reconnected")
                        !isOnline -> YuyuStrings.t("Computer is offline")
                        pendingSwitchAgentId != null -> YuyuStrings.t("Message for new agent…")
                        isRunning && hasMainSession && steersByDefault -> YuyuStrings.t("Send into this turn…")
                        isRunning && hasMainSession -> YuyuStrings.t("Queue a follow-up…")
                        workflowRuns -> YuyuStrings.t("Keep chatting, the workflow carries on")
                        isPersonalAgent -> YuyuStrings.t("Send me a chat, screenshot, or file")
                        else -> YuyuStrings.tf("Message %@…", botName)
                    }
                    Text(
                        text = hint,
                        style = YuyuType.body,
                        color = colors.faint,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // 4.3 Control row: bare +, bare icon-only mode, right-aligned bare model chip, trailing actions
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                ComposerPlusButton(
                    contentDescription = YuyuStrings.t("Add attachments"),
                    enabled = isOnline,
                    onClick = onOpenAttachMenu,
                )

                ComposerModeAndModel(
                    modifier = Modifier.weight(1f),
                    mode = { showLabel ->
                        if (syncingGroup) {
                            Text(YuyuStrings.t("Syncing group permissions"), style = YuyuType.tag, color = colors.ink2)
                        } else if (modeOption != null) {
                            ComposerModeIconButton(
                                agentId = agentId,
                                option = modeOption,
                                open = modePickerOpen,
                                enabled = isOnline && !switchTaken,
                                showShortLabel = showLabel,
                                onClick = onOpenModePicker,
                            )
                        }
                    },
                    model = { compact ->
                        ModelComposerPill(
                            agentId = agentId,
                            modelName = modelLabel,
                            origin = modelOrigin,
                            activeSpeed = activeSpeed,
                            effortLabel = effortLabel,
                            ultracodeOn = ultracodeOn,
                            compactSpeed = compact,
                            online = isOnline,
                            open = modelPickerOpen,
                            enabled = isOnline && !switchTaken,
                            onClick = onOpenModelPicker,
                        )
                    },
                )

                VoiceMicButton(voice, enabled = !sending && !isChatArchived)

                if (sending) {
                    Box(
                        modifier = Modifier.size(width = 40.dp, height = 40.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(34.dp)
                                .clip(CircleShape)
                                .background(colors.inkFill),
                            contentAlignment = Alignment.Center,
                        ) {
                            DotMatrix(
                                size = 14.dp,
                                color = colors.onFill,
                                animated = true,
                            )
                        }
                    }
                } else {
                    val canSendPayload = if (isRunning) {
                        !syncingGroup && !uploading && hasMainSession
                    } else {
                        canReturnSubmit
                    }
                    val actionState = resolveComposerActionControls(
                        isRunning = isRunning,
                        hasPayload = hasDraftPayload,
                        canSendPayload = canSendPayload,
                        steersByDefault = steersByDefault,
                        handingOver = handingOver,
                    )
                    ComposerActionControls(
                        state = actionState,
                        steersByDefault = steersByDefault,
                        onSendDefault = { onSend(if (isRunning) steersByDefault else false) },
                        onSendExplicit = { steerNow -> onSend(steerNow) },
                        onStop = {
                            haptics.reject()
                            onStop()
                        },
                    )
                }
            }
        }
        }
    }
}

@Composable
private fun BotComposerFooterRow(
    hostName: String,
    hostPlatform: String?,
    linkVisual: HostLinkVisual,
    isOnline: Boolean,
    isSlow: Boolean,
    projectsLabel: String,
    metrics: List<ComposerFooterMetric>,
    horizontalPadding: Dp,
    onOpenSessionInfo: (() -> Unit)?,
    onOpenProjects: (() -> Unit)?,
) {
    val colors = Palette.colors
    val trayTextStyle = YuyuType.facts.copy(fontSize = 12.5.sp, lineHeight = 16.sp)
    val isConnectingOrReconnecting = linkVisual == HostLinkVisual.Connecting || linkVisual == HostLinkVisual.Reconnecting
    val projectDimmed = !isOnline && !isConnectingOrReconnecting

    SubcomposeLayout(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 34.dp)
            .padding(horizontal = horizontalPadding),
    ) { constraints ->
        val gapPx = 8.dp.roundToPx()
        val minLeadingPx = 110.dp.roundToPx()
        val minRowHeightPx = 34.dp.roundToPx()
        val unconstrained = Constraints(
            minWidth = 0,
            maxWidth = Constraints.Infinity,
            minHeight = 0,
            maxHeight = constraints.maxHeight,
        )

        val hasCacheAlert = metrics.any { it is ComposerFooterMetric.Cache }
        val hasLimit = metrics.any { it is ComposerFooterMetric.Limit }

        val chosenTrailing: List<androidx.compose.ui.layout.Placeable>
        val plan: com.anzhiyu.yuyucode.android.ui.composer.ComposerFooterTierPlan
        val totalWidth: Int

        if (!isOnline || isSlow) {
            val badgePlaceables = subcompose("bot_trailing_offline") {
                if (isOnline) {
                    TrayConnectionBadge(
                        signal = HostLinkVisual.Reconnecting,
                        words = YuyuStrings.t("Slow connection"),
                    )
                } else {
                    TrayConnectionBadge(signal = linkVisual)
                }
            }.map { it.measure(unconstrained) }
            val badgeWidth = badgePlaceables.maxOfOrNull { it.width } ?: 0
            totalWidth = if (constraints.hasBoundedWidth) {
                constraints.maxWidth
            } else {
                (badgeWidth + gapPx + minLeadingPx).coerceAtLeast(constraints.minWidth)
            }
            plan = resolveComposerFooterTierPlan(
                totalWidthPx = totalWidth,
                gapPx = gapPx,
                minLeadingWidthPx = minLeadingPx,
                tierWidthsPx = listOf(ComposerFooterMetricsTier.FULL to badgeWidth),
            )
            chosenTrailing = badgePlaceables
        } else if (metrics.isEmpty()) {
            totalWidth = if (constraints.hasBoundedWidth) {
                constraints.maxWidth
            } else {
                minLeadingPx.coerceAtLeast(constraints.minWidth)
            }
            plan = com.anzhiyu.yuyucode.android.ui.composer.ComposerFooterTierPlan(
                tier = ComposerFooterMetricsTier.FULL,
                leadingWidthPx = totalWidth,
                trailingWidthPx = 0,
                leadingX = 0,
                trailingX = totalWidth,
            )
            chosenTrailing = emptyList()
        } else {
            val fullShowsLimitName = !hasCacheAlert
            val fullPlaceables = subcompose("bot_trailing_full") {
                Box(
                    modifier = Modifier
                        .heightIn(min = 34.dp)
                        .then(if (onOpenSessionInfo != null) Modifier.clickable(onClick = onOpenSessionInfo) else Modifier),
                    contentAlignment = Alignment.CenterEnd,
                ) {
                    ComposerFooterMetricsRow(metrics = metrics, showLimitWindowName = fullShowsLimitName)
                }
            }.map { it.measure(unconstrained) }
            val fullWidth = fullPlaceables.maxOfOrNull { it.width } ?: 0
            totalWidth = if (constraints.hasBoundedWidth) {
                constraints.maxWidth
            } else {
                (fullWidth + gapPx + minLeadingPx).coerceAtLeast(constraints.minWidth)
            }

            val measuredByTier = LinkedHashMap<ComposerFooterMetricsTier, List<androidx.compose.ui.layout.Placeable>>()
            val tierWidths = ArrayList<Pair<ComposerFooterMetricsTier, Int>>(2)
            measuredByTier[ComposerFooterMetricsTier.FULL] = fullPlaceables
            tierWidths.add(ComposerFooterMetricsTier.FULL to fullWidth)

            if (hasLimit && fullShowsLimitName && fullWidth + gapPx + minLeadingPx > totalWidth) {
                val compactPlaceables = subcompose("bot_trailing_compact") {
                    Box(
                        modifier = Modifier
                            .heightIn(min = 34.dp)
                            .then(if (onOpenSessionInfo != null) Modifier.clickable(onClick = onOpenSessionInfo) else Modifier),
                        contentAlignment = Alignment.CenterEnd,
                    ) {
                        ComposerFooterMetricsRow(metrics = metrics, showLimitWindowName = false)
                    }
                }.map { it.measure(unconstrained) }
                val compactWidth = compactPlaceables.maxOfOrNull { it.width } ?: 0
                measuredByTier[ComposerFooterMetricsTier.COMPACT_LIMIT] = compactPlaceables
                tierWidths.add(ComposerFooterMetricsTier.COMPACT_LIMIT to compactWidth)
            }

            plan = resolveComposerFooterTierPlan(
                totalWidthPx = totalWidth,
                gapPx = gapPx,
                minLeadingWidthPx = minLeadingPx,
                tierWidthsPx = tierWidths,
            )
            chosenTrailing = measuredByTier[plan.tier] ?: fullPlaceables
        }

        val leadingPlaceables = if (plan.leadingWidthPx > 0) {
            subcompose("bot_leading_place") {
                TwoPartTrayPlaceLayout(gap = 10.dp) {
                    Row(
                        modifier = Modifier
                            .heightIn(min = 34.dp)
                            .then(if (onOpenSessionInfo != null) Modifier.clickable(onClick = onOpenSessionInfo) else Modifier),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        HostSystemIconWithSignal(
                            platform = hostPlatform,
                            signal = linkVisual,
                        )
                        Text(
                            text = hostName,
                            style = trayTextStyle,
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    val projectsA11y = YuyuStrings.tf("Managed projects, %@", projectsLabel)
                    Row(
                        modifier = Modifier
                            .heightIn(min = 34.dp)
                            .semantics { contentDescription = projectsA11y }
                            .then(if (onOpenProjects != null) Modifier.clickable(onClick = onOpenProjects) else Modifier),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        ProjectFolderMark(
                            size = 15.dp,
                            modifier = Modifier.alpha(if (projectDimmed) 0.5f else 1f),
                        )
                        Text(
                            text = projectsLabel,
                            style = trayTextStyle,
                            color = colors.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }.map {
                it.measure(
                    Constraints(
                        minWidth = 0,
                        maxWidth = plan.leadingWidthPx,
                        minHeight = 0,
                        maxHeight = constraints.maxHeight,
                    ),
                )
            }
        } else {
            emptyList()
        }

        val height = maxOf(
            minRowHeightPx,
            leadingPlaceables.maxOfOrNull { it.height } ?: 0,
            chosenTrailing.maxOfOrNull { it.height } ?: 0,
            constraints.minHeight,
        )

        layout(totalWidth, height) {
            leadingPlaceables.forEach { p ->
                p.placeRelative(plan.leadingX, (height - p.height) / 2)
            }
            chosenTrailing.forEach { p ->
                val x = (totalWidth - p.width).coerceAtLeast(0)
                p.placeRelative(x, (height - p.height) / 2)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BotAttachmentPlusSheet(
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onQuickDispatch: () -> Unit,
    onOpenSideChat: (() -> Unit)?,
    onDismiss: () -> Unit,
) {
    val colors = Palette.colors
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
        containerColor = colors.raised,
        shape = RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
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
            PlusSheetActionRow(
                icon = YuyuIcon.Attach,
                title = YuyuStrings.t("Choose files"),
                subtitle = YuyuStrings.t("Upload files to the host"),
                onClick = onPickFiles,
            )
            HorizontalDivider(
                thickness = 0.5.dp,
                color = colors.lineSubtle,
                modifier = Modifier.padding(vertical = 4.dp),
            )
            PlusSheetActionRow(
                icon = YuyuIcon.Bolt,
                title = YuyuStrings.t("Quick dispatch…"),
                subtitle = YuyuStrings.t("Run a task on a project or computer"),
                onClick = onQuickDispatch,
            )
            if (onOpenSideChat != null) {
                PlusSheetActionRow(
                    icon = YuyuIcon.SideChat,
                    title = YuyuStrings.t("Ask in side chat"),
                    subtitle = YuyuStrings.t("Ask a quick /btw question without interrupting"),
                    tint = colors.control,
                    onClick = {
                        onDismiss()
                        onOpenSideChat()
                    },
                )
            }
        }
    }
}

@Composable
private fun BotMissingView(onBack: () -> Unit) {
    val colors = Palette.colors
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.app),
    ) {
        com.anzhiyu.yuyucode.android.ui.settings.SettingsTopBar(
            title = YuyuStrings.t("Bot"),
            onBack = onBack,
        )
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                YuyuIconView(icon = YuyuIcon.Bot, size = 32.dp, tint = colors.ink3)
                Text(
                    text = YuyuStrings.t("This Bot is no longer available."),
                    style = YuyuType.body,
                    color = colors.ink2,
                )
                YuyuButton(
                    text = YuyuStrings.t("Back"),
                    style = YuyuButtonStyle.Subtle,
                    onClick = onBack,
                )
            }
        }
    }
}

internal fun botChatProjectsRoute(hostId: String, bot: BotView): AppRoute? =
    if (bot.grants != null) {
        AppRoute.BotSettings(hostId = hostId, botId = bot.id, tab = BotSettingsTab.Access)
    } else {
        null
    }

internal fun resolveBotChatFindSessionId(bot: BotView, currentChat: BotChat?): String? {
    val raw = currentChat?.sessionId ?: if (bot.chats.isNullOrEmpty()) bot.mainSessionId else null
    return raw?.takeIf { it.isNotBlank() }
}

/** Closes in-session Find on the outgoing Bot chat's [SessionModel] on switch or screen exit. */
internal fun retainBotChatFindCleanup(sessionModel: SessionModel?): () -> Unit = {
    sessionModel?.toggleFind(false)
}

internal fun botChatModeFooterNote(
    isOutsideGroup: Boolean,
    ceiling: BotGrantLevel,
): String = when {
    isOutsideGroup && ceiling != BotGrantLevel.FULL -> YuyuStrings.tf(
        "Outside group chats cap at %@. Adjust this channel’s max level in Entries.",
        BotV2Labels.grantLevelLabel(ceiling),
    )
    isOutsideGroup -> YuyuStrings.t("Applies to this chat only. Resources and grants stay capped by Settings › Access.")
    else -> YuyuStrings.t("Applies to this chat. Work you send from here to a project you granted runs at the higher of this level and the project’s grant.")
}
