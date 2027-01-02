package com.anzhiyu.yuyucode.android.app

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.Stable
import java.util.EnumMap
import java.util.EnumSet
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.anzhiyu.yuyucode.android.system.NotificationReplySupport
import com.anzhiyu.yuyucode.android.system.LiveUpdateReducer
import com.anzhiyu.yuyucode.android.system.ApprovalGate
import com.anzhiyu.yuyucode.android.system.requiredApprovalGate
import com.anzhiyu.yuyucode.android.ui.bots.BotSpendPollRegistry
import com.anzhiyu.yuyucode.android.ui.bots.isAskedInAnotherBotsChat
import com.anzhiyu.yuyucode.android.ui.bots.isBotRequestAwaitingApproval
import com.anzhiyu.yuyucode.android.ui.common.BotAvatarFetchResult
import com.anzhiyu.yuyucode.android.ui.common.BotAvatarRegistry
import com.anzhiyu.yuyucode.android.ui.common.botAvatarVersionKey
import com.anzhiyu.yuyucode.android.ui.common.extractBotAvatarDataUrlBytes
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketRouteCache
import com.anzhiyu.yuyucode.android.ui.common.HostLinkVisual
import com.anzhiyu.yuyucode.android.ui.common.openExternalUrl
import com.anzhiyu.yuyucode.android.ui.home.HomeBotOrder
import com.anzhiyu.yuyucode.android.share.isTransientShareError
import com.anzhiyu.yuyucode.android.ui.files.FileEditorDraftStore
import com.anzhiyu.yuyucode.android.ui.marketplace.MarketplaceStateHolder
import com.anzhiyu.yuyucode.android.ui.newsession.sessionLoginId
import com.anzhiyu.yuyucode.kit.account.DaemonDelegationMode
import com.anzhiyu.yuyucode.android.ui.session.sessionBlobCache
import com.anzhiyu.yuyucode.kit.client.BotScreens
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.ProviderSaves
import com.anzhiyu.yuyucode.kit.client.MobileDeviceClient
import com.anzhiyu.yuyucode.kit.client.MobileDeviceListWatcher
import com.anzhiyu.yuyucode.kit.client.PictureCache
import com.anzhiyu.yuyucode.kit.client.RemoteDesktopClient
import com.anzhiyu.yuyucode.kit.client.SessionListDelta
import com.anzhiyu.yuyucode.kit.client.SessionWatchCoordinator
import com.anzhiyu.yuyucode.kit.client.TerminalClient
import com.anzhiyu.yuyucode.kit.client.WorkflowNote
import com.anzhiyu.yuyucode.kit.client.remoteStatus
import com.anzhiyu.yuyucode.kit.client.removeAttachment
import com.anzhiyu.yuyucode.kit.client.answerBotChannelGroup
import com.anzhiyu.yuyucode.kit.client.answerBotChannelReply
import com.anzhiyu.yuyucode.kit.client.answerBotMemoryProposal
import com.anzhiyu.yuyucode.kit.client.answerBotSshAccess
import com.anzhiyu.yuyucode.kit.client.answerBotTargetAccess
import com.anzhiyu.yuyucode.kit.client.archiveBotChat
import com.anzhiyu.yuyucode.kit.client.archiveBotRequests
import com.anzhiyu.yuyucode.kit.client.archiveDoneBotRequests
import com.anzhiyu.yuyucode.kit.client.artifacts
import com.anzhiyu.yuyucode.kit.client.bindBotChannel
import com.anzhiyu.yuyucode.kit.client.bot
import com.anzhiyu.yuyucode.kit.client.botSpend
import com.anzhiyu.yuyucode.kit.client.botChannelsList
import com.anzhiyu.yuyucode.kit.client.botDeliveryAction
import com.anzhiyu.yuyucode.kit.client.botMemoryProposals
import com.anzhiyu.yuyucode.kit.client.botSpaceAdd
import com.anzhiyu.yuyucode.kit.client.botSpaceList
import com.anzhiyu.yuyucode.kit.client.botTargets
import com.anzhiyu.yuyucode.kit.client.botWorkspaceClean
import com.anzhiyu.yuyucode.kit.client.botWorkspaceList
import com.anzhiyu.yuyucode.kit.client.botWorkspaceRead
import com.anzhiyu.yuyucode.kit.client.botWorkspaceReveal
import com.anzhiyu.yuyucode.kit.client.bots
import com.anzhiyu.yuyucode.kit.client.cancelBotRequest
import com.anzhiyu.yuyucode.kit.client.cancelConnect
import com.anzhiyu.yuyucode.kit.client.cancelTask
import com.anzhiyu.yuyucode.kit.client.cancelUpdate
import com.anzhiyu.yuyucode.kit.client.checkBotFolder
import com.anzhiyu.yuyucode.kit.client.checkForUpdate
import com.anzhiyu.yuyucode.kit.client.configureBotChannel
import com.anzhiyu.yuyucode.kit.client.confirmUpdate
import com.anzhiyu.yuyucode.kit.client.connectBotChannel
import com.anzhiyu.yuyucode.kit.client.copyBotWorkAsMySession
import com.anzhiyu.yuyucode.kit.client.createBot
import com.anzhiyu.yuyucode.kit.client.createBotWebhook
import com.anzhiyu.yuyucode.kit.client.deleteBot
import com.anzhiyu.yuyucode.kit.client.deleteBotChat
import com.anzhiyu.yuyucode.kit.client.detachBotSession
import com.anzhiyu.yuyucode.kit.client.botGroups as rpcBotGroups
import com.anzhiyu.yuyucode.kit.client.disconnectBotChannel
import com.anzhiyu.yuyucode.kit.client.dismissIdleBots
import com.anzhiyu.yuyucode.kit.client.dismissUpdate
import com.anzhiyu.yuyucode.kit.client.dispatchBot
import com.anzhiyu.yuyucode.kit.client.downloadUpdate
import com.anzhiyu.yuyucode.kit.client.downloadUpdateOnly
import com.anzhiyu.yuyucode.kit.client.exportBot
import com.anzhiyu.yuyucode.kit.client.genUiSaveState
import com.anzhiyu.yuyucode.kit.client.gitStatus as rpcGitStatus
import com.anzhiyu.yuyucode.kit.model.GenUiSaveResult
import com.anzhiyu.yuyucode.kit.model.GenUiStateDraftStore
import com.anzhiyu.yuyucode.kit.model.classifyGenUiSaveFailure
import com.anzhiyu.yuyucode.kit.client.gitUnwatch as rpcGitUnwatch
import com.anzhiyu.yuyucode.kit.client.CommentDeliveryStore
import com.anzhiyu.yuyucode.kit.client.CommentStorageFailure
import com.anzhiyu.yuyucode.kit.client.UnconfirmedComments
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.client.SendOnce
import com.anzhiyu.yuyucode.kit.client.handoffToBot
import com.anzhiyu.yuyucode.kit.client.moveBotHome
import com.anzhiyu.yuyucode.kit.client.moveBotRequest
import com.anzhiyu.yuyucode.kit.client.moveBotRequestToFront
import com.anzhiyu.yuyucode.kit.client.newBotChat
import com.anzhiyu.yuyucode.kit.client.reassignBotWork
import com.anzhiyu.yuyucode.kit.client.prepareProtocolConverter
import com.anzhiyu.yuyucode.kit.client.removeBotChannelGroup
import com.anzhiyu.yuyucode.kit.client.setPersonalBot
import com.anzhiyu.yuyucode.kit.client.removeBotWebhook
import com.anzhiyu.yuyucode.kit.client.renameBotChat
import com.anzhiyu.yuyucode.kit.client.resetBotMain
import com.anzhiyu.yuyucode.kit.client.restoreBotChat
import com.anzhiyu.yuyucode.kit.client.rotateBotWebhook
import com.anzhiyu.yuyucode.kit.client.sendBotChat
import com.anzhiyu.yuyucode.kit.client.setBotChatLevel
import com.anzhiyu.yuyucode.kit.client.setBotDefaultChat
import com.anzhiyu.yuyucode.kit.client.listAllAgentProviders
import com.anzhiyu.yuyucode.kit.client.listProviders
import com.anzhiyu.yuyucode.kit.client.refreshProviderBalance
import com.anzhiyu.yuyucode.kit.client.listSshLeases
import com.anzhiyu.yuyucode.kit.client.setAgentDefaultProvider
import com.anzhiyu.yuyucode.kit.client.revokeSshLease
import com.anzhiyu.yuyucode.kit.client.sshVault
import com.anzhiyu.yuyucode.kit.client.unarchiveBotRequests
import com.anzhiyu.yuyucode.kit.client.unbindBotChannelOwner
import com.anzhiyu.yuyucode.kit.client.updateBotWebhook
import com.anzhiyu.yuyucode.kit.client.updateHostSettings
import com.anzhiyu.yuyucode.kit.client.removeAgent
import com.anzhiyu.yuyucode.kit.client.uploadBotAvatar
import com.anzhiyu.yuyucode.kit.client.deleteTask as rpcDeleteTask
import com.anzhiyu.yuyucode.kit.client.hostDetails
import com.anzhiyu.yuyucode.kit.client.hostSettings
import com.anzhiyu.yuyucode.kit.client.installAndRegisterAgent as rpcInstallAndRegisterAgent
import com.anzhiyu.yuyucode.kit.client.retryFailed as rpcRetryFailed
import com.anzhiyu.yuyucode.kit.client.issue
import com.anzhiyu.yuyucode.kit.client.isMethodUnavailable
import com.anzhiyu.yuyucode.kit.client.kettuCommands
import com.anzhiyu.yuyucode.kit.client.SessionSortGroup
import com.anzhiyu.yuyucode.kit.client.moveProject as rpcMoveProject
import com.anzhiyu.yuyucode.kit.client.noProject as rpcNoProject
import com.anzhiyu.yuyucode.kit.client.pinBot as rpcPinBot
import com.anzhiyu.yuyucode.kit.client.pinProject as rpcPinProject
import com.anzhiyu.yuyucode.kit.client.pluginRefs
import com.anzhiyu.yuyucode.kit.client.removeProject as rpcRemoveProject
import com.anzhiyu.yuyucode.kit.client.setPinnedBotOrder as rpcSetPinnedBotOrder
import com.anzhiyu.yuyucode.kit.client.setPinnedProjectOrder as rpcSetPinnedProjectOrder
import com.anzhiyu.yuyucode.kit.client.setSessionSort as rpcSetSessionSort
import com.anzhiyu.yuyucode.kit.client.updateRoutine as rpcUpdateRoutine
import com.anzhiyu.yuyucode.kit.client.updateTask as rpcUpdateTask
import com.anzhiyu.yuyucode.kit.model.HostSettingsPatch
import com.anzhiyu.yuyucode.kit.model.IssueLookup
import com.anzhiyu.yuyucode.kit.model.SessionBrowserTab
import com.anzhiyu.yuyucode.kit.model.SessionBrowserTabsTracker
import com.anzhiyu.yuyucode.kit.model.SessionSnapshot
import com.anzhiyu.yuyucode.kit.model.SessionViewer
import com.anzhiyu.yuyucode.kit.model.browserTabs
import com.anzhiyu.yuyucode.kit.client.readBotAvatar
import com.anzhiyu.yuyucode.kit.client.restartToUpdate
import com.anzhiyu.yuyucode.kit.client.retryPendingBotRequest
import com.anzhiyu.yuyucode.kit.client.runNow
import com.anzhiyu.yuyucode.kit.client.sendBotMain
import com.anzhiyu.yuyucode.kit.client.sessionOutputs
import com.anzhiyu.yuyucode.kit.client.setBotOrder
import com.anzhiyu.yuyucode.kit.client.setBotPaused
import com.anzhiyu.yuyucode.kit.client.startBotChannelPairing
import com.anzhiyu.yuyucode.kit.client.taskSessions
import com.anzhiyu.yuyucode.kit.client.tasks
import com.anzhiyu.yuyucode.kit.client.testBotChannel
import com.anzhiyu.yuyucode.kit.client.unwatchLoad
import com.anzhiyu.yuyucode.kit.client.updateBot
import com.anzhiyu.yuyucode.kit.client.updateProject
import com.anzhiyu.yuyucode.kit.client.updateProjectIcon
import com.anzhiyu.yuyucode.kit.client.updateStatus
import com.anzhiyu.yuyucode.kit.client.watchLoad
import com.anzhiyu.yuyucode.kit.core.AskingChannel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentDefaultProviderChoice
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentProviderRouting
import com.anzhiyu.yuyucode.kit.model.AgentProvidersConfig
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.BotGroupsState
import com.anzhiyu.yuyucode.kit.model.BotPin
import com.anzhiyu.yuyucode.kit.model.CachedLists
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.HostModelProvider
import com.anzhiyu.yuyucode.kit.model.HostProviderBalance
import com.anzhiyu.yuyucode.kit.model.PinScope
import com.anzhiyu.yuyucode.kit.model.PinSnapshot
import com.anzhiyu.yuyucode.kit.model.ProviderModel
import com.anzhiyu.yuyucode.kit.model.ProviderModelSource
import com.anzhiyu.yuyucode.kit.model.ProviderProtocol
import com.anzhiyu.yuyucode.kit.model.SessionProviderView
import com.anzhiyu.yuyucode.kit.model.BotAvatar
import com.anzhiyu.yuyucode.kit.model.BotChanges
import com.anzhiyu.yuyucode.kit.model.BotChannelBinding
import com.anzhiyu.yuyucode.kit.model.BotChannelBindingPatch
import com.anzhiyu.yuyucode.kit.model.BotChannelConfigPatch
import com.anzhiyu.yuyucode.kit.model.BotChannelTestResult
import com.anzhiyu.yuyucode.kit.model.BotChannelView
import com.anzhiyu.yuyucode.kit.model.BotChatPage
import com.anzhiyu.yuyucode.kit.model.BotChatStart
import com.anzhiyu.yuyucode.kit.model.BotChatsResult
import com.anzhiyu.yuyucode.kit.model.BotCheckFolderResult
import com.anzhiyu.yuyucode.kit.model.BotCopiedSessionResult
import com.anzhiyu.yuyucode.kit.model.BotDeliveryAction
import com.anzhiyu.yuyucode.kit.model.BotDispatchParams
import com.anzhiyu.yuyucode.kit.model.BotDraft
import com.anzhiyu.yuyucode.kit.model.BotExportResult
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetGrantPreview
import com.anzhiyu.yuyucode.kit.model.BotHandoffResult
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.BotList
import com.anzhiyu.yuyucode.kit.model.BotPersonalState
import com.anzhiyu.yuyucode.kit.model.BotReassignParams
import com.anzhiyu.yuyucode.kit.model.BotReassignResult
import com.anzhiyu.yuyucode.kit.model.BotRoutingMode
import com.anzhiyu.yuyucode.kit.model.BotSpend
import com.anzhiyu.yuyucode.kit.model.PERSONAL_AGENT_V1_FEATURE
import com.anzhiyu.yuyucode.kit.model.BotMemoryProposal
import com.anzhiyu.yuyucode.kit.model.BotNewChatResult
import com.anzhiyu.yuyucode.kit.model.BotPairingCode
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.interruptedRoutineId
import com.anzhiyu.yuyucode.kit.model.BotSendMainResult
import com.anzhiyu.yuyucode.kit.model.BotSpaceList
import com.anzhiyu.yuyucode.kit.model.BotSshAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.BotWebhookInput
import com.anzhiyu.yuyucode.kit.model.BotWebhookSecretResult
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceEntry
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceFileContent
import com.anzhiyu.yuyucode.kit.model.BotWorkspaceList
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.SshAccessLease
import com.anzhiyu.yuyucode.kit.model.SubagentIndex
import com.anzhiyu.yuyucode.kit.model.CachedThread
import com.anzhiyu.yuyucode.kit.model.DeviceCache
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.FieldPatch
import com.anzhiyu.yuyucode.kit.model.GitStatus
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.model.extractPairedDeviceHostIds
import com.anzhiyu.yuyucode.kit.model.HostCache
import com.anzhiyu.yuyucode.kit.model.HostDetails
import com.anzhiyu.yuyucode.kit.model.HostDiagnosticsStatus
import com.anzhiyu.yuyucode.kit.model.HostEventMessage
import com.anzhiyu.yuyucode.kit.model.HostAppIssue
import com.anzhiyu.yuyucode.kit.model.HostLoad
import com.anzhiyu.yuyucode.kit.model.HostLoadProtocol
import com.anzhiyu.yuyucode.kit.model.HostSettings
import com.anzhiyu.yuyucode.kit.model.AgentLimitPolicy
import com.anzhiyu.yuyucode.kit.model.limitPolicy
import com.anzhiyu.yuyucode.kit.model.limitPatch
import com.anzhiyu.yuyucode.kit.model.HostUpdateStatus
import com.anzhiyu.yuyucode.kit.model.HostUpdateTracker
import com.anzhiyu.yuyucode.kit.model.YuyuCommand
import com.anzhiyu.yuyucode.kit.model.LiveLoad
import com.anzhiyu.yuyucode.kit.model.NoProject
import com.anzhiyu.yuyucode.kit.model.OpenRequests
import com.anzhiyu.yuyucode.kit.model.PlanLimit
import com.anzhiyu.yuyucode.kit.model.PluginMentionDecl
import com.anzhiyu.yuyucode.kit.model.PluginRefSource
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.ProjectIcon
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineChange
import com.anzhiyu.yuyucode.kit.model.runAgentId
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionSort
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.StepState
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.SessionView
import com.anzhiyu.yuyucode.kit.model.SessionWork
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.ReplyCard
import com.anzhiyu.yuyucode.kit.model.TaskView
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadReadAhead
import com.anzhiyu.yuyucode.kit.model.ThreadReadAheadSource
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ThreadState
import com.anzhiyu.yuyucode.kit.model.UpdateConfirmationAction
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.WorktreeInspection
import com.anzhiyu.yuyucode.kit.model.clockOffsetAfter
import com.anzhiyu.yuyucode.kit.model.filterActiveUserSessions
import com.anzhiyu.yuyucode.kit.model.filterArchivedSessions
import com.anzhiyu.yuyucode.kit.model.filterVisibleSessions
import com.anzhiyu.yuyucode.kit.model.isSessionArchived
import com.anzhiyu.yuyucode.kit.model.archivedRoot
import com.anzhiyu.yuyucode.kit.model.sessionArchivedAt
import com.anzhiyu.yuyucode.kit.model.served
import com.anzhiyu.yuyucode.kit.model.work
import com.anzhiyu.yuyucode.kit.push.AgentAttention
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.TaskAttention
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionFailure
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostReach
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.HostRelayPreference
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.BOT_WORK_SPEND_FEATURE
import com.anzhiyu.yuyucode.kit.remote.BROWSER_CONTROL_FEATURE
import com.anzhiyu.yuyucode.kit.remote.QUEUE_REORDER_FEATURE
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayGroup
import com.anzhiyu.yuyucode.kit.remote.RelayPolicy
import com.anzhiyu.yuyucode.kit.remote.RelayProblem
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.SESSION_LIST_DELTA_FEATURE

/** 电脑列表与管理入口展示的更新实时徽标。 */
data class HostUpdateBadge(
    val label: String,
    val tone: Tone,
) {
    /** Blue offers an update, orange waits for the user, gray is an update under way. */
    enum class Tone { Blue, Fox, Gray }
}

private const val PROVIDER_CHOICE_PREFIX = "kettu-provider:"

private fun isChoiceTokenDelimiter(ch: Char): Boolean {
    val code = ch.code
    if (code <= 0x20 || code > 0x7F) return true
    return ch == '"' ||
        ch == '\'' ||
        ch == '`' ||
        ch == '(' ||
        ch == ')' ||
        ch == '[' ||
        ch == ']' ||
        ch == '{' ||
        ch == '}' ||
        ch == '<' ||
        ch == '>' ||
        ch == ',' ||
        ch == ';'
}

private fun isTrailingSentencePunctuation(ch: Char): Boolean =
    ch == '.' || ch == ':' || ch == '!' || ch == '?'

/** 单台已配对电脑的响应式 UI 状态快照。 */
@Immutable
data class HostUiState(
    val id: String,
    val name: String,
    val platform: String? = null,
    val version: String? = null,
    val deviceName: String? = null,
    val accountId: String? = null,
    val linkVisual: HostLinkVisual = HostLinkVisual.Offline,
    val reach: HostReach? = null,
    val reachLabel: String = "",
    /** Own relay origin when the computer configures a host-run relay; null when none. */
    val ownRelay: String? = null,
    /** Short display name (host or host:port) for the own relay; null when none. */
    val ownRelayName: String? = null,
    /** Whether the configured owner-hosted relay endpoint carries a TLS SPKI certificate pin. */
    val ownRelayPinned: Boolean = false,
    /** All configured self-hosted relays advertised by this host (0..5). */
    val ownRelays: List<OwnRelayEndpoint> = emptyList(),
    /** Cloud relay groups advertised by this host (`official` and/or `community`), or null for legacy hosts. */
    val relayGroups: List<RelayGroup>? = null,
    /** Host-advertised relay routing policy (`priority` / `auto` + ordered slots), or null for legacy hosts. */
    val relayPolicy: RelayPolicy? = null,
    /** Whether this host can also be reached through Kettu cloud relays. */
    val usesKettuRelay: Boolean = true,
    /** Whether the official relay can currently be used for this host (host supports + account signed in + toggle on). */
    val officialRelayActive: Boolean = usesKettuRelay,
    /** Per-host relay route override (`follow`, `auto`, `prefer:*`, or legacy `own`/`official`). */
    val relayRoutePreference: HostRelayPreference = HostRelayPreference.FOLLOW,
    /** Direct LAN/VPN addresses last reported by this host. */
    val directAddresses: List<DirectAddress> = emptyList(),
    /** Whether the saved record for this computer has any usable relay; null when unknown/incomplete. */
    val hasUsableRelay: Boolean? = null,
    /** 最近一次连接失败或离线时的中继归因。 */
    val missedProblem: RelayProblem? = null,
    /** Structured failure reason for the latest failed connection/reconnection attempt. */
    val failureReason: ConnectionFailure? = null,
    /** 主机主动关闭连接时的终止原因（如已移除、需升级版本等）。 */
    val closingReason: ClosingReason? = null,
    val desktopStopping: Boolean = false,
    val lastOnlineMs: Long? = null,
    /** Timestamp (epoch ms) when this host last lost its connection, used for live reconnect elapsed minutes. */
    val disconnectedAtMs: Long? = null,
    /** How far this phone's clock is ahead of this computer's, or 0 when not known. */
    val clockOffsetMs: Long = 0L,
    val retryAttempt: Int = 0,
    val retryUntilMs: Long = 0L,
    val terminalAllowed: Boolean = false,
    /** Whether the connected host advertises `queue-reorder` in welcome features. */
    val supportsQueueReorder: Boolean = false,
    /** Whether this phone may drive the host's browser (`browser-control`), or only watch it. */
    val supportsBrowserControl: Boolean = false,
    /** Whether the connected host advertises `bot-work-spend` in welcome features. */
    val supportsBotWorkSpend: Boolean = false,
    val updateReadyVersion: String? = null,
    /** 主机 `host.info` 详情与能力标记（含 `updates`、`remoteUpdateFlow` 等）。 */
    val hostDetails: HostDetails? = null,
    /** Whether Kettu Cloud features are enabled on this host (defaults to true until read). */
    val cloudEnabled: Boolean = true,
    /** Host `general.defaultAgent` setting (trimmed, null when unset or before settings load). */
    val defaultAgentId: String? = null,
    /** Host `general.defaultAgentUnset` setting (`"last"` or `"ask"`, null on older hosts or before settings load). */
    val defaultAgentUnset: String? = null,
    /** Host `general.lastUsedAgent` setting (trimmed, null when unknown, on older hosts, or before settings load). */
    val lastUsedAgentId: String? = null,
    /** Host `git.newSessionWorkspace` setting (`"local"`, `"worktree"`, or `"remember"`; null before load). */
    val newSessionWorkspace: String? = null,
    /** Host `disabledAgents` IDs from `settings.get` / `settings.changed`. */
    val disabledAgentIds: Set<String> = emptySet(),
    val agentOrder: List<String> = emptyList(),
    /** Whether host settings have been loaded via `settings.get`, `settings.update`, or `settings.changed`. */
    val hostSettingsLoaded: Boolean = false,
    val settingsReadFinished: Boolean = false,
    val settingsReadFailed: Boolean = false,
    val reportsDefaultAgent: Boolean = false,
    val reportsDisabledAgents: Boolean = false,
    val changingAccount: Boolean = false,
    val settingsRevision: Long = 0L,
    val limitPolicy: AgentLimitPolicy? = null,
    /** Latest host diagnostics & debug status from `diagnostics.status` / `diagnostics.changed`. */
    val diagnosticsStatus: HostDiagnosticsStatus? = null,
    /** 远程更新全生命周期客户端状态机（含瞬时操作态、跨断连重启会话与升级完成提示）。 */
    val updateTracker: HostUpdateTracker = HostUpdateTracker(),
    val load: HostLoad? = null,
    val liveLoad: LiveLoad? = null,
    val sessions: List<SessionSummary> = emptyList(),
    val tasks: List<TaskSummary> = emptyList(),
    /** Loaded workflow step session summaries (`tasks.sessions`), kept out of `sessions.list` by the host. */
    val taskSessionsById: Map<String, SessionSummary> = emptyMap(),
    /** Host RPC methods known to return `unknown_method` on this computer during the session. */
    val unsupportedTaskMethods: Set<String> = emptySet(),
    val bots: List<BotView> = emptyList(),
    val botRequests: List<BotRequest> = emptyList(),
    val botChannels: List<BotChannelView> = emptyList(),
    /** Host-persisted Bot pins from `bots.groups` and `bot.groupsChanged`. */
    val botPins: Map<String, BotPin> = emptyMap(),
    val botTargets: List<BotHostTarget> = emptyList(),
    val supportsPersonalAgent: Boolean = false,
    /** Whether the computer has sent its Bots on this connection, so that no [bots] means it has none. */
    val hasSyncedBots: Boolean = false,
    val personalBotId: String? = null,
    val botRoutingMode: BotRoutingMode = BotRoutingMode.AUTO,
    /**
     * The order the host keeps of its Bots by ID. Null where this device's own stands: on a host
     * from before it kept one, and after a move here until the host has taken it.
     */
    val botOrder: List<String>? = null,
    val sshServers: List<ManagedSshServer> = emptyList(),
    val sshServersRevision: Long = 0L,
    /** 主机当前活跃的托管 SSH 会话访问租约列表（来自 `ssh.listLeases` / `ssh.leases` 事件）。 */
    val sshLeases: List<SshAccessLease> = emptyList(),
    val botMemoryProposals: Map<String, List<BotMemoryProposal>> = emptyMap(),
    val projects: List<Project> = emptyList(),
    /** Desktop sort orders for the No project and Pinned sidebar groups. */
    val noProject: NoProject? = null,
    // Cached project data can outlive the connection that advertised pin support.
    val sidebarPinsEpoch: Long? = null,
    val agents: List<AgentStatus> = emptyList(),
    /** Enabled agents including hidden ones, so existing sessions keep recognizing hidden agents. */
    val enabledAgents: List<AgentStatus> = agents,
    /** Connection that supplied the last complete agent list. Cached rows alone cannot establish a sole account. */
    val agentsEpoch: Long? = null,
    val agentOptions: List<AgentOptions> = emptyList(),
    /** Host model providers (`providers.list`), refreshed on connect and `providers.changed`. */
    val providers: List<HostModelProvider> = emptyList(),
    /** Per-agent model provider bindings and defaults (`agentProviders.listAll`). */
    val agentProviders: Map<String, AgentProvidersConfig> = emptyMap(),
    /** Connection-scoped prepared session used by New Session to discover live model options. */
    val prepared: SessionSummary? = null,
    /** Increments on each fresh online connection so screens can re-open prepared sessions. */
    val connectionEpoch: Long = 0L,
    // Scope directory previews (including private listings) to one signed-in connection.
    val marketRoutes: MarketRouteCache = MarketRouteCache(),
    val marketPublishedRevision: Long = 0L,
    /** Increments whenever the host requests a full session resync after dropping queued patches. */
    val resyncEpoch: Long = 0L,
    val openRequests: List<OpenRequests> = emptyList(),
    val planLimits: List<PlanLimit> = emptyList(),
    /** Installed plugin `@` mention & link-card sources returned by `plugins.refs`. */
    val pluginRefSources: List<PluginRefSource> = emptyList(),
    /** 主机插件与用户目录提供的 Kettu 斜杠命令（来自 `commands.list`）。 */
    val kettuCommands: List<YuyuCommand> = emptyList(),
    /** Open desktop browser tabs attached to each session (from `browser.tabs` RPC and events). */
    val browserTabsBySession: Map<String, List<SessionBrowserTab>> = emptyMap(),
    /** Other connected windows/devices currently viewing each session (from `session.viewers` events). */
    val sessionViewers: Map<String, List<SessionViewer>> = emptyMap(),
    val appIssue: HostAppIssue? = null,
    /** Confirmed two-way pairing map (`device.id -> device.twoWayHostId`) reported via `remote.status`. */
    val pairedDeviceHostIds: Map<String, String> = emptyMap(),
    val loaded: Boolean = false,
    val actionError: String? = null,
    private val answersSlowly: Boolean = false,
    // Automatic attempts also report Reconnecting. Waiting settles the first round until foreground or Online.
    val boardRoundPending: Boolean? = null,
    val sessionListPending: Boolean = true,
    val sessionListReadFailed: Boolean = false,
    val agentsReadFailed: Boolean = false,
) {
    /** What to say while it is connected, but slow to answer what the user waits for; else null. */
    val slowNotice: String?
        get() = if (answersSlowly && linkVisual == HostLinkVisual.Online) {
            YuyuStrings.tf("Slow connection. Waiting for %@…", name)
        } else {
            null
        }

    internal fun marketPublishedChanged(accountChanged: Boolean) = copy(
        marketRoutes = if (accountChanged) MarketRouteCache() else marketRoutes,
        marketPublishedRevision = marketPublishedRevision + 1,
    )
    /** One of this computer's times by this phone's clock, for counting how long ago it was or to it. */
    fun phoneTime(hostTimeMs: Double): Double =
        if (hostTimeMs > 0.0) hostTimeMs + clockOffsetMs else hostTimeMs

    /** Now by this computer's clock, to compare with a time it sent. */
    fun hostNow(phoneNowMs: Long = System.currentTimeMillis()): Double =
        (phoneNowMs - clockOffsetMs).toDouble()

    /** True when this computer advertises `NoProject.sidebarPins` (supports global pins and `bots.pin`). */
    val supportsSidebarPins: Boolean
        get() = sidebarPinsEpoch == connectionEpoch && onlineEpoch != null && noProject?.sidebarPins == true

    /** 当前活跃的托管 SSH 租约 ID 集合，供时间轴已授权条目的「撤销」按钮状态判断。 */
    val activeSshLeaseIds: Set<String>
        get() = sshLeases.mapTo(HashSet()) { it.id }

    /** Flattened list of `(plugin, mentionSource)` pairs available for composer `@` search. */
    val pluginMentionSources: List<Pair<PluginRefSource, PluginMentionDecl>>
        get() = pluginRefSources.flatMap { plugin -> plugin.mentions.map { plugin to it } }
    /** True when both a cloud relay and at least one owner-hosted relay are available for this host. */
    val hasDualRelay: Boolean
        get() = (ownRelay != null || ownRelays.isNotEmpty()) && usesKettuRelay

    /** True when this host advertises multi-relay combinations, groups, or routing policy. */
    val hasMultiRelay: Boolean
        get() = ownRelays.size >= 2 || relayPolicy != null || relayGroups != null || hostDetails?.multiRelay == true

    /** True when this host offers more than one selectable relay route (multi-relay, dual-relay, or multi-group). */
    val hasConfigurableRoutes: Boolean
        get() = hasMultiRelay || hasDualRelay || (relayGroups?.size ?: 0) >= 2

    /** Current direct LAN/VPN address if connected directly, or the first saved direct address. */
    val primaryDirectAddress: DirectAddress?
        get() = (reach as? HostReach.Direct)?.address ?: directAddresses.firstOrNull()

    /** Looks up a project's custom icon by its primary folder path, or null for the default folder. */
    fun projectIcon(path: String?): ProjectIcon? {
        if (path.isNullOrBlank()) return null
        return projects.firstOrNull { it.path == path }?.icon
    }

    /** Looks up a project by path. */
    fun project(path: String): Project? = projects.firstOrNull { it.path == path }

    /** Display name for a project path, falling back to basename or "No project". */
    fun projectName(path: String?): String {
        if (path.isNullOrBlank()) return YuyuStrings.t("No project")
        return projects.firstOrNull { it.path == path }?.name
            ?: path.trimEnd('/', '\\').substringAfterLast('/').substringAfterLast('\\').ifBlank { path }
    }

    /** Looks up an agent's display name, falling back to "the agent". */
    fun agentName(agentId: String?): String =
        agents.firstOrNull { it.id == agentId }?.name ?: YuyuStrings.t("the agent")

    /** Agents eligible to power a Bot (requires MCP-over-HTTP support when declared). */
    val botAgentChoices: List<AgentStatus>
        get() = agents.filter { it.capabilities?.mcpHttp != false }

    /** Looks up a Bot by id. */
    fun bot(botId: String): BotView? = bots.firstOrNull { it.id == botId }

    /** The agent a routine's next run uses, its Bot's while it follows the Bot. */
    fun runAgentId(routine: Routine): String = routine.runAgentId(routine.botId?.let(::bot))

    /** The computer's Bots in the order it keeps, as Home shows them; oldest first from one that keeps none. */
    val botsInOrder: List<BotView> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        HomeBotOrder.ordered(bots, botOrder.orEmpty(), { it.id }, { it.createdAt })
    }

    /** Configured Personal Agent Bot ID when this host supports `personal-agent-v1`, else null. */
    val effectivePersonalBotId: String?
        get() = if (supportsPersonalAgent) {
            personalBotId?.takeIf { id -> bots.any { it.id == id } }
        } else {
            null
        }

    /** Configured Personal Agent Bot when supported and present on this host. */
    val personalBot: BotView?
        get() = effectivePersonalBotId?.let(::bot)

    /** True when [botId] is this host's Personal Agent and `personal-agent-v1` is advertised. */
    fun isPersonalBot(botId: String): Boolean = effectivePersonalBotId == botId

    fun agentProviderConfig(agentId: String): AgentProvidersConfig =
        agentProviders[agentId] ?: AgentProvidersConfig()

    fun isOfficialDisabled(agentId: String): Boolean =
        AgentProviderRouting.supportsModelProviders(agentId) &&
            agentProviderConfig(agentId).isOfficialDisabled

    fun boundProviders(agentId: String): List<HostModel.BoundProvider> {
        if (!AgentProviderRouting.supportsModelProviders(agentId)) return emptyList()
        val byId = providers.associateBy { it.id }
        val config = agentProviderConfig(agentId)
        val out = mutableListOf<HostModel.BoundProvider>()
        for (binding in config.bindings) {
            val provider = byId[binding.providerId] ?: continue
            val proto = AgentProviderRouting.resolveRoute(agentId, provider, binding).upstreamProtocolOrNull ?: continue
            val models = provider.models.filter { AgentProviderRouting.takesModel(it.id, agentId) }
            out.add(
                HostModel.BoundProvider(
                    provider = provider.copy(models = models), protocol = proto, mainModel = binding.mainModel,
                ),
            )
        }
        return out
    }

    fun defaultProviderView(agentId: String): SessionProviderView? {
        val boundList = boundProviders(agentId)
        if (boundList.isEmpty()) return null

        fun pickFrom(bound: HostModel.BoundProvider, preferredModel: String?): SessionProviderView? {
            val model = preferredModel?.takeIf { it.isNotBlank() }
                ?: bound.mainModel.takeIf { it.isNotBlank() }
                ?: bound.provider.models.firstOrNull { it.enabled && it.missingUpstream != true }?.id
                ?: bound.provider.models.firstOrNull { it.enabled }?.id
                ?: bound.provider.models.firstOrNull()?.id
                ?: return null
            return SessionProviderView(
                providerId = bound.provider.id,
                model = model,
                protocol = bound.protocol,
            )
        }

        val selection = agentProviderConfig(agentId).defaultSelection
        if (selection != null && selection.isProvider) {
            val matched = selection.providerId?.let { id -> boundList.firstOrNull { it.provider.id == id } }
            if (matched != null) {
                pickFrom(matched, selection.model)?.let { return it }
            }
        }

        if (isOfficialDisabled(agentId)) {
            for (bound in boundList) {
                pickFrom(bound, null)?.let { return it }
            }
        }
        return null
    }

    /** An agent's options as they show while [provider] serves its model. */
    fun served(
        options: List<ConfigOption>,
        provider: SessionProviderView?,
        agentId: String,
        picks: Map<String, ConfigValue>,
    ): List<ConfigOption> = options.served(
        by = provider,
        agentId = agentId,
        record = providers.firstOrNull { it.id == provider?.providerId },
        levels = agentOptions.firstOrNull { it.agentId == agentId }?.levels,
        picks = picks,
    )

    /**
     * Builds selectable model choices for config pickers (e.g. Bot settings): bound Model API
     * models (encoded with `kettu-provider:...`) followed by official models unless `officialDisabled` is set.
     */
    fun selectableModelChoices(agentId: String, currentModel: String? = null): List<ConfigOption.Choice> {
        val list = buildList {
            for (bound in boundProviders(agentId)) {
            if (AgentProviderRouting.providerModelsCleared(bound.provider)) continue
            val candidates = AgentProviderRouting.offeredProviderModels(bound.provider).toMutableList()
            val trimmedMain = bound.mainModel.trim()
            if (candidates.isEmpty() && trimmedMain.isNotEmpty()) {
                candidates.add(
                    ProviderModel(
                        id = trimmedMain,
                        enabled = true,
                        source = ProviderModelSource.CUSTOM,
                    ),
                )
            }
            for (entry in candidates) {
                val encoded = AgentProviderRouting.encodeProviderModelChoice(bound.provider.id, entry.id)
                val display = AgentProviderRouting.displayModelName(entry.id, entry.name)
                val provName = bound.provider.name.trim()
                add(
                    ConfigOption.Choice(
                        value = encoded,
                        name = if (provName.isNotEmpty()) "$provName · $display" else display,
                        description = provName.takeIf { it.isNotEmpty() },
                    ),
                )
            }
        }
        if (!isOfficialDisabled(agentId)) {
            val official = agentOptions
                .firstOrNull { it.agentId == agentId }
                ?.config
                ?.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
                ?.choices
                .orEmpty()
            addAll(official)
        }
        }
        val trimmedCurrent = currentModel?.trim()?.takeIf { it.isNotEmpty() }
        if (trimmedCurrent != null && list.none { it.value == trimmedCurrent }) {
            val label = formatModelChoiceLabel(agentId, trimmedCurrent) ?: trimmedCurrent
            return listOf(ConfigOption.Choice(value = trimmedCurrent, name = label)) + list
        }
        return list
    }

    /** Resolves the selectable reasoning-effort option for either a provider model or an official model. */
    fun selectableEffortOption(agentId: String, model: String?): ConfigOption? =
        AgentProviderRouting.selectableEffortOption(
            agentId = agentId,
            model = model,
            agentOptions = agentOptions,
            providers = providers,
        )

    /** Formats a stored model value (official id or `kettu-provider:...`) for display. */
    fun formatModelChoiceLabel(
        agentId: String,
        rawValue: String?,
        includeProvider: Boolean = true,
    ): String? {
        if (includeProvider) return modelLabel(agentId, rawValue)?.text
        val trimmed = rawValue?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val listed = agentOptions
            .firstOrNull { it.agentId == agentId }
            ?.config
            ?.firstOrNull { it.category == ConfigOption.Category.MODEL && !it.isBoolean }
            ?.choices
            ?.firstOrNull { it.value == trimmed }
            ?.name
            ?.trim()
            ?.takeIf { it.isNotEmpty() && !it.startsWith(PROVIDER_CHOICE_PREFIX) }
        if (listed != null) return listed
        return AgentProviderRouting.formatModelChoiceLabel(
            rawValue = trimmed,
            providers = providers,
            includeProvider = includeProvider,
        )
    }

    /** Formats a stored reasoning-effort value for display using agent options or provider metadata. */
    fun formatEffortChoiceLabel(
        agentId: String,
        modelRawValue: String?,
        effortRawValue: String?,
    ): String? {
        val trimmedEffort = effortRawValue?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val trimmedModel = modelRawValue?.trim()?.takeIf { it.isNotEmpty() }
        val entry = agentOptions.firstOrNull { it.agentId == agentId }
        val listed = entry?.effortOption(trimmedModel)
            ?.choices
            ?.firstOrNull { it.value == trimmedEffort }
            ?.name
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
        if (listed != null) return listed
        val decoded = trimmedModel?.let(AgentProviderRouting::decodeProviderModelChoice)
        if (decoded != null) {
            val (providerId, modelId) = decoded
            val prov = providers.firstOrNull { it.id == providerId }
            val opt = AgentProviderRouting.resolveEffortOption(
                agentId = agentId,
                providerView = SessionProviderView(providerId = providerId, model = modelId),
                providerRecord = prov,
                knownLevels = entry?.levels,
                fallbackOption = null,
                pickedValue = trimmedEffort,
            )
            val resolved = opt?.choices
                ?.firstOrNull { it.value == trimmedEffort }
                ?.name
                ?.trim()
                ?.takeIf { it.isNotEmpty() }
            if (resolved != null) return resolved
        }
        return trimmedEffort
    }

    /** Replaces embedded `kettu-provider:<id>/<model>` tokens in user-facing diagnostic text. */
    fun formatProviderChoicesInText(text: String): String {
        if (!text.contains(PROVIDER_CHOICE_PREFIX)) return text
        val out = StringBuilder(text.length)
        var cursor = 0
        while (cursor < text.length) {
            val start = text.indexOf(PROVIDER_CHOICE_PREFIX, cursor)
            if (start < 0) {
                out.append(text, cursor, text.length)
                break
            }
            out.append(text, cursor, start)
            val afterPrefix = start + PROVIDER_CHOICE_PREFIX.length
            val registeredEnd = AgentProviderRouting.matchRegisteredProviderModelEnd(text, afterPrefix, providers)
            if (registeredEnd > afterPrefix) {
                val core = text.substring(start, registeredEnd)
                out.append(formatModelChoiceLabel("", core) ?: core)
                cursor = registeredEnd
                continue
            }
            var end = afterPrefix
            while (
                end < text.length &&
                !text.startsWith(PROVIDER_CHOICE_PREFIX, end) &&
                !isChoiceTokenDelimiter(text[end])
            ) {
                end++
            }
            var coreEnd = end
            while (
                coreEnd > start + PROVIDER_CHOICE_PREFIX.length &&
                isTrailingSentencePunctuation(text[coreEnd - 1])
            ) {
                coreEnd--
            }
            val core = text.substring(start, coreEnd)
            val trailing = text.substring(coreEnd, end)
            if (AgentProviderRouting.decodeProviderModelChoice(core) != null) {
                out.append(formatModelChoiceLabel("", core) ?: core)
                out.append(trailing)
            } else {
                out.append(text, start, end)
            }
            cursor = end
        }
        return out.toString()
    }

    /** True when the host refused this device because its Kettu desktop version must be updated. */
    val needsYuyuUpdate: Boolean
        get() = closingReason == ClosingReason.UPDATE_HOST && linkVisual != HostLinkVisual.Online

    /**
     * Bot work whose question a Bot's chat here asks too, as `<computer>/<work session>`: one question,
     * so it counts once, in that chat.
     */
    val workAskedInChats: Set<String> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        val chats = waitingBotMainSessions
            .filterNot { chat -> bots.any { it.chatForSessionId(chat.id)?.archived == true } }
            .mapTo(HashSet()) { it.id }
        botRequests
            .filter { isBotRequestAwaitingApproval(it) && it.sessionId != null && it.escalatedSessionId in chats }
            .mapTo(HashSet()) { "${it.targetHostId ?: id}/${it.sessionId}" }
    }

    /** Keep every work session until the request store has matched individual forwarded permissions. */
    val allWaitingBotWorkSessions: List<SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        sessions.filter {
            it.isBotWork &&
                it.prepared == null &&
                !isSessionArchived(it.id) &&
                (it.permissionCount > 0 || it.attention == SessionAttention.PERMISSION)
        }
    }

    val waitingBotWorkSessions: List<SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        allWaitingBotWorkSessions.filter { it.permissionCount > 1 || "$id/${it.id}" !in workAskedInChats }
    }

    /** Active non-archived Bot main sessions waiting for user approval or input. */
    val waitingBotMainSessions: List<SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        sessions.filter {
            it.isBotMain &&
                it.prepared == null &&
                !isSessionArchived(it.id) &&
                (it.permissionCount > 0 || it.attention == SessionAttention.PERMISSION)
        }
    }

    /** Routine runs are absent from the session list, but their approval requests remain. */
    fun waitingBotWorkCount(botId: String): Int =
        maxOf(
            waitingBotWorkSessions.count { it.bot?.botId == botId },
            botRequests.count {
                it.botId == botId && isBotRequestAwaitingApproval(it) && !isAskedInAnotherBotsChat(it, bots)
            },
        )

    /**
     * Count of non-archived sessions waiting for user permission on this host, optionally
     * scoped to a single project or to No project (scratch) sessions.
     */
    fun cachedPermissionCount(inProject: String? = null, noProjectOnly: Boolean = false): Int =
        sessions.count { s ->
            s.prepared == null &&
                !isSessionArchived(s.id) &&
                (s.permissionCount > 0 || s.attention == SessionAttention.PERMISSION) &&
                when {
                    noProjectOnly -> s.scratch
                    inProject != null -> !s.scratch && s.projectPath == inProject
                    else -> true
                }
        }
    /** 主机最近一次上报的更新状态。 */
    val updateStatus: HostUpdateStatus?
        get() = updateTracker.status

    /** 正在提交中的远程更新操作（用于点击瞬间提供加载反馈）。 */
    val pendingUpdateAction: HostUpdateTracker.PendingAction?
        get() = updateTracker.pendingAction

    /** 重启安装更新期间的跨断连会话。 */
    val updateRestartSession: HostUpdateTracker.RestartSession?
        get() = updateTracker.restartSession

    /** 重启重连后确认版本号升级的一次性完成提示。 */
    val completedUpdate: HostUpdateTracker.CompletedUpdate?
        get() = updateTracker.completedUpdate

    /** 当前是否正处于更新重启安装流程中。 */
    val isRestartingForUpdate: Boolean
        get() = updateTracker.isRestarting

    /** 当前是否处于尚未超时的更新重启安装流程中（超时后恢复常规断连判定）。 */
    fun isActivelyRestartingForUpdate(nowMs: Long = System.currentTimeMillis()): Boolean =
        updateTracker.isRestarting && !updateTracker.isRestartTimedOut(nowMs)

    internal fun desktopWait(zh: Boolean, nowMs: Long): String? = when {
        linkVisual == HostLinkVisual.Online -> null
        desktopStopping -> if (zh) "${name} 上的鱼鱼 Code 正在退出或重启，回来后会自动接上"
            else "Yuyu Code is quitting or restarting on $name. Remote Desktop will reconnect automatically when it’s back."
        isActivelyRestartingForUpdate(nowMs) -> if (zh) "${name} 正在更新鱼鱼 Code，装好后会自动接上"
            else "$name is updating Yuyu Code. Remote Desktop will reconnect automatically when the update finishes."
        else -> if (zh) "${name} 离线了，上线后会自动接上" else "$name is offline. Remote Desktop will reconnect automatically when it’s back online."
    }

    /** 主机是否支持新版远程更新生命周期与时机确认协议（旧版主机回退本地兼容逻辑）。 */
    val supportsRemoteUpdateFlow: Boolean
        get() = hostDetails?.remoteUpdateFlow == true || updateStatus?.phase != null

    /** 仅当主机 `host.info.remoteDownloadOnly` 显式为真时，才允许调用 `updates.downloadOnly`。 */
    val supportsRemoteDownloadOnly: Boolean
        get() = hostDetails?.remoteDownloadOnly == true

    /** 主机当前展示版本号（优先取最新 `host.info` 或 `updates.status` 返回值）。 */
    val effectiveVersion: String?
        get() = hostDetails?.version ?: updateStatus?.current ?: version

    /** 对外展示的连接状态灯：更新重启预期断连期间柔和展示为重连中，不误报红色失败或离线。 */
    fun effectiveLinkVisual(nowMs: Long = System.currentTimeMillis()): HostLinkVisual =
        if (linkVisual != HostLinkVisual.Online && isActivelyRestartingForUpdate(nowMs)) {
            HostLinkVisual.Reconnecting
        } else {
            linkVisual
        }

    /** Whether this computer is out of reach, rather than only being connected to again. */
    fun isAway(nowMs: Long = System.currentTimeMillis()): Boolean =
        effectiveLinkVisual(nowMs).let { it == HostLinkVisual.Offline || it == HostLinkVisual.Failed }

    /** 电脑列表与仪表盘管理入口展示的 Kettu 更新实时徽标。 */
    fun updateBadge(): HostUpdateBadge? {
        if (isRestartingForUpdate) {
            return HostUpdateBadge(YuyuStrings.t("Restarting…"), HostUpdateBadge.Tone.Gray)
        }
        val status = updateStatus ?: return updateReadyVersion?.takeIf { it.isNotBlank() }?.let {
            HostUpdateBadge(YuyuStrings.t("Update ready"), HostUpdateBadge.Tone.Blue)
        }
        val readyNotDismissed = (status.state as? HostUpdateStatus.State.Ready)
            ?.let { it.version.isNotEmpty() && status.dismissed != it.version } == true
        val availableNotDismissed = (status.state as? HostUpdateStatus.State.Available)
            ?.let { it.version.isNotEmpty() && status.dismissed != it.version } == true
        return when (status.effectivePhase) {
            HostUpdateStatus.Phase.AwaitingHostConfirmation ->
                HostUpdateBadge(YuyuStrings.t("Confirm on computer"), HostUpdateBadge.Tone.Fox)
            HostUpdateStatus.Phase.AwaitingConfirmation ->
                HostUpdateBadge(YuyuStrings.t("Confirm update"), HostUpdateBadge.Tone.Fox)
            HostUpdateStatus.Phase.WaitingForIdle ->
                HostUpdateBadge(YuyuStrings.t("Waiting to restart"), HostUpdateBadge.Tone.Gray)
            HostUpdateStatus.Phase.Downloading ->
                HostUpdateBadge(YuyuStrings.t("Downloading"), HostUpdateBadge.Tone.Gray)
            HostUpdateStatus.Phase.Accepted, HostUpdateStatus.Phase.Moving ->
                HostUpdateBadge(YuyuStrings.t("Updating…"), HostUpdateBadge.Tone.Gray)
            HostUpdateStatus.Phase.Ready ->
                if (readyNotDismissed) HostUpdateBadge(YuyuStrings.t("Update ready"), HostUpdateBadge.Tone.Blue) else null
            HostUpdateStatus.Phase.Available ->
                if (availableNotDismissed) HostUpdateBadge(YuyuStrings.t("Update"), HostUpdateBadge.Tone.Blue) else null
            else -> when {
                readyNotDismissed -> HostUpdateBadge(YuyuStrings.t("Update ready"), HostUpdateBadge.Tone.Blue)
                availableNotDismissed -> HostUpdateBadge(YuyuStrings.t("Update"), HostUpdateBadge.Tone.Blue)
                else -> null
            }
        }
    }
    /** 当前快照下的会话 ID 索引表，用于高效递归检测祖先归档状态。 */
    private val sessionsById: Map<String, SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        sessions.associateBy { it.id }
    }

    /** The sub-agents of each session, for the count that is the same on every page. */
    val subagents: SubagentIndex by lazy(LazyThreadSafetyMode.PUBLICATION) { SubagentIndex(sessions) }

    /** The dot of an agent that was added more than once; null for any other. */
    fun agentColor(agentId: String?): String? = agents.firstOrNull { it.id == agentId }?.color

    /** 按 ID 以 O(1) 查找当前快照内的会话摘要。 */
    fun session(sessionId: String): SessionSummary? = sessionsById[sessionId]

    /** 判断指定会话自身或其任一祖先是否已归档（桌面端整树归档仅在父会话记录 `archivedAt`）。 */
    fun isSessionArchived(sessionId: String): Boolean =
        isSessionArchived(sessionsById, sessionId)

    /** When a session left the list, on its own or with a parent; null while it is in the list. */
    fun sessionArchivedAt(sessionId: String): Double? = sessionArchivedAt(sessionsById, sessionId)

    /** What to restore so that a session comes back: itself, or the parent it was archived with. */
    fun archivedRoot(sessionId: String): String = archivedRoot(sessionsById, sessionId)?.id ?: sessionId

    /** 默认会话列表展示的顶层未归档会话（排除已归档、祖先已归档、预热会话及 Routine/Task）。 */
    val visibleSessions: List<SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        filterVisibleSessions(sessionsById)
    }

    /** 全部活跃的用户发起会话（包含未随父归档的子会话，排除预热会话与 Subagent/Routine/Task）。 */
    val activeUserSessions: List<SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        filterActiveUserSessions(sessionsById)
    }

    /** 归档会话页展示的会话列表（按归档时间降序，排除 Subagent 与随父一并隐藏的子会话）。 */
    val archivedSessions: List<SessionSummary> by lazy(LazyThreadSafetyMode.PUBLICATION) {
        filterArchivedSessions(sessionsById)
    }

    /** 处于活跃等待用户回答的请求总数（排除自身或祖先已归档及预热会话）。 */
    val waitingCount: Int by lazy(LazyThreadSafetyMode.PUBLICATION) {
        var total = 0
        for (s in sessions) {
            if (s.prepared == null && !isSessionArchived(s.id)) {
                total += if ("$id/${s.id}" in workAskedInChats) (s.permissionCount - 1).coerceAtLeast(0) else s.permissionCount
            }
        }
        total
    }

    /** 正在运行（且不含等你的）活跃会话数（排除自身或祖先已归档及预热会话）。 */
    val runningCount: Int by lazy(LazyThreadSafetyMode.PUBLICATION) {
        var count = 0
        for (s in sessions) {
            if (s.work == SessionWork.Running && s.permissionCount == 0 && s.prepared == null && !isSessionArchived(s.id)) {
                count++
            }
        }
        count
    }

    /** Sessions whose turn is open, also when it only waits on background tasks: an update would cut them off. */
    val openTurnCount: Int
        get() = sessions.count {
            it.status.isRunning && it.permissionCount == 0 && it.prepared == null && !isSessionArchived(it.id)
        }

    /** 当前是否正在经由直连接入。 */
    val isDirectReach: Boolean
        get() = reach is HostReach.Direct

    /**
     * Formats the detailed host connection subtitle using the active UI locale and verified signed
     * relay [regionSnapshot].
     */
    fun displayReachLabel(
        regionSnapshot: RelayRegionService.Snapshot = RelayRegionService.Snapshot(),
        main: String = Relay.MAIN,
    ): String = RelayDisplay.formatHostReachLabel(
        hostUi = this,
        snapshot = regionSnapshot,
        main = main,
    )

    /**
     * Formats the compact host connection label for You -> Computers and Connection -> Each computer
     * now, resolving signed relay regions (including pinned bare-IP nodes) by localized region name.
     */
    fun displayConnectionShort(
        regionSnapshot: RelayRegionService.Snapshot = RelayRegionService.Snapshot(),
        main: String = Relay.MAIN,
    ): String = RelayDisplay.formatHostReachShort(
        hostUi = this,
        snapshot = regionSnapshot,
        main = main,
    )

    /** [connectionEpoch] while online, else null: changes each time the computer comes online. */
    val onlineEpoch: Long?
        get() = connectionEpoch.takeIf { linkVisual == HostLinkVisual.Online }

    /** Whether tapping Retry can attempt a reconnection (false while online or permanently forgotten). */
    val canRetry: Boolean
        get() = linkVisual != HostLinkVisual.Online && closingReason?.forgetsDevice != true

    /** Whether this computer is still paired to this device as a recognizable Bot home host. */
    val isPairedBotHomeHost: Boolean
        get() = com.anzhiyu.yuyucode.kit.model.isPairedBotHomeHost(closingReason)

    internal fun closingNotice(): String? = when (closingReason) {
        ClosingReason.REMOVED -> YuyuStrings.t("Removed on this computer")
        ClosingReason.REJECTED -> YuyuStrings.t("Pairing was declined on this computer")
        ClosingReason.UPDATE_CLIENT -> YuyuStrings.t("Update Kettu on this device to connect")
        ClosingReason.UPDATE_HOST -> YuyuStrings.t("Update Kettu on this computer to connect")
        ClosingReason.REMOTE_OFF -> YuyuStrings.t("Remote access is off on this computer")
        ClosingReason.OTHER_ACCOUNT -> YuyuStrings.t("Signed in to another Kettu account")
        ClosingReason.STOPPING -> YuyuStrings.t("Kettu is restarting on this computer")
        ClosingReason.UNAVAILABLE -> YuyuStrings.t("Kettu on this computer is temporarily unavailable")
        ClosingReason.INVALID -> YuyuStrings.t("Connection rejected by this computer")
        null -> null
    }

    /**
     * Produces a clear, specific explanation when the computer is offline or reconnection fails.
     */
    fun displayNotice(): String? {
        if (linkVisual != HostLinkVisual.Online && isActivelyRestartingForUpdate()) {
            return YuyuStrings.t("Restarting to install update…")
        }
        closingNotice()?.let { return it }
        val ownName = ownRelayName
        when (failureReason) {
            ConnectionFailure.COMPANY_RELAY_DENIED -> return YuyuStrings.t("Your company hasn't allowed this relay.")
            ConnectionFailure.TOKEN_REFRESH_FAILED ->
                return YuyuStrings.t("Couldn't refresh account session. Check your network and try again.")
            ConnectionFailure.RELAY_DISABLED ->
                return YuyuStrings.t("Kettu relay is off. Connect to the same network or turn Relay back on.")
            ConnectionFailure.RELAY_TOO_MANY ->
                return YuyuStrings.t("Too many active connections on the relay. Try again shortly.")
            ConnectionFailure.RELAY_TIMEOUT ->
                return YuyuStrings.t("Relay connection timed out. Check your network and try again.")
            ConnectionFailure.TLS_PIN_MISMATCH ->
                return if (ownName != null) {
                    YuyuStrings.tf("Certificate fingerprint mismatch for %@", ownName)
                } else {
                    YuyuStrings.t("Relay certificate fingerprint mismatch")
                }
            ConnectionFailure.HANDSHAKE_REFUSED ->
                return YuyuStrings.t("Handshake refused by this computer. Pair this device again if it was reset.")
            ConnectionFailure.WELCOME_TIMEOUT ->
                return YuyuStrings.t("Connection dropped before this computer responded")
            ConnectionFailure.DIRECT_UNREACHABLE ->
                return YuyuStrings.t("Can't reach this computer on your local network")
            ConnectionFailure.NO_ROUTES ->
                return YuyuStrings.t("No network address or relay saved for this computer")
            ConnectionFailure.RELAY_UNREACHABLE, null -> Unit
        }
        val problem = missedProblem ?: (reach as? HostReach.Missed)?.relay
        if (!officialRelayActive && ownName != null) {
            return when (problem) {
                RelayProblem.HOST_OFFLINE -> YuyuStrings.tf("This computer isn't connected to %@", ownName)
                RelayProblem.UNREACHABLE, RelayProblem.WRONG_ACCOUNT, RelayProblem.SIGNED_OUT ->
                    YuyuStrings.tf("Can't reach %@", ownName)
                null -> if (linkVisual == HostLinkVisual.Offline) {
                    YuyuStrings.tf("This computer isn't connected to %@", ownName)
                } else {
                    null
                }
            }
        }
        return when (problem) {
            RelayProblem.SIGNED_OUT -> YuyuStrings.t("Sign in to connect away from your network")
            RelayProblem.WRONG_ACCOUNT -> YuyuStrings.t("Signed in to another Kettu account")
            RelayProblem.HOST_OFFLINE -> YuyuStrings.t("This computer isn't signed in to the relay")
            RelayProblem.UNREACHABLE -> YuyuStrings.t("Can't reach the relay")
            null -> null
        }
    }
}

/**
 * Whether a navigation entry to a Bot on a computer with [isPaired] / [hasSyncedBots] /
 * [botPresent] can open the Bot's page or chat. Before the computer has synced its Bot list
 * (`hasSyncedBots == false`), an empty list is not treated as missing.
 */
internal fun canOpenBotEntry(
    isPaired: Boolean,
    hasSyncedBots: Boolean,
    botPresent: Boolean,
): Boolean = isPaired && (botPresent || !hasSyncedBots)

/** Whether [botId] is confirmed absent from this computer (Bot list synced and no match). */
internal fun HostUiState.isBotConfirmedMissing(botId: String?): Boolean =
    hasSyncedBots && !botId.isNullOrBlank() && bot(botId) == null

/** Whether [botId] can still be opened on this computer without landing on "Bot not found". */
internal fun HostUiState?.canOpenBotOnHost(botId: String?): Boolean =
    this != null && !botId.isNullOrBlank() && canOpenBotEntry(
        isPaired = isPairedBotHomeHost,
        hasSyncedBots = hasSyncedBots,
        botPresent = bot(botId) != null,
    )

/**
 * 单台 Kettu 主机的运行时控制器（1:1 复刻 iOS HostModel.swift）。
 * 封装加密通道 `RemoteChannel`（或测试 `FixtureChannel`）、`HostClient`、离线缓存、会话状态池与实时负载轮询。
 */
@Stable
class HostModel(
    val knownHost: KnownHost,
    val channel: HostChannel,
    private val deviceCache: DeviceCache?,
    var app: AppModel? = null,
    internal val dispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
    private val drafts: DraftStore? = null,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    /** 持续在线期间回前台跳过冗余全量刷新的保鲜窗口（毫秒，默认 5 分钟）。 */
    private val foregroundRefreshIntervalMs: Long = FOREGROUND_REFRESH_STALE_MS,
    /** 测试注入的设备 ID 覆盖值（真实运行环境自动取 `remote?.ownDeviceId`）。 */
    private val deviceIdOverride: String? = null,
    /** Optional global toast sink used in tests when [app] is null. */
    private val onToast: ((String) -> Unit)? = null,
    /** The pictures this device keeps of this computer. */
    pictures: PictureCache = PictureCache(),
    private val mayAllowOverride: (suspend () -> Boolean)? = null,
    private val mayChooseFullAccessOverride: (suspend () -> Boolean)? = null,
) : ThreadReadAheadSource {
    companion object {
        internal const val FOREGROUND_REFRESH_STALE_MS = 5 * 60_000L
        internal const val MAX_RETAINED_SESSION_MODELS = 6
        internal const val MAX_RESIDENT_OFFSCREEN_THREADS = 4
        internal const val STALE_SESSION_TTL_MS = 3 * 60_000L
        /** Bounded backoff schedule (ms) for retrying domains that stay conflicted across concurrent live events. */
        internal val CONFLICT_RETRY_BACKOFF_MS = longArrayOf(500L, 1_000L, 2_000L)

        private fun isExpectedRestartDisconnect(error: HostRpcException): Boolean =
            error.code == "offline" || error.code == "host_restarted"
    }

    val id: String = knownHost.id
    internal val desktopPairing = Any() // A new HostModel replaces this token on re-pair, even with the same ID.
    /** Test-only override for [AppModel.fileEditorDrafts] when [app] is null. */
    internal var fileEditorDraftsOverride: FileEditorDraftStore? = null
    /** 按 HostUiState 引用精确命中的单槽首页树与项目派生缓存，供首页、顶栏与弹窗共享复用。 */
    @Volatile
    internal var homeDerivedCache: Any? = null
    /** Retained per-host Marketplace UI state and fetched list caches across detail navigation. */
    internal val marketplaceState = MarketplaceStateHolder()
    /** Shared per-host reactive cache of `sessions.outputs` for Overview, Home, and top-bar badges. */
    internal val sessionOutputsCache = SessionOutputsCache(nowMs = nowMs)
    val sessionOutputs: StateFlow<Map<String, SessionOutputs>> get() = sessionOutputsCache.outputs
    internal val artifactTitles by lazy {
        ArtifactTitles(scope) { client.artifacts(deleted = true) + client.artifacts() }
    }
    val remote: RemoteChannel? = channel as? RemoteChannel
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val asking = AskingChannel(channel, scope)
    val client = HostClient(
        channel = asking,
        maySharePublicly = { app?.currentInstancePolicy()?.allowPublicSharing != false },
        pictures = pictures,
        nowMs = nowMs,
        onSnapshot = ::learnClock,
    )

    /** The connection the computer's clock was last read, or asked for, in. */
    private val clockEpoch = AtomicLong(-1L)

    private val standaloneGenUiDrafts by lazy {
        GenUiStateDraftStore(
            scope = scope,
            isHostOnline = { isOnline },
            saveState = { key, state ->
                if (!isOnline) {
                    GenUiSaveResult.RETRYABLE_FAILURE
                } else {
                    try {
                        client.genUiSaveState(sessionId = key.sessionId, entryId = key.entryId, state = state)
                        GenUiSaveResult.SAVED
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Throwable) {
                        classifyGenUiSaveFailure(e)
                    }
                }
            },
        )
    }

    internal val genUiDrafts: GenUiStateDraftStore
        get() = app?.genUiDrafts ?: standaloneGenUiDrafts

    /** Every change to a model provider goes through here, from whichever page. */
    val providerSaves = ProviderSaves(client)
    val terminals = TerminalClient(channel)
    val devices = MobileDeviceClient(channel)
    val remoteDesktop = RemoteDesktopClient(channel)
    internal val desktopShortcuts = DesktopShortcutStore(scope)

    /** Parent job inherited by child [SessionModel] scopes so stopping the host cancels them automatically. */
    internal val scopeJob: Job?
        get() = scope.coroutineContext[Job]
    val botScreens = BotScreens(client, scope)
    /** Sends from places that keep no draft, each message once. */
    val sendOnce = SendOnce(
        client, scope,
        commentStore = drafts?.takeIf { remote != null || deviceIdOverride != null }?.let {
            CommentDeliveryStore(
                it.folder, id, knownHost.accountId,
                isCurrent = ::canSaveCommentReceipts,
                currentAccount = { currentKnownHost.accountId },
                deviceId = { ownDeviceId },
            )
        },
    )
    val deviceListWatcher = MobileDeviceListWatcher(devices, scope)
    val sessionWatches = SessionWatchCoordinator(client, scope)
    /** Shared per-Bot daily spend poller so multiple visible surfaces share one poll loop. */
    internal val botSpendPolls = BotSpendPollRegistry(
        scope = scope,
        hostId = id,
        fetch = { botId, from, to -> botSpend(botId, from, to) },
        nowMs = nowMs,
    )
    private val hostCache = HostCache()
    private val readAhead: ThreadReadAhead? = deviceCache?.let { cache ->
        val snapshotClient = HostClient(channel)
        val computeDispatcher = if (dispatcher == Dispatchers.Unconfined) {
            Dispatchers.Unconfined
        } else {
            Dispatchers.Default
        }
        ThreadReadAhead(
            id,
            cache,
            this,
            scope,
            read = { sessionId -> snapshotClient.snapshot(sessionId) },
            computeDispatcher = computeDispatcher,
        )
    }
    /** A move of its Bots here that the host has not taken yet, which outlasts the process. */
    private var botOrderUnsent = app?.isBotOrderUnsent(id) == true
        set(value) {
            if (field == value) return
            field = value
            app?.setBotOrderUnsent(id, value)
            publishCache()
        }
    /** The last order on its way to the host; the answer to an earlier one is out of date. */
    private var botOrderSend: Any? = null
    private val browserTabsTracker = SessionBrowserTabsTracker()
    private val gitHubIssueCache = LinkedHashMap<String, IssueLookup>()
    private val sessionModels = LinkedHashMap<String, SessionModel>()
    private val botComposers = HashMap<String, BotComposerController>()
    private val pendingTaskDeleteSessions = hashMapOf<Pair<String, Double>, Set<String>>()
    private val deletedSessionIds: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    @Volatile
    private var savesCache = true
    @Volatile
    private var cacheSummariesSnapshot: Map<String, SessionSummary> = emptyMap()
    @Volatile
    private var archivedTaskStepSessionIds: Set<String> = emptySet()
    @Volatile
    private var archivedBotChatSessionIds: Set<String> = emptySet()
    private var hasLiveSessions = false
    /** What the rows of sub-agents and sub-sessions show beyond the session list. */
    val subagentReads = SubagentReads(
        client = client,
        scope = scope,
        state = { _state.value },
        openView = { sessionModels[it]?.state?.value?.sessionView },
    )
    private val shownSessionIds = LinkedHashSet<String>()
    private val shownMutex = Mutex()
    private var shownRetry: Job? = null
    private var lastReportedShownIds: List<String>? = null
    private var isAppForeground = app?.isAppInForegroundForReadAhead() ?: true
    private val refreshMutex = Mutex()
    private val accountChange = Mutex()
    private var refreshJob: Job? = null
    private var refreshPending = false
    private var updateAdminRefreshJob: Job? = null
    private val daemonBackfillMutex = Mutex()
    private var daemonBackfillJob: Job? = null
    private var daemonBackfillAttempts = 0
    private var daemonBackfillLimitHit = false
    private val routineUpdateLock = Any()
    private val routineUpdateTails = HashMap<String, Job>()
    private data class GitWatchKey(
        val projectPath: String,
        val watcher: String?,
    )
    private val gitWatchLock = Any()
    private val gitWatchTails = HashMap<GitWatchKey, Job>()
    private enum class ListDomain {
        SESSIONS,
        PROJECTS,
        AGENTS,
        OPTIONS,
        TASKS,
        BOTS,
    }

    private class ConcurrentEventBuffer(
        val trackedDomains: Set<ListDomain>,
    ) {
        val eventsByDomain: EnumMap<ListDomain, MutableList<HostEventMessage>> =
            EnumMap(ListDomain::class.java)
    }

    private val listRevisionLock = Any()
    private val domainEventRevisions = LongArray(ListDomain.entries.size)
    private var providersRevision = 0L
    private var agentProvidersRevision = 0L
    private var activeEventBuffer: ConcurrentEventBuffer? = null
    /** Monotonic change counters used to guard snapshot-to-summary reconciliation against newer live events. */
    private var sessionSummaryChangeSeq = 0L
    private var sessionsBaselineChangeSeq = 0L
    private val sessionSummaryMutationSeqById = HashMap<String, Long>()
    private val conflictRetryLock = Any()
    private var conflictRetryJob: Job? = null
    private val refreshResetGeneration = AtomicLong(0L)
    /** Incremented on Resync or non-resumed reconnect so an in-flight sessions.list does not mark catch-up done. */
    private val sessionsSyncEpoch = AtomicLong(0L)
    /** True until a baseline sessions.list/delta sync completes after startup, reconnect, or Resync. */
    @Volatile
    private var sessionsNeedsBaselineSync = true
    /** True after startup, disconnect, or Resync until Bot-reply reconnect catch-up has run. */
    @Volatile
    private var pendingBotReplyCatchUp = true
    private var resumedCatchUpJob: Job? = null
    private val pendingConflictDomains: EnumSet<ListDomain> = EnumSet.noneOf(ListDomain::class.java)
    private var pendingConflictResetGen = 0L
    private var conflictRetryAttempt = 0
    private var refreshCycleHasSuccess = false
    /** 已同步到的主机 `sessions.list` 修订号（支持 `session-list-delta` 时用于增量拉取；清空/移除时重置为 null）。 */
    internal var sessionsRevision: Long? = null
        private set
    private var hasLiveLists = false
    private var hasLiveTasks = false
    @Volatile
    private var hasLiveAgents = false
    /** Keep the original grace deadline across reconnects until a new Bot list arrives. */
    internal var botListStaleSinceMs: Long? = null
        private set
    @Volatile
    var hasSyncedBotList: Boolean = false
        private set(value) {
            if (value) botListStaleSinceMs = null
            field = value
        }
    private var lastListsSyncAtMs = 0L
    /** 最近一次收到远端全量刷新或列表类实时事件的时间戳（毫秒），独立于前台全量刷新保鲜窗口。 */
    private var lastLiveSignalAtMs = 0L
    private var stayedOnlineSinceSync = false
    private var resuming = false
    private val sidebarPinsRead = AtomicLong()
    private var localBotPins = false
    private var loadWatchCount = 0
    private var loadRenewJob: Job? = null
    private data class PendingSessionDeleteDrafts(
        val token: Double,
        val sessionIds: Set<String>,
    )

    private var savesDrafts = true
    private fun canSaveCommentReceipts(): Boolean =
        scope.isActive && savesDrafts && (app == null || app?.hostById(id) === this)

    private val workflowNotes = HashMap<String, WorkflowNote>()
    private val _stoppingWorkflows = MutableStateFlow<Set<String>>(emptySet())
    /** Workflows asked to stop whose answer has not come. */
    val stoppingWorkflows: StateFlow<Set<String>> = _stoppingWorkflows.asStateFlow()
    private val pendingDeleteLock = Any()
    private var lastDeleteToken = 0.0
    private val pendingSessionDeleteDrafts = HashMap<String, PendingSessionDeleteDrafts>()
    private var notificationChoices: NotificationChoices? = null
    private var notificationChoicesPreloadJob: Job? = null
    private val expiryChoicesLock = Mutex()
    private var expiryChoicesEpoch: Long? = null
    private var initialExpiry: JsonElement? = null
    private var receiveExpiry: ((HostModel, JsonElement) -> Unit)? = null
    /** Target key (`hostId\nagentId\nprojectPath`) associated with the held prepared session. */
    private var preparedKey: String? = null
    /** Reference counts of screens currently claiming a prepared session per target key. */
    private val preparedClaims = HashMap<String, Int>()
    private val taskSessionsInFlight = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    private val taskSessionsLoadedKeys = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** Callback notified whenever a fresh [HostUpdateStatus] arrives, used by fleet updates. */
    @Volatile
    var onUpdateStatusChanged: ((HostUpdateStatus) -> Unit)? = null

    /** Optional hook invoked after a connect/reconnect baseline sync finishes (tests override [app]). */
    @Volatile
    internal var onBotRepliesBaselineSynced: ((HostModel) -> Unit)? = null

    /** Optional hook invoked when a live [SessionSummary] update arrives while synced (tests override [app]). */
    @Volatile
    internal var onLiveSessionSummary: ((HostModel, SessionSummary) -> Unit)? = null

    /** 本设备在当前主机上的稳定设备标识（由设备静态公钥派生，非远程通道时为 null）。 */
    internal val ownDeviceId: String?
        get() = deviceIdOverride ?: remote?.ownDeviceId

    /** 最新已知主机信息（随远程通道 welcome 与运行时 relay/改名事件实时更新，替代静态构造入参）。 */
    val currentKnownHost: KnownHost
        get() = remote?.host ?: knownHost

    /** Relay host ID used for matching multi-host discovery pairing groups, or null if direct-only. */
    val relayId: String?
        get() = currentKnownHost.relay?.id

    private fun currentRelayMain(): String =
        app?.regions?.main ?: Relay.MAIN

    private fun isOfficialOrigin(
        origin: String,
        main: String = currentRelayMain(),
        snapshot: RelayRegionService.Snapshot = currentRegionSnapshot(),
    ): Boolean {
        val normalized = Relay.origin(origin) ?: origin
        if (Relay.isTrusted(normalized, main)) return true
        if (app?.regions?.isOfficialOrigin(normalized) == true) return true
        return snapshot.isKnownOrigin(normalized)
    }

    private fun usesOfficialRelay(
        relay: HostRelay?,
        main: String,
        snapshot: RelayRegionService.Snapshot = currentRegionSnapshot(),
    ): Boolean =
        relay != null && relay.hasCloudRelays(main) { isOfficialOrigin(it, main, snapshot) }

    /** All owner-hosted relay endpoints configured on this computer (0..5). */
    val ownRelayEndpoints: List<OwnRelayEndpoint>
        get() {
            val main = currentRelayMain()
            return currentKnownHost.relay?.ownEndpoints(main) { isOfficialOrigin(it, main) } ?: emptyList()
        }

    /** Primary owner-hosted relay endpoint configured on this computer, if any. */
    val ownRelayEndpoint: OwnRelayEndpoint?
        get() = ownRelayEndpoints.firstOrNull()

    /** True when this host uses owner-hosted relays exclusively (no cloud relay URLs or groups). */
    val isOwnRelay: Boolean
        get() {
            val main = currentRelayMain()
            return currentKnownHost.relay?.isOwn(main) { isOfficialOrigin(it, main) } == true
        }

    private val initialOwnEndpoints: List<OwnRelayEndpoint> = ownRelayEndpoints
    private val initialOwnEndpoint: OwnRelayEndpoint? = initialOwnEndpoints.firstOrNull()
    private val initialOwnOrigin: String? = initialOwnEndpoint?.url
    private val initialUsesKettu: Boolean = usesOfficialRelay(currentKnownHost.relay, currentRelayMain())

    private fun computeOfficialRelayActive(usesKettu: Boolean): Boolean {
        val currentApp = app ?: return usesKettu
        val signedIn = currentApp.account.status.value is com.anzhiyu.yuyucode.kit.account.AccountStatus.SignedIn
        val ui = currentApp.state.value
        return usesKettu && signedIn && !ui.localMode && ui.relayEnabled
    }

    /** Updates this computer's per-host relay route preference (auto, own, or official). */
    fun setRelayRoutePreference(preference: HostRelayPreference) {
        _state.update { it.copy(relayRoutePreference = preference) }
        remote?.setRelayRoutePreference(preference)
    }

    /** Updates this host's device-local display name alias (survives reconnects, re-pairing, and account sign-in). */
    fun updateLocalDisplayName(alias: String?) {
        val ch = remote
        if (ch != null) {
            ch.setDisplayName(alias)
        } else {
            val nextName = KnownHost.normalizeHostDisplayName(alias) ?: knownHost.name
            _state.update { it.copy(name = nextName) }
        }
    }

    /**
     * Renames this computer. When it is connected the computer takes the name itself, so a refusal throws and
     * changes nothing, and later names given on the computer show here. When it is not, only this device keeps it.
     */
    suspend fun renameComputer(name: String): ComputerRename {
        if (_state.value.linkVisual != HostLinkVisual.Online) {
            updateLocalDisplayName(name)
            return ComputerRename.ThisDevice
        }
        // Leaving the page must not stop halfway, with the computer renamed and an old name still kept here.
        withContext(NonCancellable) {
            val taken = client.updateHostSettings(HostSettingsPatch().hostName(name)).remote.name ?: name
            remote?.computerRenamed(taken) ?: _state.update { it.copy(name = taken) }
        }
        return ComputerRename.Computer
    }

    /**
     * Installs an agent and registers its default agent on [scope] so leaving the screen only
     * cancels waiting for the outcome, not the post-install check, registration, or host refresh.
     */
    suspend fun installAndRegisterAgent(status: AgentStatus, method: String? = null) {
        scope.async {
            client.rpcInstallAndRegisterAgent(status, method)
            refreshAll()
        }.await()
    }

    /**
     * Retries a failed agent install, update, or start on [scope] so leaving the screen does not
     * drop post-install registration or the host refresh once the retry finishes.
     */
    suspend fun retryFailedAgent(status: AgentStatus) {
        scope.async {
            client.rpcRetryFailed(status)
            refreshAll()
        }.await()
    }

    /** Adopts a custom phone name into the device-local `chosenDeviceName` if still unset. */
    fun adoptLocalDeviceNameIfUnset(name: String) {
        app?.adoptDeviceNameIfUnset(name)
    }

    /** Recomputes effective official-relay eligibility when account sign-in or device relay settings change. */
    fun refreshRelayPolicy() {
        val snapshot = currentRegionSnapshot()
        val main = currentRelayMain()
        _state.update { cur ->
            val active = computeOfficialRelayActive(cur.usesKettuRelay)
            if (cur.officialRelayActive == active) return@update cur
            val updated = cur.copy(officialRelayActive = active)
            updated.copy(reachLabel = updated.displayReachLabel(snapshot, main))
        }
    }

    private val _state = MutableStateFlow(
        HostUiState(
            id = knownHost.id,
            name = currentKnownHost.effectiveName,
            platform = currentKnownHost.platform,
            version = currentKnownHost.version,
            deviceName = currentKnownHost.deviceName,
            accountId = currentKnownHost.accountId,
            linkVisual = if (remote == null) HostLinkVisual.Online else HostLinkVisual.Connecting,
            reach = remote?.reachState?.value,
            reachLabel = if (remote == null) YuyuStrings.t("LAN") else "",
            ownRelay = initialOwnOrigin,
            ownRelayName = initialOwnOrigin?.let { OwnRelay.name(it) },
            ownRelayPinned = !initialOwnEndpoint?.pin.isNullOrBlank(),
            ownRelays = initialOwnEndpoints,
            relayGroups = currentKnownHost.relay?.groups,
            relayPolicy = currentKnownHost.relay?.policy,
            usesKettuRelay = initialUsesKettu,
            officialRelayActive = computeOfficialRelayActive(initialUsesKettu),
            relayRoutePreference = currentKnownHost.relayRoutePreference,
            directAddresses = currentKnownHost.addresses,
            hasUsableRelay = resolveHasUsableRelay(
                relay = currentKnownHost.relay,
                usesOfficialRelay = initialUsesKettu,
                ownRelays = initialOwnEndpoints,
                directAddresses = currentKnownHost.addresses,
            ),
            supportsQueueReorder = channel.hasFeature(QUEUE_REORDER_FEATURE),
            supportsBrowserControl = channel.hasFeature(BROWSER_CONTROL_FEATURE),
            supportsBotWorkSpend = channel.hasFeature(BOT_WORK_SPEND_FEATURE),
        ),
    )
    val state: StateFlow<HostUiState> = _state.asStateFlow()

    private val _terminalsRestarted = MutableSharedFlow<List<String>>(
        replay = 0,
        extraBufferCapacity = 64,
        onBufferOverflow = BufferOverflow.DROP_OLDEST,
    )
    /** Emits affected terminal IDs whenever the host sends `terminals.restarted`. */
    val terminalsRestarted: SharedFlow<List<String>> = _terminalsRestarted.asSharedFlow()

    /** Answers to this computer's requests, the same whether given in a session, on Home or on a notification. */
    val answers = RequestAnswerer(
        client = client,
        scope = scope,
        mayAuthorize = { allows, grantsFullAccess ->
            if (mayAllowOverride == null && mayChooseFullAccessOverride == null) {
                app?.lock?.mayAuthorize(allows = allows, grantsFullAccess = grantsFullAccess) ?: true
            } else {
                val lock = app?.lock
                when (
                    requiredApprovalGate(
                        allows = allows,
                        grantsFullAccess = grantsFullAccess,
                        confirmApprovals = mayAllowOverride != null || (lock?.confirmApprovals?.value == true),
                        confirmFullAccess = mayChooseFullAccessOverride != null || (lock?.confirmFullAccess?.value == true),
                    )
                ) {
                    ApprovalGate.NONE -> true
                    ApprovalGate.ALLOW -> mayAllowOverride?.invoke() ?: lock?.mayAllow() ?: true
                    ApprovalGate.FULL_ACCESS -> mayChooseFullAccessOverride?.invoke() ?: lock?.mayChooseFullAccess() ?: true
                }
            }
        },
        computerName = { _state.value.name },
        answered = { sessionId, requestId -> app?.notifications?.cancelAnswered(id, sessionId, requestId) },
        linkOrigin = { sessionId ->
            val owner = app
            val place = owner?.currentNavigationPlace()
            val epoch = owner?.linkForegroundEpoch
            val shown = isShowing(sessionId)
            val visible = {
                owner != null && place != null && owner.hostById(id) === this &&
                    owner.linkForegroundEpoch == epoch && isInForeground && !owner.lock.locked.value &&
                    shouldApplyDeferredNavigation(place, owner.currentNavigationPlace(), !shown || isShowing(sessionId))
            }
            visible
        },
        refreshRequests = { sessionId -> app?.requests?.rereadSession(this, sessionId) },
        refreshRequestsResult = { sessionId ->
            app?.requests?.rereadSessionForConflict(this, sessionId) ?: false
        },
        openLink = { url ->
            val owner = app
            if (owner != null && owner.hostById(id) === this && !owner.lock.locked.value) {
                openExternalUrl(owner.context, url) { owner.showToast(YuyuStrings.t("Cannot open link")) }
            }
        },
        changed = { sessionId, answers -> sessionModels[sessionId]?.applyAnswers(answers) },
        gone = { sessionId, requestId -> app?.onRequestGone(this, sessionId, requestId) },
        currentHost = { _state.value },
        agentInbox = { app?.agentInbox },
        genUiDrafts = { genUiDrafts },
        currentRequest = { sessionId, requestId ->
            // Read the underlying requests even while an optimistic answer hides a card.
            val model = sessionModels[sessionId]
            val waiting = if (model?.isOnScreen == true) {
                model.flushPendingPatches()
                model.state.value.waitingRequests
            } else {
                app?.requests?.state?.value?.waitingRequestsFor(id, sessionId, botRequests = state.value.botRequests)
            }
            waiting?.firstOrNull { it.answerKey == requestId }
        },
    )

    val isOnline: Boolean
        get() = _state.value.linkVisual == HostLinkVisual.Online

    // A resumed socket can keep connectionEpoch even when an entire outage fits in one frame.
    @Volatile private var uninterruptedLink = Any()
    internal val voiceConnection: Any?
        get() = if (isOnline) uninterruptedLink else null

    /**
     * Whether this host is currently in a failed/offline state that can benefit from official
     * same-account relay discovery auto-heal (explicitly excluding `Online`, `Connecting`, and
     * `Reconnecting` so cold-start dials are never disrupted).
     */
    internal fun needsOfflineAutoHeal(): Boolean {
        val st = _state.value
        if (currentKnownHost.wasRemoved || !st.usesKettuRelay) return false
        if (st.closingReason?.forgetsDevice == true) return false
        return when (st.linkVisual) {
            HostLinkVisual.Offline -> true
            HostLinkVisual.Failed -> st.closingReason == null &&
                st.missedProblem != RelayProblem.SIGNED_OUT &&
                st.missedProblem != RelayProblem.WRONG_ACCOUNT &&
                st.failureReason != ConnectionFailure.RELAY_DISABLED &&
                st.failureReason != ConnectionFailure.COMPANY_RELAY_DENIED
            HostLinkVisual.Online,
            HostLinkVisual.Connecting,
            HostLinkVisual.Reconnecting,
            -> false
        }
    }

    /** Records externally fetched [SessionOutputs] into this host's shared reactive cache. */
    internal fun recordSessionOutputs(
        sessionId: String,
        outputs: SessionOutputs,
        sessionUpdatedAt: Double = _state.value.session(sessionId)?.updatedAt ?: Double.NaN,
    ) {
        sessionOutputsCache.put(sessionId, outputs, sessionUpdatedAt)
    }

    /**
     * Ensures [SessionOutputs] for [sessionId] is loaded into [sessionOutputs] when online and stale
     * (or when [force] is true), coalescing concurrent calls on this host's coroutine scope.
     */
    internal suspend fun fetchSessionOutputsIfNeeded(
        sessionId: String,
        sessionUpdatedAt: Double,
        force: Boolean = false,
        maxAgeMs: Long? = null,
    ): SessionOutputs? {
        if (!isOnline) return sessionOutputsCache.outputs.value[sessionId]
        return sessionOutputsCache.fetchIfNeeded(
            sessionId = sessionId,
            sessionUpdatedAt = sessionUpdatedAt,
            force = force,
            maxAgeMs = maxAgeMs,
            scope = scope,
        ) {
            client.sessionOutputs(sessionId)
        }
    }

    /** 本主机是否已完成至少一次远端在线列表同步（用于区分冷启动磁盘离线缓存与实时权威快照）。 */
    val hasLiveListsSnapshot: Boolean
        get() = hasLiveLists

    /** Whether this host's Bot list may still contribute to its background work count. */
    internal fun botListEligibleForKeepAlive(nowMs: Long): Boolean {
        if (hasSyncedBotList) return true
        val since = botListStaleSinceMs ?: return false
        return nowMs - since < LiveUpdateReducer.OFFLINE_GRACE_MS
    }

    /** Whether this computer is still being connected to, and so neither online nor known to be offline. */
    val isConnecting: Boolean
        get() = when (_state.value.effectiveLinkVisual(nowMs())) {
            HostLinkVisual.Connecting, HostLinkVisual.Reconnecting -> true
            HostLinkVisual.Online, HostLinkVisual.Failed, HostLinkVisual.Offline -> false
        }

    /** Whether this computer is known to take no connection now, rather than only not reached so far. */
    val isOffline: Boolean
        get() = _state.value.let { state ->
            when (state.effectiveLinkVisual(nowMs())) {
                HostLinkVisual.Offline -> true
                // It may have answered, only to turn this device away.
                HostLinkVisual.Failed ->
                    state.closingReason != null || state.failureReason == ConnectionFailure.HANDSHAKE_REFUSED
                HostLinkVisual.Online, HostLinkVisual.Connecting, HostLinkVisual.Reconnecting -> false
            }
        }

    /**
     * Whether this computer may have sessions [state] does not list yet: it is still connecting, or its
     * session list has not been read since it connected. A session missing until then is not known to be
     * gone. [hasLiveListsSnapshot] cannot tell, as it also turns true when only the session list failed.
     */
    val sessionsPending: Boolean
        get() = isConnecting || isOnline && sessionsNeedsBaselineSync

    /** 最近一次收到本主机实时同步或列表变更事件的时间戳（毫秒）；尚未实时同步时为 0。 */
    val lastLiveSyncTimestampMs: Long
        get() = maxOf(lastListsSyncAtMs, lastLiveSignalAtMs)

    private val botAvatarCache = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val locallySyncedBotAvatarVersions = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** Cached fixed-name avatars to re-read once per connection while still showing the kept copy. */
    private val staleBotAvatars: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    private val botAvatarReads = java.util.concurrent.ConcurrentHashMap<String, Mutex>()

    private val botAvatarGenerations = java.util.concurrent.ConcurrentHashMap<String, Int>()

    private val _botAvatarVersions = MutableStateFlow<Map<String, Int>>(emptyMap())
    internal val botAvatarVersions: StateFlow<Map<String, Int>> = _botAvatarVersions.asStateFlow()

    init {
        loadFromOfflineCache()
        observeHostEvents()
        observeRegionSnapshot()
        scope.launch { asking.slow.collect { slow -> _state.update { it.copy(answersSlowly = slow) } } }
        scope.launch {
            asking.awaited.collect {
                readAhead?.update()
                app?.updateReadAheadEligibility()
            }
        }
        if (remote != null) {
            observeRemote(remote)
        } else {
            hostCache.updatePersonalAgentSupport(channel.hasFeature(PERSONAL_AGENT_V1_FEATURE))
            publishCache()
            botScreens.reconnected()
            deviceListWatcher.reconnected()
            sessionWatches.reconnected()
            readAhead?.connected()
            scheduleRefresh()
            scheduleUpdateAdminRefresh()
            app?.onHostConnectedForPairing(this)
            app?.onHostConnectedForThemes(this)
            app?.onHostConnectedForPendingShares(this)
            genUiDrafts.flushOwedForHost(id)
        }
    }

    private fun currentRegionSnapshot(): RelayRegionService.Snapshot =
        app?.regionSnapshot?.value ?: RelayRegionService.Snapshot()

    private fun observeRegionSnapshot() {
        val snapshotFlow = app?.regionSnapshot ?: return
        scope.launch {
            snapshotFlow.collect { snapshot ->
                val main = currentRelayMain()
                val hostRelay = currentKnownHost.relay
                val ownEndpoints = hostRelay?.ownEndpoints(main) { isOfficialOrigin(it, main, snapshot) } ?: emptyList()
                val ownEndpoint = ownEndpoints.firstOrNull()
                val ownOrigin = ownEndpoint?.url
                val usesOfficial = usesOfficialRelay(hostRelay, main, snapshot)
                _state.update { cur ->
                    val updated = cur.copy(
                        ownRelay = ownOrigin,
                        ownRelayName = ownOrigin?.let { OwnRelay.name(it) },
                        ownRelayPinned = !ownEndpoint?.pin.isNullOrBlank(),
                        ownRelays = ownEndpoints,
                        relayGroups = hostRelay?.groups,
                        relayPolicy = hostRelay?.policy,
                        usesKettuRelay = usesOfficial,
                        officialRelayActive = computeOfficialRelayActive(usesOfficial),
                        hasUsableRelay = resolveHasUsableRelay(
                            relay = hostRelay,
                            usesOfficialRelay = usesOfficial,
                            ownRelays = ownEndpoints,
                            directAddresses = currentKnownHost.addresses,
                        ),
                    )
                    val nextLabel = updated.displayReachLabel(snapshot, main)
                    val withLabel = updated.copy(reachLabel = nextLabel)
                    if (withLabel == cur) cur else withLabel
                }
            }
        }
    }

    override val summaries: Map<String, SessionSummary>
        get() = hostCache.summaries

    override val isInForeground: Boolean
        get() = isAppForeground && (app?.isAppInForegroundForReadAhead() ?: true)

    override val isAwaited: Boolean
        get() = app?.hasAwaitedHostRequest() ?: asking.awaited.value

    override val network: ThreadReadAhead.Network?
        get() = app?.readAheadNetwork

    override fun follows(sessionId: String): Boolean =
        sessionId in shownSessionIds || sessionModels[sessionId]?.isOnScreen == true ||
            sessionWatches.isWatching(sessionId)

    override fun didReadAhead(sessionId: String) {
        sessionModels[sessionId]?.releaseThreadIfIdle()
    }

    override fun isPendingDelete(sessionId: String): Boolean = hostCache.isPendingDelete(sessionId)

    internal fun updateReadAheadEligibility() {
        readAhead?.update()
    }

    internal fun onNetworkChanged() {
        readAhead?.networkChanged()
    }

    internal fun hasAwaitedUserRequest(): Boolean = asking.awaited.value

    private fun loadFromOfflineCache() {
        val cached = deviceCache?.lists(id) ?: return
        hostCache.loadCached(cached)
        publishCache()
    }

    /**
     * 应用返回前台时触发：恢复底层通道前台保活并重新上报在屏会话；
     * 若连接一直在线未中断且列表数据仍在保鲜窗口内（且未要求强制校准流体云），则跳过冗余的全量刷新。
     */
    fun onEnterForeground(forceRefresh: Boolean = false) {
        if (!isAppForeground && remote != null && !isOnline) {
            _state.update { it.copy(boardRoundPending = true) }
        }
        isAppForeground = true
        readAhead?.update()
        remote?.setForeground(true)
        syncShownSessions()
        if (!isOnline) return
        val stale = forceRefresh ||
            !hasLiveLists ||
            !stayedOnlineSinceSync ||
            nowMs() - lastListsSyncAtMs >= foregroundRefreshIntervalMs
        if (stale) {
            scheduleRefresh()
        }
        sessionModels.values.toList().forEach { model ->
            runCatching { model.onHostResumed() }
        }
        if (_state.value.updateStatus != null || _state.value.isRestartingForUpdate) {
            scope.launch { refreshUpdateStatus() }
        }
    }

    /** 应用退入后台时触发：切为后台保活节奏、向主机声明当前无在屏会话并裁剪过期会话内存。 */
    fun onEnterBackground() {
        isAppForeground = false
        readAhead?.update()
        remote?.setForeground(false)
        syncShownSessions()
        trimOldSessionModels()
    }

    fun retryConnection() {
        val channel = remote ?: return
        _state.update { if (it.canRetry) it.copy(boardRoundPending = true) else it }
        channel.retry()
    }

    /** Enables or disables background auto-reconnect on this host's remote channel while keep-alive is active. */
    fun setBackgroundKeepAlive(enabled: Boolean) {
        remote?.setBackgroundKeepAlive(enabled)
    }

    /** 记录会话进入前台屏幕并去重发送 `sessions.show`，防止空闲 Agent 被主机提前释放。 */
    internal fun onSessionShown(sessionId: String) {
        app?.onSessionSeenForCatchUp(this, sessionId)
        if (shownSessionIds.add(sessionId)) {
            syncShownSessions()
            runCatching { app?.syncWidgetsAndLiveNotifications() }
        }
    }

    /** Returns a snapshot of session IDs currently shown on screen for this host. */
    internal fun shownSessionIdsSnapshot(): Set<String> = shownSessionIds.toSet()

    /** 记录会话离开屏幕，更新 `sessions.show` 并顺带裁剪超限离线线程内存。 */
    internal fun onSessionHidden(sessionId: String) {
        if (shownSessionIds.remove(sessionId)) {
            syncShownSessions()
            runCatching { app?.syncWidgetsAndLiveNotifications() }
        }
        trimOldSessionModels()
    }

    /** Confirm this connection's complete visible set before requesting a window. */
    internal suspend fun confirmShowing(sessionId: String): Boolean {
        val generation = remote?.computerLiveConnection?.value
        fun visible() = isOnline && isAppForeground && sessionId in shownSessionIds &&
            app?.lock?.locked?.value != true && app?.lock?.obscured?.value != true &&
            remote?.computerLiveConnection?.value == generation
        return shownMutex.withLock {
            if (!visible()) return@withLock false
            reportShownSessions(shownSessionIds.toList())
            visible()
        }
    }

    private suspend fun reportShownSessions(desired: List<String>, retryMs: Long = 1_000L) {
        // An interrupted RPC may already have changed the host's view.
        shownRetry?.cancel()
        shownRetry = null
        lastReportedShownIds = null
        try {
            withTimeout(60_000L) { client.show(desired, patchResync = true) }
            lastReportedShownIds = desired
        } catch (error: Throwable) {
            // A window's confirmation may be cancelled while its chat still needs the report.
            // The host owns the retry, which samples the visible set again under shownMutex.
            if (scope.isActive && isOnline) {
                shownRetry = scope.launch {
                    delay(retryMs)
                    shownRetry = null
                    syncShownSessions(retryMs = (retryMs * 2).coerceAtMost(30_000L))
                }
            }
            throw error
        }
    }

    private fun syncShownSessions(force: Boolean = false, retryMs: Long = 1_000L) {
        if (!isOnline) return
        scope.launch {
            shownMutex.withLock {
                if (!isOnline) return@withLock
                val desired = if (isAppForeground) shownSessionIds.toList() else emptyList()
                if (force || desired != lastReportedShownIds) {
                    runCatching { reportShownSessions(desired, retryMs) }
                }
            }
        }
    }

    internal fun canResync(model: SessionModel): Boolean =
        scope.isActive && isOnline && isAppForeground && sessionModels[model.ref.sessionId] === model

    /** 安排一次去重的后台全量刷新（若已有刷新在途则合并为结束后再刷一轮）。 */
    fun scheduleRefresh() {
        if (refreshJob?.isActive == true) {
            refreshPending = true
            return
        }
        refreshJob = scope.launch {
            do {
                refreshPending = false
                refreshAll()
            } while (refreshPending && isActive)
        }
    }

    /** Reads the lists again, unless that is already under way. */
    fun refreshIfIdle() {
        if (refreshJob?.isActive != true) scheduleRefresh()
    }

    private fun applyConnectionState(st: ConnectionState, shouldRefreshIfOnline: Boolean) {
        if (st !is ConnectionState.Online || shouldRefreshIfOnline) {
            uninterruptedLink = Any()
            sidebarPinsRead.incrementAndGet()
            localBotPins = false
        }
        val visual = when (st) {
            is ConnectionState.Online -> HostLinkVisual.Online
            is ConnectionState.Connecting -> HostLinkVisual.Connecting
            is ConnectionState.Reconnecting -> HostLinkVisual.Reconnecting
            is ConnectionState.Failed -> HostLinkVisual.Failed
            is ConnectionState.Offline -> HostLinkVisual.Offline
        }
        val offlineSince = (st as? ConnectionState.Offline)?.sinceMs
        val failedReason = (st as? ConnectionState.Failed)?.reason
        val failedProblem = (st as? ConnectionState.Failed)?.problem
        val failedDetail = (st as? ConnectionState.Failed)?.failure
        // Update session watch and Bot visibility subscriptions before emitting Online/connectionEpoch
        // so observers awaiting `flush(...)` on reconnect always follow the re-sent RPCs.
        if (st is ConnectionState.Online) {
            if (shouldRefreshIfOnline) {
                hasLiveSessions = false
                if (hasSyncedBotList) {
                    botListStaleSinceMs = _state.value.disconnectedAtMs ?: nowMs()
                    hasSyncedBotList = false
                }
                readAhead?.connected()
                sessionWatches.reconnected()
                botScreens.reconnected()
            } else {
                if (hasLiveLists && hasLiveSessions) readAhead?.synced() else readAhead?.connected()
                sessionWatches.resumed()
                botScreens.resumed()
            }
        } else {
            if (st is ConnectionState.Offline || st is ConnectionState.Failed) {
                hasLiveSessions = false
            }
            readAhead?.disconnected()
            sessionWatches.disconnected()
            botScreens.disconnected()
        }
        _state.update { cur ->
            val nextClosing = when (st) {
                is ConnectionState.Online,
                is ConnectionState.Connecting,
                is ConnectionState.Offline,
                -> null
                is ConnectionState.Failed -> failedReason
                is ConnectionState.Reconnecting -> cur.closingReason
            }
            val nextProblem = when (st) {
                is ConnectionState.Online,
                is ConnectionState.Connecting,
                -> null
                is ConnectionState.Offline -> RelayProblem.HOST_OFFLINE
                is ConnectionState.Failed -> failedProblem
                is ConnectionState.Reconnecting -> cur.missedProblem
            }
            val nextFailure = when (st) {
                is ConnectionState.Online,
                is ConnectionState.Connecting,
                is ConnectionState.Offline,
                -> null
                is ConnectionState.Failed -> failedDetail
                is ConnectionState.Reconnecting -> cur.failureReason
            }
            val nextDisconnectedAt = when (st) {
                is ConnectionState.Online -> null
                is ConnectionState.Reconnecting -> cur.disconnectedAtMs ?: nowMs()
                is ConnectionState.Offline -> offlineSince ?: cur.disconnectedAtMs ?: nowMs()
                is ConnectionState.Connecting,
                is ConnectionState.Failed,
                -> cur.disconnectedAtMs
            }
            val updated = cur.copy(
                linkVisual = visual,
                boardRoundPending = when (st) {
                    is ConnectionState.Online, is ConnectionState.Connecting -> null
                    is ConnectionState.Reconnecting -> cur.boardRoundPending ?: true
                    else -> cur.boardRoundPending
                },
                sessionListPending = shouldRefreshIfOnline || sessionsNeedsBaselineSync,
                sessionListReadFailed = cur.sessionListReadFailed && !shouldRefreshIfOnline,
                sidebarPinsEpoch = if (visual == HostLinkVisual.Online && !shouldRefreshIfOnline) cur.sidebarPinsEpoch else null,
                agentsEpoch = if (shouldRefreshIfOnline) null else cur.agentsEpoch,
                agentsReadFailed = !shouldRefreshIfOnline && cur.agentsReadFailed,
                appIssue = if (shouldRefreshIfOnline) null else cur.appIssue,
                marketRoutes = if (cur.linkVisual != visual) MarketRouteCache() else cur.marketRoutes,
                lastOnlineMs = offlineSince ?: cur.lastOnlineMs,
                disconnectedAtMs = nextDisconnectedAt,
                retryAttempt = if (st is ConnectionState.Online) 0 else cur.retryAttempt,
                retryUntilMs = if (st is ConnectionState.Online) 0L else cur.retryUntilMs,
                desktopStopping = st !is ConnectionState.Online && (cur.desktopStopping || nextClosing == ClosingReason.STOPPING),
                closingReason = nextClosing,
                missedProblem = nextProblem,
                failureReason = nextFailure,
            )
            updated.copy(reachLabel = updated.displayReachLabel(currentRegionSnapshot(), currentRelayMain()))
        }
        if (st is ConnectionState.Online) {
            BotAvatarRegistry.retryUnreachable(id)
            if (shouldRefreshIfOnline) {
                preparedKey = null
                hostCache.clearPrepared()
                hostCache.reconnected()
                browserTabsTracker.resetForConnectionChange()
                markFixedBotAvatarsStale()
                _state.update {
                    it.copy(
                        prepared = null,
                        browserTabsBySession = emptyMap(),
                        sessionViewers = emptyMap(),
                        appIssue = null,
                        connectionEpoch = it.connectionEpoch + 1L,
                        hasSyncedBots = false,
                        hostSettingsLoaded = false,
                        limitPolicy = null,
                        settingsReadFinished = false,
                        settingsReadFailed = false,
                        reportsDefaultAgent = false,
                        reportsDisabledAgents = false,
                        defaultAgentId = null,
                        defaultAgentUnset = null,
                        lastUsedAgentId = null,
                        settingsRevision = it.settingsRevision + 1,
                        marketRoutes = MarketRouteCache(),
                    )
                }
                lastReportedShownIds = null
                sessionOutputsCache.invalidateStamps()
                deviceListWatcher.reconnected()
                clearUnreadForVisibleBots()
                refreshResetGeneration.incrementAndGet()
                sessionsSyncEpoch.incrementAndGet()
                sessionsNeedsBaselineSync = true
                resumedCatchUpJob?.cancel()
                resumedCatchUpJob = null
                pendingBotReplyCatchUp = true
                clearActiveEventBuffer()
                cancelConflictRetryJob()
                scheduleRefresh()
                scheduleUpdateAdminRefresh()
            } else {
                refreshResumedPins()
                deviceListWatcher.resumed()
                clearUnreadForVisibleBots()
                if (_state.value.updateStatus != null || _state.value.isRestartingForUpdate) {
                    scope.launch { refreshUpdateStatus() }
                }
                if (!_state.value.hostSettingsLoaded) {
                    scope.launch { refreshHostSettings() }
                }
                if (botOrderUnsent) settleBotOrder()
                // A failure can invalidate the list even when the host resumes the same session.
                if (sessionsNeedsBaselineSync) scheduleRefresh() else resumePendingConflictRetryIfNeeded()
                if (pendingBotReplyCatchUp) {
                    resumedCatchUpJob?.cancel()
                    resumedCatchUpJob = scope.launch {
                        // Allow replayed live attention events from the resumed stream to arrive first.
                        delay(1_200L)
                        if (isActive && isOnline && pendingBotReplyCatchUp && !sessionsNeedsBaselineSync && hasLiveLists) {
                            pendingBotReplyCatchUp = false
                            onBotRepliesBaselineSynced?.invoke(this@HostModel)
                                ?: app?.onHostBotRepliesSynced(this@HostModel)
                        }
                    }
                }
            }
            if (!shouldRefreshIfOnline || shownSessionIds.isNotEmpty()) {
                syncShownSessions(force = true)
            }
            sessionModels.values.toList().forEach { model ->
                if (shouldRefreshIfOnline) {
                    runCatching { model.onHostReconnected() }
                } else {
                    runCatching { model.onHostResumed() }
                }
            }
            maybeBackfillDaemonAccount()
            preloadNotificationChoicesIfNeeded()
            app?.onHostConnectedForPairing(this)
            app?.onHostConnectedForThemes(this)
            app?.onHostConnectedForPendingShares(this)
            genUiDrafts.flushOwedForHost(id)
        } else {
            cancelConflictRetryJob()
            resumedCatchUpJob?.cancel()
            resumedCatchUpJob = null
            pendingBotReplyCatchUp = true
            if (st is ConnectionState.Offline || st is ConnectionState.Failed) {
                refreshResetGeneration.incrementAndGet()
                sessionsSyncEpoch.incrementAndGet()
                sessionsNeedsBaselineSync = true
                clearActiveEventBuffer()
            }
            deviceListWatcher.disconnected()
            daemonBackfillJob?.cancel()
            daemonBackfillJob = null
            stayedOnlineSinceSync = false
            preparedKey = null
            hostCache.clearPrepared()
            browserTabsTracker.resetForConnectionChange()
            _state.update {
                it.copy(
                    prepared = null,
                    browserTabsBySession = emptyMap(),
                    sessionViewers = emptyMap(),
                )
            }
            updateTrackerState { it.connectionChanged(connected = false, nowMs = nowMs()) }
            initialExpiry = null
            app?.subscriptionAlerts?.disconnected(id)
            app?.onHostDisconnectedForPairing(id)
            if (st is ConnectionState.Offline || st is ConnectionState.Failed) {
                app?.onHostNeedsOfflineAutoHeal(this)
            }
        }
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    // Pairing can replay the latest snapshot before this model is registered with the app.
    internal fun observeSubscriptionAlerts(receive: (HostModel, JsonElement) -> Unit) {
        receiveExpiry = receive
        val replay = initialExpiry ?: return
        initialExpiry = null
        receive(this, replay)
    }

    private fun observeRemote(ch: RemoteChannel) {
        // 统一消费非合流的 ChannelMessage 流（1:1 对齐 iOS HostModel.handle）：
        // 避免 StateFlow 合流吞掉静默断线未恢复重连时的 Reconnecting -> Online 过渡导致永远不刷新
        // The stream also has what came before, such as the Online of a computer just paired. What is
        // there is handled right here, so the model never shows a computer behind its connection.
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            ch.messages.collect { msg ->
                handleChannelMessage(msg)
            }
        }
        scope.launch {
            ch.hostState.collect { h ->
                val main = currentRelayMain()
                val snapshot = currentRegionSnapshot()
                val ownEndpoints = h.relay?.ownEndpoints(main) { isOfficialOrigin(it, main, snapshot) } ?: emptyList()
                val ownEndpoint = ownEndpoints.firstOrNull()
                val ownOrigin = ownEndpoint?.url
                val usesOfficial = usesOfficialRelay(h.relay, main, snapshot)
                _state.update { cur ->
                    val updated = cur.copy(
                        name = h.effectiveName,
                        platform = h.platform ?: cur.platform,
                        version = h.version ?: cur.version,
                        deviceName = h.deviceName ?: cur.deviceName,
                        accountId = h.accountId,
                        ownRelay = ownOrigin,
                        ownRelayName = ownOrigin?.let { OwnRelay.name(it) },
                        ownRelayPinned = !ownEndpoint?.pin.isNullOrBlank(),
                        ownRelays = ownEndpoints,
                        relayGroups = h.relay?.groups,
                        relayPolicy = h.relay?.policy,
                        usesKettuRelay = usesOfficial,
                        officialRelayActive = computeOfficialRelayActive(usesOfficial),
                        relayRoutePreference = h.relayRoutePreference,
                        directAddresses = h.addresses,
                        hasUsableRelay = resolveHasUsableRelay(
                            relay = h.relay,
                            usesOfficialRelay = usesOfficial,
                            ownRelays = ownEndpoints,
                            directAddresses = h.addresses,
                        ),
                    )
                    updated.copy(reachLabel = updated.displayReachLabel(snapshot, main))
                }
                app?.syncOwnRelays()
            }
        }
        scope.launch {
            ch.reachState.collect { reach ->
                _state.update { cur ->
                    val nextProblem = when (reach) {
                        is HostReach.Direct, is HostReach.Relay -> null
                        is HostReach.Missed -> reach.relay
                        null -> cur.missedProblem
                    }
                    val updated = cur.copy(
                        reach = reach,
                        missedProblem = nextProblem,
                    )
                    updated.copy(reachLabel = updated.displayReachLabel(currentRegionSnapshot(), currentRelayMain()))
                }
            }
        }
        scope.launch {
            ch.welcomeState.collect { welcome ->
                if (welcome != null) {
                    daemonBackfillLimitHit = false
                    daemonBackfillAttempts = 0
                    maybeBackfillDaemonAccount()
                }
            }
        }
    }

    /** 存量已配对但尚未登录账号的 daemon 在线后，后台静默以 existing 模式补登入账（超额不断连、不踢人）。 */
    fun maybeBackfillDaemonAccount() {
        val ch = remote ?: return
        val currentApp = app ?: return
        if (!isOnline || daemonBackfillLimitHit) return
        val initialWelcome = ch.welcomeState.value ?: return
        if (!currentApp.needsDaemonAccountAttach(initialWelcome)) return
        if (daemonBackfillJob?.isActive == true) return
        val login = currentApp.account.sessionGeneration
        val original = ch.daemonConnection(initialWelcome) ?: return
        fun approved() = isOnline && !daemonBackfillLimitHit && currentApp.account.sessionGeneration == login &&
            original.isCurrent() && currentApp.needsDaemonAccountAttach(initialWelcome)
        daemonBackfillJob = scope.launch {
            daemonBackfillMutex.withLock {
                val backoffsMs = longArrayOf(30_000L, 120_000L, 600_000L, 3_600_000L)
                while (isActive && approved()) {
                    if (daemonBackfillAttempts > 0) {
                        val waitMs = backoffsMs[(daemonBackfillAttempts - 1).coerceAtMost(backoffsMs.lastIndex)]
                        delay(waitMs)
                        if (!isActive || !approved()) break
                    }
                    val outcome = currentApp.attachDaemonAccount(
                        ch, initialWelcome, DaemonDelegationMode.EXISTING, backfill = true,
                    ) { check(approved()) }
                    when (outcome) {
                        is AppModel.DaemonAttachOutcome.Attached,
                        is AppModel.DaemonAttachOutcome.NotNeeded,
                        is AppModel.DaemonAttachOutcome.OtherAccount,
                        -> {
                            daemonBackfillAttempts = 0
                            break
                        }
                        is AppModel.DaemonAttachOutcome.DeviceLimit -> {
                            // 存量主机超额时仅停止本连接周期重试，不踢人、不断连
                            daemonBackfillLimitHit = true
                            break
                        }
                        is AppModel.DaemonAttachOutcome.Failed -> {
                            if (!approved()) break
                            if (!outcome.retryable) {
                                daemonBackfillLimitHit = true
                                break
                            }
                            daemonBackfillAttempts += 1
                        }
                    }
                }
            }
        }
    }

    /** 处理来自 RemoteChannel 的单条非合流通道消息（状态切换、会话恢复、重同步与关闭）。 */
    internal fun handleChannelMessage(msg: ChannelMessage) {
        when (msg) {
            is ChannelMessage.Resumed -> {
                resuming = !isOnline
                if (isOnline) {
                    refreshResumedPins()
                    syncShownSessions(force = true)
                }
            }
            is ChannelMessage.State -> {
                val shouldRefresh = msg.state is ConnectionState.Online && !resuming
                if (msg.state is ConnectionState.Online) {
                    resuming = false
                }
                applyConnectionState(msg.state, shouldRefreshIfOnline = shouldRefresh)
            }
            is ChannelMessage.Event -> {
                // A newly paired channel may already have the issue queued behind Online.
                if (msg.payload.str("type") == "host.app") {
                    _state.update { it.copy(appIssue = HostAppIssue.fromEvent(msg.payload)) }
                } else if (msg.payload.str("type") == "attention" &&
                    msg.payload.obj("attention").str("kind") == "subscription-expiry"
                ) {
                    val receive = receiveExpiry
                    if (receive == null) initialExpiry = msg.payload else receive(this, msg.payload)
                }
            }
            is ChannelMessage.Features -> {
                if (SESSION_LIST_DELTA_FEATURE !in msg.features) {
                    sessionsRevision = null
                }
                val supportsPersonal = PERSONAL_AGENT_V1_FEATURE in msg.features
                if (hostCache.supportsPersonalAgent != supportsPersonal) {
                    hostCache.updatePersonalAgentSupport(supportsPersonal)
                    publishCache()
                    persistLists()
                }
                val canReorder = QUEUE_REORDER_FEATURE in msg.features
                val supportsWorkSpend = BOT_WORK_SPEND_FEATURE in msg.features
                if (!supportsWorkSpend) botSpendPolls.clear()
                _state.update { cur ->
                    cur.copy(
                        supportsQueueReorder = canReorder,
                        supportsBrowserControl = BROWSER_CONTROL_FEATURE in msg.features,
                        supportsBotWorkSpend = supportsWorkSpend,
                    )
                }
            }
            is ChannelMessage.Terminal -> _state.update { it.copy(terminalAllowed = msg.allowed) }
            is ChannelMessage.TerminalsRestarted -> {
                _terminalsRestarted.tryEmit(msg.ids)
            }
            is ChannelMessage.Waiting -> _state.update {
                it.copy(retryAttempt = msg.attempt, retryUntilMs = msg.untilEpochMs, boardRoundPending = false)
            }
            is ChannelMessage.Closing -> {
                val clearPairedLinks = !com.anzhiyu.yuyucode.kit.model.isPairedBotHomeHost(msg.reason)
                _state.update { cur ->
                    val updated = cur.copy(
                        desktopStopping = cur.desktopStopping || msg.reason == ClosingReason.STOPPING,
                        closingReason = msg.reason,
                        boardRoundPending = false,
                        pairedDeviceHostIds = if (clearPairedLinks) emptyMap() else cur.pairedDeviceHostIds,
                    )
                    updated.copy(reachLabel = updated.displayReachLabel(currentRegionSnapshot(), currentRelayMain()))
                }
                if (msg.reason.forgetsDevice) {
                    val modelReason = com.anzhiyu.yuyucode.kit.model.ClosingReason.fromRaw(msg.reason.rawValue)
                        ?: com.anzhiyu.yuyucode.kit.model.ClosingReason.REMOVED
                    hostCache.closed(modelReason)
                    browserTabsTracker.resetForConnectionChange()
                    refreshResetGeneration.incrementAndGet()
                    sessionsSyncEpoch.incrementAndGet()
                    sessionsNeedsBaselineSync = true
                    resumedCatchUpJob?.cancel()
                    resumedCatchUpJob = null
                    pendingBotReplyCatchUp = true
                    app?.onHostForgottenForCatchUp(id)
                    clearActiveEventBuffer()
                    resetSessionSummaryMutationTracking()
                    cancelConflictRetryJob()
                    sessionsRevision = null
                    hasLiveLists = false
                    hasLiveSessions = false
                    hasLiveTasks = false
                    hasLiveAgents = false
                    hasSyncedBotList = false
                    botListStaleSinceMs = null
                    lastListsSyncAtMs = 0L
                    lastLiveSignalAtMs = 0L
                    stayedOnlineSinceSync = false
                    shownSessionIds.clear()
                    lastReportedShownIds = null
                    disposeAllSessionModels()
                    sessionOutputsCache.clear()
                    botSpendPolls.clear()
                    _state.update {
                        it.copy(
                            supportsQueueReorder = false,
                            supportsBrowserControl = false,
                            supportsBotWorkSpend = false,
                            browserTabsBySession = emptyMap(),
                            sessionViewers = emptyMap(),
                            appIssue = null,
                            sshServers = emptyList(),
                            pairedDeviceHostIds = emptyMap(),
                        )
                    }
                    publishCache()
                    locallySyncedBotAvatarVersions.clear()
                    clearAllBotAvatars()
                    BotAvatarRegistry.evictHost(id)
                    stopSavingCache()
                    deviceCache?.remove(id)
                    client.pictures.clearAll()
                    sessionBlobCache.clear()
                    clearPendingDeleteDrafts()
                    pendingTaskDeleteSessions.clear()
                    stopSavingDrafts()
                    drafts?.remove(id)
                    app?.takeIf { it.hostById(id) === this }?.onHostForgotten(id)
                    (fileEditorDraftsOverride ?: app?.fileEditorDrafts)?.removeHost(id)
                    genUiDrafts.removeHost(id)
                    runCatching { app?.syncWidgetsAndLiveNotifications() }
                }
            }
            is ChannelMessage.PatchResync -> {
                sessionModels[msg.sessionId]?.resync(msg.seq)
            }
            is ChannelMessage.Resync -> {
                stayedOnlineSinceSync = false
                sessionsNeedsBaselineSync = true
                resumedCatchUpJob?.cancel()
                resumedCatchUpJob = null
                pendingBotReplyCatchUp = true
                sessionsSyncEpoch.incrementAndGet()
                sessionOutputsCache.invalidateStamps()
                _state.update { it.copy(resyncEpoch = it.resyncEpoch + 1L, sessionListPending = true) }
                scheduleRefresh()
                sessionModels.values.toList().forEach { model ->
                    runCatching { model.resync() }
                }
            }
            else -> Unit
        }
    }

    private fun observeHostEvents() {
        scope.launch {
            channel.events.collect { raw ->
                if (raw.name == "market.keysChanged" || raw.name == "settings.changed") {
                    val routes = state.value.marketRoutes
                    if (routes.marketEvent(raw)) scope.launch { routes.keysChanged(client) }
                    if (raw.name == "market.keysChanged") return@collect
                    routes.settings.value?.let { next ->
                        marketplaceState.updateFor(routes) { it.copy(settings = next) }
                    }
                }
                if (raw.name == "market.publishedChanged") {
                    val changed = (raw.payload as? JsonObject)?.get("accountChanged") == JsonPrimitive(true)
                    _state.update { it.marketPublishedChanged(changed) }
                    return@collect
                }
                if (raw.name == "artifacts.changed") {
                    artifactTitles.changed()
                    return@collect
                }
                // 单条事件解析失败必须安全忽略，绝不能让异常杀死整个主机的实时事件订阅协程
                val parsed = HostEventMessage.fromJsonOrNull(raw.payload, raw.name) ?: return@collect
                val affectedDomains: List<ListDomain> = when (parsed) {
                    is HostEventMessage.SessionSummaryUpdated,
                    is HostEventMessage.SessionRemoved,
                    -> listOf(ListDomain.SESSIONS)
                    is HostEventMessage.AgentStatusUpdated -> listOf(ListDomain.AGENTS)
                    is HostEventMessage.AgentRemoved -> listOf(ListDomain.AGENTS, ListDomain.OPTIONS)
                    is HostEventMessage.AgentOptionsUpdated -> listOf(ListDomain.OPTIONS)
                    is HostEventMessage.ProjectsChanged -> listOf(ListDomain.PROJECTS)
                    is HostEventMessage.TaskChanged -> listOf(ListDomain.TASKS)
                    is HostEventMessage.TaskRemoved -> {
                        applyTaskRemoval(parsed.taskId)
                        return@collect
                    }
                    is HostEventMessage.BotChanged,
                    is HostEventMessage.BotRemoved,
                    is HostEventMessage.BotPersonalChanged,
                    is HostEventMessage.BotOrderChanged,
                    is HostEventMessage.BotRequestUpdated,
                    is HostEventMessage.BotChannelsChanged,
                    is HostEventMessage.BotGroupsChanged,
                    -> listOf(ListDomain.BOTS)
                    is HostEventMessage.BotMemoryProposals,
                    is HostEventMessage.BotTargetsChanged,
                    is HostEventMessage.BotHostOnline,
                    is HostEventMessage.SshVaultChanged,
                    is HostEventMessage.SshLeases,
                    is HostEventMessage.SessionPatches,
                    is HostEventMessage.BrowserTabs,
                    is HostEventMessage.McpCheckChanged,
                    is HostEventMessage.McpToolsChanged,
                    is HostEventMessage.MarketConnectionChanged,
                    is HostEventMessage.ProvidersChanged,
                    is HostEventMessage.AgentProvidersChanged,
                    is HostEventMessage.AgentInboxChanged,
                    is HostEventMessage.Other,
                    -> emptyList()
                }
                val affectsLists = affectedDomains.isNotEmpty() || parsed is HostEventMessage.BotMemoryProposals
                if (parsed is HostEventMessage.ProvidersChanged) {
                    synchronized(listRevisionLock) { providersRevision += 1L }
                    scope.launch { refreshProviders() }
                }
                if (parsed is HostEventMessage.AgentProvidersChanged) {
                    synchronized(listRevisionLock) { agentProvidersRevision += 1L }
                    scope.launch { refreshAgentProviders() }
                }
                if (parsed is HostEventMessage.BrowserTabs) {
                    browserTabsTracker.applyEvent(parsed.sessionId, parsed.tabs)
                    _state.update { it.copy(browserTabsBySession = browserTabsTracker.snapshot()) }
                }
                if (parsed is HostEventMessage.SshVaultChanged) {
                    _state.update {
                        it.copy(sshServers = parsed.snapshot.activeServers, sshServersRevision = it.sshServersRevision + 1)
                    }
                }
                if (parsed is HostEventMessage.SshLeases) {
                    _state.update { it.copy(sshLeases = parsed.leases) }
                }
                if (parsed is HostEventMessage.BotTargetsChanged || parsed is HostEventMessage.BotHostOnline) {
                    scope.launch { refreshBotTargets() }
                }
                if (parsed is HostEventMessage.MarketConnectionChanged) {
                    marketplaceState.applyConnectionChange(
                        serverId = parsed.change.serverId,
                        connection = parsed.change.connection,
                    )
                }
                if (parsed is HostEventMessage.McpCheckChanged || parsed is HostEventMessage.McpToolsChanged) {
                    marketplaceState.markInstalledDirty()
                }
                if (parsed is HostEventMessage.AgentInboxChanged) {
                    app?.takeIf { it.hostById(id) === this@HostModel && !isDeviceForgotten }
                        ?.agentInbox?.receive(id, parsed.payload, raw.order)
                }
                val previousBotForAvatar = (parsed as? HostEventMessage.BotChanged)?.let {
                    hostCache.bots[it.bot.id]
                }
                var summaryTimestampOnly = false
                if (affectsLists) {
                    if (isOnline) {
                        lastLiveSignalAtMs = nowMs()
                    }
                    // Do not buffer a stale push for replay after a fresh list resets the clock.
                    if (parsed is HostEventMessage.BotRequestUpdated && hostCache.isOlderBotRequest(parsed.request)) {
                        return@collect
                    }
                    val effectiveEvent = if (
                        parsed is HostEventMessage.BotChanged &&
                        isOnline &&
                        parsed.bot.unread &&
                        botScreens.isShowing(parsed.bot.id)
                    ) {
                        HostEventMessage.BotChanged(parsed.bot.copy(unread = false))
                    } else {
                        parsed
                    }
                    if (affectedDomains.isNotEmpty()) {
                        synchronized(listRevisionLock) {
                            when (parsed) {
                                is HostEventMessage.SessionSummaryUpdated -> {
                                    sessionSummaryChangeSeq += 1L
                                    sessionSummaryMutationSeqById[parsed.summary.id] = sessionSummaryChangeSeq
                                }
                                is HostEventMessage.SessionRemoved -> {
                                    sessionSummaryChangeSeq += 1L
                                    sessionSummaryMutationSeqById[parsed.sessionId] = sessionSummaryChangeSeq
                                }
                                else -> Unit
                            }
                            for (domain in affectedDomains) recordListEventLocked(domain, effectiveEvent)
                        }
                    }
                    val preparedBefore = hostCache.prepared?.id
                    val oldTaskSummaries = if (effectiveEvent is HostEventMessage.TaskChanged) {
                        hostCache.summaries
                    } else {
                        emptyMap()
                    }
                    val oldTask = (effectiveEvent as? HostEventMessage.TaskChanged)
                        ?.let { hostCache.tasks[it.task.id] }
                    val oldSummary = (effectiveEvent as? HostEventMessage.SessionSummaryUpdated)
                        ?.let { hostCache.summaries[it.summary.id] }
                    hostCache.apply(effectiveEvent)
                    syncCacheGuardSnapshot()
                    if (effectiveEvent is HostEventMessage.SessionSummaryUpdated) {
                        oldSummary?.let { readAhead?.changed(it, effectiveEvent.summary) }
                        if (isSessionArchived(hostCache.summaries, effectiveEvent.summary.id)) readAhead?.tidy()
                        readAhead?.update()
                    } else if (effectiveEvent is HostEventMessage.TaskChanged) {
                        val updatedSummaries = hostCache.summaries
                        var archived = false
                        for ((sessionId, updated) in updatedSummaries) {
                            val previous = oldTaskSummaries[sessionId] ?: continue
                            if (previous == updated) continue
                            readAhead?.changed(previous, updated)
                            archived = archived || updated.archivedAt != null
                        }
                        if (effectiveEvent.task.archivedAt != null) {
                            forgetArchivedTaskThreads(
                                (oldTask?.steps.orEmpty() + effectiveEvent.task.steps)
                                    .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                                    .toSet(),
                            )
                            archived = true
                        }
                        if (archived) readAhead?.tidy()
                        readAhead?.update()
                    } else if (effectiveEvent is HostEventMessage.BotChanged) {
                        val previousArchived = previousBotForAvatar?.allChats.orEmpty()
                            .filter { it.archived }
                            .mapNotNullTo(hashSetOf()) { it.sessionId?.takeIf(String::isNotBlank) }
                        val newlyArchived = effectiveEvent.bot.allChats.asSequence()
                            .filter { it.archived }
                            .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                            .filter { it !in previousArchived }
                            .toSet()
                        if (newlyArchived.isNotEmpty()) {
                            forgetArchivedTaskThreads(newlyArchived)
                            readAhead?.tidy()
                        }
                    }
                    if (preparedBefore != null && hostCache.prepared == null) {
                        preparedKey = null
                    }
                    summaryTimestampOnly = effectiveEvent is HostEventMessage.SessionSummaryUpdated &&
                        oldSummary != null &&
                        oldSummary.copy(updatedAt = effectiveEvent.summary.updatedAt) == effectiveEvent.summary
                    if (effectiveEvent is HostEventMessage.SessionSummaryUpdated) {
                        publishSessionsOnly()
                    } else {
                        publishCache()
                    }
                    persistLists()
                }
                if (parsed is HostEventMessage.BotOrderChanged && botOrderUnsent) {
                    settleBotOrder()
                }
                if (parsed is HostEventMessage.BotChanged) {
                    app?.botRename?.clearUnlessChatExists(this@HostModel, parsed.bot.id) {
                        hostCache.bots[parsed.bot.id]?.chat(it) != null
                    }
                    reconcileSingleBotAvatar(previousBotForAvatar, parsed.bot)
                }
                if (parsed is HostEventMessage.BotRemoved) {
                    app?.botRename?.clearBot(this@HostModel, parsed.botId)
                    evictCachedBotAvatar(parsed.botId)
                    app?.onHostBotRemoved(id, parsed.botId)
                }
                if (parsed is HostEventMessage.TaskChanged) {
                    app?.requests?.onTaskChanged(id, parsed.task)
                    app?.taskScreenState?.syncTaskSummary(TaskRef(id, parsed.task.id), parsed.task)
                    app?.stoppedWorkflowBanners?.onTaskChanged(id, parsed.task)
                    app?.notifications?.tasks?.onTaskChanged(id, parsed.task)
                }
                if (parsed is HostEventMessage.SessionSummaryUpdated) {
                    val updatedSummary = parsed.summary
                    if (updatedSummary.origin == SessionOrigin.TASK ||
                        updatedSummary.id in _state.value.taskSessionsById
                    ) {
                        _state.update { cur ->
                            cur.copy(taskSessionsById = cur.taskSessionsById + (updatedSummary.id to updatedSummary))
                        }
                    }
                    val eventRev = parsed.rev
                    val currentRev = sessionsRevision
                    // Only advance sessionsRevision from live events once baseline sync is caught up;
                    // advancing it before reconnect/Resync catch-up would skip missed transitions for other sessions.
                    if (eventRev != null && currentRev != null && !sessionsNeedsBaselineSync) {
                        sessionsRevision = maxOf(currentRev, eventRev)
                    }
                    app?.notifications?.sessionChanged(id, parsed.summary)
                    app?.requests?.onSessionSummary(this@HostModel, parsed.summary)
                    if (!sessionsNeedsBaselineSync && !pendingBotReplyCatchUp) {
                        onLiveSessionSummary?.invoke(this@HostModel, parsed.summary)
                            ?: app?.onLiveSessionSummary(this@HostModel, parsed.summary)
                    }
                }
                if (parsed is HostEventMessage.SessionRemoved) {
                    val eventRev = parsed.rev
                    val currentRev = sessionsRevision
                    if (eventRev != null && currentRev != null && !sessionsNeedsBaselineSync) {
                        sessionsRevision = maxOf(currentRev, eventRev)
                    }
                    sessionWatches.onSessionRemoved(parsed.sessionId)
                    removeSessionModel(parsed.sessionId)
                    sessionOutputsCache.remove(parsed.sessionId)
                    browserTabsTracker.removeSession(parsed.sessionId)
                    _state.update { cur ->
                        cur.copy(
                            browserTabsBySession = browserTabsTracker.snapshot(),
                            sessionViewers = cur.sessionViewers - parsed.sessionId,
                            taskSessionsById = cur.taskSessionsById - parsed.sessionId,
                        )
                    }
                    if (shownSessionIds.remove(parsed.sessionId)) {
                        syncShownSessions()
                    }
                    discardSessionDrafts(setOf(parsed.sessionId))
                    forgetDeletedSessionPictures(setOf(parsed.sessionId))
                    readAhead?.update()
                    app?.notifications?.cancelForSession(id, parsed.sessionId)
                }
                notifySessionModels(parsed)
                if (parsed is HostEventMessage.Other) {
                    if (parsed.type == "settings.changed") desktopShortcuts.changes.update { it + 1 }
                    if (parsed.type == "devices.restarted") {
                        deviceListWatcher.onDevicesRestarted()
                    }
                    // Remote issues must stay ordered with disconnects on the messages stream.
                    if (remote == null && parsed.type == "host.app") {
                        _state.update { it.copy(appIssue = HostAppIssue.fromEvent(parsed.json)) }
                    }
                    val hostLoad = HostLoad.fromEvent(parsed.json)
                    if (hostLoad != null) {
                        recordLoad(hostLoad)
                    }
                    if (parsed.type == "attention") handleAttention(parsed.json)
                    val adminEvent = (parsed.json as? JsonObject)?.let { HostAdminEvent.fromJson(it) }
                    when (adminEvent) {
                        is HostAdminEvent.UpdatesChanged -> applyUpdateStatus(adminEvent.status)
                        is HostAdminEvent.SettingsChanged -> applyHostSettings(adminEvent.settings)
                        is HostAdminEvent.RemoteChanged -> applyRemoteStatus(adminEvent.status)
                        is HostAdminEvent.DiagnosticsChanged -> applyDiagnosticsStatus(adminEvent.status)
                        is HostAdminEvent.ThemesChanged -> app?.onHostThemesChanged(this@HostModel, adminEvent.themes)
                        is HostAdminEvent.Discovery,
                        is HostAdminEvent.DeviceJoined,
                        -> app?.onHostAdminPairingEvent(this@HostModel, adminEvent)
                        else -> Unit
                    }
                    if (parsed.type == "plugins.changed") {
                        marketplaceState.markInstalledDirty()
                        scope.launch { refreshPluginRefs() }
                        scope.launch { refreshYuyuCommands() }
                    }
                    SessionViewer.fromEvent(parsed.json)?.let { (sid, viewers) ->
                        _state.update { cur ->
                            val next = if (viewers.isEmpty()) cur.sessionViewers - sid else cur.sessionViewers + (sid to viewers)
                            cur.copy(sessionViewers = next)
                        }
                    }
                }
                if (affectsLists && !summaryTimestampOnly) {
                    runCatching { app?.syncWidgetsAndLiveNotifications() }
                }
            }
        }
    }

    private fun notifySessionModels(event: HostEventMessage) {
        when (event) {
            is HostEventMessage.SessionPatches -> {
                sessionModels[event.batch.sessionId]?.let { model ->
                    runCatching { model.handleHostEvent(event) }
                }
            }
            is HostEventMessage.SessionSummaryUpdated -> {
                sessionModels[event.summary.id]?.let { model ->
                    runCatching { model.handleHostEvent(event) }
                }
            }
            else -> {
                sessionModels.values.toList().forEach { model ->
                    runCatching { model.handleHostEvent(event) }
                }
            }
        }
    }

    private fun recordListEventLocked(domain: ListDomain, event: HostEventMessage) {
        domainEventRevisions[domain.ordinal] += 1L
        val buffer = activeEventBuffer
        if (buffer != null && domain in buffer.trackedDomains) {
            buffer.eventsByDomain.getOrPut(domain) { mutableListOf() }.add(event)
        }
    }

    /** The removal receipt can reach us before the matching task.removed event. */
    internal fun applyTaskRemoval(taskId: String) {
        if (isOnline) lastLiveSignalAtMs = nowMs()
        val event = HostEventMessage.TaskRemoved(taskId)
        synchronized(listRevisionLock) { recordListEventLocked(ListDomain.TASKS, event) }
        val steps = buildSet {
            addAll(taskStepSessionIds(taskId))
            pendingTaskDeleteSessions.filterKeys { it.first == taskId }.values.forEach { addAll(it) }
        }
        hostCache.apply(event)
        syncCacheGuardSnapshot()
        forgetDeletedSessionPictures(steps)
        publishCache()
        persistLists()
        readAhead?.update()
        app?.requests?.evictTask(id, taskId)
        app?.taskScreenState?.removeTask(TaskRef(id, taskId))
        app?.stoppedWorkflowBanners?.onTaskRemoved(id, taskId)
        app?.notifications?.tasks?.onTaskRemoved(id, taskId)
        taskSessionsLoadedKeys.remove(taskId)
        workflowNotes.remove(taskId)
        saveDraft(WorkflowNote.key(taskId), SessionDraft())
        notifySessionModels(event)
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    private fun persistLists() {
        // 仅当内存缓存已建立完整列表且处于在线或实时数据态时写盘，避免覆盖已有完整离线快照
        if (savesCache && hostCache.loaded && (hasLiveLists || isOnline || remote == null)) {
            deviceCache?.save(hostCache.cached(), id)
        }
    }

    private fun recordLoad(next: HostLoad) {
        _state.update { cur ->
            val updatedLive = cur.liveLoad?.receive(next) ?: LiveLoad.create(next)
            cur.copy(load = next, liveLoad = updatedLive)
        }
    }

    private fun clearActiveEventBuffer() {
        synchronized(listRevisionLock) {
            activeEventBuffer = null
        }
    }

    private fun resetSessionSummaryMutationTracking() {
        synchronized(listRevisionLock) {
            sessionSummaryChangeSeq += 1L
            sessionsBaselineChangeSeq = sessionSummaryChangeSeq
            sessionSummaryMutationSeqById.clear()
        }
    }

    internal fun sessionSummaryVersion(sessionId: String): Long = synchronized(listRevisionLock) {
        maxOf(sessionsBaselineChangeSeq, sessionSummaryMutationSeqById[sessionId] ?: 0L)
    }

    /**
     * Reconciles a cached [SessionSummary] against a freshly fetched live [SessionView]
     * (such as a terminal `closed` stored snapshot from `sessions.open`) when no newer
     * session summary/removal event or baseline sync touched that session while loading.
     */
    internal fun reconcileSessionSummaryFromSnapshot(
        view: SessionView,
        expectedSummaryVersion: Long,
    ) {
        if (!isOnline) return
        val cached = synchronized(listRevisionLock) {
            val currentVersion = maxOf(
                sessionsBaselineChangeSeq,
                sessionSummaryMutationSeqById[view.id] ?: 0L,
            )
            if (currentVersion != expectedSummaryVersion) return
            hostCache.summaries[view.id] ?: return
        }
        if (cached.prepared != null) return
        if (view.updatedAt > 0.0 && view.updatedAt < cached.updatedAt) return
        val nextTurnStartedAt = if (view.isActivelyRunning) view.turnStartedAt else null
        val nextPlan = if (view.status == SessionStatus.CLOSED) null else cached.plan
        val nextUpdatedAt = maxOf(cached.updatedAt, view.updatedAt)
        val reconciled = cached.copy(
            status = view.status,
            turnStartedAt = nextTurnStartedAt,
            updatedAt = nextUpdatedAt,
            plan = nextPlan,
            interrupted = view.interrupted,
        )
        if (reconciled == cached) return
        hostCache.apply(HostEventMessage.SessionSummaryUpdated(reconciled))
        publishCache()
        persistLists()
        app?.notifications?.sessionChanged(id, reconciled)
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    private fun cancelConflictRetryJob() {
        val job = synchronized(conflictRetryLock) {
            val previous = conflictRetryJob
            conflictRetryJob = null
            previous
        }
        job?.cancel()
    }

    private fun hasActiveConflictRetryJob(): Boolean = synchronized(conflictRetryLock) {
        conflictRetryJob?.isActive == true
    }

    private fun resumePendingConflictRetryIfNeeded() {
        scope.launch {
            refreshMutex.withLock {
                val currentGen = refreshResetGeneration.get()
                if (pendingConflictResetGen != currentGen) {
                    pendingConflictDomains.clear()
                    pendingConflictResetGen = currentGen
                    conflictRetryAttempt = 0
                    refreshCycleHasSuccess = false
                    return@withLock
                }
                if (!isOnline || pendingConflictDomains.isEmpty() || hasActiveConflictRetryJob()) {
                    return@withLock
                }
                conflictRetryAttempt = 0
                scheduleConflictRetryLocked(currentGen)
            }
        }
    }

    private fun scheduleConflictRetryLocked(resetGen: Long) {
        if (!isOnline || pendingConflictDomains.isEmpty()) return
        if (refreshResetGeneration.get() != resetGen) return
        val attemptIndex = conflictRetryAttempt
        val delayMs = CONFLICT_RETRY_BACKOFF_MS[attemptIndex.coerceAtMost(CONFLICT_RETRY_BACKOFF_MS.lastIndex)]
        val allowFallbackMerge = attemptIndex >= CONFLICT_RETRY_BACKOFF_MS.lastIndex
        conflictRetryAttempt = attemptIndex + 1
        lateinit var scheduledJob: Job
        scheduledJob = scope.launch(start = CoroutineStart.LAZY) {
            delay(delayMs)
            runConflictRetry(
                scheduledJob = scheduledJob,
                expectedResetGen = resetGen,
                allowFallbackMerge = allowFallbackMerge,
            )
        }
        val previousJob = synchronized(conflictRetryLock) {
            val previous = conflictRetryJob
            conflictRetryJob = scheduledJob
            previous
        }
        previousJob?.cancel()
        scheduledJob.start()
    }

    private suspend fun runConflictRetry(
        scheduledJob: Job,
        expectedResetGen: Long,
        allowFallbackMerge: Boolean,
    ) {
        refreshMutex.withLock {
            val isCurrent = synchronized(conflictRetryLock) {
                if (conflictRetryJob === scheduledJob) {
                    conflictRetryJob = null
                    true
                } else {
                    false
                }
            }
            if (!isCurrent) return
            if (refreshResetGeneration.get() != expectedResetGen) {
                pendingConflictDomains.clear()
                pendingConflictResetGen = refreshResetGeneration.get()
                conflictRetryAttempt = 0
                refreshCycleHasSuccess = false
                return
            }
            if (!isOnline) return
            if (pendingConflictDomains.isEmpty()) return
            val domains = EnumSet.copyOf(pendingConflictDomains)
            refreshDomainsLocked(
                domains = domains,
                includeProviders = false,
                allowImmediateRetry = false,
                allowFallbackMerge = allowFallbackMerge,
                resetGen = expectedResetGen,
            )
        }
    }

    private suspend fun readNoProject(): NoProject = try {
        client.rpcNoProject()
    } catch (error: HostRpcException) {
        if (!error.isMethodUnavailable) throw error
        (hostCache.noProject ?: NoProject()).copy(sidebarPins = false)
    }

    private fun applyNoProject(value: NoProject) {
        hostCache.loadNoProject(value)
        val transportPins = remote?.supportsSidebarPins
        localBotPins = !value.sidebarPins && transportPins != true
        val advertised = value.sidebarPins && transportPins != false
        _state.update { it.copy(noProject = value, sidebarPinsEpoch = it.onlineEpoch.takeIf { advertised }) }
    }

    // A resume keeps connectionEpoch but the transport must see the capability on its new socket.
    private fun refreshResumedPins() {
        val read = sidebarPinsRead.incrementAndGet()
        localBotPins = false
        _state.update { it.copy(sidebarPinsEpoch = null) }
        scope.launch {
            for (attempt in 0..CONFLICT_RETRY_BACKOFF_MS.size) {
                if (attempt > 0) delay(CONFLICT_RETRY_BACKOFF_MS[attempt - 1])
                if (!isOnline || sidebarPinsRead.get() != read) return@launch
                val value = runCatching { readNoProject() }.getOrNull() ?: continue
                if (!isActive || !isOnline || sidebarPinsRead.get() != read) return@launch
                // A project event may have changed the sort order while the probe was away.
                applyNoProject((hostCache.noProject ?: value).copy(sidebarPins = value.sidebarPins))
                return@launch
            }
        }
    }

    /** Fetches all host base lists with partial-failure tolerance and per-domain live-event conflict protection. */
    suspend fun refreshAll() {
        refreshMutex.withLock {
            cancelConflictRetryJob()
            val resetGen = refreshResetGeneration.get()
            pendingConflictDomains.clear()
            pendingConflictResetGen = resetGen
            conflictRetryAttempt = 0
            refreshCycleHasSuccess = false
            _state.update { if (it.sessionListReadFailed) it.copy(sessionListReadFailed = false) else it }
            refreshDomainsLocked(
                domains = EnumSet.allOf(ListDomain::class.java),
                includeProviders = true,
                allowImmediateRetry = true,
                allowFallbackMerge = false,
                resetGen = resetGen,
            )
        }
    }

    private suspend fun refreshDomainsLocked(
        domains: Set<ListDomain>,
        includeProviders: Boolean,
        allowImmediateRetry: Boolean,
        allowFallbackMerge: Boolean,
        resetGen: Long,
    ) {
        val startRevisions = LongArray(ListDomain.entries.size)
        var startProvidersRev = 0L
        var startAgentProvidersRev = 0L
        val startSessionsSyncEpoch = sessionsSyncEpoch.get()
        val startConnectionEpoch = state.value.connectionEpoch
        val pinsRead = if (ListDomain.PROJECTS in domains) sidebarPinsRead.incrementAndGet() else null
        val botsAskedAt = AtomicLong(hostCache.botChatsTaken)
        // Always buffer concurrent session events so high-frequency session.summary updates from active
        // sessions merge cleanly over the baseline snapshot on round 1 instead of discarding sessions.list.
        val bufferedDomains: Set<ListDomain> = when {
            allowFallbackMerge -> domains
            ListDomain.SESSIONS in domains -> EnumSet.of(ListDomain.SESSIONS)
            else -> emptySet()
        }
        val eventBuffer = if (bufferedDomains.isNotEmpty()) ConcurrentEventBuffer(bufferedDomains) else null
        synchronized(listRevisionLock) {
            for (domain in domains) {
                startRevisions[domain.ordinal] = domainEventRevisions[domain.ordinal]
            }
            startProvidersRev = providersRevision
            startAgentProvidersRev = agentProvidersRevision
            if (eventBuffer != null) {
                activeEventBuffer = eventBuffer
            }
        }

        val supportsDelta = ListDomain.SESSIONS in domains && channel.hasFeature(SESSION_LIST_DELTA_FEATURE)
        val requestSince = if (supportsDelta) (sessionsRevision ?: 0L) else null
        val endRevisions = LongArray(ListDomain.entries.size)
        var endProvidersRev = 0L
        var endAgentProvidersRev = 0L
        var recordedEvents: Map<ListDomain, List<HostEventMessage>> = emptyMap()
        val fetched = try {
            coroutineScope {
                val sessionsDeferred = if (ListDomain.SESSIONS in domains) {
                    async {
                        runCatching {
                            if (requestSince != null) {
                                SessionsFetchResult.Delta(client.sessionsDelta(since = requestSince))
                            } else {
                                SessionsFetchResult.Legacy(client.sessionsAndRunState())
                            }
                        }
                    }
                } else {
                    null
                }
                val projectsDeferred = if (ListDomain.PROJECTS in domains) {
                    async { runCatching { client.projects() } }
                } else {
                    null
                }
                val noProjectDeferred = if (ListDomain.PROJECTS in domains) {
                    async { runCatching { readNoProject() } }
                } else {
                    null
                }
                val agentsDeferred = if (ListDomain.AGENTS in domains) {
                    async { runCatching { client.agents() } }
                } else {
                    null
                }
                val optionsDeferred = if (ListDomain.OPTIONS in domains) {
                    async { runCatching { client.agentOptions() } }
                } else {
                    null
                }
                val tasksDeferred = if (ListDomain.TASKS in domains) {
                    async { runCatching { client.tasks() } }
                } else {
                    null
                }
                val botsDeferred = if (ListDomain.BOTS in domains) {
                    async {
                        runCatching {
                            botScreens.settle()
                            botsAskedAt.set(hostCache.botChatsTaken)
                            client.bots()
                        }
                    }
                } else {
                    null
                }
                val botGroupsDeferred = if (ListDomain.BOTS in domains) {
                    async { runCatching { client.rpcBotGroups() } }
                } else {
                    null
                }
                val providersDeferred = if (includeProviders) {
                    async { runCatching { client.listProviders() } }
                } else {
                    null
                }
                val agentProvidersDeferred = if (includeProviders) {
                    async { runCatching { client.listAllAgentProviders() } }
                } else {
                    null
                }
                FetchedLists(
                    sessions = sessionsDeferred?.await(),
                    projects = projectsDeferred?.await(),
                    noProject = noProjectDeferred?.await(),
                    agents = agentsDeferred?.await(),
                    options = optionsDeferred?.await(),
                    tasks = tasksDeferred?.await(),
                    bots = botsDeferred?.await(),
                    botGroups = botGroupsDeferred?.await(),
                    providers = providersDeferred?.await(),
                    agentProviders = agentProvidersDeferred?.await(),
                )
            }.also {
                synchronized(listRevisionLock) {
                    for (domain in domains) {
                        endRevisions[domain.ordinal] = domainEventRevisions[domain.ordinal]
                    }
                    endProvidersRev = providersRevision
                    endAgentProvidersRev = agentProvidersRevision
                    recordedEvents = if (eventBuffer != null && activeEventBuffer === eventBuffer) {
                        activeEventBuffer = null
                        eventBuffer.eventsByDomain.mapValues { it.value.toList() }
                    } else {
                        emptyMap()
                    }
                }
            }
        } finally {
            if (eventBuffer != null) {
                synchronized(listRevisionLock) {
                    if (activeEventBuffer === eventBuffer) {
                        activeEventBuffer = null
                    }
                }
            }
        }

        if (refreshResetGeneration.get() != resetGen) {
            pendingConflictDomains.clear()
            pendingConflictResetGen = refreshResetGeneration.get()
            conflictRetryAttempt = 0
            refreshCycleHasSuccess = false
            return
        }
        if (!isOnline) {
            pendingConflictDomains.addAll(domains)
            pendingConflictResetGen = resetGen
            return
        }

        // Apply SESSIONS immediately via baseline + buffered event replay, and apply non-conflicting
        // domains right away; only conflicted non-session domains retry with bounded backoff.
        val conflictedDomains = EnumSet.noneOf(ListDomain::class.java)
        val domainsToApply = EnumSet.noneOf(ListDomain::class.java)
        for (domain in domains) {
            val changed = endRevisions[domain.ordinal] != startRevisions[domain.ordinal]
            val mergeable = allowFallbackMerge || domain == ListDomain.SESSIONS
            if (changed && !mergeable) {
                conflictedDomains.add(domain)
            } else {
                domainsToApply.add(domain)
            }
        }

        var anyCoreApplied = false
        var anyDataApplied = false
        var sessionsApplied = false
        var tasksApplied = false
        val failedRetryDomains = EnumSet.noneOf(ListDomain::class.java)
        var anyCoreFailed = false

        if (ListDomain.SESSIONS in domainsToApply) {
            val sessionsResult = fetched.sessions
            if (sessionsResult != null && sessionsResult.isSuccess) {
                val concurrentSessionEvents = if (
                    endRevisions[ListDomain.SESSIONS.ordinal] != startRevisions[ListDomain.SESSIONS.ordinal]
                ) {
                    recordedEvents[ListDomain.SESSIONS].orEmpty()
                } else {
                    emptyList()
                }
                applyFetchedSessions(
                    result = sessionsResult.getOrThrow(),
                    concurrentEvents = concurrentSessionEvents,
                    syncEpochUnchanged = sessionsSyncEpoch.get() == startSessionsSyncEpoch,
                )
                hasLiveSessions = true
                sessionsApplied = true
                anyCoreApplied = true
                anyDataApplied = true
            } else if (sessionsResult != null && sessionsResult.isFailure) {
                anyCoreFailed = true
                if (sessionsResult.exceptionOrNull() is kotlinx.serialization.SerializationException &&
                    sessionsSyncEpoch.get() == startSessionsSyncEpoch
                ) {
                    sessionsRevision = null
                    sessionsNeedsBaselineSync = true
                    hasLiveSessions = false
                    _state.update { it.copy(sessionListPending = true) }
                }
                if (!allowFallbackMerge) {
                    failedRetryDomains.add(ListDomain.SESSIONS)
                } else if (sessionsNeedsBaselineSync && sessionsSyncEpoch.get() == startSessionsSyncEpoch) {
                    _state.update { it.copy(sessionListReadFailed = true) }
                }
            }
        }
        if (ListDomain.PROJECTS in domainsToApply) {
            val projectEvents = if (
                endRevisions[ListDomain.PROJECTS.ordinal] != startRevisions[ListDomain.PROJECTS.ordinal]
            ) {
                recordedEvents[ListDomain.PROJECTS].orEmpty()
            } else {
                emptyList()
            }
            var projectsUpdated = false
            fetched.projects?.onSuccess {
                hostCache.loadProjects(it)
                projectsUpdated = true
                anyCoreApplied = true
                anyDataApplied = true
            }?.onFailure {
                anyCoreFailed = true
                if (!allowFallbackMerge) {
                    failedRetryDomains.add(ListDomain.PROJECTS)
                }
            }
            fetched.noProject?.onSuccess {
                if (sidebarPinsRead.get() != pinsRead) return@onSuccess
                applyNoProject(it)
                projectsUpdated = true
                anyDataApplied = true
            }
            if (projectsUpdated && projectEvents.isNotEmpty()) {
                for (event in projectEvents) {
                    hostCache.apply(event)
                }
            }
        }
        if (ListDomain.AGENTS in domainsToApply) {
            fetched.agents?.onSuccess {
                hasLiveAgents = true
                hostCache.loadAgents(it)
                if (endRevisions[ListDomain.AGENTS.ordinal] != startRevisions[ListDomain.AGENTS.ordinal]) {
                    for (event in recordedEvents[ListDomain.AGENTS].orEmpty()) {
                        hostCache.apply(event)
                    }
                }
                anyCoreApplied = true
                anyDataApplied = true
            }?.onFailure {
                _state.update { if (it.onlineEpoch == startConnectionEpoch) it.copy(agentsReadFailed = true) else it }
            }
        }
        if (ListDomain.OPTIONS in domainsToApply) {
            fetched.options?.onSuccess {
                hostCache.loadAgentOptions(it)
                if (endRevisions[ListDomain.OPTIONS.ordinal] != startRevisions[ListDomain.OPTIONS.ordinal]) {
                    for (event in recordedEvents[ListDomain.OPTIONS].orEmpty()) {
                        hostCache.apply(event)
                    }
                }
                anyCoreApplied = true
                anyDataApplied = true
            }
        }
        if (ListDomain.TASKS in domainsToApply) {
            fetched.tasks?.onSuccess {
                hasLiveTasks = true
                val summariesBefore = hostCache.summaries
                val tasksBefore = hostCache.tasks
                hostCache.loadTasks(it)
                if (endRevisions[ListDomain.TASKS.ordinal] != startRevisions[ListDomain.TASKS.ordinal]) {
                    for (event in recordedEvents[ListDomain.TASKS].orEmpty()) {
                        hostCache.apply(event)
                    }
                }
                syncCacheGuardSnapshot()
                val summariesAfterTasks = hostCache.summaries
                for ((sessionId, updated) in summariesAfterTasks) {
                    val previous = summariesBefore[sessionId] ?: continue
                    if (previous != updated) readAhead?.changed(previous, updated)
                }
                val pendingTaskIds = pendingTaskDeleteSessions.keys.mapTo(hashSetOf()) { it.first }
                val removedTaskSteps = tasksBefore
                    .filterKeys { it !in hostCache.tasks && it !in pendingTaskIds }
                    .values
                    .flatMap { task -> task.steps.mapNotNull { it.sessionId?.takeIf(String::isNotBlank) } }
                    .toSet()
                forgetDeletedSessionPictures(hostCache.deletedSessions(summariesBefore) + removedTaskSteps)
                val archivedTaskSteps = hostCache.tasks.values.asSequence()
                    .filter { it.archivedAt != null }
                    .flatMap { it.steps.asSequence() }
                    .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                    .toSet()
                forgetArchivedTaskThreads(archivedTaskSteps)
                tasksApplied = true
                anyCoreApplied = true
                anyDataApplied = true
            }
        }
        var botSnapshotReconcile: Pair<Map<String, BotView>, Map<String, BotView>>? = null
        if (ListDomain.BOTS in domainsToApply) {
            var botsUpdated = false
            val previousBots = hostCache.bots.toMap()
            fetched.bots?.onSuccess {
                hostCache.loadBots(it, botsAskedAt.get())
                botsUpdated = true
                anyCoreApplied = true
                anyDataApplied = true
            }?.onFailure {
                if (!allowFallbackMerge && it !is CancellationException) failedRetryDomains.add(ListDomain.BOTS)
            }
            fetched.botGroups?.onSuccess {
                hostCache.loadBotGroups(it)
                botsUpdated = true
                anyDataApplied = true
            }
            if (botsUpdated) {
                if (endRevisions[ListDomain.BOTS.ordinal] != startRevisions[ListDomain.BOTS.ordinal]) {
                    for (event in recordedEvents[ListDomain.BOTS].orEmpty()) {
                        hostCache.apply(event)
                    }
                }
                if (isOnline) {
                    for (botId in botScreens.shownBotIds) {
                        hostCache.clearBotUnread(botId)
                    }
                }
                syncCacheGuardSnapshot()
                if (fetched.bots?.isSuccess == true) {
                    val archivedBotChats = hostCache.bots.values.asSequence()
                        .flatMap { it.allChats.asSequence() }
                        .filter { it.archived }
                        .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                        .toSet()
                    forgetArchivedTaskThreads(archivedBotChats)
                    val syncedBots = hostCache.bots.toMap()
                    botSnapshotReconcile = previousBots to syncedBots
                    hasSyncedBotList = true
                    app?.botRename?.pruneForHost(this@HostModel) { bid, cid -> syncedBots[bid]?.chat(cid) != null }
                    app?.onHostBotsSynced(id, syncedBots.keys)
                }
            }
        }

        if (includeProviders) {
            val loadedProviders = fetched.providers?.getOrNull()?.takeIf { endProvidersRev == startProvidersRev }
            val loadedAgentProviders =
                fetched.agentProviders?.getOrNull()?.takeIf { endAgentProvidersRev == startAgentProvidersRev }
            if (loadedProviders != null || loadedAgentProviders != null) {
                _state.update { cur ->
                    cur.copy(
                        providers = loadedProviders?.mergingBalances(cur.providers) ?: cur.providers,
                        agentProviders = loadedAgentProviders ?: cur.agentProviders,
                    )
                }
            }
        }

        if (anyCoreApplied) {
            refreshCycleHasSuccess = true
        }
        val retryDomains = EnumSet.copyOf(conflictedDomains).apply {
            addAll(failedRetryDomains)
        }
        pendingConflictDomains.removeAll(domainsToApply)
        pendingConflictDomains.addAll(retryDomains)
        pendingConflictResetGen = resetGen

        // Session and Bot lists each track their own baseline. A failed read of either
        // must not prevent the other live lists from keeping the connection open.
        if (refreshCycleHasSuccess && pendingConflictDomains.isNotEmpty() &&
            pendingConflictDomains.all { it == ListDomain.SESSIONS || it == ListDomain.BOTS }
        ) {
            hasLiveLists = true
        }
        val cycleSettled = retryDomains.isEmpty() && pendingConflictDomains.isEmpty()
        val canFinalizeLiveSync = cycleSettled &&
            !anyCoreFailed &&
            (anyCoreApplied || (refreshCycleHasSuccess && isOnline))

        if (anyDataApplied || canFinalizeLiveSync) {
            val syncedAt = nowMs()
            lastLiveSignalAtMs = maxOf(lastLiveSignalAtMs, syncedAt)
            if (canFinalizeLiveSync) {
                hasLiveLists = true
                lastListsSyncAtMs = syncedAt
                stayedOnlineSinceSync = isOnline
                refreshCycleHasSuccess = false
                conflictRetryAttempt = 0
            }
            publishCache(agentsEpoch = startConnectionEpoch.takeIf {
                ListDomain.AGENTS in domainsToApply && fetched.agents?.isSuccess == true
            })
            botSnapshotReconcile?.let { (previousBots, currentBots) ->
                reconcileBotListAvatars(previousBots, currentBots)
            }
            if (tasksApplied) {
                val liveTasks = hostCache.tasks
                app?.requests?.reconcileHostTasks(id, liveTasks)
                app?.taskScreenState?.reconcileHostTasks(id, liveTasks)
                app?.stoppedWorkflowBanners?.reconcileHostTasks(id, liveTasks)
                app?.notifications?.tasks?.reconcileHostTasks(id, liveTasks)
            }
            if (tasksApplied || sessionsApplied) {
                sessionModels.values.toList().forEach { model ->
                    runCatching { model.onHostTasksSynced() }
                }
            }
            persistLists()
            if (botSnapshotReconcile != null) settleBotOrder()
            if (canFinalizeLiveSync) {
                app?.agentInbox?.scheduleLoad(this)
                artifactTitles.changed()
                if (isOnline && pendingBotReplyCatchUp && !sessionsNeedsBaselineSync) {
                    pendingBotReplyCatchUp = false
                    onBotRepliesBaselineSynced?.invoke(this) ?: app?.onHostBotRepliesSynced(this)
                }
            }
            runCatching { app?.syncWidgetsAndLiveNotifications() }
            if (canFinalizeLiveSync && hasLiveSessions) readAhead?.synced()
            if (canFinalizeLiveSync) return
        }

        if (retryDomains.isNotEmpty()) {
            // Failed session and Bot reads use the bounded backoff. An explicit refresh
            // can still take their place without racing another read in this refresh.
            val immediate = retryDomains.filterTo(EnumSet.noneOf(ListDomain::class.java)) {
                it != ListDomain.SESSIONS && (it != ListDomain.BOTS || it !in failedRetryDomains)
            }
            if (allowImmediateRetry && immediate.isNotEmpty()) {
                refreshDomainsLocked(
                    domains = immediate,
                    includeProviders = false,
                    allowImmediateRetry = false,
                    allowFallbackMerge = false,
                    resetGen = resetGen,
                )
            } else {
                if (!anyDataApplied) {
                    persistLists()
                }
                scheduleConflictRetryLocked(resetGen)
            }
            return
        }

        if (pendingConflictDomains.isNotEmpty()) {
            scheduleConflictRetryLocked(resetGen)
            return
        }

        conflictRetryAttempt = 0
        refreshCycleHasSuccess = false
    }

    private fun applyFetchedSessions(
        result: SessionsFetchResult,
        concurrentEvents: List<HostEventMessage>,
        syncEpochUnchanged: Boolean,
    ) {
        val keepPrepared = stayedOnlineSinceSync && isOnline
        val preparedBefore = hostCache.prepared?.id
        val summariesBefore = hostCache.summaries
        when (result) {
            is SessionsFetchResult.Delta -> {
                val delta = result.delta
                val removedSet = if (!delta.full && delta.removed.isNotEmpty()) {
                    delta.removed.toHashSet()
                } else {
                    emptySet()
                }
                hostCache.applySessionsDelta(
                    full = delta.full,
                    changed = delta.changed,
                    removed = delta.removed,
                    clearPreparedOnFull = !keepPrepared,
                    unread = delta.unread,
                )
                if (!delta.full && delta.removed.isNotEmpty()) {
                    var shownChanged = false
                    sessionOutputsCache.removeAll(delta.removed)
                    discardSessionDrafts(removedSet)
                    for (removedId in delta.removed) {
                        removeSessionModel(removedId)
                        if (shownSessionIds.remove(removedId)) shownChanged = true
                        app?.notifications?.cancelForSession(id, removedId)
                    }
                    if (shownChanged) syncShownSessions()
                }
                val deltaRev = delta.revision.takeIf { it > 0L }
                val maxReplayedRev = replayConcurrentSessionEvents(
                    concurrentEvents = concurrentEvents,
                    deltaRev = deltaRev,
                    deltaRemovedIds = removedSet,
                )
                if (delta.full) {
                    sessionOutputsCache.retainAll(hostCache.summaries.keys)
                }
                // Reset baseline on full=true (handles host restarts with smaller revisions and legacy rev=0).
                // When a Resync or reconnect arrived mid-fetch, cap at delta.revision (never maxReplayedRev)
                // so the follow-up refresh still fetches any revisions dropped between delta and replay.
                sessionsRevision = if (delta.full) {
                    val baseRev = deltaRev ?: maxReplayedRev.takeIf { it > 0L && syncEpochUnchanged }
                    if (syncEpochUnchanged) {
                        baseRev?.let { maxOf(it, maxReplayedRev) }
                    } else {
                        deltaRev
                    }
                } else {
                    if (syncEpochUnchanged) {
                        maxOf(sessionsRevision ?: 0L, delta.revision, maxReplayedRev)
                    } else {
                        maxOf(sessionsRevision ?: 0L, delta.revision)
                    }
                }
            }
            is SessionsFetchResult.Legacy -> {
                hostCache.loadSessions(result.data.sessions, clearPrepared = !keepPrepared, unread = result.data.unread)
                replayConcurrentSessionEvents(
                    concurrentEvents = concurrentEvents,
                    deltaRev = null,
                    deltaRemovedIds = emptySet(),
                )
                sessionOutputsCache.retainAll(hostCache.summaries.keys)
                sessionsRevision = null
            }
        }
        syncCacheGuardSnapshot()
        val summariesAfter = hostCache.summaries
        var anyArchived = false
        for ((sessionId, updated) in summariesAfter) {
            val previous = summariesBefore[sessionId]
            if (previous != null && previous != updated) {
                readAhead?.changed(previous, updated)
            }
            if (isSessionArchived(summariesAfter, sessionId) && !isSessionArchived(summariesBefore, sessionId)) {
                anyArchived = true
            }
        }
        val explicitlyRemoved = when (result) {
            is SessionsFetchResult.Delta -> if (result.delta.full) emptySet() else result.delta.removed.toSet()
            is SessionsFetchResult.Legacy -> emptySet()
        }
        val deletedSessionIds = hostCache.deletedSessions(summariesBefore) + explicitlyRemoved
        forgetDeletedSessionPictures(deletedSessionIds)
        app?.notifications?.sessionsArchived(
            id,
            hostCache.summaries.values.filter { it.archivedAt != null }.map { it.id },
        )
        if (anyArchived) readAhead?.tidy()
        synchronized(listRevisionLock) {
            sessionSummaryChangeSeq += 1L
            sessionsBaselineChangeSeq = sessionSummaryChangeSeq
        }
        if (syncEpochUnchanged && isOnline) {
            sessionsNeedsBaselineSync = false
        }
        if (preparedBefore != null && hostCache.prepared == null) {
            preparedKey = null
        }
    }

    private fun replayConcurrentSessionEvents(
        concurrentEvents: List<HostEventMessage>,
        deltaRev: Long?,
        deltaRemovedIds: Set<String>,
    ): Long {
        if (concurrentEvents.isEmpty()) return 0L
        var maxReplayedRev = 0L
        for (event in concurrentEvents) {
            when (event) {
                is HostEventMessage.SessionSummaryUpdated -> {
                    val eventRev = event.rev
                    if (event.summary.prepared != null) {
                        hostCache.apply(event)
                    } else if (deltaRev != null && eventRev != null) {
                        if (eventRev > deltaRev) {
                            hostCache.apply(event)
                            maxReplayedRev = maxOf(maxReplayedRev, eventRev)
                        }
                    } else if (event.summary.id !in deltaRemovedIds) {
                        val existing = hostCache.summaries[event.summary.id]
                        if (existing == null || event.summary.updatedAt >= existing.updatedAt) {
                            hostCache.apply(event)
                            if (eventRev != null && eventRev > 0L) {
                                maxReplayedRev = maxOf(maxReplayedRev, eventRev)
                            }
                        }
                    }
                }
                is HostEventMessage.SessionRemoved -> {
                    val eventRev = event.rev
                    if (deltaRev != null && eventRev != null) {
                        if (eventRev > deltaRev) {
                            hostCache.apply(event)
                            maxReplayedRev = maxOf(maxReplayedRev, eventRev)
                        } else if (hostCache.prepared?.id == event.sessionId) {
                            hostCache.apply(event)
                        }
                    } else {
                        hostCache.apply(event)
                        if (eventRev != null && eventRev > 0L) {
                            maxReplayedRev = maxOf(maxReplayedRev, eventRev)
                        }
                    }
                }
                else -> Unit
            }
        }
        return maxReplayedRev
    }

    private sealed class SessionsFetchResult {
        data class Delta(val delta: SessionListDelta) : SessionsFetchResult()
        data class Legacy(val data: com.anzhiyu.yuyucode.kit.client.SessionsWithRunState) : SessionsFetchResult()
    }

    private data class FetchedLists(
        val sessions: Result<SessionsFetchResult>? = null,
        val projects: Result<List<Project>>? = null,
        val noProject: Result<NoProject>? = null,
        val agents: Result<List<AgentStatus>>? = null,
        val options: Result<List<AgentOptions>>? = null,
        val tasks: Result<List<TaskSummary>>? = null,
        val bots: Result<BotList>? = null,
        val botGroups: Result<BotGroupsState>? = null,
        val providers: Result<List<HostModelProvider>>? = null,
        val agentProviders: Result<Map<String, AgentProvidersConfig>>? = null,
    )

    /** Bound provider resolved for an agent with its upstream protocol and optional legacy main model. */
    data class BoundProvider(
        val provider: HostModelProvider,
        val protocol: ProviderProtocol,
        val mainModel: String,
    )

    internal suspend fun refreshUsageBalance(
        provider: HostModelProvider, epoch: Long? = _state.value.onlineEpoch,
    ): HostProviderBalance? = _state.refreshUsageBalance(provider, epoch, active = { scope.isActive }) {
        client.refreshProviderBalance(provider.id)
    }

    /** Refreshes cached model providers from `providers.list`. */
    suspend fun refreshProviders() {
        if (!isOnline) return
        val startRev = synchronized(listRevisionLock) { providersRevision }
        runCatching { client.listProviders() }.onSuccess { loaded ->
            val shouldApply = synchronized(listRevisionLock) {
                if (providersRevision != startRev) {
                    false
                } else {
                    providersRevision += 1L
                    true
                }
            }
            if (shouldApply) {
                _state.update { it.copy(providers = loaded.mergingBalances(it.providers)) }
            }
        }
    }

    /** Fetches the host's protocol converter in the background, for a provider that needs it. */
    fun prepareProtocolConverter() {
        scope.launch { client.prepareProtocolConverter() }
    }

    /** Refreshes cached agent-provider bindings from `agentProviders.listAll`. */
    suspend fun refreshAgentProviders() {
        if (!isOnline) return
        val startRev = synchronized(listRevisionLock) { agentProvidersRevision }
        runCatching { client.listAllAgentProviders() }.onSuccess { loaded ->
            val shouldApply = synchronized(listRevisionLock) {
                if (agentProvidersRevision != startRev) {
                    false
                } else {
                    agentProvidersRevision += 1L
                    true
                }
            }
            if (shouldApply) {
                _state.update { it.copy(agentProviders = loaded) }
            }
        }
    }

    fun providerById(providerId: String): HostModelProvider? =
        _state.value.providers.firstOrNull { it.id == providerId }

    fun agentProviderConfig(agentId: String): AgentProvidersConfig =
        _state.value.agentProviderConfig(agentId)

    fun isOfficialDisabled(agentId: String): Boolean =
        _state.value.isOfficialDisabled(agentId)

    fun boundProviders(agentId: String): List<BoundProvider> =
        _state.value.boundProviders(agentId)

    fun defaultProviderView(agentId: String): SessionProviderView? =
        _state.value.defaultProviderView(agentId)

    fun rememberAgentModelSelection(agentId: String, choice: AgentDefaultProviderChoice) {
        if (!choice.isProvider && isOfficialDisabled(agentId)) return
        scope.launch {
            runCatching { client.setAgentDefaultProvider(agentId, choice) }.onSuccess { updated ->
                if (updated != null) {
                    synchronized(listRevisionLock) { agentProvidersRevision += 1L }
                    _state.update { cur ->
                        cur.copy(agentProviders = cur.agentProviders + (agentId to updated))
                    }
                }
            }
        }
    }

    /** Fast path for session-summary live updates: avoids re-sorting bots/requests or warming bot avatars. */
    private fun publishSessionsOnly() {
        syncCacheGuardSnapshot()
        _state.update {
            it.copy(
                sessions = hostCache.summaries.values.toList(),
                sessionListPending = sessionsNeedsBaselineSync,
                sessionListReadFailed = it.sessionListReadFailed && sessionsNeedsBaselineSync,
                prepared = hostCache.prepared,
                loaded = hostCache.loaded,
            )
        }
        readClockIfNeeded()
    }

    private fun publishCache(agentsEpoch: Long? = null) {
        syncCacheGuardSnapshot()
        val enabledAgents = hostCache.agents.filter { it.disabled != true }
        val visibleAgents = enabledAgents.filter { it.hidden != true }
        val limits = visibleAgents.flatMap { it.limits }
        val orderedBots = BotView.homeOrdered(hostCache.bots.values.toList())
        for (bot in orderedBots) {
            val versionKey = botAvatarSnapshotKey(bot) ?: continue
            BotAvatarRegistry.warmFromDisk(id, bot.id, versionKey)
        }
        _state.update {
            it.copy(
                sessions = hostCache.summaries.values.toList(),
                sessionListPending = sessionsNeedsBaselineSync,
                sessionListReadFailed = it.sessionListReadFailed && sessionsNeedsBaselineSync,
                tasks = hostCache.tasks.values.toList(),
                bots = orderedBots,
                hasSyncedBots = hasSyncedBotList,
                botRequests = hostCache.botRequests.values.sortedByDescending { req -> req.updatedAt },
                botChannels = hostCache.botChannels,
                botPins = hostCache.botPins,
                botMemoryProposals = hostCache.botMemoryProposals,
                supportsPersonalAgent = hostCache.supportsPersonalAgent,
                personalBotId = if (hostCache.supportsPersonalAgent) hostCache.personalBotId else null,
                botRoutingMode = hostCache.botRoutingMode,
                botOrder = if (botOrderUnsent) null else hostCache.botOrder,
                projects = hostCache.projects,
                noProject = hostCache.noProject,
                agents = visibleAgents,
                enabledAgents = enabledAgents,
                agentsEpoch = agentsEpoch ?: it.agentsEpoch,
                agentsReadFailed = agentsEpoch == null && it.agentsReadFailed,
                agentOptions = hostCache.agentOptions,
                prepared = hostCache.prepared,
                planLimits = limits,
                loaded = hostCache.loaded,
            )
        }
        readClockIfNeeded()
    }

    private fun learnClock(snapshot: SessionSnapshot, sentAtMs: Long) {
        val before = _state.value
        if (snapshot.hostNow != null) clockEpoch.set(before.connectionEpoch)
        val offset = clockOffsetAfter(before.clockOffsetMs, snapshot, sentAtMs, nowMs())
        if (offset == before.clockOffsetMs) return
        _state.update { it.copy(clockOffsetMs = offset) }
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    /**
     * Reads the computer's clock once a connection when a turn runs (including a running workflow
     * step), so lists and task timelines count elapsed time right before any session is opened.
     */
    private fun readClockIfNeeded() {
        val cur = _state.value
        val asked = clockEpoch.get()
        if (asked == cur.connectionEpoch || !isOnline) return
        val runningSessionId = cur.sessions
            .firstOrNull { it.prepared == null && it.status.isRunning }
            ?.id
            ?: cur.tasks.firstNotNullOfOrNull { task ->
                if (task.status != TaskStatus.RUNNING || task.archivedAt != null) {
                    null
                } else {
                    task.steps.firstOrNull { step ->
                        step.state == StepState.RUNNING &&
                            !step.sessionId.isNullOrBlank() &&
                            step.hostId.isNullOrBlank()
                    }?.sessionId
                }
            }
            ?: return
        if (!clockEpoch.compareAndSet(asked, cur.connectionEpoch)) return
        scope.launch { runCatching { client.snapshot(runningSessionId, from = Int.MAX_VALUE) } }
    }

    /** Loads a workflow task's step session summaries (`tasks.sessions`) on demand when missing. */
    fun ensureTaskSessionsLoaded(taskId: String, missingKey: String = "") {
        if (!isOnline || taskId.isBlank()) return
        val effectiveKey = "${_state.value.connectionEpoch}:$missingKey"
        if (taskSessionsLoadedKeys[taskId] == effectiveKey) return
        if (!taskSessionsInFlight.add(taskId)) return
        scope.launch {
            try {
                val loaded = runCatching { client.taskSessions(taskId) }.getOrNull() ?: return@launch
                taskSessionsLoadedKeys[taskId] = effectiveKey
                if (loaded.isNotEmpty()) {
                    _state.update { cur ->
                        val next = LinkedHashMap(cur.taskSessionsById)
                        for (s in loaded) next[s.id] = s
                        cur.copy(taskSessionsById = next)
                    }
                }
            } finally {
                taskSessionsInFlight.remove(taskId)
            }
        }
    }

    /** Records a task/session recovery RPC method as unsupported by this host after `unknown_method`. */
    fun markTaskMethodUnsupported(method: String) {
        if (method.isBlank()) return
        _state.update { cur ->
            if (method in cur.unsupportedTaskMethods) cur
            else cur.copy(unsupportedTaskMethods = cur.unsupportedTaskMethods + method)
        }
    }

    /** Populates cached lists for a simulated offline demo computer (debug demo mode only). */
    internal fun loadOfflineDemoLists(cached: CachedLists, lastOnlineAtMs: Long) {
        refreshJob?.cancel()
        refreshPending = false
        hostCache.loadCached(cached)
        publishCache()
        _state.update {
            it.copy(
                linkVisual = HostLinkVisual.Offline,
                reach = null,
                reachLabel = YuyuStrings.t("Offline"),
                lastOnlineMs = lastOnlineAtMs,
                disconnectedAtMs = lastOnlineAtMs,
            )
        }
    }

    /** Records a freshly prepared session summary immediately, before its push event arrives. */
    fun holdPrepared(summary: SessionSummary, key: String) {
        hostCache.apply(HostEventMessage.SessionSummaryUpdated(summary))
        preparedKey = key
        publishCache()
    }

    /** Registers an active New Session screen claiming a prepared session for [key]. */
    fun claimPrepared(key: String) {
        preparedClaims[key] = (preparedClaims[key] ?: 0) + 1
    }

    /** Returns true when another screen besides the caller still claims a prepared session for [key]. */
    fun preparedClaimedByOthers(key: String): Boolean = (preparedClaims[key] ?: 0) > 1

    /** Releases a New Session screen's claim on [key], discarding the held prepared session once unreferenced. */
    fun releasePrepared(key: String) {
        val remaining = (preparedClaims[key] ?: 1) - 1
        if (remaining > 0) {
            preparedClaims[key] = remaining
            return
        }
        preparedClaims.remove(key)
        if (preparedKey != key) return
        preparedKey = null
        val held = hostCache.prepared ?: return
        hostCache.clearPrepared()
        publishCache()
        scope.launch { runCatching { client.discardSession(held.id) } }
    }

    /** Clears local prepared tracking after `sessions.create` adopts the prepared session. */
    fun adoptPrepared(sessionId: String) {
        if (hostCache.prepared?.id == sessionId) {
            hostCache.clearPrepared()
            preparedKey = null
            publishCache()
        }
    }

    /** Clears local prepared tracking when the host drops or rejects [sessionId] with `not_found`. */
    fun invalidatePrepared(sessionId: String) {
        if (hostCache.prepared?.id == sessionId) {
            hostCache.clearPrepared()
            preparedKey = null
            publishCache()
        }
    }

    fun sessionSummary(sessionId: String): SessionSummary? =
        hostCache.summaries[sessionId] ?: _state.value.taskSessionsById[sessionId]

    /** Latest known workflow tasks keyed by task id (from live sync, live events, or offline cache). */
    internal fun tasksById(): Map<String, TaskSummary> = hostCache.tasks

    /** True once `tasks.list` has succeeded on this connection, making task absence authoritative. */
    internal val hasAuthoritativeTasks: Boolean
        get() = hasLiveTasks

    /** True once `agents.list` has succeeded for this host, making agent and plan-limit absence authoritative. */
    internal val hasAuthoritativeAgents: Boolean
        get() = hasLiveAgents

    /** True when the paired computer explicitly forgot/removed this device and local caches were wiped. */
    internal val isDeviceForgotten: Boolean
        get() = currentKnownHost.wasRemoved || _state.value.closingReason?.forgetsDevice == true

    /** Whether this computer is still paired to this device as a recognizable Bot home host. */
    internal val isPairedBotHomeHost: Boolean
        get() = com.anzhiyu.yuyucode.kit.model.isPairedBotHomeHost(
            closingReason = _state.value.closingReason,
            wasRemoved = currentKnownHost.wasRemoved,
        )

    /** Whether the session's page is open, which shows it while the app is in front. */
    fun isShowing(sessionId: String): Boolean = sessionModels[sessionId]?.isOnScreen == true

    private fun handleAttention(event: JsonElement?) {
        val owner = app ?: return
        HostAttention.fromEvent(event)?.let { return owner.onAttention(this, it) }
        TaskAttention.fromEvent(event)?.let { return owner.onTaskAttention(this, it) }
        AgentAttention.fromEvent(event)?.let { return owner.onAgentAttention(this, it) }
        if (remote == null) owner.onSubscriptionAttention(this, event)
    }

    /** Cached per-host notification choices for synchronous checks such as Live Updates reduction. */
    val cachedNotificationChoices: NotificationChoices
        get() = notificationChoices ?: NotificationChoices()

    /**
     * This device's notification choices on this computer, read once and kept as Settings changes
     * them; the computer's defaults stand in while they cannot be read.
     */
    suspend fun notificationChoices(): NotificationChoices = knownNotificationChoices() ?: NotificationChoices()

    /** A failed first read gives no consent to show workflow details or send an alert. */
    internal suspend fun knownNotificationChoices(): NotificationChoices? {
        notificationChoices?.let { return it }
        val link = remote ?: return null
        return runCatching { link.notifications().choices }
            .onSuccess { notificationChoices = it }
            .onFailure {
                app?.crashReports?.log("notifications", "Could not read the notification choices (${it.javaClass.simpleName})")
            }
            .getOrNull()
    }

    internal suspend fun subscriptionChoices(): NotificationChoices = expiryChoicesLock.withLock {
        if (notificationChoices == null) notificationChoicesPreloadJob?.join()
        val cached = notificationChoices ?: return@withLock notificationChoices()
        val link = remote ?: return@withLock cached
        val epoch = _state.value.onlineEpoch ?: return@withLock cached
        // The previous version of this computer may not have offered the switch.
        if (cached.subscriptionExpiry != null || expiryChoicesEpoch == epoch) return@withLock cached
        val fresh = try {
            link.notifications().choices
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@withLock cachedNotificationChoices
        }
        if (_state.value.onlineEpoch == epoch && notificationChoices === cached) {
            expiryChoicesEpoch = epoch
            notificationChoices = cached.copy(subscriptionExpiry = fresh.subscriptionExpiry)
        }
        cachedNotificationChoices
    }

    private fun preloadNotificationChoicesIfNeeded() {
        if (notificationChoices != null || remote == null) return
        if (notificationChoicesPreloadJob?.isActive == true) return
        notificationChoicesPreloadJob = scope.launch {
            notificationChoices()
            if (notificationChoices != null) {
                runCatching { app?.syncWidgetsAndLiveNotifications() }
            }
        }
    }

    fun rememberNotificationChoices(choices: NotificationChoices) {
        notificationChoices = choices
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    /**
     * Sends an inline notification question reply or concise option choice to this computer. What
     * was typed goes to [onTypedUnused] when it was not used, as it is nowhere else.
     */
    fun answerQuestionFromNotification(
        sessionId: String,
        requestId: String,
        answer: QuestionAnswer,
        onAccepted: () -> Unit = {},
        onNotSent: (String) -> Unit = { words -> app?.notifications?.showAnswerNotSent(id, sessionId, words, requestId) },
        onTypedUnused: ((TypedAnswer) -> Unit)? = null,
    ): Boolean {
        if (NotificationReplySupport.blocksExternalQuestionReply(appLockEnabled = app?.lock?.lockApp?.value == true)) {
            onNotSent(YuyuStrings.t("Open Yuyu Code to answer this question."))
            return false
        }
        val computerName = _state.value.name
        val typed = answer.text
        if (typed != null) {
            val keep = onTypedUnused ?: app?.typedAnswers?.capture(id, sessionId, requestId) {
                if (app?.hostById(id) === this) app?.requests?.rereadSession(this, sessionId)
            }
            fun unused(why: TypedAnswer.Unused) {
                keep?.invoke(TypedAnswer(typed, why, computerName))
            }
            var why = TypedAnswer.Unused.NOT_RECEIVED
            val accepted = answers.send(
                sessionId = sessionId,
                requestId = requestId,
                allows = false,
                call = {
                    try {
                        it.respondToQuestions(sessionId, requestId, listOf(answer))
                    } catch (e: Throwable) {
                        if (PendingSend.mayHaveArrived(e)) why = TypedAnswer.Unused.MAY_HAVE_ARRIVED
                        throw e
                    }
                },
                onAccepted = onAccepted,
                onFailed = { unused(why) },
                onGone = { unused(TypedAnswer.Unused.GONE) },
            )
            if (!accepted) {
                // Another answer is on its way; this one's notification has said all it has to.
                onAccepted()
                unused(why)
            }
            return accepted
        }
        val didNotGet = {
            onNotSent(YuyuStrings.tf("%@ didn't get your answer. Open the request to answer it.", computerName))
        }
        val accepted = answers.send(
            sessionId = sessionId,
            requestId = requestId,
            allows = false,
            call = { it.respondToQuestions(sessionId, requestId, listOf(answer)) },
            onAccepted = onAccepted,
            onFailed = { didNotGet() },
        )
        if (!accepted) {
            didNotGet()
        }
        return accepted
    }

    /**
     * Answers a request from its notification. Allow once takes the option the computer offered
     * with the notification; Deny reads the request's own options first, since agents name them
     * differently. An answer that does not get through is said in a notification of its own.
     */
    fun answerFromNotification(
        sessionId: String,
        requestId: String,
        allowOptionId: String?,
        allow: Boolean,
        onAccepted: () -> Unit = {},
        onNotSent: (String) -> Unit = { words -> app?.notifications?.showAnswerNotSent(id, sessionId, words, requestId) },
    ) {
        // A notification or widget snapshot created before app lock or approval verification was
        // turned on may still offer Allow; enforce the live lock policy before sending.
        if (allow && app?.lock?.requiresUnlockToAllowExternally == true) {
            onNotSent(YuyuStrings.t("Open Kettu to allow this request."))
            return
        }
        val didNotGet = {
            onNotSent(YuyuStrings.tf("%@ didn't get your answer. Open the request to answer it.", _state.value.name))
        }
        if (allow && allowOptionId != null) {
            val accepted = answers.answerPermissionOption(
                sessionId = sessionId,
                requestId = requestId,
                optionId = allowOptionId,
                allows = true,
                onAccepted = onAccepted,
                onFailed = { didNotGet() },
            )
            if (!accepted) {
                didNotGet()
            }
            return
        }
        if (answers.isSending(sessionId, requestId)) {
            didNotGet()
            return
        }
        scope.launch {
            val request = try {
                waitingRequest(sessionId, requestId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Throwable) {
                didNotGet()
                return@launch
            }
            if (request == null) {
                onAccepted()
                app?.onRequestGone(this@HostModel, sessionId, requestId)
                return@launch
            }
            val hasContext = when (request) {
                is ThreadRequest.Permission -> request.tool.commandInput != null
                is ThreadRequest.BotWorkRequest -> request.entry.commandInput != null
                else -> false
            }
            if (allow && hasContext) {
                onNotSent(YuyuStrings.t("Open Kettu to allow this request."))
                return@launch
            }
            val decision = if (allow) "allow_once" else "reject_once"
            if (answerCall(sessionId, request, decision, emptyMap()) == null) {
                didNotGet()
                return@launch
            }
            val accepted = answers.answer(
                sessionId = sessionId,
                request = request,
                decision = decision,
                onAccepted = onAccepted,
                onFailed = { didNotGet() },
            )
            if (!accepted) {
                didNotGet()
            }
        }
    }

    /** The request [requestId] names while it still waits: from the session's thread, else read from the computer. */
    private suspend fun waitingRequest(sessionId: String, requestId: String): ThreadRequest? {
        sessionModels[sessionId]?.state?.value?.waitingRequests
            ?.firstOrNull { it.answerKey == requestId }
            ?.let { return it }
        val read = client.requests(sessionId)
        return waitingRequests(read.entries.map { ThreadEntry.fromJson(it) }).firstOrNull { it.answerKey == requestId }
    }

    /** Returns the latest non-blank agent message markdown if this session's thread is in memory. */
    fun cachedLastAgentMessage(sessionId: String): String? {
        val entries = sessionModels[sessionId]?.state?.value?.entries ?: return null
        for (i in entries.lastIndex downTo 0) {
            val agent = entries[i] as? ThreadEntry.Agent ?: continue
            val text = ReplyCard.plain(agent.entry.markdown).trim()
            if (text.isNotEmpty()) return text
        }
        return null
    }

    /** 获取或创建会话状态模型，按上限与 TTL 淘汰过期模型并限制离屏常驻线程数。 */
    fun sessionModel(sessionId: String): SessionModel {
        val existing = sessionModels[sessionId]
        if (existing != null) return existing
        val created = SessionModel(SessionRef(id, sessionId), this, nowMs = nowMs)
        sessionModels[sessionId] = created
        trimOldSessionModels()
        return created
    }

    /** What a Bot chat's composer holds before the chat has a session, the same for every visit. */
    fun botComposer(botId: String, chatId: String): BotComposerController {
        val key = botDraftKey(botId, chatId)
        return botComposers.getOrPut(key) { BotComposerController(botId, this, nowMs = nowMs, draftKey = key) }
    }

    private fun botDraftKey(botId: String, chatId: String): String = "bot-chat:$botId:$chatId"

    internal fun subSessionDraftKey(parentSessionId: String): String = "sub-session:$parentSessionId"

    private fun forgetBotComposer(botId: String, chatId: String) {
        val key = botDraftKey(botId, chatId)
        botComposers.remove(key)?.dispose() ?: saveDraft(key, SessionDraft())
    }

    /** 已缓存的会话模型数量（仅供测试断言淘汰上限）。 */
    internal fun cachedSessionModelCount(): Int = sessionModels.size

    /** 清理已过期或超出上限的离屏会话模型，并释放多余离屏会话的线程内存以抑制长时间使用后的堆增长。 */
    internal fun trimOldSessionModels() {
        val now = nowMs()
        // 1. 先移除超过 TTL 的已关闭闲置模型
        val expiredKeys = sessionModels.entries
            .filter {
                !it.value.isOnScreen &&
                    !it.value.holdsUnsentWork &&
                    it.value.lastClosedAtMs > 0L &&
                    now - it.value.lastClosedAtMs > STALE_SESSION_TTL_MS
            }
            .map { it.key }
        expiredKeys.forEach { removeSessionModel(it, releaseIdleThread = true) }

        // 2. 若总数仍超过上限，按最早关闭顺序淘汰离屏闲置模型
        if (sessionModels.size > MAX_RETAINED_SESSION_MODELS) {
            val evictable = sessionModels.entries
                .filter { !it.value.isOnScreen && !it.value.holdsUnsentWork && it.value.lastClosedAtMs > 0L }
                .sortedBy { it.value.lastClosedAtMs }
            var excess = sessionModels.size - MAX_RETAINED_SESSION_MODELS
            for (entry in evictable) {
                if (excess <= 0) break
                removeSessionModel(entry.key, releaseIdleThread = true)
                excess--
            }
        }

        // 3. 限制离屏会话仍保留在内存中的 ThreadState 数量（超过上限时释放最旧关闭会话的线程体）
        val residentOffscreen = sessionModels.values
            .filter { !it.isOnScreen && !it.holdsUnsentWork && it.lastClosedAtMs > 0L && it.state.value.thread != null }
            .sortedBy { it.lastClosedAtMs }
        val toRelease = residentOffscreen.size - MAX_RESIDENT_OFFSCREEN_THREADS
        if (toRelease > 0) {
            for (idx in 0 until toRelease) {
                residentOffscreen[idx].releaseThreadIfIdle()
            }
        }
    }

    internal fun loadedThread(sessionId: String): ThreadState? = sessionModels[sessionId]?.state?.value?.thread

    fun readCachedThread(sessionId: String): CachedThread? = deviceCache?.thread(sessionId, id)

    fun readDraft(sessionId: String): SessionDraft? = drafts?.read(id, sessionId)

    fun saveDraft(sessionId: String, draft: SessionDraft) {
        if (savesDrafts) drafts?.save(id, sessionId, draft)
    }

    internal suspend fun confirmInterruptedVoice(sessionId: String, draft: SessionDraft): Boolean =
        savesDrafts && drafts?.confirmWrite(id, sessionId, draft) == true

    /** What is typed to a workflow's steps and has not gone, one for all its pages. */
    fun workflowNote(taskId: String): WorkflowNote =
        workflowNotes.getOrPut(taskId) { WorkflowNote(taskId, id) { drafts.takeIf { savesDrafts } } }

    /** Stops a workflow; null when it was asked to already and has not answered. */
    suspend fun stopWorkflow(taskId: String): TaskView? {
        if (taskId in _stoppingWorkflows.value) return null
        _stoppingWorkflows.update { it + taskId }
        try {
            return client.cancelTask(taskId)
        } finally {
            _stoppingWorkflows.update { it - taskId }
        }
    }

    /** Removes the pictures a deleted session's saved draft no longer owns. */
    private fun discardSessionDrafts(sessionIds: Set<String>) {
        for (sessionId in sessionIds) {
            val draft = drafts?.read(id, sessionId)
            if (draft != null) {
                val attachmentIds = buildSet {
                    draft.attachments.forEach { add(it.id) }
                    draft.unsent.forEach { message ->
                        message.content.forEach { part ->
                            val ref = (part as? UserContent.Ref)?.ref as? ContentRef.AttachmentRef
                            ref?.attachment?.id?.let(::add)
                        }
                    }
                }
                attachmentIds.forEach { client.pictures.removed(it) }
            }
            genUiDrafts.removeSession(id, sessionId)
            saveDraft(sessionId, SessionDraft())
            saveDraft(subSessionDraftKey(sessionId), SessionDraft())
        }
    }

    private fun forgetDeletedSessionPictures(sessionIds: Set<String>) {
        if (sessionIds.isEmpty()) return
        deletedSessionIds += sessionIds
        sessionIds.forEach { genUiDrafts.removeSession(id, it) }
        client.pictures.forget(sessionIds)
        readAhead?.cancelSessions(sessionIds)
        deviceCache?.remove(sessionIds, id)
        readAhead?.update()
    }

    private fun forgetArchivedTaskThreads(sessionIds: Set<String>) {
        if (sessionIds.isEmpty()) return
        readAhead?.cancelSessions(sessionIds)
        deviceCache?.remove(sessionIds, id)
        readAhead?.update()
    }

    /** Keeps a session still on screen from saving drafts again once they are removed with the computer. */
    fun stopSavingDrafts() {
        savesDrafts = false
    }

    /** Keeps a session still on screen from writing cache again once the host is removed or forgotten. */
    fun stopSavingCache() {
        savesCache = false
        readAhead?.stop()
    }

    private fun syncCacheGuardSnapshot() {
        cacheSummariesSnapshot = hostCache.summaries
        archivedTaskStepSessionIds = hostCache.tasks.values.asSequence()
            .filter { it.archivedAt != null }
            .flatMap { it.steps.asSequence() }
            .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
            .toHashSet()
        archivedBotChatSessionIds = hostCache.bots.values.asSequence()
            .flatMap { it.allChats.asSequence() }
            .filter { it.archived }
            .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
            .toHashSet()
    }

    private fun canSaveThread(sessionId: String): Boolean {
        if (!savesCache) return false
        val summaries = cacheSummariesSnapshot
        if (isSessionArchived(summaries, sessionId)) return false
        if (sessionId in archivedTaskStepSessionIds) return false
        if (sessionId in archivedBotChatSessionIds) return false
        if (sessionId in deletedSessionIds && sessionId !in summaries) return false
        return true
    }

    fun cacheThread(thread: ThreadState) {
        val sessionId = thread.session.id
        if (!canSaveThread(sessionId)) return
        deviceCache?.save(thread, id, shouldWrite = { canSaveThread(sessionId) })
    }

    /** 仅在用户注视电脑仪表盘或负载详情页时申请 `host.load.watch` 租约并按协议定期续约，离开即退订。 */
    fun startWatchingLoad() {
        loadWatchCount++
        if (loadWatchCount == 1) {
            loadRenewJob = scope.launch {
                runCatching { client.watchLoad() }.onSuccess { recordLoad(it.load) }
                val renewMs = (HostLoadProtocol.RENEW_SECONDS * 1000.0).toLong().coerceAtLeast(5_000L)
                while (isActive) {
                    delay(renewMs)
                    if (!isOnline) continue
                    runCatching { client.watchLoad() }.onSuccess { recordLoad(it.load) }
                }
            }
        }
    }

    fun stopWatchingLoad() {
        loadWatchCount = (loadWatchCount - 1).coerceAtLeast(0)
        if (loadWatchCount == 0) {
            loadRenewJob?.cancel()
            loadRenewJob = null
            scope.launch { runCatching { client.unwatchLoad() } }
        }
    }

    /** Number of `(projectPath, watcher)` keys with active or queued Git watch/unwatch jobs (internal for testing). */
    internal fun activeGitWatchOperationCount(): Int = synchronized(gitWatchLock) {
        gitWatchTails.size
    }

    /**
     * Reads `git.status` with an optional [watcher] token on this host's long-lived [scope],
     * serialized per `(projectPath, watcher)` key against [unwatchGit] so closing a screen while
     * `git.status` is still in flight cannot deliver `git.unwatch` ahead of the watch registration.
     */
    internal fun watchGitStatusAsync(
        projectPath: String,
        watcher: String? = null,
        shouldSend: () -> Boolean = { true },
    ): Deferred<Result<GitStatus>> {
        val result = CompletableDeferred<Result<GitStatus>>()
        val key = GitWatchKey(projectPath, watcher)
        val job = synchronized(gitWatchLock) {
            if (!scope.isActive) {
                result.cancel(CancellationException("Host scope is stopped"))
                return result
            }
            val previousJob = gitWatchTails[key]
            val nextJob = scope.launch(start = CoroutineStart.LAZY) {
                try {
                    var prev = previousJob
                    prev?.join()
                    prev = null
                    if (!shouldSend()) {
                        result.cancel(CancellationException("Git watch cancelled before dispatch"))
                        return@launch
                    }
                    val outcome = try {
                        Result.success(client.rpcGitStatus(projectPath, watcher = watcher))
                    } catch (e: CancellationException) {
                        throw e
                    } catch (t: Throwable) {
                        Result.failure(t)
                    }
                    result.complete(outcome)
                } catch (e: CancellationException) {
                    result.cancel(e)
                    throw e
                }
            }
            gitWatchTails[key] = nextJob
            nextJob
        }
        job.invokeOnCompletion { cause ->
            synchronized(gitWatchLock) {
                if (gitWatchTails[key] === job) {
                    gitWatchTails.remove(key)
                }
            }
            if (!result.isCompleted) {
                result.cancel(
                    cause as? CancellationException
                        ?: CancellationException("Git watch status cancelled", cause),
                )
            }
        }
        job.start()
        return result
    }

    /** Convenience suspending wrapper around [watchGitStatusAsync]. */
    suspend fun watchGitStatus(projectPath: String, watcher: String? = null): GitStatus =
        watchGitStatusAsync(projectPath, watcher).await().getOrThrow()

    /**
     * Releases a host-side Git watcher (`git.unwatch`) on this host's long-lived [scope] so
     * panel disposal or target switches reliably unregister the watcher after the screen's
     * composition scope has been cancelled.
     *
     * Runs strictly after any in-flight operation for the same `(projectPath, watcher)` key so an
     * immediate exit cannot send `git.unwatch` before an in-flight `git.status` finishes registering.
     */
    fun unwatchGit(projectPath: String, watcher: String? = null): Job? {
        if (projectPath.isBlank()) return null
        val key = GitWatchKey(projectPath, watcher)
        val job = synchronized(gitWatchLock) {
            if (!scope.isActive) return null
            val previousJob = gitWatchTails[key]
            val nextJob = scope.launch(start = CoroutineStart.LAZY) {
                var prev = previousJob
                prev?.join()
                prev = null
                try {
                    client.rpcGitUnwatch(projectPath, watcher = watcher)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Throwable) {
                    // Best-effort cleanup; the host also releases watches when the link drops.
                }
            }
            gitWatchTails[key] = nextJob
            nextJob
        }
        job.invokeOnCompletion {
            synchronized(gitWatchLock) {
                if (gitWatchTails[key] === job) {
                    gitWatchTails.remove(key)
                }
            }
        }
        job.start()
        return job
    }

    fun archiveSession(
        sessionId: String,
        cascadeChildren: Boolean = true,
        showUndoToast: Boolean = true,
    ) {
        val currentSummary = _state.value.sessions.firstOrNull { it.id == sessionId }
        val restoreScope = if (currentSummary?.isPinned == true) {
            currentSummary.pinScope ?: PinScope.GLOBAL
        } else {
            null
        }
        val restoreScratch = currentSummary?.scratch == true
        val at = System.currentTimeMillis().toDouble()
        hostCache.archiveNow(sessionId, subSessions = cascadeChildren, at = at)
        syncCacheGuardSnapshot()
        readAhead?.cancelSessions(
            hostCache.summaries.keys.filter { isSessionArchived(hostCache.summaries, it) },
        )
        readAhead?.update()
        publishCache()
        if (showUndoToast) {
            app?.showToast(
                message = YuyuStrings.t("Session archived"),
                actionLabel = YuyuStrings.t("Undo"),
                onAction = {
                    unarchiveSession(
                        sessionId = sessionId,
                        restorePinScope = restoreScope,
                        scratch = restoreScratch,
                    )
                },
            )
        }
        scope.launch {
            runCatchingActive {
                client.archive(sessionId, subSessions = cascadeChildren)
                hostCache.archiveSettled(sessionId, at = at, archived = true)
                app?.notifications?.cancelForSession(id, sessionId)
                syncCacheGuardSnapshot()
                readAhead?.tidy()
                readAhead?.update()
                publishCache()
                persistLists()
                refreshAll()
            }.onFailure {
                hostCache.archiveSettled(sessionId, at = at, archived = false)
                syncCacheGuardSnapshot()
                readAhead?.update()
                publishCache()
                reportActionError(it.message)
            }
        }
    }

    fun unarchiveSession(
        sessionId: String,
        restorePinScope: PinScope? = null,
        scratch: Boolean = false,
    ) {
        scope.launch {
            runCatchingActive {
                client.unarchive(sessionId)
                if (restorePinScope != null) {
                    val supportsSidebar = _state.value.supportsSidebarPins
                    val safeScope = when {
                        restorePinScope == PinScope.SIDEBAR && !supportsSidebar -> PinScope.GLOBAL
                        restorePinScope == PinScope.PROJECT && scratch && !supportsSidebar -> PinScope.GLOBAL
                        else -> restorePinScope
                    }
                    runCatchingActive {
                        client.pin(
                            sessionId = sessionId,
                            pinned = true,
                            scope = safeScope,
                            sidebarPins = supportsSidebar,
                            scratch = scratch,
                        )
                    }.onFailure { reportSessionPinError(it) }
                }
                refreshAll()
            }.onFailure { reportActionError(it.message) }
        }
    }

    private fun nextDeleteToken(): Double = synchronized(pendingDeleteLock) {
        val now = System.nanoTime().toDouble()
        val next = if (now > lastDeleteToken) now else Math.nextUp(lastDeleteToken)
        lastDeleteToken = next
        next
    }

    private fun recordPendingDeleteDrafts(sessionId: String, token: Double, sessionIds: Set<String>) {
        val targets = if (sessionIds.isEmpty()) setOf(sessionId) else sessionIds + sessionId
        synchronized(pendingDeleteLock) {
            val previous = pendingSessionDeleteDrafts[sessionId]
            val merged = if (previous != null) previous.sessionIds + targets else targets
            pendingSessionDeleteDrafts[sessionId] = PendingSessionDeleteDrafts(
                token = token,
                sessionIds = merged,
            )
        }
    }

    private fun consumePendingDeleteDrafts(sessionId: String, token: Double): Set<String>? =
        synchronized(pendingDeleteLock) {
            val pending = pendingSessionDeleteDrafts[sessionId] ?: return@synchronized null
            if (pending.token != token) return@synchronized null
            pendingSessionDeleteDrafts.remove(sessionId)
            pending.sessionIds
        }

    private fun clearPendingDeleteDrafts() {
        synchronized(pendingDeleteLock) {
            pendingSessionDeleteDrafts.clear()
        }
    }

    fun deleteSession(sessionId: String) {
        val token = deleteSessionNow(sessionId)
        deleteSessionWithToken(sessionId, token)
    }

    /** Holds a session tree in cache while its dust-dissolve sweep plays. */
    fun holdDeleteSession(sessionId: String): Pair<Double, Set<String>> {
        val token = nextDeleteToken()
        val ids = hostCache.holdDelete(sessionId, at = token)
        readAhead?.cancelSessions(ids)
        recordPendingDeleteDrafts(sessionId, token, ids)
        return token to ids
    }

    /** Commits removal of a held session tree once the dust sweep passes the row. */
    fun commitDeleteSession(sessionId: String, token: Double) {
        val removed = hostCache.commitDelete(sessionId, at = token)
        if (removed.isEmpty()) return
        sessionOutputsCache.removeAll(removed)
        for (sid in removed) {
            removeSessionModel(sid)
            shownSessionIds.remove(sid)
            app?.notifications?.cancelForSession(id, sid)
            app?.onLiveSessionForgotten(id, sid)
        }
        publishCache()
        persistLists()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    /** Immediately removes a session tree optimistically and returns its settle token. */
    fun deleteSessionNow(sessionId: String): Double {
        val token = nextDeleteToken()
        val removed = hostCache.deleteNow(sessionId, at = token)
        readAhead?.cancelSessions(removed)
        recordPendingDeleteDrafts(sessionId, token, removed)
        sessionOutputsCache.removeAll(removed)
        for (sid in removed) {
            removeSessionModel(sid)
            shownSessionIds.remove(sid)
            app?.notifications?.cancelForSession(id, sid)
            app?.onLiveSessionForgotten(id, sid)
        }
        publishCache()
        persistLists()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
        return token
    }

    /** Settles a pending session deletion after RPC response, clearing drafts only once confirmed. */
    fun settleDeleteSession(sessionId: String, token: Double, deleted: Boolean) {
        hostCache.deleteSettled(sessionId, at = token, deleted = deleted)
        val pendingDraftIds = consumePendingDeleteDrafts(sessionId, token)
        if (deleted && pendingDraftIds != null) {
            for (sid in pendingDraftIds) removeSessionModel(sid)
            discardSessionDrafts(pendingDraftIds)
            forgetDeletedSessionPictures(pendingDraftIds)
        }
        readAhead?.update()
        publishCache()
        persistLists()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    /** Executes the host `sessions.delete` RPC bound to a hold/commit [token]. */
    fun deleteSessionWithToken(sessionId: String, token: Double, onFailed: () -> Unit = {}) {
        scope.launch {
            runCatching {
                client.delete(sessionId)
            }.onSuccess {
                settleDeleteSession(sessionId, token, deleted = true)
            }.onFailure { err ->
                if (err is CancellationException) throw err
                settleDeleteSession(sessionId, token, deleted = false)
                onFailed()
                reportActionError(err.message)
            }
        }
    }

    private fun taskStepSessionIds(taskId: String): Set<String> = buildSet {
        hostCache.tasks[taskId]?.steps.orEmpty()
            .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
            .forEach(::add)
        hostCache.summaries.values
            .filter { it.task?.taskId == taskId }
            .forEach { add(it.id) }
    }

    /** Holds a workflow task and its step sessions while dust sweep plays. */
    fun holdDeleteTask(taskId: String): Pair<Double, Set<String>> {
        val token = nextDeleteToken()
        val preSteps = taskStepSessionIds(taskId)
        val steps = hostCache.holdDeleteTask(taskId, at = token) + preSteps
        readAhead?.cancelSessions(steps)
        if (steps.isNotEmpty() || hostCache.tasks[taskId] != null) {
            pendingTaskDeleteSessions[taskId to token] = steps
        }
        return token to steps
    }

    /** Commits removal of a held workflow task once the dust sweep passes the row. */
    fun commitDeleteTask(taskId: String, token: Double) {
        val wasPresent = hostCache.tasks[taskId] != null
        val preSteps = taskStepSessionIds(taskId)
        val key = taskId to token
        val committed = hostCache.commitDeleteTask(taskId, at = token)
        val removedFromCache = wasPresent && hostCache.tasks[taskId] == null
        if (!removedFromCache && committed.isEmpty()) return
        val pendingSteps = pendingTaskDeleteSessions[key]
        val steps = committed + preSteps + pendingSteps.orEmpty()
        if (pendingSteps != null) {
            pendingTaskDeleteSessions[key] = steps
        }
        sessionOutputsCache.removeAll(steps)
        for (sid in steps) {
            removeSessionModel(sid)
            shownSessionIds.remove(sid)
            app?.notifications?.cancelForSession(id, sid)
            app?.onLiveSessionForgotten(id, sid)
        }
        publishCache()
        persistLists()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    /** Immediately removes a workflow task optimistically and returns its settle token. */
    fun deleteTaskNow(taskId: String): Double {
        val token = nextDeleteToken()
        val preSteps = taskStepSessionIds(taskId)
        val steps = hostCache.deleteTaskNow(taskId, at = token) + preSteps
        readAhead?.cancelSessions(steps)
        pendingTaskDeleteSessions[taskId to token] = steps
        sessionOutputsCache.removeAll(steps)
        for (sid in steps) {
            removeSessionModel(sid)
            shownSessionIds.remove(sid)
            app?.notifications?.cancelForSession(id, sid)
            app?.onLiveSessionForgotten(id, sid)
        }
        publishCache()
        persistLists()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
        return token
    }

    /** Settles a pending workflow task deletion after RPC response, restoring on failure. */
    fun settleDeleteTask(taskId: String, token: Double, deleted: Boolean) {
        val stepSessions = pendingTaskDeleteSessions.remove(taskId to token).orEmpty()
        hostCache.deleteTaskSettled(taskId, at = token, deleted = deleted)
        syncCacheGuardSnapshot()
        if (deleted) forgetDeletedSessionPictures(stepSessions)
        readAhead?.update()
        publishCache()
        persistLists()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
    }

    /** Executes the host `tasks.delete` RPC bound to a hold/commit [token]. */
    fun deleteTaskWithToken(taskId: String, token: Double, onFailed: () -> Unit = {}) {
        scope.launch {
            runCatching {
                client.rpcDeleteTask(taskId)
                settleDeleteTask(taskId, token, deleted = true)
            }.onFailure {
                settleDeleteTask(taskId, token, deleted = false)
                onFailed()
                reportActionError(it.message)
            }
        }
    }

    fun deleteTask(taskId: String) {
        val token = deleteTaskNow(taskId)
        deleteTaskWithToken(taskId, token)
    }

    fun togglePinTask(taskId: String, pinned: Boolean) {
        pinTask(taskId, if (pinned) PinScope.GLOBAL else null)
    }

    /**
     * Pins [taskId] at [scope] (or unpins when [scope] is null).
     * Applies optimistically and rolls back with an error notice if the host refuses.
     * Without `sidebarPins`, never sends `pinScope` and refuses `"sidebar"` / `"project"`.
     */
    fun pinTask(taskId: String, scope: PinScope?): PinSnapshot? {
        val stateNow = _state.value
        val task = stateNow.tasks.firstOrNull { it.id == taskId }
        val supportsSidebar = stateNow.supportsSidebarPins
        if (scope != null && !supportsSidebar && scope != PinScope.GLOBAL) return null

        val pinned = scope != null
        val wireScope = if (pinned && supportsSidebar) scope else null
        val nextAt = if (pinned) stateNow.hostNow() else null
        val nextStoredScope = if (pinned) (wireScope ?: PinScope.GLOBAL) else null
        val prev = hostCache.setTaskPin(taskId, pinnedAt = nextAt, pinScope = nextStoredScope)
        if (prev != null) {
            publishCache()
        }
        this.scope.launch {
            runCatching {
                client.rpcUpdateTask(
                    taskId = taskId,
                    pinned = pinned,
                    pinScope = wireScope,
                    sidebarPins = supportsSidebar,
                )
                persistLists()
                refreshAll()
            }.onFailure { err ->
                if (prev != null) {
                    hostCache.setTaskPin(taskId, pinnedAt = prev.pinnedAt, pinScope = prev.pinScope)
                    publishCache()
                }
                reportActionError(err.message)
            }
        }
        return prev ?: PinSnapshot(task?.pinnedAt, task?.pinScope)
    }

    fun archiveTask(
        taskId: String,
        archived: Boolean = true,
        showUndoToast: Boolean = archived,
    ) {
        val at = if (archived) System.currentTimeMillis().toDouble() else null
        val prev = hostCache.setTaskArchived(taskId, archivedAt = at, clearPin = archived)
        val restoreScope = if (archived && prev?.second?.isPinned == true) {
            prev.second.pinScope ?: PinScope.GLOBAL
        } else {
            null
        }
        if (prev != null) {
            publishCache()
        }
        if (archived && showUndoToast) {
            app?.showToast(
                message = YuyuStrings.t("Archived"),
                actionLabel = YuyuStrings.t("Undo"),
                onAction = { unarchiveTask(taskId, restorePinScope = restoreScope) },
            )
        }
        scope.launch {
            runCatching {
                val updated = client.rpcUpdateTask(taskId = taskId, archived = archived)
                if (archived) {
                    val stepSessions = taskStepSessionIds(taskId) + updated.summary.steps
                        .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                    hostCache.apply(HostEventMessage.TaskChanged(updated.summary))
                    syncCacheGuardSnapshot()
                    forgetArchivedTaskThreads(stepSessions)
                    readAhead?.tidy()
                    publishCache()
                }
                persistLists()
                refreshAll()
            }.onFailure { err ->
                if (prev != null) {
                    hostCache.setTaskArchived(taskId, archivedAt = prev.first, clearPin = false)
                    hostCache.setTaskPin(taskId, pinnedAt = prev.second.pinnedAt, pinScope = prev.second.pinScope)
                    publishCache()
                }
                reportActionError(err.message)
            }
        }
    }

    fun unarchiveTask(taskId: String, restorePinScope: PinScope? = null) {
        scope.launch {
            runCatching {
                client.rpcUpdateTask(taskId = taskId, archived = false)
                if (restorePinScope != null) {
                    val supportsSidebar = _state.value.supportsSidebarPins
                    val wireScope = if (supportsSidebar) restorePinScope else null
                    runCatching {
                        client.rpcUpdateTask(
                            taskId = taskId,
                            pinned = true,
                            pinScope = wireScope,
                            sidebarPins = supportsSidebar,
                        )
                    }
                }
                refreshAll()
            }.onFailure { reportActionError(it.message) }
        }
    }

    fun markTaskUnread(taskId: String, unread: Boolean) {
        scope.launch {
            runCatching {
                client.rpcUpdateTask(taskId = taskId, unread = unread)
                refreshAll()
            }.onFailure { reportActionError(it.message) }
        }
    }

    /** Optimistically reorders a project in desktop sidebar order via `projects.move`. */
    fun moveProject(path: String, before: String?) {
        if (!hostCache.moveProject(path, before)) return
        publishCache()
        persistLists()
        scope.launch {
            runCatching {
                client.rpcMoveProject(path, before)
            }.onFailure {
                refreshAll()
                reportActionError(it.message)
            }
        }
    }

    /**
     * Optimistically updates a project's (or No project's) session sort and order, sending a single
     * `projects.setSessionSort` RPC and rolling back local cache state if the request fails and no
     * newer order has superseded it, then reconciling via [refreshAll].
     */
    suspend fun saveSessionSortOrder(
        projectPath: String?,
        sort: SessionSort,
        order: List<String>?,
    ): Result<Pair<SessionSort?, List<String>?>> {
        val writtenOrder = order?.toList()
        val previous = hostCache.setSessionSort(projectPath, sort, writtenOrder)
            ?: return Result.failure(IllegalStateException("Project not found"))
        val writtenState = sort to (writtenOrder ?: previous.second)
        publishCache()
        persistLists()
        val group = if (projectPath != null) SessionSortGroup.Project(projectPath) else SessionSortGroup.NoProject
        return try {
            client.rpcSetSessionSort(sort = sort, group = group, order = writtenOrder)
            Result.success(previous)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (hostCache.currentSessionSort(projectPath) == writtenState) {
                hostCache.restoreSessionSort(projectPath, previous.first, previous.second)
                publishCache()
                persistLists()
            }
            scope.launch { refreshAll() }
            reportActionError(e.message)
            Result.failure(e)
        }
    }

    /** Optimistically saves pinned Bot order on this host via a single `projects.setPinnedBotOrder` RPC. */
    suspend fun savePinnedBotOrder(order: List<String>): Result<Unit> {
        val written = order.toList()
        val previous = hostCache.setPinnedBotOrder(written)
        publishCache()
        persistLists()
        return try {
            client.rpcSetPinnedBotOrder(written)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (hostCache.noProject?.pinnedBotOrder == written) {
                hostCache.setPinnedBotOrder(previous)
                publishCache()
                persistLists()
            }
            scope.launch { refreshAll() }
            reportActionError(e.message)
            Result.failure(e)
        }
    }

    /** Optimistically saves pinned project order on this host via a single `projects.setPinnedOrder` RPC. */
    suspend fun savePinnedProjectOrder(order: List<String>): Result<Unit> {
        val written = order.toList()
        val previous = hostCache.setPinnedProjectOrder(written)
        publishCache()
        persistLists()
        return try {
            client.rpcSetPinnedProjectOrder(written)
            Result.success(Unit)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Throwable) {
            if (hostCache.noProject?.pinnedProjectOrder == written) {
                hostCache.setPinnedProjectOrder(previous)
                publishCache()
                persistLists()
            }
            scope.launch { refreshAll() }
            reportActionError(e.message)
            Result.failure(e)
        }
    }

    /** The host's Bots by ID in this device's own order. */
    internal fun ownBotOrder(
        savedOrder: List<String> = app?.state?.value?.homeBotOrder.orEmpty(),
    ): List<String> {
        val current = _state.value
        return HomeBotOrder.ordered(
            items = current.bots,
            savedOrder = savedOrder,
            keyOf = { "$id/${it.id}" },
            createdAtOf = { it.createdAt },
            isPersonalOf = { current.isPersonalBot(it.id) },
        ).map { it.id }
    }

    /**
     * Puts the host's Bots in [ids] order, which Home already shows and this device saved, on the
     * host, which tells the other devices. A host that is away takes it once it is back.
     */
    fun setBotOrder(ids: List<String>) {
        if ((hasSyncedBotList || botListStaleSinceMs != null) && hostCache.botOrder == null) return
        botOrderUnsent = true
        sendBotOrder(ids)
    }

    /**
     * Follows the order the host sent with its Bots: sends again a move it has not taken, and hands
     * over this device's own order while the host has none.
     */
    private fun settleBotOrder() {
        val ids = ownBotOrder()
        val kept = hostCache.botOrder
        if (kept == null || ids.isEmpty()) {
            botOrderUnsent = false
            return
        }
        if (botOrderSend != null) return
        if (botOrderUnsent) {
            sendBotOrder(ids)
        } else if (kept.isEmpty() && ids != ownBotOrder(savedOrder = emptyList())) {
            sendBotOrder(ids, ifUnset = true)
        }
    }

    private fun sendBotOrder(ids: List<String>, ifUnset: Boolean = false) {
        if (!isOnline) return
        val send = Any()
        botOrderSend = send
        scope.launch {
            val answer = runCatching { client.setBotOrder(ids, ifUnset) }
            if (botOrderSend !== send) return@launch
            botOrderSend = null
            answer.onSuccess { order ->
                hostCache.loadBotOrder(order)
                botOrderUnsent = false
                publishCache()
                persistLists()
            }.onFailure { error ->
                // Without an answer it stays unsent, and goes again with the host's next list.
                if (error is CancellationException || isTransientShareError(error, isOnline)) return@launch
                botOrderUnsent = false
                if (ifUnset) return@launch
                reportActionError(error.message)
                refreshBots()
            }
        }
    }

    /** Removes a project from Kettu on this host (folder stays on disk) and refreshes lists. */
    suspend fun removeProject(path: String): Result<Unit> = runCatchingActive {
        client.rpcRemoveProject(path)
        refreshAll()
    }

    /**
     * Removes a project on [HostModel]'s persistent scope so dismissing the confirmation dialog
     * never cancels the in-flight RPC or surfaces a composition cancellation error. Runs
     * [onRemoved] only while the caller's originating page/sheet and navigation place are still on top.
     */
    fun removeProjectAsync(
        path: String,
        isOriginStillShowing: () -> Boolean = { true },
        onRemoved: () -> Unit = {},
    ) {
        val hostApp = app
        val originPlace = hostApp?.currentNavigationPlace()
        scope.launch {
            removeProject(path)
                .onSuccess {
                    val canApply = if (hostApp != null && originPlace != null) {
                        shouldApplyDeferredNavigation(
                            origin = originPlace,
                            current = hostApp.currentNavigationPlace(),
                            originStillShowing = isOriginStillShowing(),
                        )
                    } else {
                        isOriginStillShowing()
                    }
                    if (canApply) {
                        onRemoved()
                    }
                }
                .onFailure { reportActionError(it.message) }
        }
    }

    /** Marks every unread session/task in a project (or No project) as read. */
    fun markProjectAllRead(projectPath: String?, scratchOnly: Boolean = false) {
        val snap = _state.value
        val unreadSessionIds = snap.sessions.filter { s ->
            s.prepared == null &&
                !snap.isSessionArchived(s.id) &&
                s.attention == SessionAttention.UNREAD &&
                (if (scratchOnly) s.scratch else (!s.scratch && s.projectPath == projectPath))
        }.map { it.id }
        val unreadTaskIds = if (scratchOnly) emptyList() else snap.tasks.filter { t ->
            t.archivedAt == null && t.unread && t.projectPath == projectPath
        }.map { it.id }
        if (unreadSessionIds.isEmpty() && unreadTaskIds.isEmpty()) return
        scope.launch {
            coroutineScope {
                unreadSessionIds.map { sid -> async { runCatching { client.markUnread(sid, false) } } }
                    .forEach { it.await() }
                unreadTaskIds.map { tid -> async { runCatching { client.rpcUpdateTask(tid, unread = false) } } }
                    .forEach { it.await() }
            }
            refreshAll()
        }
    }

    fun togglePinSession(sessionId: String, pinned: Boolean) {
        pinSession(sessionId, if (pinned) PinScope.GLOBAL else null)
    }

    private fun reportSessionPinError(error: Throwable) {
        val message = if (error is HostRpcException && error.code == "unsupported") {
            YuyuStrings.tf("%@ can't do this yet. Update Kettu on it, then try again.", _state.value.name)
        } else error.message
        reportActionError(message)
    }

    /**
     * Pins [sessionId] at [scope] (or unpins when [scope] is null).
     * Applies optimistically and rolls back with an error notice if the host refuses.
     * Without `sidebarPins`, never sends `"sidebar"` (or `"project"` for scratch sessions).
     */
    fun pinSession(sessionId: String, scope: PinScope?): PinSnapshot? {
        val stateNow = _state.value
        val summary = stateNow.sessions.firstOrNull { it.id == sessionId }
        val supportsSidebar = stateNow.supportsSidebarPins
        val isScratch = summary?.scratch == true
        if (scope == PinScope.SIDEBAR && !supportsSidebar) return null
        if (scope == PinScope.PROJECT && isScratch && !supportsSidebar) return null

        val pinned = scope != null
        val nextAt = if (pinned) stateNow.hostNow() else null
        val prev = hostCache.setSessionPin(sessionId, pinnedAt = nextAt, pinScope = scope)
        if (prev != null) {
            publishCache()
        }
        this.scope.launch {
            runCatching {
                client.pin(
                    sessionId = sessionId,
                    pinned = pinned,
                    scope = scope,
                    sidebarPins = supportsSidebar,
                    scratch = isScratch,
                )
                persistLists()
                refreshAll()
            }.onFailure { err ->
                if (prev != null) {
                    hostCache.setSessionPin(sessionId, pinnedAt = prev.pinnedAt, pinScope = prev.pinScope)
                    publishCache()
                }
                reportSessionPinError(err)
            }
        }
        return prev ?: PinSnapshot(summary?.pinnedAt, summary?.pinScope)
    }

    /**
     * Pins a project (`path != null`) or No project (`path == null`) at [scope]
     * (`PinScope.GLOBAL` or `PinScope.SIDEBAR`), or unpins when [scope] is null.
     * Applies optimistically and rolls back with an error notice if the host refuses.
     * Without `sidebarPins`, never sends `scope` and refuses `"sidebar"`.
     */
    fun pinProject(path: String?, scope: PinScope?): PinSnapshot? {
        val stateNow = _state.value
        val supportsSidebar = stateNow.supportsSidebarPins
        if (scope == PinScope.PROJECT) return null
        if (scope == PinScope.SIDEBAR && !supportsSidebar) return null

        val pinned = scope != null
        val wireScope = if (pinned && supportsSidebar) scope else null
        val nextAt = if (pinned) stateNow.hostNow() else null
        val nextStoredScope = if (pinned) (wireScope ?: PinScope.GLOBAL) else null
        val prev = hostCache.setProjectPin(path, pinnedAt = nextAt, pinScope = nextStoredScope)
        if (prev != null) {
            publishCache()
        }
        this.scope.launch {
            runCatching {
                client.rpcPinProject(
                    path = path,
                    pinned = pinned,
                    scope = wireScope,
                    sidebarPins = supportsSidebar,
                )
                persistLists()
                refreshAll()
            }.onFailure { err ->
                if (prev != null) {
                    hostCache.setProjectPin(path, pinnedAt = prev.pinnedAt, pinScope = prev.pinScope)
                    publishCache()
                }
                reportActionError(err.message)
            }
        }
        return prev
    }

    private fun canUseLocalBotPins(state: HostUiState): Boolean {
        if (state.noProject?.sidebarPins == false && (state.onlineEpoch == null || localBotPins)) return true
        reportActionError(YuyuStrings.tf("Couldn't read %@. Try again.", YuyuStrings.t("Pinned")))
        return false
    }

    /**
     * Pins [botId] at [scope] (`PinScope.GLOBAL` or `PinScope.SIDEBAR`) or unpins when [scope] is null.
     * - With `sidebarPins`: sends `bots.pin` optimistically (with rollback on failure) and drops
     *   any legacy phone-only Bot pin mark.
     * - Without `sidebarPins`: never calls `bots.pin`; rejects `"sidebar"` and stores computer-level
     *   Bot pins in phone-local preferences as before.
     */
    fun pinBot(botId: String, scope: PinScope?): Pair<BotPin?, Boolean>? {
        val stateNow = _state.value
        val supportsSidebar = stateNow.supportsSidebarPins
        if (scope == PinScope.PROJECT) return null
        val prevHostPin = stateNow.botPins[botId]
        val hadLocalPin = app?.isBotLocallyPinned(id, botId) == true

        if (!supportsSidebar) {
            if (scope == PinScope.SIDEBAR || !canUseLocalBotPins(stateNow)) return null
            app?.setBotPinned(id, botId, pinned = scope != null)
            return prevHostPin to hadLocalPin
        }

        val pinned = scope != null
        val nextPin = if (pinned) {
            BotPin(
                pinnedAt = stateNow.hostNow(),
                pinScope = if (scope == PinScope.SIDEBAR) PinScope.SIDEBAR else null,
            )
        } else {
            null
        }
        hostCache.setBotPin(botId, nextPin)
        publishCache()
        if (hadLocalPin) {
            app?.setBotPinned(id, botId, pinned = false)
        }
        this.scope.launch {
            runCatching {
                client.rpcPinBot(
                    botId = botId,
                    pinned = pinned,
                    scope = scope,
                    sidebarPins = true,
                )
                persistLists()
                refreshAll()
            }.onFailure { err ->
                hostCache.setBotPin(botId, prevHostPin)
                publishCache()
                if (hadLocalPin) {
                    app?.setBotPinned(id, botId, pinned = true)
                }
                reportActionError(err.message)
            }
        }
        return prevHostPin to hadLocalPin
    }

    /** Restores a Bot's previous pin state after an Undo action. */
    fun restoreBotPin(botId: String, previousHostPin: BotPin?, hadLocalPin: Boolean) {
        val stateNow = _state.value
        if (!stateNow.supportsSidebarPins) {
            if (!canUseLocalBotPins(stateNow)) return
            app?.setBotPinned(id, botId, pinned = hadLocalPin)
            return
        }
        val restoreScope = when {
            previousHostPin != null -> if (previousHostPin.isGlobal) PinScope.SIDEBAR else PinScope.GLOBAL
            hadLocalPin -> PinScope.GLOBAL
            else -> null
        }
        pinBot(botId, restoreScope)
    }

    fun markSessionUnread(sessionId: String, unread: Boolean) {
        scope.launch {
            runCatching {
                client.markUnread(sessionId, unread)
                refreshAll()
            }.onFailure { reportActionError(it.message) }
        }
    }

    fun renameSession(sessionId: String, title: String) {
        scope.launch {
            runCatching {
                client.rename(sessionId, title.ifBlank { null })
                refreshAll()
            }.onFailure { reportActionError(it.message) }
        }
    }

    // ------------------------------------------------------------------------
    // 远程更新全生命周期控制（与桌面端 #2999 和 iOS HostAdminModel 严格对齐）
    // ------------------------------------------------------------------------

    /** 安排一次异步主机详情与更新状态拉取，用于首连或重启重连后的版本和解。 */
    fun scheduleUpdateAdminRefresh() {
        updateAdminRefreshJob?.cancel()
        updateAdminRefreshJob = scope.launch {
            refreshUpdateAdminState()
        }
    }

    /** Updates the cached host `cloud.enabled` flag in [HostUiState]. */
    fun applyCloudEnabled(enabled: Boolean) {
        _state.update { cur -> if (cur.cloudEnabled == enabled) cur else cur.copy(cloudEnabled = enabled) }
    }

    /** Updates confirmed two-way paired device -> host ID links from `remote.status` / `remote.changed`. */
    fun applyRemoteStatus(status: RemoteAccessStatus) {
        val links = extractPairedDeviceHostIds(status.devices)
        _state.update { cur ->
            if (cur.pairedDeviceHostIds == links) cur else cur.copy(pairedDeviceHostIds = links)
        }
    }

    /** Updates cached host settings (`cloud.enabled`, `general.defaultAgent`, `disabledAgents`, `agentOrder`) in [HostUiState]. */
    fun applyHostSettings(settings: HostSettings, askedAt: Long? = null) {
        val normalizedDefault = settings.general.defaultAgent?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedDefaultUnset = settings.general.defaultAgentUnset?.trim()?.takeIf { it == "last" || it == "ask" }
        val normalizedLastUsed = settings.general.lastUsedAgent?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedDisabled = settings.disabledAgents
            .mapNotNull { it.trim().takeIf { id -> id.isNotEmpty() } }
            .toSet()
        _state.update { cur ->
            if (askedAt != null && cur.settingsRevision != askedAt) cur else cur.copy(
                cloudEnabled = settings.cloudEnabled,
                defaultAgentId = normalizedDefault,
                defaultAgentUnset = normalizedDefaultUnset,
                lastUsedAgentId = normalizedLastUsed,
                newSessionWorkspace = settings.git.newSessionWorkspace,
                disabledAgentIds = normalizedDisabled,
                agentOrder = settings.agentOrder,
                hostSettingsLoaded = true,
                limitPolicy = settings.limitPolicy,
                settingsReadFinished = true,
                settingsReadFailed = false,
                reportsDefaultAgent = settings.reportsDefaultAgent,
                reportsDisabledAgents = settings.reportsDisabledAgents,
                settingsRevision = cur.settingsRevision + 1,
            )
        }
    }

    /** Reject a stale edit without reloading unrelated fields or the agent's drafts. */
    internal suspend fun saveLimitPolicy(
        shown: AgentLimitPolicy,
        agent: String?,
        wait: Boolean?,
        current: () -> Boolean,
    ): Boolean {
        val before = state.value
        val epoch = before.onlineEpoch ?: return false
        val revision = before.settingsRevision
        val login = app?.account?.sessionGeneration
        fun live(): Boolean = state.value.let {
            it.onlineEpoch == epoch && !it.changingAccount && it.accountId == before.accountId &&
                app?.account?.sessionGeneration == login && current() && it.limitPolicy?.matches(shown, agent) == true
        }
        if (!live()) return false
        val fresh = client.hostSettings()
        if (!live()) return false
        val patch = fresh.limitPatch(agent, wait)
        if (patch == null || !fresh.limitPolicy.matches(shown, agent)) {
            applyHostSettings(fresh, revision)
            return false
        }
        currentCoroutineContext().ensureActive()
        if (!live()) return false
        val receipt = client.updateHostSettings(patch)
        if (live()) applyHostSettings(receipt, revision)
        return true
    }

    internal suspend fun saveAntigravityThreshold(next: HostSettings.Harness.AutoCompactThreshold?): HostSettings {
        val revision = state.value.settingsRevision
        val updated = client.updateHostSettings(HostSettingsPatch().autoCompactThreshold("antigravity", next))
        applyHostSettings(updated, revision)
        return updated
    }

    internal suspend fun changeAccount(action: AccountAction, target: AgentStatus?, current: () -> Boolean) {
        check(accountChange.tryLock())
        try {
            fun agentRevision() = synchronized(listRevisionLock) { domainEventRevisions[ListDomain.AGENTS.ordinal] }
            val confirmedAt = agentRevision()
            val before = state.value
            fun here() = isOnline && state.value.connectionEpoch == before.connectionEpoch && current()
            check(here() && before.hostSettingsLoaded)
            _state.update { it.copy(changingAccount = true, settingsRevision = it.settingsRevision + 1) }
            val id = target?.id
            val revision = state.value.settingsRevision
            val fresh = if (target != null) {
                client.agents().singleOrNull { it.id == target.id && it.registered != false }
            } else null
            check(here() && state.value.settingsRevision == revision)
            // Read after the list so another phone's intervening change is part of this patch.
            val settings = client.hostSettings()
            check(here() && state.value.settingsRevision == revision)
            // A list captured before an agent.status or agent.removed event can still match the old login.
            if (target != null && (agentRevision() != confirmedAt || fresh == null || !target.sameRegistration(fresh))) {
                throw AccountConfirmationChanged()
            }
            val reportsUnset = settings.general.defaultAgentUnset?.trim()?.let { it == "last" || it == "ask" } == true
            val reply = when (action) {
                AccountAction.Default -> {
                    check(settings.reportsDefaultAgent && settings.reportsDisabledAgents)
                    check(fresh == null || fresh.eligibleForDefault(settings.disabledAgents.toSet()))
                    val unset = if (id == null && reportsUnset) "ask" else null
                    client.updateHostSettings(HostSettingsPatch().defaultAgent(id, unset = unset))
                }
                AccountAction.LastUsed -> {
                    check(settings.reportsDefaultAgent && settings.reportsDisabledAgents && id == null && reportsUnset)
                    client.updateHostSettings(HostSettingsPatch().defaultAgent(null, unset = "last"))
                }
                AccountAction.Enable, AccountAction.Disable -> {
                    check(settings.reportsDisabledAgents && id != null)
                    val others = settings.disabledAgents.filterNot { it == id }
                    val next = if (action == AccountAction.Enable) others else others + id
                    try {
                        client.updateHostSettings(HostSettingsPatch().disabledAgents(next), disabledAgentIds = listOf(id))
                    } catch (error: HostRpcException) {
                        if (error.code != "stale") throw error
                        refreshIfIdle()
                        throw AccountConfirmationChanged()
                    }
                }
                AccountAction.Remove -> {
                    check(settings.reportsDisabledAgents)
                    val login = target?.sessionLoginId() ?: throw AccountConfirmationChanged()
                    try {
                        client.removeAgent(requireNotNull(id), trash = false, expectedLoginId = login)
                    } catch (error: HostRpcException) {
                        if (error.code == "stale" || error.code == "invalid_params") {
                            refreshIfIdle()
                            throw AccountConfirmationChanged()
                        }
                        throw error
                    }
                    client.hostSettings()
                }
            }
            check(here())
            applyHostSettings(reply, revision)
            val actual = state.value
            when (action) {
                AccountAction.Default -> check(
                    actual.reportsDefaultAgent &&
                        actual.defaultAgentId == id &&
                        (id != null || actual.defaultAgentUnset != "last"),
                )
                AccountAction.LastUsed -> check(
                    actual.reportsDefaultAgent &&
                        actual.defaultAgentId == null &&
                        actual.defaultAgentUnset == "last",
                )
                AccountAction.Enable, AccountAction.Disable -> check(actual.reportsDisabledAgents &&
                    (requireNotNull(id) in actual.disabledAgentIds) == (action == AccountAction.Disable))
                AccountAction.Remove -> check(actual.reportsDisabledAgents && actual.defaultAgentId != id &&
                    (!settings.reportsDefaultAgent || actual.reportsDefaultAgent) && requireNotNull(id) !in actual.disabledAgentIds)
            }
            if (action != AccountAction.Default && action != AccountAction.LastUsed) {
                refreshAll()
                val remaining = client.agents().firstOrNull { it.id == id && it.registered != false }
                check(here())
                if (action == AccountAction.Remove) check(remaining == null)
                else check(remaining != null && (remaining.disabled == true) == (action == AccountAction.Disable))
            }
        } finally {
            _state.update { it.copy(changingAccount = false) }
            accountChange.unlock()
        }
    }

    /** Updates the cached host diagnostics status in [HostUiState]. */
    fun applyDiagnosticsStatus(status: HostDiagnosticsStatus) {
        _state.update { cur -> cur.copy(diagnosticsStatus = status) }
    }

    /** Refreshes cached host settings (`cloud.enabled`, `general.defaultAgent`, `disabledAgents`, `agentOrder`) from `settings.get`. */
    suspend fun refreshHostSettings(): HostSettings? {
        if (!isOnline || state.value.changingAccount) return null
        val askedAt = state.value.settingsRevision
        val settings = try {
            client.hostSettings()
        } catch (error: Exception) {
            if (error is kotlinx.coroutines.CancellationException) throw error
            val code = (error as? com.anzhiyu.yuyucode.kit.core.HostRpcException)?.code
            val unsupported = code == "unknown_method" || code == "method_not_found" || code == "not_implemented"
            _state.update {
                if (!isOnline || it.settingsRevision != askedAt || it.hostSettingsLoaded) it
                else it.copy(settingsReadFinished = true, settingsReadFailed = !unsupported)
            }
            return null
        }
        if (state.value.settingsRevision != askedAt || !isOnline) return null
        applyHostSettings(settings, askedAt)
        return settings
    }

    /** Refreshes the host's `cloud.enabled` setting from `settings.get`. */
    suspend fun refreshCloudEnabled(): Boolean {
        return refreshHostSettings()?.cloudEnabled ?: _state.value.cloudEnabled
    }

    /** Refreshes plugin `@` mention & link-card declarations from `plugins.refs` (ignored on older hosts). */
    suspend fun refreshPluginRefs(): List<PluginRefSource> {
        if (!isOnline) return _state.value.pluginRefSources
        val refs = runCatching { client.pluginRefs() }.getOrNull() ?: return _state.value.pluginRefSources
        _state.update { cur -> if (cur.pluginRefSources == refs) cur else cur.copy(pluginRefSources = refs) }
        return refs
    }

    /** 刷新主机插件与用户目录提供的 Kettu 斜杠命令（旧宿主不支持时静默忽略）。 */
    suspend fun refreshYuyuCommands(): List<YuyuCommand> {
        if (!isOnline) return _state.value.kettuCommands
        val commands = runCatching { client.kettuCommands() }.getOrNull() ?: return _state.value.kettuCommands
        _state.update { cur -> if (cur.kettuCommands == commands) cur else cur.copy(kettuCommands = commands) }
        return commands
    }

    /** Returns the cached open desktop browser tabs for [sessionId]. */
    fun browserTabs(sessionId: String): List<SessionBrowserTab> = browserTabsTracker.tabs(sessionId)

    /** Ensures open browser tabs for [sessionId] have been fetched at least once on the current connection. */
    fun ensureBrowserTabs(sessionId: String) {
        if (!isOnline || !browserTabsTracker.isSupported || browserTabsTracker.isLoaded(sessionId)) return
        refreshBrowserTabs(sessionId)
    }

    /** Refreshes open desktop browser tabs for [sessionId] via `browser.tabs`, degrading silently on older hosts. */
    fun refreshBrowserTabs(sessionId: String) {
        if (!isOnline) return
        val token = browserTabsTracker.beginFetch(sessionId) ?: return
        scope.launch {
            try {
                val tabs = client.browserTabs(sessionId)
                if (browserTabsTracker.applyFetchSuccess(sessionId, token, tabs)) {
                    _state.update { it.copy(browserTabsBySession = browserTabsTracker.snapshot()) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (err: Throwable) {
                browserTabsTracker.applyFetchFailure(token, err)
                if (!browserTabsTracker.isSupported) {
                    _state.update { it.copy(browserTabsBySession = emptyMap()) }
                }
            }
        }
    }

    /** Cached lookup of a GitHub PR or Issue URL via `git.issue`, avoiding repeated RPCs while editing. */
    suspend fun lookupGitHubIssue(url: String): IssueLookup? {
        val key = url.trim().lowercase()
        synchronized(gitHubIssueCache) {
            gitHubIssueCache[key]?.let { return it }
        }
        if (!isOnline) return null
        val fetched = runCatching { client.issue(url) }.getOrNull() ?: return null
        synchronized(gitHubIssueCache) {
            if (gitHubIssueCache.size >= 120) {
                val oldest = gitHubIssueCache.keys.firstOrNull()
                if (oldest != null) gitHubIssueCache.remove(oldest)
            }
            gitHubIssueCache[key] = fetched
        }
        return fetched
    }

    /** 并发读取 `host.info` 与 `updates.status`，并对跨断连重启会话执行版本升级和解。 */
    suspend fun refreshUpdateAdminState() {
        val (details, _, remoteStatus) = coroutineScope {
            val detailsDeferred = async { runCatching { client.hostDetails() }.getOrNull() }
            val settingsDeferred = async { refreshHostSettings() }
            val remoteStatusDeferred = async { runCatching { client.remoteStatus() }.getOrNull() }
            Triple(detailsDeferred.await(), settingsDeferred.await(), remoteStatusDeferred.await())
        }
        if (remoteStatus != null) {
            applyRemoteStatus(remoteStatus)
        }
        if (details != null) {
            _state.update { cur ->
                cur.copy(
                    hostDetails = details,
                    version = details.version.takeIf { it.isNotBlank() } ?: cur.version,
                )
            }
        }
        runCatching { refreshPluginRefs() }
        runCatching { refreshYuyuCommands() }
        val supportsUpdates = details?.updates ?: _state.value.hostDetails?.updates ?: true
        val latest = if (supportsUpdates) {
            runCatching { client.updateStatus() }.getOrNull()
        } else {
            null
        }
        val detailsVersion = details?.version?.takeIf { it.isNotBlank() } ?: _state.value.version
        updateTrackerState { tracker ->
            tracker.reconciledAfterReconnect(
                detailsVersion = detailsVersion,
                status = latest,
                nowMs = nowMs(),
            )
        }
        if (latest != null) {
            onUpdateStatusChanged?.invoke(latest)
        }
    }

    /** 主动拉取一次主机更新状态并应用到状态机。 */
    suspend fun refreshUpdateStatus(): Result<HostUpdateStatus?> {
        if (!isOnline) return Result.success(_state.value.updateStatus)
        val details = runCatching { client.hostDetails() }.getOrNull()
        if (details != null) {
            _state.update { cur ->
                cur.copy(
                    hostDetails = details,
                    version = details.version.takeIf { it.isNotBlank() } ?: cur.version,
                )
            }
            if (!details.updates) {
                updateTrackerState { it.reconciledAfterReconnect(details.version, null, nowMs()) }
                return Result.success(null)
            }
        }
        return runCatching {
            val status = client.updateStatus()
            applyUpdateStatus(status)
            status
        }
    }

    /** 主动检查 Kettu 新版本并同步最新状态。 */
    suspend fun checkForUpdate(): Result<HostUpdateStatus> {
        updateTrackerState { it.dismissCompletedUpdate() }
        return runCatching {
            val status = client.checkForUpdate()
            applyUpdateStatus(status)
            status
        }
    }

    /** 触发下载更新，点击瞬间进入提交态，并在 RPC 返回时应用同步状态（兼容旧主机返回 null）。 */
    suspend fun downloadUpdate(): Result<HostUpdateStatus?> {
        updateTrackerState { it.beginAction(HostUpdateTracker.PendingAction.Downloading) }
        return try {
            val returned = client.downloadUpdate()
            updateTrackerState { it.finishAction(returnedStatus = returned, nowMs = nowMs()) }
            Result.success(returned)
        } catch (e: CancellationException) {
            updateTrackerState { it.failAction() }
            throw e
        } catch (e: Throwable) {
            updateTrackerState { it.failAction() }
            Result.failure(e)
        }
    }

    /** 仅预下载更新包、不自动重启；若另一端已开始下载导致冲突，同步主机当前状态展示。 */
    suspend fun downloadUpdateOnly(): Result<HostUpdateStatus?> {
        updateTrackerState { it.beginAction(HostUpdateTracker.PendingAction.Downloading) }
        return try {
            val returned = client.downloadUpdateOnly()
            updateTrackerState { it.finishAction(returnedStatus = returned, nowMs = nowMs()) }
            Result.success(returned)
        } catch (e: CancellationException) {
            updateTrackerState { it.failAction() }
            throw e
        } catch (e: HostRpcException) {
            updateTrackerState { it.failAction() }
            if (e.code == "conflict") {
                val latest = runCatching { client.updateStatus() }.getOrNull()
                if (latest != null) {
                    applyUpdateStatus(latest)
                    val phase = latest.effectivePhase
                    if (latest.state is HostUpdateStatus.State.Downloading ||
                        latest.state is HostUpdateStatus.State.Ready ||
                        phase == HostUpdateStatus.Phase.Downloading ||
                        phase == HostUpdateStatus.Phase.Moving ||
                        phase == HostUpdateStatus.Phase.Accepted ||
                        phase == HostUpdateStatus.Phase.Ready ||
                        phase == HostUpdateStatus.Phase.WaitingForIdle ||
                        phase == HostUpdateStatus.Phase.AwaitingConfirmation ||
                        phase == HostUpdateStatus.Phase.AwaitingHostConfirmation ||
                        phase == HostUpdateStatus.Phase.Restarting
                    ) {
                        return Result.success(latest)
                    }
                }
            }
            Result.failure(e)
        } catch (e: Throwable) {
            updateTrackerState { it.failAction() }
            Result.failure(e)
        }
    }

    /** 触发重启以安装已就绪更新；若主机在应答前退出安装，自动进入重启重连等待而非报错。 */
    suspend fun restartToUpdate(): Result<HostUpdateStatus?> {
        val expectLegacyRestart = !_state.value.supportsRemoteUpdateFlow
        updateTrackerState { it.beginAction(HostUpdateTracker.PendingAction.Restarting) }
        return try {
            val returned = client.restartToUpdate()
            updateTrackerState {
                it.finishAction(
                    returnedStatus = returned,
                    expectedRestart = expectLegacyRestart,
                    nowMs = nowMs(),
                )
            }
            Result.success(returned)
        } catch (e: CancellationException) {
            updateTrackerState { it.failAction() }
            throw e
        } catch (e: HostRpcException) {
            if (isExpectedRestartDisconnect(e)) {
                val now = nowMs()
                updateTrackerState {
                    it.finishAction(returnedStatus = null, expectedRestart = true, nowMs = now)
                        .connectionChanged(connected = false, nowMs = now)
                }
                Result.success(null)
            } else {
                updateTrackerState { it.failAction() }
                Result.failure(e)
            }
        } catch (e: Throwable) {
            updateTrackerState { it.failAction() }
            Result.failure(e)
        }
    }

    /** 响应主机更新时机确认（立即重启 / 空闲后重启 / 取消），并发冲突时自动拉取最新状态对齐。 */
    suspend fun confirmUpdate(
        requestId: String,
        action: UpdateConfirmationAction,
    ): Result<HostUpdateStatus?> {
        updateTrackerState { it.beginAction(HostUpdateTracker.PendingAction.Confirming(action)) }
        return try {
            val returned = client.confirmUpdate(requestId, action)
            updateTrackerState {
                it.finishAction(
                    returnedStatus = returned,
                    expectedRestart = action == UpdateConfirmationAction.NOW,
                    nowMs = nowMs(),
                )
            }
            Result.success(returned)
        } catch (e: CancellationException) {
            updateTrackerState { it.failAction() }
            throw e
        } catch (e: HostRpcException) {
            when {
                e.code == "conflict" -> {
                    // 另一端（如桌面弹窗）刚先回答了同一条确认请求：静默拉取最新状态以解除旧卡片。
                    updateTrackerState { it.failAction() }
                    val latest = runCatching { client.updateStatus() }.getOrNull()
                    if (latest != null) applyUpdateStatus(latest)
                    Result.success(latest)
                }
                action == UpdateConfirmationAction.NOW && isExpectedRestartDisconnect(e) -> {
                    val now = nowMs()
                    updateTrackerState {
                        it.finishAction(returnedStatus = null, expectedRestart = true, nowMs = now)
                            .connectionChanged(connected = false, nowMs = now)
                    }
                    Result.success(null)
                }
                else -> {
                    updateTrackerState { it.failAction() }
                    Result.failure(e)
                }
            }
        } catch (e: Throwable) {
            updateTrackerState { it.failAction() }
            Result.failure(e)
        }
    }

    /** 取消正在进行的下载、待确认请求或空闲等待重启，并同步返回的最新状态。 */
    suspend fun cancelUpdate(): Result<HostUpdateStatus?> {
        updateTrackerState { it.beginAction(HostUpdateTracker.PendingAction.Cancelling) }
        return try {
            val returned = client.cancelUpdate()
            updateTrackerState { it.finishAction(returnedStatus = returned, nowMs = nowMs()) }
            Result.success(returned)
        } catch (e: CancellationException) {
            updateTrackerState { it.failAction() }
            throw e
        } catch (e: Throwable) {
            updateTrackerState { it.failAction() }
            Result.failure(e)
        }
    }

    /** 推迟当前版本的更新提醒。 */
    suspend fun dismissUpdate(): Result<Unit> = runCatching {
        client.dismissUpdate()
        refreshUpdateStatus()
        Unit
    }

    /** 关闭升级成功后的一次性完成提示横幅。 */
    fun dismissCompletedUpdate() {
        updateTrackerState { it.dismissCompletedUpdate() }
    }

    private fun applyUpdateStatus(status: HostUpdateStatus) {
        updateTrackerState { it.apply(status = status, nowMs = nowMs()) }
        onUpdateStatusChanged?.invoke(status)
    }

    private fun updateTrackerState(transform: (HostUpdateTracker) -> HostUpdateTracker) {
        _state.update { cur ->
            val nextTracker = transform(cur.updateTracker)
            val status = nextTracker.status
            val readyVer = when (val st = status?.state) {
                is HostUpdateStatus.State.Ready -> st.version.takeIf { it.isNotEmpty() && status.dismissed != it }
                else -> null
            }
            val nextVersion = status?.current?.takeIf { it.isNotBlank() } ?: cur.version
            cur.copy(
                updateTracker = nextTracker,
                updateReadyVersion = readyVer,
                version = nextVersion,
            )
        }
    }

    /** Returns the versioned cache key (`file@updatedAt`) for the picture of a Bot's uploaded or pack avatar. */
    internal fun botAvatarVersionKey(botId: String, file: String): String {
        val cleanFile = file.trim()
        if (cleanFile.isEmpty()) return ""
        val bot = _state.value.bots.firstOrNull { it.id == botId } ?: hostCache.bots[botId]
        return botAvatarVersionKey(cleanFile, bot?.updatedAt ?: 0.0)
    }

    private fun botAvatarSnapshotKey(bot: BotView): String? {
        val file = bot.avatar.imageFile ?: return null
        return botAvatarVersionKey(file, bot.updatedAt)
    }

    /** Whether both avatars show the same picture, so nothing has to be read again. */
    private fun isSamePicture(previous: BotAvatar?, next: BotAvatar): Boolean = when (next) {
        is BotAvatar.Image -> previous is BotAvatar.Image && previous.file == next.file
        // The computer copies every pack avatar to the same file name, so the avatar itself has to match.
        is BotAvatar.Pack -> previous == next
        is BotAvatar.Preset, is BotAvatar.Monogram, is BotAvatar.Unknown -> false
    }

    private fun evictCachedBotAvatar(botId: String) {
        invalidateBotAvatarCache(botId)
        evictDecodedBotAvatar(botId)
    }

    private fun evictDecodedBotAvatar(botId: String) {
        locallySyncedBotAvatarVersions.remove(botId)
        BotAvatarRegistry.evictBot(id, botId)
    }

    private fun triggerBotAvatarRevalidate(botId: String, versionKey: String) {
        scope.launch {
            BotAvatarRegistry.revalidate(this@HostModel, botId, versionKey)
        }
    }

    private fun reconcileSingleBotAvatar(previous: BotView?, next: BotView) {
        val nextKey = botAvatarSnapshotKey(next)
        if (nextKey == null) {
            if (previous?.avatar?.imageFile != null) invalidateBotAvatarCache(next.id)
            evictDecodedBotAvatar(next.id)
            return
        }
        if (locallySyncedBotAvatarVersions[next.id] == nextKey) {
            return
        }
        val prevKey = previous?.let(::botAvatarSnapshotKey)
        val switchedIntoImage = previous != null && prevKey == null
        val versionAdvanced = prevKey != null && prevKey != nextKey
        val avatarPayloadChanged = previous != null && previous.avatar != next.avatar
        if (switchedIntoImage || versionAdvanced || avatarPayloadChanged) {
            invalidateBotAvatarIfChanged(previous, next)
            val file = next.avatar.imageFile
            if (file != null && BotAvatar.isNamedByContent(file) && previous?.avatar?.imageFile == file &&
                prevKey != null && BotAvatarRegistry.store.peek(BotAvatarRegistry.ownerKey(id, next.id), prevKey) != null &&
                BotAvatarRegistry.retagVersion(id, next.id, nextKey)
            ) return
            triggerBotAvatarRevalidate(next.id, nextKey)
        }
    }

    private fun reconcileBotListAvatars(
        previousBots: Map<String, BotView>,
        currentBots: Map<String, BotView>,
    ) {
        for (botId in previousBots.keys) {
            if (botId !in currentBots) {
                evictCachedBotAvatar(botId)
            }
        }
        for ((botId, nextBot) in currentBots) {
            reconcileSingleBotAvatar(previousBots[botId], nextBot)
        }
    }

    /** Reads the picture of a Bot's avatar from the host, distinguishing missing vs unreachable errors. */
    internal suspend fun readBotAvatarResult(botId: String): BotAvatarFetchResult {
        if (!isOnline) return BotAvatarFetchResult.Unreachable
        val dataUrl = try {
            client.readBotAvatar(botId)
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Throwable) {
            return BotAvatarFetchResult.Unreachable
        }
        if (dataUrl.isNullOrBlank()) return BotAvatarFetchResult.Missing
        val bytes = extractBotAvatarDataUrlBytes(dataUrl) ?: return BotAvatarFetchResult.Missing
        return BotAvatarFetchResult.Bytes(bytes)
    }

    internal fun botAvatarVersion(botId: String): Int = _botAvatarVersions.value[botId] ?: 0

    private fun botAvatarCacheKey(botId: String, file: String): String = "$botId:$file"

    private fun markFixedBotAvatarsStale() {
        for (key in botAvatarCache.keys) {
            val sep = key.indexOf(':')
            if (sep <= 0) continue
            val file = key.substring(sep + 1)
            if (!BotAvatar.isNamedByContent(file)) {
                staleBotAvatars.add(key)
            }
        }
        // The decoded photo may already be on screen from disk. Keep it while checking a fixed name.
        for (bot in hostCache.bots.values) {
            val file = bot.avatar.imageFile ?: continue
            if (BotAvatar.isNamedByContent(file)) continue
            val versionKey = botAvatarSnapshotKey(bot) ?: continue
            val owner = BotAvatarRegistry.ownerKey(id, bot.id)
            if (BotAvatarRegistry.store.peek(owner, versionKey) != null) {
                triggerBotAvatarRevalidate(bot.id, versionKey)
            }
        }
    }

    private fun invalidateBotAvatarCache(botId: String, keeping: BotAvatar? = null) {
        val prefix = "$botId:"
        val files = keeping?.assetFiles.orEmpty()
        val keptKeys = files.mapTo(HashSet(files.size)) { botAvatarCacheKey(botId, it) }
        botAvatarCache.keys.removeAll { it.startsWith(prefix) && it !in keptKeys }
        staleBotAvatars.removeAll { it.startsWith(prefix) }
        for (file in files) {
            if (!BotAvatar.isNamedByContent(file)) {
                staleBotAvatars.add(botAvatarCacheKey(botId, file))
            }
        }
        botAvatarGenerations.merge(botId, 1, Int::plus)
        _botAvatarVersions.update { cur -> cur + (botId to ((cur[botId] ?: 0) + 1)) }
        deviceCache?.removeAvatars(botId, id, except = files)
    }

    private fun invalidateBotAvatarIfChanged(previous: BotView?, incoming: BotView) {
        if (previous == null) return
        val changed = previous.avatar != incoming.avatar
        // A file not named by its content may hold another picture whenever the Bot changes.
        val mayHaveChanged = previous.updatedAt != incoming.updatedAt &&
            incoming.avatar.assetFiles.any { !BotAvatar.isNamedByContent(it) }
        if (changed || mayHaveChanged) {
            invalidateBotAvatarCache(incoming.id, keeping = incoming.avatar)
        }
    }

    private fun clearAllBotAvatars() {
        val botIds = HashSet<String>()
        for (key in botAvatarCache.keys) {
            val sep = key.indexOf(':')
            if (sep > 0) botIds.add(key.substring(0, sep))
        }
        botAvatarCache.clear()
        staleBotAvatars.clear()
        for (botId in botIds) {
            botAvatarGenerations.merge(botId, 1, Int::plus)
        }
        if (botIds.isNotEmpty()) {
            _botAvatarVersions.update { cur -> cur + botIds.associateWith { (cur[it] ?: 0) + 1 } }
        }
    }

    /**
     * The Bot's picture this device has now, for the first frame that shows it: the one in memory,
     * else its copy on disk. Corrupt or mismatched files are ignored so startup continues normally.
     */
    fun cachedBotAvatarDataUrl(botId: String, file: String): String? {
        if (file.isBlank()) return null
        val key = botAvatarCacheKey(botId, file)
        botAvatarCache[key]?.let { return it }
        val stored = deviceCache?.avatar(file, botId, id) ?: return null
        val dataUrl = runCatching { stored.toString(Charsets.UTF_8) }.getOrNull() ?: return null
        val rawBytes = BotAvatar.decodeDataUrlBytes(dataUrl) ?: return null
        if (!BotAvatar.isContent(rawBytes, file)) return null
        botAvatarCache[key] = dataUrl
        if (!BotAvatar.isNamedByContent(file)) {
            staleBotAvatars.add(key)
        }
        return dataUrl
    }

    /**
     * Reads a Bot's uploaded or pack avatar image via `bots.readAvatar` unless the copy kept here
     * is known to match, and saves it for future launches. Returns null while the computer is
     * offline; content-named files are only kept when the payload SHA-256 matches the name.
     */
    suspend fun loadBotAvatarDataUrl(botId: String, file: String): String? {
        if (file.isBlank()) return null
        val key = botAvatarCacheKey(botId, file)
        val cached = cachedBotAvatarDataUrl(botId, file)
        if (cached != null && key !in staleBotAvatars) return cached
        if (!isOnline) return null
        // The same Bot is often on screen several times: the others wait for the first read.
        return botAvatarReads.getOrPut(key) { Mutex() }.withLock {
            val afterLock = cachedBotAvatarDataUrl(botId, file)
            if (afterLock != null && key !in staleBotAvatars) return@withLock afterLock
            if (!isOnline) return@withLock null
            val generation = botAvatarGenerations[botId] ?: 0
            val url = try {
                client.readBotAvatar(botId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }?.takeIf { it.isNotBlank() } ?: return@withLock null
            if (!savesCache || (botAvatarGenerations[botId] ?: 0) != generation) return@withLock null
            val rawBytes = BotAvatar.decodeDataUrlBytes(url) ?: return@withLock null
            // Another picture than the name's still shows, but is not kept under it.
            if (BotAvatar.isContent(rawBytes, file)) {
                botAvatarCache[key] = url
                staleBotAvatars.remove(key)
                deviceCache?.saveAvatar(url.toByteArray(Charsets.UTF_8), file, botId, id)
            }
            url
        }
    }

    /** Refreshes cached agent configuration options from the host when online. */
    suspend fun refreshAgentOptions(): Result<List<AgentOptions>> =
        runCatching {
            val options = client.agentOptions()
            hostCache.loadAgentOptions(options)
            publishCache()
            persistLists()
            options
        }

    /** Creates a new Bot on this host and updates cached state immediately. */
    suspend fun createBot(draft: BotDraft): Result<BotView> =
        runCatching {
            val created = client.createBot(draft)
            hostCache.applyBotAnswer(created)
            publishCache()
            persistLists()
            created
        }

    /** Updates an existing Bot on this host and updates cached state immediately. */
    suspend fun updateBot(botId: String, changes: BotChanges): Result<BotView> {
        if ((changes.work != null || changes.clearWork) && !_state.value.supportsBotWorkSpend) {
            return Result.failure(HostRpcException("unsupported", "Host does not support Bot work model"))
        }
        return runCatching {
            val previousBot = hostCache.bots[botId]
            val updated = client.updateBot(botId, changes)
            if (changes.avatar != null) {
                invalidateBotAvatarCache(botId, keeping = updated.avatar)
            } else {
                invalidateBotAvatarIfChanged(previousBot, updated)
            }
            val updatedKey = botAvatarSnapshotKey(updated)
            if (changes.avatar != null && changes.avatar !is BotAvatar.Image) {
                evictDecodedBotAvatar(botId)
            } else if (updatedKey != null) {
                val samePicture = isSamePicture(previousBot?.avatar, updated.avatar)
                if (changes.avatar is BotAvatar.Image || (changes.avatar == null && samePicture)) {
                    locallySyncedBotAvatarVersions[botId] = updatedKey
                    BotAvatarRegistry.retagVersion(id, botId, updatedKey)
                }
            }
            hostCache.applyBotAnswer(updated)
            publishCache()
            persistLists()
            updated
        }
    }

    /** Fetches daily spend for a Bot (`bots.spend`); returns null without sending when unsupported. */
    suspend fun botSpend(botId: String, from: Long, to: Long): Result<BotSpend?> {
        if (!_state.value.supportsBotWorkSpend) return Result.success(null)
        return runCatchingActive { client.botSpend(botId, from, to) }
    }

    /** Deletes a Bot on this host, removes it from cache immediately, and refreshes sessions. */
    suspend fun deleteBot(botId: String, keepSessions: Boolean = true): Result<Unit> =
        runCatchingActive {
            val removedSessions = if (keepSessions) {
                emptySet()
            } else {
                buildSet {
                    hostCache.bots[botId]?.allChats.orEmpty()
                        .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                        .forEach(::add)
                    hostCache.summaries.values
                        .filter { it.bot?.botId == botId }
                        .forEach { add(it.id) }
                    hostCache.botRequests.values
                        .filter { it.botId == botId && (it.targetHostId == null || it.targetHostId == id) }
                        .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
                        .forEach(::add)
                }
            }
            client.deleteBot(botId, keepSessions = keepSessions)
            _state.value.bots.firstOrNull { it.id == botId }?.allChats?.forEach { forgetBotComposer(botId, it.id) }
            app?.botRename?.clearBot(this@HostModel, botId)
            evictCachedBotAvatar(botId)
            botSpendPolls.clearBot(botId)
            hostCache.apply(HostEventMessage.BotRemoved(botId))
            if (removedSessions.isNotEmpty()) {
                for (sid in removedSessions) {
                    hostCache.apply(HostEventMessage.SessionRemoved(sid))
                    removeSessionModel(sid)
                    sessionOutputsCache.remove(sid)
                    shownSessionIds.remove(sid)
                    app?.notifications?.cancelForSession(id, sid)
                }
                syncCacheGuardSnapshot()
                discardSessionDrafts(removedSessions)
                forgetDeletedSessionPictures(removedSessions)
            }
            app?.onHostBotRemoved(id, botId)
            publishCache()
            persistLists()
            scheduleRefresh()
        }

    /** Refreshes available local and paired computer project targets (`bots.listTargets`). */
    suspend fun refreshBotTargets(botId: String? = null): Result<List<BotHostTarget>> =
        runCatching {
            val targets = client.botTargets(botId)
            if (botId.isNullOrBlank()) {
                _state.update { it.copy(botTargets = targets) }
            }
            targets
        }

    /** Sends a prompt (and optional attachment content blocks / start overrides) to a Bot's isolated main conversation. */
    suspend fun sendBotMain(
        botId: String,
        text: String,
        content: List<UserContent>? = null,
        start: BotChatStart? = null,
    ): Result<BotSendMainResult> =
        runCatching {
            val result = client.sendBotMain(botId = botId, text = text, content = content, start = start)
            hostCache.applyBotAnswer(result.bot)
            publishCache()
            persistLists()
            result
        }

    /** Hands off a prompt from a regular session to a Bot (`bots.handoff`). */
    suspend fun handoffToBot(
        botId: String,
        sessionId: String,
        text: String,
        contextSummary: String? = null,
        requestId: String? = null,
    ): Result<BotHandoffResult> =
        runCatching {
            client.handoffToBot(
                botId = botId,
                sessionId = sessionId,
                text = text,
                contextSummary = contextSummary,
                requestId = requestId,
            )
        }.onFailure { err ->
            if (err is CancellationException) throw err
        }

    /** Pauses or resumes a Bot on this host and updates cached state immediately. */
    fun setBotPaused(botId: String, paused: Boolean) {
        scope.launch {
            runCatching {
                val updated = client.setBotPaused(botId, paused)
                hostCache.applyBotAnswer(updated)
                publishCache()
                persistLists()
            }.onFailure { reportActionError(it.message) }
        }
    }

    /** Sets or clears the default Personal Agent Bot and optional routing mode (`bots.setPersonal`). */
    suspend fun setPersonalBot(
        botId: String?,
        routingMode: BotRoutingMode? = null,
    ): Result<BotPersonalState> = runCatching {
        if (!_state.value.supportsPersonalAgent) {
            throw IllegalStateException("Personal Assistant is not supported on this computer.")
        }
        val state = client.setPersonalBot(botId, routingMode)
        hostCache.updatePersonalBot(state.personalBotId, state.routingMode)
        publishCache()
        persistLists()
        state
    }.onFailure { err ->
        if (err is CancellationException) throw err
    }

    /** Reassigns a Bot work request or handoff to another Bot or self work (`bots.reassign`). */
    suspend fun reassignBotWork(params: BotReassignParams): Result<BotReassignResult> = runCatching {
        if (!_state.value.supportsPersonalAgent) {
            throw IllegalStateException("Personal Assistant is not supported on this computer.")
        }
        val result = client.reassignBotWork(params)
        result.request?.let { hostCache.apply(HostEventMessage.BotRequestUpdated(it)) }
        publishCache()
        runCatching { refreshBots() }
        result
    }.onFailure { err ->
        if (err is CancellationException) throw err
    }

    /** Detaches a Bot work session into a regular user project session (D9). */
    fun detachBotSession(sessionId: String, onSuccess: (() -> Unit)? = null) {
        scope.launch {
            runCatching {
                client.detachBotSession(sessionId)
                refreshAll()
                onSuccess?.invoke()
            }.onFailure { reportActionError(it.message) }
        }
    }

    private fun botRequestError(error: Throwable): String? =
        if (_state.value.supportsPersonalAgent) {
            com.anzhiyu.yuyucode.android.ui.bots.localizePersonalAgentError(error, YuyuStrings.t("Action failed"))
        } else {
            error.message
        }

    private val retryingBotRequests: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /**
     * Retries an offline pending or failed Bot dispatch request, or resumes one a restart interrupted.
     * A second tap while the first is on its way does nothing: the computer would refuse it.
     */
    fun retryPendingBotRequest(requestId: String) {
        if (!retryingBotRequests.add(requestId)) return
        scope.launch {
            runCatching {
                val routineId = _state.value.botRequests.firstOrNull { it.id == requestId }?.interruptedRoutineId
                if (routineId != null) {
                    client.runNow(routineId)
                    return@runCatching
                }
                val updated = client.retryPendingBotRequest(requestId)
                hostCache.apply(HostEventMessage.BotRequestUpdated(updated))
                publishCache()
                persistLists()
            }.onFailure { reportActionError(botRequestError(it)) }
        }.invokeOnCompletion { retryingBotRequests.remove(requestId) }
    }

    /** Cancels an active or pending Bot dispatch request. */
    fun cancelBotRequest(requestId: String) {
        scope.launch {
            runCatching {
                val updated = client.cancelBotRequest(requestId)
                hostCache.apply(HostEventMessage.BotRequestUpdated(updated))
                publishCache()
                persistLists()
            }.onFailure { reportActionError(botRequestError(it)) }
        }
    }

    /** Archives all completed Bot dispatch requests for a Bot. */
    fun archiveDoneBotRequests(botId: String, onDone: ((Int) -> Unit)? = null) {
        scope.launch {
            runCatching {
                val archived = client.archiveDoneBotRequests(botId)
                refreshAll()
                onDone?.invoke(archived)
            }.onFailure { reportActionError(it.message) }
        }
    }

    /** Refreshes the list of installed plugin Bot channels from the host. */
    suspend fun refreshBotChannels(): Result<List<BotChannelView>> =
        runCatching {
            val channels = client.botChannelsList()
            hostCache.apply(HostEventMessage.BotChannelsChanged(channels))
            publishCache()
            persistLists()
            channels
        }

    /** Updates host-level shared config for an installed plugin Bot channel. */
    suspend fun configureBotChannel(
        channelKey: String,
        enabled: Boolean? = null,
        defaultBotId: String? = null,
        clearDefaultBotId: Boolean = false,
        ownerIds: List<String>? = null,
        allowGroupMention: Boolean? = null,
        allowedChatIds: List<String>? = null,
    ): Result<BotChannelView> =
        runCatching {
            val updated = client.configureBotChannel(
                channelKey = channelKey,
                enabled = enabled,
                defaultBotId = defaultBotId,
                clearDefaultBotId = clearDefaultBotId,
                ownerIds = ownerIds,
                allowGroupMention = allowGroupMention,
                allowedChatIds = allowedChatIds,
            )
            hostCache.upsertBotChannel(updated)
            publishCache()
            persistLists()
            updated
        }

    /** Updates a single Bot's binding (`enabled`, `replyMode`, `scope`) for a plugin channel. */
    suspend fun bindBotChannel(
        botId: String,
        channelKey: String,
        binding: BotChannelBinding,
    ): Result<BotView> =
        runCatching {
            val updated = client.bindBotChannel(botId, channelKey, binding)
            hostCache.applyBotAnswer(updated)
            publishCache()
            persistLists()
            updated
        }

    /** Runs the plugin's `botChannel.test` hook to validate configured credentials. */
    suspend fun testBotChannel(
        channelKey: String,
        botId: String? = null,
    ): Result<BotChannelTestResult> =
        runCatching { client.testBotChannel(channelKey, botId = botId) }

    /** Generates a 6-digit `/pair <code>` token (pass [botId] for 1:1 external channels). */
    suspend fun startBotChannelPairing(
        channelKey: String,
        botId: String? = null,
    ): Result<BotPairingCode> =
        runCatching {
            val code = client.startBotChannelPairing(channelKey, botId = botId)
            if (botId == null) {
                val existing = hostCache.botChannels.firstOrNull { it.channelKey == channelKey }
                if (existing != null) {
                    hostCache.upsertBotChannel(existing.copy(pairingCode = code))
                    publishCache()
                    persistLists()
                }
            } else {
                runCatching { refreshBotChannels() }
            }
            code
        }

    // ------------------------------------------------------------------------
    // Bots v2 visibility, multi-chat, delivery, space, channels, webhooks, SSH
    // ------------------------------------------------------------------------

    /** Only a visible conversation can mark its session read. */
    fun botAppear(screen: java.util.UUID, botId: String, chatSessionId: String?) {
        if (chatSessionId.isNullOrBlank()) return
        botScreens.appear(screen, botId = botId, chatSessionId = chatSessionId)
        app?.onBotChatSeen(this, botId, chatSessionId)
        if (isOnline && hostCache.clearBotUnread(botId)) {
            publishCache()
            persistLists()
        }
    }

    /** Releases a foreground Bot screen claim. */
    fun botDisappear(screen: java.util.UUID) {
        botScreens.disappear(screen)
    }

    private fun clearUnreadForVisibleBots() {
        var changed = false
        for (botId in botScreens.shownBotIds) {
            if (hostCache.clearBotUnread(botId)) changed = true
        }
        if (changed) {
            publishCache()
            persistLists()
        }
    }

    /** Refreshes the full Bot list, requests, and installed channel plugins (`bots.list`). */
    suspend fun refreshBots(): Result<BotList> = runCatching {
        val resetGen = refreshResetGeneration.get()
        val previousBots = hostCache.bots.toMap()
        botScreens.settle()
        if (refreshResetGeneration.get() != resetGen) throw CancellationException("Bot list belongs to an earlier connection")
        val askedAt = hostCache.botChatsTaken
        val list = client.bots()
        if (refreshResetGeneration.get() != resetGen) throw CancellationException("Bot list belongs to an earlier connection")
        hostCache.loadBots(list, askedAt)
        if (isOnline) {
            for (botId in botScreens.shownBotIds) {
                hostCache.clearBotUnread(botId)
            }
        }
        syncCacheGuardSnapshot()
        val archivedBotChats = hostCache.bots.values.asSequence()
            .flatMap { it.allChats.asSequence() }
            .filter { it.archived }
            .mapNotNull { it.sessionId?.takeIf(String::isNotBlank) }
            .toSet()
        forgetArchivedTaskThreads(archivedBotChats)
        val currentBots = hostCache.bots.toMap()
        hasSyncedBotList = true
        app?.botRename?.pruneForHost(this@HostModel) { bid, cid -> currentBots[bid]?.chat(cid) != null }
        app?.onHostBotsSynced(id, currentBots.keys)
        publishCache()
        reconcileBotListAvatars(previousBots, currentBots)
        persistLists()
        settleBotOrder()
        runCatching { app?.syncWidgetsAndLiveNotifications() }
        list
    }

    /** Refreshes a single Bot snapshot (`bots.get`). */
    suspend fun refreshBot(botId: String): Result<BotView> = runCatching {
        val resetGen = refreshResetGeneration.get()
        val previousBot = hostCache.bots[botId]
        botScreens.settle()
        if (refreshResetGeneration.get() != resetGen) throw CancellationException("Bot snapshot belongs to an earlier connection")
        val askedAt = hostCache.botChatsTaken
        val fresh = client.bot(botId)
        if (refreshResetGeneration.get() != resetGen) throw CancellationException("Bot snapshot belongs to an earlier connection")
        val shown = if (isOnline && fresh.unread && botScreens.isShowing(botId)) {
            fresh.copy(unread = false)
        } else {
            fresh
        }
        hostCache.applyBotSnapshot(shown, askedAt)
        publishCache()
        reconcileSingleBotAvatar(previousBot, shown)
        persistLists()
        hostCache.bots[botId] ?: shown
    }

    internal val botChatsTaken: Long get() = hostCache.botChatsTaken

    internal fun appendBotChatsPage(
        result: BotChatsResult,
        botId: String,
        archived: Boolean,
        before: BotChatPage.Cursor,
        askedAt: Long,
    ): Boolean {
        if (!hostCache.appendBotChats(result, botId, archived, before, askedAt)) return false
        publishCache()
        return true
    }

    internal fun persistBotChatPages() {
        persistLists()
    }

    /** Refreshes the safe read-only managed SSH server list (`sshVault.get`). */
    suspend fun refreshSshServers(): Result<List<ManagedSshServer>> = runCatching {
        val revision = _state.value.sshServersRevision
        val servers = client.sshVault().activeServers
        _state.update {
            if (it.sshServersRevision != revision) it
            else it.copy(sshServers = servers, sshServersRevision = revision + 1)
        }
        _state.value.sshServers
    }

    /** 拉取主机当前活跃的托管 SSH 访问租约（`ssh.listLeases`），按需合并到本地状态。 */
    suspend fun refreshSshLeases(sessionId: String? = null): Result<List<SshAccessLease>> = runCatching {
        val leases = client.listSshLeases(sessionId = sessionId)
        _state.update { cur ->
            val merged = if (sessionId == null) {
                leases
            } else {
                cur.sshLeases.filterNot { it.sessionId == sessionId } + leases
            }
            cur.copy(sshLeases = merged)
        }
        leases
    }

    /** 撤销单条或全部托管 SSH 访问租约（`ssh.revokeLease`），并乐观更新本地活跃集合。 */
    suspend fun revokeSshLease(leaseId: String? = null, all: Boolean? = null): Result<Int> = runCatching {
        val revoked = client.revokeSshLease(leaseId = leaseId, all = all)
        _state.update { cur ->
            val next = when {
                all == true -> emptyList()
                leaseId != null -> cur.sshLeases.filterNot { it.id == leaseId }
                else -> cur.sshLeases
            }
            cur.copy(sshLeases = next)
        }
        revoked
    }

    /** Exports a Bot `.zip` archive (`bots.export`). */
    suspend fun exportBot(botId: String): Result<BotExportResult> =
        runCatching { client.exportBot(botId) }

    /** Moves an idle Bot to another paired computer (`bots.moveHome`). */
    suspend fun moveBotHome(botId: String, hostId: String): Result<Unit> = runCatching {
        client.moveBotHome(botId, hostId)
        app?.botRename?.clearBot(this@HostModel, botId)
        evictCachedBotAvatar(botId)
        hostCache.apply(HostEventMessage.BotRemoved(botId))
        app?.onHostBotRemoved(id, botId)
        publishCache()
        persistLists()
    }

    /** Dismisses idle cleanup prompts for a batch of Bots (`bots.dismissIdle`). */
    suspend fun dismissIdleBots(botIds: List<String>): Result<Int> = runCatching {
        val dismissed = client.dismissIdleBots(botIds)
        refreshBots()
        dismissed
    }

    /** Resets a Bot's main conversation thread (`bots.resetMain`). */
    suspend fun resetBotMain(botId: String): Result<BotView> = runCatching {
        val updated = client.resetBotMain(botId)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Uploads a custom avatar image for a Bot (`bots.uploadAvatar`). */
    suspend fun uploadBotAvatar(
        botId: String,
        mimeType: String,
        dataBase64: String,
        crop: BotAvatar.Crop? = null,
    ): Result<BotView> = runCatching {
        val updated = client.uploadBotAvatar(botId, mimeType, dataBase64, crop)
        invalidateBotAvatarCache(botId, keeping = updated.avatar)
        val uploadedKey = botAvatarSnapshotKey(updated)
        var shouldRevalidate = false
        if (uploadedKey != null) {
            locallySyncedBotAvatarVersions[botId] = uploadedKey
            val seeded = BotAvatarRegistry.seedBase64(id, botId, uploadedKey, dataBase64)
            if (!seeded) {
                locallySyncedBotAvatarVersions.remove(botId, uploadedKey)
                evictDecodedBotAvatar(botId)
                // A visible data URL stays until its next load. Do not start a second read for it.
                val file = updated.avatar.imageFile
                shouldRevalidate = file == null || !botAvatarCache.containsKey(botAvatarCacheKey(botId, file))
            }
        } else {
            evictDecodedBotAvatar(botId)
        }
        hostCache.applyBotAnswer(updated)
        publishCache()
        if (shouldRevalidate && uploadedKey != null) {
            triggerBotAvatarRevalidate(botId, uploadedKey)
        }
        persistLists()
        updated
    }

    /** Validates a local or remote non-project folder path (`bots.checkFolder`). */
    suspend fun checkBotFolder(hostId: String?, path: String): Result<BotCheckFolderResult> =
        runCatching { client.checkBotFolder(hostId, path) }

    /** Opens a new parallel user conversation on a Bot (`bots.newChat`). */
    suspend fun newBotChat(botId: String): Result<BotNewChatResult> = runCatching {
        val result = client.newBotChat(botId)
        hostCache.applyBotAnswer(result.bot)
        publishCache()
        persistLists()
        result
    }

    /** Sends a message to a specific Bot conversation (`bots.sendChat`). */
    suspend fun sendBotChat(
        botId: String,
        chatId: String,
        text: String,
        content: List<UserContent>? = null,
        start: BotChatStart? = null,
        requestId: String? = null,
    ): Result<BotSendMainResult> = runCatching {
        val result = client.sendBotChat(botId, chatId, text, content, start, requestId)
        hostCache.applyBotAnswer(result.bot)
        publishCache()
        persistLists()
        result
    }

    /** Archives a Bot conversation (`bots.archiveChat`). */
    suspend fun archiveBotChat(botId: String, chatId: String): Result<BotView> = runCatchingActive {
        val previousSessionId = hostCache.bots[botId]?.allChats
            ?.firstOrNull { it.id == chatId }
            ?.sessionId
            ?.takeIf(String::isNotBlank)
        val updated = client.archiveBotChat(botId, chatId)
        hostCache.applyBotAnswer(updated)
        val merged = hostCache.bots[botId] ?: updated
        // Empty chats disappear. Archived chats and the last open blank still own their drafts.
        if (merged.allChats.none { it.id == chatId }) {
            forgetBotComposer(botId, chatId)
            app?.botRename?.clearChat(this@HostModel, botId, chatId)
        }
        if (previousSessionId != null) {
            val updatedChat = merged.allChats.firstOrNull { it.sessionId == previousSessionId }
            if (updatedChat == null) {
                hostCache.apply(HostEventMessage.SessionRemoved(previousSessionId))
                syncCacheGuardSnapshot()
                removeSessionModel(previousSessionId)
                sessionOutputsCache.remove(previousSessionId)
                shownSessionIds.remove(previousSessionId)
                discardSessionDrafts(setOf(previousSessionId))
                forgetDeletedSessionPictures(setOf(previousSessionId))
                app?.notifications?.cancelForSession(id, previousSessionId)
            } else if (updatedChat.archived) {
                syncCacheGuardSnapshot()
                forgetArchivedTaskThreads(setOf(previousSessionId))
                readAhead?.tidy()
                app?.notifications?.cancelForSession(id, previousSessionId)
            }
        }
        publishCache()
        persistLists()
        merged
    }

    /** Restores an archived Bot conversation (`bots.restoreChat`). */
    suspend fun restoreBotChat(botId: String, chatId: String): Result<BotView> = runCatchingActive {
        val updated = client.restoreBotChat(botId, chatId)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        hostCache.bots[botId] ?: updated
    }

    /** Permanently deletes a Bot conversation (`bots.deleteChat`). */
    suspend fun deleteBotChat(botId: String, chatId: String): Result<BotView> = runCatchingActive {
        val previousSessionId = hostCache.bots[botId]?.allChats
            ?.firstOrNull { it.id == chatId }
            ?.sessionId
            ?.takeIf(String::isNotBlank)
        val updated = client.deleteBotChat(botId, chatId)
        forgetBotComposer(botId, chatId)
        app?.botRename?.clearChat(this@HostModel, botId, chatId)
        hostCache.applyBotAnswer(updated)
        val merged = hostCache.bots[botId] ?: updated
        if (previousSessionId != null && merged.allChats.none { it.sessionId == previousSessionId }) {
            hostCache.apply(HostEventMessage.SessionRemoved(previousSessionId))
            syncCacheGuardSnapshot()
            removeSessionModel(previousSessionId)
            sessionOutputsCache.remove(previousSessionId)
            shownSessionIds.remove(previousSessionId)
            discardSessionDrafts(setOf(previousSessionId))
            forgetDeletedSessionPictures(setOf(previousSessionId))
            app?.notifications?.cancelForSession(id, previousSessionId)
        }
        publishCache()
        persistLists()
        merged
    }

    /** Renames a Bot conversation (`bots.renameChat`). */
    suspend fun renameBotChat(botId: String, chatId: String, title: String): Result<BotView> = runCatchingActive {
        val updated = client.renameBotChat(botId, chatId, title)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        hostCache.bots[botId] ?: updated
    }

    /** Sets a personal Bot conversation as the Bot's default chat (`bots.setDefaultChat`). */
    suspend fun setBotDefaultChat(botId: String, chatId: String): Result<BotView> = runCatchingActive {
        val updated = client.setBotDefaultChat(botId, chatId)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Sets a per-chat permission level override (`bots.setChatLevel`). */
    suspend fun setBotChatLevel(
        botId: String,
        chatId: String,
        level: BotGrantLevel,
    ): Result<BotView> = runCatching {
        val updated = client.setBotChatLevel(botId, chatId, level)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Dispatches a new Bot work session (`bots.dispatch`). */
    suspend fun dispatchBot(params: BotDispatchParams): Result<BotRequest> = runCatching {
        val created = client.dispatchBot(params)
        hostCache.apply(HostEventMessage.BotRequestUpdated(created))
        publishCache()
        persistLists()
        created
    }

    /**
     * Runs a code delivery action on a Bot request (`bots.deliveryAction`). [inspected] is what the
     * user was shown before a discard, only when that loses work.
     */
    suspend fun botDeliveryAction(
        requestId: String,
        action: BotDeliveryAction,
        inspected: WorktreeInspection? = null,
    ): Result<BotRequest> = answers.givenHere(requestId) {
        runCatching {
            val updated = client.botDeliveryAction(requestId, action, inspected)
            hostCache.apply(HostEventMessage.BotRequestUpdated(updated))
            publishCache()
            persistLists()
            updated
        }
    }

    /**
     * Ends the terminals open in a folder and those of the [sessions] working in it, as the desktop
     * does before it removes the folder.
     */
    internal suspend fun endTerminals(path: String, sessions: Set<String> = emptySet()) {
        if (!_state.value.terminalAllowed || path.isEmpty()) return
        val open = runCatching { terminals.list() }.getOrDefault(emptyList())
        for (terminal in open) {
            if (terminal.exitCode != null) continue
            if (terminal.projectPath == path || terminal.sessionId in sessions) runCatching { terminals.kill(terminal.id) }
        }
    }

    /** These sessions and their sub-sessions at any depth. */
    internal fun sessionsWorkingFor(ids: List<String>): Set<String> {
        val users = ids.toMutableSet()
        val all = _state.value.sessions
        while (all.any { it.parentId in users && users.add(it.id) }) Unit
        return users
    }

    /** Reassigns an offline-waiting Bot request to another computer (`bots.moveRequest`). */
    suspend fun moveBotRequest(requestId: String, hostId: String?): Result<BotRequest> = runCatching {
        val updated = client.moveBotRequest(requestId, hostId)
        hostCache.apply(HostEventMessage.BotRequestUpdated(updated))
        publishCache()
        persistLists()
        updated
    }

    /** Moves a queued Bot request to the front of its queue (`bots.moveToFront`). */
    suspend fun moveBotRequestToFront(requestId: String): Result<BotRequest> = runCatching {
        val updated = client.moveBotRequestToFront(requestId)
        hostCache.apply(HostEventMessage.BotRequestUpdated(updated))
        publishCache()
        persistLists()
        updated
    }

    /** Dismisses specific finished or timed-out Bot requests from the Tasks list (`bots.archiveRequests`). */
    suspend fun archiveBotRequests(requestIds: List<String>): Result<List<BotRequest>> = runCatching {
        val updated = client.archiveBotRequests(requestIds)
        for (req in updated) hostCache.apply(HostEventMessage.BotRequestUpdated(req))
        if (updated.isNotEmpty()) {
            publishCache()
            persistLists()
        }
        updated
    }

    /** Restores previously dismissed Bot requests back to the Tasks list (`bots.unarchiveRequests`). */
    suspend fun unarchiveBotRequests(requestIds: List<String>): Result<List<BotRequest>> = runCatching {
        val updated = client.unarchiveBotRequests(requestIds)
        for (req in updated) hostCache.apply(HostEventMessage.BotRequestUpdated(req))
        if (updated.isNotEmpty()) {
            publishCache()
            persistLists()
        }
        updated
    }

    /** Copies a Bot work session into a regular user project session (`bots.copyAsMySession`). */
    suspend fun copyBotWorkAsMySession(sessionId: String): Result<BotCopiedSessionResult> = runCatching {
        val copied = client.copyBotWorkAsMySession(sessionId)
        if (copied.hostId == null || copied.hostId == id) {
            hostCache.apply(HostEventMessage.SessionSummaryUpdated(copied.session))
            publishCache()
            persistLists()
        }
        copied
    }

    /** Lists files across a Bot's three space partitions (`bots.spaceList`). */
    suspend fun botSpaceList(botId: String): Result<BotSpaceList> =
        runCatching { client.botSpaceList(botId) }

    /** Uploads a file into a Bot's `inbox` space partition (`bots.spaceAdd`). */
    suspend fun botSpaceAdd(botId: String, name: String, bytes: ByteArray): Result<BotWorkspaceEntry> =
        runCatching { client.botSpaceAdd(botId, name, bytes) }

    /** Lists entries in a Bot's workspace directory (`bots.workspaceList`). */
    suspend fun botWorkspaceList(botId: String, path: String? = null): Result<BotWorkspaceList> =
        runCatching { client.botWorkspaceList(botId, path) }

    /** Reads a file preview from a Bot's workspace (`bots.workspaceRead`). */
    suspend fun botWorkspaceRead(botId: String, path: String): Result<BotWorkspaceFileContent> =
        runCatching { client.botWorkspaceRead(botId, path) }

    /** Cleans temporary files or a subpath in a Bot's workspace (`bots.workspaceClean`). */
    suspend fun botWorkspaceClean(botId: String, path: String? = null): Result<Int> =
        runCatching { client.botWorkspaceClean(botId, path) }

    /** Reveals a Bot's space or file in the host desktop file manager (`bots.workspaceReveal`). */
    suspend fun botWorkspaceReveal(botId: String, path: String? = null): Result<Boolean> =
        runCatching { client.botWorkspaceReveal(botId, path) }

    /** Refreshes pending external-channel Bot memory proposals (`bots.memoryProposals`). */
    suspend fun refreshBotMemoryProposals(botId: String): Result<List<BotMemoryProposal>> = runCatching {
        val proposals = client.botMemoryProposals(botId)
        hostCache.loadBotMemoryProposals(botId, proposals)
        publishCache()
        proposals
    }

    /** Accepts or skips an external Bot memory proposal (`bots.answerMemoryProposal`). */
    suspend fun answerBotMemoryProposal(
        botId: String,
        sessionId: String,
        entryId: String,
        remember: Boolean,
        digest: String? = null,
    ): Result<Unit> = runCatching {
        client.answerBotMemoryProposal(botId, sessionId, entryId, remember, digest)
        val remaining = hostCache.botMemoryProposals[botId].orEmpty()
            .filterNot { it.sessionId == sessionId && it.entryId == entryId }
        hostCache.loadBotMemoryProposals(botId, remaining)
        publishCache()
    }

    /** Updates host-level shared config for a plugin Bot channel using a [BotChannelConfigPatch]. */
    suspend fun configureBotChannel(
        channelKey: String,
        config: BotChannelConfigPatch,
    ): Result<BotChannelView> = runCatching {
        val updated = client.configureBotChannel(channelKey, config)
        hostCache.upsertBotChannel(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Applies a partial binding patch for a Bot on an external channel (`bots.channelBind`). */
    suspend fun bindBotChannel(
        botId: String,
        channelKey: String,
        binding: BotChannelBindingPatch,
    ): Result<BotView> = runCatching {
        val updated = client.bindBotChannel(botId, channelKey, binding)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Connects a Bot's 1:1 external channel credentials (`bots.channelConnect`). */
    suspend fun connectBotChannel(
        botId: String,
        channelKey: String,
        credentials: Map<String, String>,
    ): Result<BotView> = runCatching {
        val updated = client.connectBotChannel(botId, channelKey, credentials)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        runCatching { refreshBotChannels() }
        updated
    }

    /** Disconnects a Bot's 1:1 external channel connection (`bots.channelDisconnect`). */
    suspend fun disconnectBotChannel(botId: String, channelKey: String): Result<BotView> = runCatching {
        val updated = client.disconnectBotChannel(botId, channelKey)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        runCatching { refreshBotChannels() }
        updated
    }

    /** Unbinds a paired owner identity on a Bot's external channel (`bots.channelOwnerUnbind`). */
    suspend fun unbindBotChannelOwner(
        botId: String,
        channelKey: String,
        ownerId: String,
    ): Result<Unit> = runCatching {
        client.unbindBotChannelOwner(botId, channelKey, ownerId)
        runCatching { refreshBotChannels() }
    }

    /** Approves or declines a group join request on a 1:1 channel (`bots.channelGroupAnswer`). */
    suspend fun answerBotChannelGroup(
        botId: String,
        channelKey: String,
        chatId: String,
        join: Boolean,
    ): Result<Unit>? {
        if (join && !answers.verifyAllow(allows = true)) return null
        return runCatching {
            client.answerBotChannelGroup(botId, channelKey, chatId, join)
            runCatching { refreshBotChannels() }
        }
    }

    /** Removes a joined group from a 1:1 channel (`bots.channelGroupRemove`). */
    suspend fun removeBotChannelGroup(
        botId: String,
        channelKey: String,
        chatId: String,
    ): Result<Unit> = runCatching {
        client.removeBotChannelGroup(botId, channelKey, chatId)
        runCatching { refreshBotChannels() }
    }

    /** Sends or keeps internal a queued external group reply (`bots.channelReplyAnswer`). */
    suspend fun answerBotChannelReply(
        botId: String,
        replyId: String,
        sendToChannel: Boolean,
        text: String? = null,
    ): Result<BotView>? = answers.verifiedGivenHere(replyId, allows = sendToChannel) {
        runCatching {
            val updated = client.answerBotChannelReply(botId, replyId, sendToChannel, text)
            hostCache.applyBotAnswer(updated)
            publishCache()
            persistLists()
            updated
        }
    }

    /** Answers an in-session Bot target access card (`sessions.answerBotTargetAccess`). */
    suspend fun answerBotTargetAccess(
        sessionId: String,
        entryId: String,
        decision: BotTargetAccessDecision,
        projectMode: BotHostProjectMode? = null,
        projectPaths: List<String>? = null,
        level: BotGrantLevel? = null,
        registerProject: Boolean? = null,
        grantRevision: Long? = null,
        preview: BotTargetGrantPreview? = null,
    ): Result<Unit>? {
        val allows = decision != BotTargetAccessDecision.DECLINE
        val grantsFull = allows && level == BotGrantLevel.FULL
        return answers.verifiedGivenHere(entryId, allows = allows, grantsFullAccess = grantsFull) {
            runCatching {
                client.answerBotTargetAccess(
                    sessionId = sessionId,
                    entryId = entryId,
                    decision = decision,
                    projectMode = projectMode,
                    projectPaths = projectPaths,
                    level = level,
                    registerProject = registerProject,
                    grantRevision = grantRevision,
                    preview = preview,
                )
            }
        }
    }

    /** Answers an in-session Bot SSH access card (`sessions.answerBotSshAccess`). */
    suspend fun answerBotSshAccess(
        sessionId: String,
        entryId: String,
        decision: BotSshAccessDecision,
        level: BotSshGrantLevel? = null,
    ): Result<Unit>? = answers.verifiedGivenHere(
        key = entryId,
        allows = decision != BotSshAccessDecision.DECLINE,
    ) {
        runCatching {
            client.answerBotSshAccess(
                sessionId = sessionId,
                entryId = entryId,
                decision = decision,
                level = level,
            )
        }
    }

    /** Creates a Bot webhook and returns its one-time signing secret (`bots.webhookCreate`). */
    suspend fun createBotWebhook(
        botId: String,
        webhook: BotWebhookInput,
    ): Result<BotWebhookSecretResult> = runCatching {
        val result = client.createBotWebhook(botId, webhook)
        hostCache.applyBotAnswer(result.bot)
        publishCache()
        persistLists()
        result
    }

    /** Updates a Bot webhook configuration (`bots.webhookUpdate`). */
    suspend fun updateBotWebhook(
        botId: String,
        webhookId: String,
        changes: BotWebhookInput,
    ): Result<BotView> = runCatching {
        val updated = client.updateBotWebhook(botId, webhookId, changes)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Rotates a Bot webhook signing secret (`bots.webhookRotate`). */
    suspend fun rotateBotWebhook(
        botId: String,
        webhookId: String,
    ): Result<BotWebhookSecretResult> = runCatching {
        val result = client.rotateBotWebhook(botId, webhookId)
        hostCache.applyBotAnswer(result.bot)
        publishCache()
        persistLists()
        result
    }

    /** Removes a Bot webhook (`bots.webhookRemove`). */
    suspend fun removeBotWebhook(botId: String, webhookId: String): Result<BotView> = runCatching {
        val updated = client.removeBotWebhook(botId, webhookId)
        hostCache.applyBotAnswer(updated)
        publishCache()
        persistLists()
        updated
    }

    /** Updates a project's custom icon (or resets it to the default folder when [icon] is null). */
    suspend fun updateProjectIcon(projectPath: String, icon: ProjectIcon?): Result<Project> =
        runCatching {
            val updated = client.updateProjectIcon(projectPath, icon)
            hostCache.upsertProject(updated)
            publishCache()
            persistLists()
            updated
        }

    /** Updates project metadata (display name, folders, or custom icon) on the host. */
    suspend fun updateProject(
        projectPath: String,
        name: FieldPatch<String?> = FieldPatch.Unchanged,
        folders: List<String>? = null,
        icon: FieldPatch<ProjectIcon?> = FieldPatch.Unchanged,
    ): Result<Project> =
        runCatching {
            val updated = client.updateProject(
                path = projectPath,
                name = name,
                folders = folders,
                icon = icon,
            )
            hostCache.upsertProject(updated)
            publishCache()
            persistLists()
            updated
        }

    /** Number of routines with active or queued persistent update jobs (internal for testing). */
    internal fun activeRoutineUpdateCount(): Int = synchronized(routineUpdateLock) {
        routineUpdateTails.size
    }

    private fun showGlobalToast(message: String) {
        val sink = onToast
        if (sink != null) {
            sink(message)
        } else {
            app?.showToast(message)
        }
    }

    /**
     * Persists [changes] for [routineId] on this host's long-lived [scope] so edits triggered
     * immediately before or during screen disposal still reach the host after the screen leaves
     * composition.
     *
     * Updates for the same [routineId] run sequentially in submission order so an earlier
     * in-flight RPC cannot overwrite a newer save, and per-routine tail tracking is evicted as
     * soon as the last queued job finishes. On RPC failure, a global toast is shown using
     * [fallbackErrorMessage] when the error has no message.
     */
    fun updateRoutine(
        routineId: String,
        changes: List<RoutineChange>,
        fallbackErrorMessage: String = if (YuyuStrings.isChinese()) "保存修改失败" else "Failed to save routine",
    ): Deferred<Result<Routine>> {
        val result = CompletableDeferred<Result<Routine>>()
        if (changes.isEmpty()) {
            result.complete(Result.failure(IllegalArgumentException("Routine changes must not be empty")))
            return result
        }
        if (!isOnline) {
            result.complete(Result.failure(HostRpcException("offline", "Host is offline")))
            return result
        }
        val changesSnapshot = changes.toList()
        val job = synchronized(routineUpdateLock) {
            if (!scope.isActive) {
                result.cancel(CancellationException("Host scope is stopped"))
                return result
            }
            val previousJob = routineUpdateTails[routineId]
            val nextJob = scope.launch(start = CoroutineStart.LAZY) {
                try {
                    var prev = previousJob
                    prev?.join()
                    prev = null
                    val outcome = try {
                        Result.success(client.rpcUpdateRoutine(routineId, changesSnapshot))
                    } catch (e: CancellationException) {
                        throw e
                    } catch (t: Throwable) {
                        Result.failure(t)
                    }
                    outcome.onFailure { err ->
                        val message = err.message?.takeIf { it.isNotBlank() } ?: fallbackErrorMessage
                        showGlobalToast(message)
                    }
                    result.complete(outcome)
                } catch (e: CancellationException) {
                    result.cancel(e)
                    throw e
                }
            }
            routineUpdateTails[routineId] = nextJob
            nextJob
        }
        job.invokeOnCompletion { cause ->
            synchronized(routineUpdateLock) {
                if (routineUpdateTails[routineId] === job) {
                    routineUpdateTails.remove(routineId)
                }
            }
            if (!result.isCompleted) {
                result.cancel(
                    cause as? CancellationException
                        ?: CancellationException("Routine update cancelled", cause),
                )
            }
        }
        job.start()
        return result
    }

    /**
     * Cancels a pending MCP OAuth or device-code login session (`market.cancelConnect`) on this
     * host's long-lived [scope] so dismissing or disposing a sign-in dialog never aborts the
     * cancel RPC along with the dialog's local coroutine scope.
     */
    fun cancelMarketConnect(loginId: String): Job? {
        if (loginId.isBlank() || !scope.isActive) return null
        return scope.launch {
            try {
                client.cancelConnect(loginId)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Throwable) {
                // Best-effort host cleanup; ignore offline or already-finished login errors.
            }
        }
    }

    /** What to say of a message that went out and got no answer: neither done nor failed. */
    val unsureWords: String
        get() = YuyuStrings.tf("%@ didn't answer, so this message may have arrived. It stays here for now.", state.value.name)

    /** What to say of a failed send that keeps no draft; nothing of one the app gave up itself. */
    fun sendFailureWords(error: Throwable): String? = when {
        error is UnconfirmedComments ->
            YuyuStrings.t("The computer hasn’t confirmed these comments. Check the original session before trying again.")
        error is CommentStorageFailure ->
            YuyuStrings.t("Couldn’t access the comment delivery record. Try again later.")
        error is CancellationException -> null
        PendingSend.mayHaveArrived(error) ->
            YuyuStrings.tf("%@ didn't answer, so the message may have arrived.", state.value.name)
        else -> error.message
    }

    /** Removes an abandoned staged attachment on this host's scope so screen disposal does not cancel it. */
    internal fun discardAttachment(attachmentId: String) {
        scope.launch { runCatching { client.removeAttachment(attachmentId) } }
    }

    fun reportActionError(message: String?) {
        if (!message.isNullOrBlank()) {
            _state.update { it.copy(actionError = message) }
        }
    }

    fun clearActionError() {
        _state.update { it.copy(actionError = null) }
    }

    private fun removeSessionModel(sessionId: String, releaseIdleThread: Boolean = false) {
        val removed = sessionModels.remove(sessionId) ?: return
        if (releaseIdleThread) {
            removed.releaseThreadIfIdle()
        }
        removed.dispose()
    }

    private fun disposeAllSessionModels() {
        if (sessionModels.isEmpty()) return
        val retired = sessionModels.values.toList()
        sessionModels.clear()
        retired.forEach { it.dispose() }
    }

    fun stop() {
        app?.subscriptionAlerts?.disconnected(id)
        app?.onHostDisconnectedForPairing(id)
        refreshResetGeneration.incrementAndGet()
        sessionsSyncEpoch.incrementAndGet()
        sessionsNeedsBaselineSync = true
        clearActiveEventBuffer()
        resetSessionSummaryMutationTracking()
        cancelConflictRetryJob()
        sessionsRevision = null
        loadRenewJob?.cancel()
        refreshJob?.cancel()
        updateAdminRefreshJob?.cancel()
        notificationChoicesPreloadJob?.cancel()
        clearPendingDeleteDrafts()
        pendingTaskDeleteSessions.clear()
        synchronized(routineUpdateLock) {
            routineUpdateTails.clear()
        }
        synchronized(gitWatchLock) {
            gitWatchTails.clear()
        }
        stopSavingCache()
        botSpendPolls.clear()
        sessionWatches.disconnected()
        disposeAllSessionModels()
        scope.cancel()
        remote?.stop()
    }
}

internal enum class AccountAction { Default, LastUsed, Enable, Disable, Remove }
internal class AccountConfirmationChanged : IllegalStateException()
