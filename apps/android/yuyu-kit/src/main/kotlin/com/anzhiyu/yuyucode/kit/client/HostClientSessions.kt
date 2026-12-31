package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.binaryUploadRef
import com.anzhiyu.yuyucode.kit.core.bytes
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.double
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetGrantPreview
import com.anzhiyu.yuyucode.kit.model.BotHostProjectMode
import com.anzhiyu.yuyucode.kit.model.BotSshAccessDecision
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessDecision
import com.anzhiyu.yuyucode.kit.model.ContentRef
import com.anzhiyu.yuyucode.kit.model.ContextEstimates
import com.anzhiyu.yuyucode.kit.model.ControlAskEntry
import com.anzhiyu.yuyucode.kit.model.ConversationSearch
import com.anzhiyu.yuyucode.kit.model.DecisionAnswerKind
import com.anzhiyu.yuyucode.kit.model.DecisionAnswerResult
import com.anzhiyu.yuyucode.kit.model.DecisionUndoResult
import com.anzhiyu.yuyucode.kit.model.DelegateAgentsResult
import com.anzhiyu.yuyucode.kit.model.ForkWorktreeMode
import com.anzhiyu.yuyucode.kit.model.FormValue
import com.anzhiyu.yuyucode.kit.model.GitHubStarState
import com.anzhiyu.yuyucode.kit.model.HostRequestEntry
import com.anzhiyu.yuyucode.kit.model.IdleReleaseState
import com.anzhiyu.yuyucode.kit.model.MarketPublishEntry
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.ModelRequestRaw
import com.anzhiyu.yuyucode.kit.model.ModelRequestsOverview
import com.anzhiyu.yuyucode.kit.model.ModelRequestsPage
import com.anzhiyu.yuyucode.kit.model.OutlineEntry
import com.anzhiyu.yuyucode.kit.model.OutlineTitle
import com.anzhiyu.yuyucode.kit.model.ProblemReportEntry
import com.anzhiyu.yuyucode.kit.model.ProjectHooksEntry
import com.anzhiyu.yuyucode.kit.model.RemoteDelegationRecord
import com.anzhiyu.yuyucode.kit.model.RunningWork
import com.anzhiyu.yuyucode.kit.model.ScreenClaims
import com.anzhiyu.yuyucode.kit.model.ScreenRequest
import com.anzhiyu.yuyucode.kit.model.SessionBranchesResult
import com.anzhiyu.yuyucode.kit.model.SessionFind
import com.anzhiyu.yuyucode.kit.model.SessionOutputs
import com.anzhiyu.yuyucode.kit.model.SessionSnapshot
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.SettingsChangeEntry
import com.anzhiyu.yuyucode.kit.model.SideChatAgent
import com.anzhiyu.yuyucode.kit.model.SshAccessDecision
import com.anzhiyu.yuyucode.kit.model.SshAccessLease
import com.anzhiyu.yuyucode.kit.model.SshExecDecision
import com.anzhiyu.yuyucode.kit.model.SshRolloutDecision
import com.anzhiyu.yuyucode.kit.model.SurfaceAccessEntry
import com.anzhiyu.yuyucode.kit.model.UserContent
import com.anzhiyu.yuyucode.kit.model.WorktreeInspection
import java.util.UUID

// ============================================================================
// 会话搜索、大纲、请求回答、Worktree、SideChat、ModelRequests、附件与 Overview RPC
// （1:1 对照 HostClient+Sessions / Requests / Attachments / Overview、SessionActions / SideChat / ModelRequests / SessionScreens）
// ============================================================================

/** `sessions.taskOutput` 返回结果。 */
data class BackgroundTaskOutput(
    val output: String,
    val truncated: Boolean,
)

/** `sessions.runCommand` 返回结果。 */
data class RunCommandResult(
    val terminalId: String,
    val notified: Boolean,
)

/** `sessions.blob` 返回结果。 */
data class SessionBlob(
    val mimeType: String,
    val bytes: ByteArray,
) {
    override fun equals(other: Any?): Boolean =
        this === other || (other is SessionBlob && mimeType == other.mimeType && bytes.contentEquals(other.bytes))

    override fun hashCode(): Int = 31 * mimeType.hashCode() + bytes.contentHashCode()
}

// ----------------------------------------------------------------------------
// 会话搜索、大纲、运行中工作与上下文估算
// ----------------------------------------------------------------------------

suspend fun HostClient.searchConversations(query: String): ConversationSearch =
    call("sessions.search", buildJsonObject { put("query", query) })

suspend fun HostClient.find(sessionId: String, query: String): SessionFind =
    call("sessions.find", buildJsonObject {
        put("sessionId", sessionId)
        put("query", query)
    })

suspend fun HostClient.outline(sessionId: String): List<OutlineEntry> {
    val result = channel.request("sessions.outline", buildJsonObject { put("sessionId", sessionId) }) as? JsonObject
    val entries = result?.get("entries") ?: return emptyList()
    return ModelJson.decodeFromJsonElement(entries)
}

suspend fun HostClient.outlineTitles(sessionId: String): List<OutlineTitle> {
    val result = channel.request("sessions.outlineTitles", buildJsonObject { put("sessionId", sessionId) }) as? JsonObject
    val titles = result?.get("titles") ?: JsonArray(emptyList())
    return ModelJson.decodeFromJsonElement(titles)
}

suspend fun HostClient.runningWork(sessionIds: List<String>): List<RunningWork> {
    val result = channel.request(
        "sessions.runningWork",
        buildJsonObject { put("sessionIds", JsonArray(sessionIds.map { JsonPrimitive(it) })) },
    ) as? JsonObject
    val sessions = result?.get("sessions") ?: JsonArray(emptyList())
    return ModelJson.decodeFromJsonElement(sessions)
}

suspend fun HostClient.idleRelease(): IdleReleaseState = call("sessions.idleRelease")

suspend fun HostClient.contextEstimates(sessionId: String): ContextEstimates? =
    callNullable("sessions.contextEstimates", buildJsonObject { put("sessionId", sessionId) })

// ----------------------------------------------------------------------------
// Visual decisions, native branches, worktree fork, auto-continue & delegation
// ----------------------------------------------------------------------------

/** Answers a visual decision card (`pick`, `revise`, or `none`) via `decisions.answer`. */
suspend fun HostClient.answerDecision(
    sessionId: String,
    entryId: String,
    kind: DecisionAnswerKind,
    optionId: String? = null,
    note: String? = null,
): DecisionAnswerResult = call(
    "decisions.answer",
    buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("kind", kind.rawValue)
        if (!optionId.isNullOrBlank()) put("optionId", optionId)
        if (!note.isNullOrBlank()) put("note", note)
    },
)

/** Undoes the latest decision answer within the grace window via `decisions.undo`. */
suspend fun HostClient.undoDecision(sessionId: String, entryId: String): DecisionUndoResult =
    call(
        "decisions.undo",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
        },
    )

/** Reads the native conversation branch tree inside a single session (`sessions.branches`). */
suspend fun HostClient.branches(sessionId: String): SessionBranchesResult =
    call("sessions.branches", buildJsonObject { put("sessionId", sessionId) })

/** Switches the session's active native branch (`sessions.switchBranch`). */
suspend fun HostClient.switchBranch(sessionId: String, branchId: String): SessionBranchesResult =
    call(
        "sessions.switchBranch",
        buildJsonObject {
            put("sessionId", sessionId)
            put("branchId", branchId)
        },
    )

/** Forks a session up to an optional reply entry, optionally choosing a new or shared worktree (`sessions.fork`). */
suspend fun HostClient.forkSession(
    sessionId: String,
    entryId: String? = null,
    worktree: ForkWorktreeMode? = null,
): SessionSummary {
    pictures.beginSessionUse(sessionId)
    try {
        return call<SessionSummary>(
            "sessions.fork",
            buildJsonObject {
                put("sessionId", sessionId)
                if (!entryId.isNullOrBlank()) put("entryId", entryId)
                if (worktree != null) put("worktree", worktree.rawValue)
            },
        ).also { pictures.copied(sessionId, to = it.id) }
    } finally {
        pictures.finishSessionUse(sessionId)
    }
}

/** Cancels a scheduled auto-continue after a rate limit resets (`sessions.cancelContinue`). */
suspend fun HostClient.cancelContinue(sessionId: String) {
    send("sessions.cancelContinue", buildJsonObject { put("sessionId", sessionId) })
}

/**
 * Sends the message of the latest turn again, where that turn ended at the `turn_end` entry
 * [entryId] with an empty reply (`sessions.retryEmpty`). The same [requestId] is sent only once.
 */
suspend fun HostClient.retryEmptyReply(sessionId: String, entryId: String, requestId: String) {
    send(
        "sessions.retryEmpty",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("requestId", requestId)
        },
    )
}

/** Resumes a session interrupted by a host restart, update, or crash (`sessions.resumeInterrupted`). */
suspend fun HostClient.resumeInterrupted(sessionId: String): Boolean =
    resumeInterruptedIfSupported(sessionId) ?: false

/** Only a missing method permits a legacy continuation. A negative reply must never trigger a second send. */
suspend fun HostClient.resumeInterruptedIfSupported(sessionId: String): Boolean? = try {
    val result = channel.request(
        "sessions.resumeInterrupted",
        buildJsonObject { put("sessionId", sessionId) },
    ) as? JsonObject
    result?.bool("resumed") ?: true
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) null else throw e
}

/** Dismisses the interrupted-by-restart banner on a session (`sessions.dismissInterrupted`). */
suspend fun HostClient.dismissInterrupted(sessionId: String): Boolean = try {
    channel.request(
        "sessions.dismissInterrupted",
        buildJsonObject { put("sessionId", sessionId) },
    )
    true
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) false else throw e
}

/** Reads `lastTurn.continuesAt` for a rate-limited session directly from `sessions.list` JSON. */
suspend fun HostClient.sessionContinuesAt(sessionId: String): Double? {
    val raw = channel.request("sessions.list") as? JsonArray ?: return null
    for (item in raw) {
        val obj = item as? JsonObject ?: continue
        if (obj.str("id") == sessionId) {
            return (obj["lastTurn"] as? JsonObject)?.double("continuesAt")
        }
    }
    return null
}

/** Lists agents on this host eligible for manual task delegation (`sessions.delegateAgents`). */
suspend fun HostClient.delegateAgents(sessionId: String): DelegateAgentsResult =
    call("sessions.delegateAgents", buildJsonObject { put("sessionId", sessionId) })

/** Spawns a delegated child session under [sessionId] on the same host (`sessions.delegate`). */
suspend fun HostClient.delegate(
    sessionId: String,
    agentId: String,
    content: List<UserContent>,
    mode: String? = null,
    title: String? = null,
    language: String? = null,
    requestId: String? = null,
): SessionSummary = call<SessionSummary>(
    "sessions.delegate",
    buildJsonObject {
        put("sessionId", sessionId)
        put("agentId", agentId)
        put("content", ModelJson.encodeToJsonElement(content))
        if (!mode.isNullOrBlank()) put("mode", mode)
        if (!title.isNullOrBlank()) put("title", title)
        if (!language.isNullOrBlank()) put("language", language)
        if (requestId != null) put("requestId", requestId)
    },
).also { sent(content, it.id) }

/** Records a cross-host delegation notice or report in the origin session (`sessions.recordRemoteDelegation`). */
suspend fun HostClient.recordRemoteDelegation(record: RemoteDelegationRecord): String? {
    val result = channel.request("sessions.recordRemoteDelegation", record.toJson()) as? JsonObject
    return result?.str("entryId")
}

// ----------------------------------------------------------------------------
// 对话中各类交互卡片的回答（除基础权限外）
// ----------------------------------------------------------------------------

suspend fun HostClient.answerMemory(sessionId: String, entryId: String, remember: Boolean) {
    send("sessions.answerMemory", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", if (remember) "remember" else "skip")
    })
}

suspend fun HostClient.undoMemory(sessionId: String, entryId: String) {
    send("sessions.undoMemory", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
    })
}

suspend fun HostClient.answerControlAsk(
    sessionId: String,
    entryId: String,
    outcome: ControlAskEntry.Answer,
) {
    send("control.answerAsk", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("outcome", outcome.rawValue)
    })
}

suspend fun HostClient.answerProjectHooks(
    sessionId: String,
    entryId: String,
    choice: ProjectHooksEntry.Choice,
) {
    send("sessions.answerProjectHooks", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", choice.rawValue)
    })
}

suspend fun HostClient.answerReport(
    sessionId: String,
    entryId: String,
    outcome: ProblemReportEntry.Outcome,
) {
    send("sessions.answerReport", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("outcome", outcome.toJson())
    })
}

suspend fun HostClient.answerPublish(
    sessionId: String,
    entryId: String,
    decision: MarketPublishEntry.Decision,
    visibility: MarketPublishEntry.Visibility? = null,
    notes: String? = null,
    handle: String? = null,
) {
    send("market.answerPublish", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", decision.rawValue)
        if (decision == MarketPublishEntry.Decision.CONFIRM) {
            if (visibility != null) put("visibility", visibility.rawValue)
            if (notes != null) put("notes", notes)
            if (handle != null) put("handle", handle)
        }
    })
}

/** 提交 MCP 服务器的动态表单答案（空值不发送）。 */
suspend fun HostClient.respondWithValues(
    sessionId: String,
    requestId: String,
    values: Map<String, FormValue>,
) {
    send("permissions.respond", buildJsonObject {
        put("sessionId", sessionId)
        put("requestId", requestId)
        put("values", JsonObject(values.mapValues { it.value.toJsonElement() }))
    })
}

suspend fun HostClient.answerComputerApp(
    sessionId: String,
    entryId: String,
    choice: HostRequestEntry.AppChoice,
) {
    send("computer.answerApp", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", choice.rawValue)
    })
}

suspend fun HostClient.declineComputerSetup(sessionId: String, entryId: String) {
    send("computer.declineSetup", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
    })
}

/** Declines a blocking `request_file_access` permission card from a paired client. */
suspend fun HostClient.declineFileAccess(sessionId: String, entryId: String) {
    send("fileAccess.decline", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
    })
}

/** Dismisses a non-blocking turn-end file access fallback hint card. */
suspend fun HostClient.dismissFileAccessFallback(sessionId: String, entryId: String) {
    send("fileAccess.dismissFallback", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
    })
}

suspend fun HostClient.answerBrowserOrigin(
    sessionId: String,
    entryId: String,
    choice: HostRequestEntry.SiteChoice,
) {
    send("browser.answerOrigin", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", choice.rawValue)
    })
}

suspend fun HostClient.revokeDeviceAccess(sessionId: String, deviceId: String) {
    send("devices.revokeAccess", buildJsonObject {
        put("sessionId", sessionId)
        put("deviceId", deviceId)
    })
}

suspend fun HostClient.answerSettingsChange(
    sessionId: String,
    entryId: String,
    decision: SettingsChangeEntry.Decision,
) {
    send("settings.answerChange", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", decision.rawValue)
    })
}

/** Answers an in-session Bot target access card (`sessions.answerBotTargetAccess`). */
suspend fun HostClient.answerBotTargetAccess(
    sessionId: String,
    entryId: String,
    decision: BotTargetAccessDecision,
    projectMode: BotHostProjectMode? = null,
    projectPaths: List<String>? = null,
    level: BotGrantLevel? = null,
    registerProject: Boolean? = null,
    handoffFullTextShown: Boolean = false,
    grantRevision: Long? = null,
    preview: BotTargetGrantPreview? = null,
) {
    send(
        "sessions.answerBotTargetAccess",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
            if (projectMode != null) put("projectMode", projectMode.rawValue)
            if (projectPaths != null) {
                put("projectPaths", JsonArray(projectPaths.map { JsonPrimitive(it) }))
            }
            if (level != null) put("level", level.rawValue)
            if (registerProject == true) put("registerProject", true)
            if (decision != BotTargetAccessDecision.DECLINE) {
                if (grantRevision != null) put("grantRevision", grantRevision)
                put("shown", buildJsonArray {
                    add(JsonPrimitive("handoff"))
                    if (preview != null && decision == BotTargetAccessDecision.ALLOW_PERMANENT &&
                        preview.entry.id == entryId && preview.entry.grantRevision == grantRevision &&
                        projectMode == BotHostProjectMode.SELECTED_PROJECTS &&
                        projectPaths == listOf(preview.entry.requestedProjectPath) &&
                        preview.selected == (level ?: preview.entry.requestedLevel) && preview.level.rank > preview.selected.rank &&
                        (registerProject == true) == (preview.entry.registerProjectOnly || preview.entry.requestedFolder == true)
                    ) add(JsonPrimitive("grantOutcome"))
                    if (handoffFullTextShown && decision == BotTargetAccessDecision.ALLOW_ONCE &&
                        projectMode == BotHostProjectMode.ALL_PROJECTS && projectPaths == null &&
                        level == BotGrantLevel.READ && registerProject != true
                    ) add(JsonPrimitive("handoffFullText"))
                })
            }
        },
    )
}

/** Answers an in-session Bot managed SSH access card (`sessions.answerBotSshAccess`). */
suspend fun HostClient.answerBotSshAccess(
    sessionId: String,
    entryId: String,
    decision: BotSshAccessDecision,
    level: BotSshGrantLevel? = null,
) {
    send(
        "sessions.answerBotSshAccess",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
            if (level != null) put("level", level.rawValue)
        },
    )
}

/** 响应普通会话中的托管 SSH 访问租约申请卡片（`sessions.answerSshAccess`）。 */
suspend fun HostClient.answerSshAccess(
    sessionId: String,
    entryId: String,
    decision: SshAccessDecision,
    durationMinutes: Int? = null,
) {
    send(
        "sessions.answerSshAccess",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
            // 拒绝决策按协议不携带 durationMinutes 字段
            if (decision != SshAccessDecision.DENY && durationMinutes != null) {
                put("durationMinutes", durationMinutes)
            }
        },
    )
}

/** 响应普通会话中的托管 SSH 命令执行审批卡片（`sessions.answerSshExec`）。 */
suspend fun HostClient.answerSshExec(
    sessionId: String,
    entryId: String,
    decision: SshExecDecision,
    canary: Boolean? = null,
    canaryAlias: String? = null,
) {
    send(
        "sessions.answerSshExec",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
            // 取消决策按协议不携带试跑相关字段
            if (decision == SshExecDecision.RUN) {
                if (canary != null) put("canary", canary)
                if (!canaryAlias.isNullOrBlank()) put("canaryAlias", canaryAlias)
            }
        },
    )
}

/** 响应托管 SSH 试跑完成后的全量执行确认卡片（`sessions.answerSshRollout`）。 */
suspend fun HostClient.answerSshRollout(
    sessionId: String,
    entryId: String,
    decision: SshRolloutDecision,
) {
    send(
        "sessions.answerSshRollout",
        buildJsonObject {
            put("sessionId", sessionId)
            put("entryId", entryId)
            put("decision", decision.rawValue)
        },
    )
}

/**
 * 拉取主机上活跃的托管 SSH 访问租约列表（`ssh.listLeases`）。
 * 若旧版主机尚未实现该接口，安全降级为空列表。
 */
suspend fun HostClient.listSshLeases(sessionId: String? = null): List<SshAccessLease> = try {
    val params = buildJsonObject {
        if (sessionId != null) put("sessionId", sessionId)
    }
    call("ssh.listLeases", params)
} catch (e: HostRpcException) {
    if (e.isMethodUnavailable) emptyList() else throw e
}

/** 撤销单条或全部活跃的托管 SSH 访问租约（`ssh.revokeLease`），返回实际撤销数量。 */
suspend fun HostClient.revokeSshLease(
    leaseId: String? = null,
    all: Boolean? = null,
): Int {
    val params = buildJsonObject {
        if (leaseId != null) put("leaseId", leaseId)
        if (all != null) put("all", all)
    }
    val result = channel.request("ssh.revokeLease", params) as? JsonObject
    return result?.int("revoked") ?: 0
}

suspend fun HostClient.undoSettingsChange(sessionId: String, entryId: String) {
    send("settings.undoChange", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
    })
}

suspend fun HostClient.answerSurfaceAccess(
    sessionId: String,
    entryId: String,
    choice: SurfaceAccessEntry.Choice,
) {
    send("surfaces.answerAccess", buildJsonObject {
        put("sessionId", sessionId)
        put("entryId", entryId)
        put("decision", choice.rawValue)
    })
}

suspend fun HostClient.revokeTerminalAccess(sessionId: String, terminalId: String) {
    send("terminals.revokeAccess", buildJsonObject {
        put("sessionId", sessionId)
        put("terminalId", terminalId)
    })
}

/** 主机是否开启 Kettu 云服务（关闭时问题报告仅允许导出本地保存）。 */
suspend fun HostClient.cloudEnabled(): Boolean {
    val settings = channel.request("settings.get") as? JsonObject
    val cloud = settings?.get("cloud") as? JsonObject
    return cloud?.bool("enabled") != false
}

// ----------------------------------------------------------------------------
// 后台任务、Worktree 操作、运行代码块、电脑控制
// ----------------------------------------------------------------------------

suspend fun HostClient.taskOutput(sessionId: String, taskId: String): BackgroundTaskOutput {
    val result = channel.request(
        "sessions.taskOutput",
        buildJsonObject {
            put("sessionId", sessionId)
            put("taskId", taskId)
        },
    ) as? JsonObject
    return BackgroundTaskOutput(
        output = result?.str("output") ?: "",
        truncated = result?.bool("truncated") ?: false,
    )
}

suspend fun HostClient.stopTask(sessionId: String, taskId: String) {
    send("sessions.stopTask", buildJsonObject {
        put("sessionId", sessionId)
        put("taskId", taskId)
    })
}

/** One session as the lists show it; null when the host does not have it. */
suspend fun HostClient.sessionSummary(sessionId: String): SessionSummary? {
    val answer = channel.request("sessions.summary", buildJsonObject { put("sessionId", sessionId) }) as? JsonObject
    return (answer?.get("summary") as? JsonObject)?.let { ModelJson.decodeFromJsonElement<SessionSummary>(it) }
}

suspend fun HostClient.inspectWorktree(sessionId: String): WorktreeInspection =
    call("worktrees.inspect", buildJsonObject { put("sessionId", sessionId) })

/**
 * Removes the session's worktree, and its branch when [deleteBranch] and safe; refused with
 * `conflict` when it changed since [inspected] was read, or holds what that did not say.
 */
suspend fun HostClient.removeWorktree(
    sessionId: String,
    deleteBranch: Boolean,
    inspected: WorktreeInspection,
): SessionSummary {
    return call("worktrees.remove", buildJsonObject {
        put("sessionId", sessionId)
        put("branch", if (deleteBranch) "delete" else "keep")
        put("expected", inspected.expectedJson())
    })
}

suspend fun HostClient.retryWorktreeSetup(sessionId: String) {
    send("worktrees.retrySetup", buildJsonObject { put("sessionId", sessionId) })
}

suspend fun HostClient.skipWorktreeSetup(sessionId: String) {
    send("worktrees.skipSetup", buildJsonObject { put("sessionId", sessionId) })
}

suspend fun HostClient.worktreeSetupLog(sessionId: String): String {
    val result = channel.request("worktrees.setupLog", buildJsonObject { put("sessionId", sessionId) }) as? JsonObject
    return result?.str("log") ?: ""
}

suspend fun HostClient.runCommand(sessionId: String, command: String, notify: Boolean): RunCommandResult {
    val result = channel.request(
        "sessions.runCommand",
        buildJsonObject {
            put("sessionId", sessionId)
            put("command", command)
            put("notify", notify)
        },
    ) as? JsonObject
    val terminalId = result?.str("terminalId")
        ?: throw HostRpcException(
            "internal",
            "Host returned an invalid response for sessions.runCommand",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    return RunCommandResult(terminalId = terminalId, notified = result.bool("notified") ?: false)
}

suspend fun HostClient.stopComputer(sessionId: String) {
    send("computer.stop", buildJsonObject { put("sessionId", sessionId) })
}

suspend fun HostClient.handBackComputer(sessionId: String) {
    send("computer.handBack", buildJsonObject { put("sessionId", sessionId) })
}

// ----------------------------------------------------------------------------
// SideChat 侧栏问答
// ----------------------------------------------------------------------------

suspend fun HostClient.sideAsk(
    sessionId: String,
    question: String,
    quote: String? = null,
    agentId: String? = null,
    requestId: String? = null,
) {
    send("sessions.sideAsk", buildJsonObject {
        put("sessionId", sessionId)
        put("question", question)
        if (quote != null) put("quote", quote)
        if (agentId != null) put("agentId", agentId)
        if (requestId != null) put("requestId", requestId)
    })
}

suspend fun HostClient.sideStop(sessionId: String) {
    send("sessions.sideStop", buildJsonObject { put("sessionId", sessionId) })
}

suspend fun HostClient.sideClear(sessionId: String, undo: Boolean = false) {
    send("sessions.sideClear", buildJsonObject {
        put("sessionId", sessionId)
        if (undo) put("undo", true)
    })
}

suspend fun HostClient.sideAgents(sessionId: String): List<SideChatAgent> {
    val result = channel.request("sessions.sideAgents", buildJsonObject { put("sessionId", sessionId) }) as? JsonObject
    val agents = result?.get("agents") ?: JsonArray(emptyList())
    return ModelJson.decodeFromJsonElement(agents)
}

// ----------------------------------------------------------------------------
// ModelRequests 模型原始请求检视
// ----------------------------------------------------------------------------

suspend fun HostClient.modelRequests(sessionId: String, before: String? = null): ModelRequestsPage? =
    callNullable("sessions.modelRequests", buildJsonObject {
        put("sessionId", sessionId)
        if (before != null) put("before", before)
    })

suspend fun HostClient.modelRequestsOverview(sessionId: String): ModelRequestsOverview? =
    callNullable("sessions.modelRequestsOverview", buildJsonObject { put("sessionId", sessionId) })

suspend fun HostClient.modelRequestRaw(
    sessionId: String,
    raw: String,
    full: Boolean = false,
): ModelRequestRaw = call("sessions.modelRequestRaw", buildJsonObject {
    put("sessionId", sessionId)
    put("raw", raw)
    if (full) put("full", true)
})

// ----------------------------------------------------------------------------
// 附件上传、项目文件引用与 Blob 读取
// ----------------------------------------------------------------------------

/**
 * Uploads an attachment from raw bytes via the channel binary upload stream (`$stream`)
 * so the host reconstructs `source.bytes` as an `ArrayBuffer`.
 * `thumb` is an optional image data URL (`data:image/(webp|png|jpeg);base64,...`) or `null`.
 */
suspend fun HostClient.addAttachment(
    bytes: ByteArray,
    mimeType: String,
    name: String,
    thumb: String?,
): Attachment {
    val clearing = pictures.clearing
    val record: Attachment = call(
        method = "attachments.add",
        params = buildJsonObject {
            put("source", buildJsonObject {
                put("bytes", binaryUploadRef("bytes"))
                put("mimeType", mimeType)
                put("name", name)
            })
            put("thumb", thumb?.let { JsonPrimitive(it) } ?: JsonNull)
        },
        binaryUploads = mapOf("bytes" to bytes),
    )
    // The host keeps an image as it came, so opening it needs no download.
    if (record.type == "image") pictures.keep(bytes, attachmentId = record.id, since = clearing)
    return record
}

suspend fun HostClient.addProjectAttachment(projectPath: String, path: String): Attachment =
    call("attachments.add", buildJsonObject {
        put("source", buildJsonObject {
            put("projectPath", projectPath)
            put("path", path)
        })
        put("thumb", JsonNull)
    })

suspend fun HostClient.removeAttachment(id: String) {
    pictures.removed(id)
    send("attachments.remove", buildJsonObject { put("id", id) })
}

/** The ids among `ids` whose records the host still holds; it keeps them as a draft's from now. */
suspend fun HostClient.heldAttachments(ids: List<String>): List<String> =
    call("attachments.held", buildJsonObject { put("ids", JsonArray(ids.map { JsonPrimitive(it) })) })

/** Reads an uploaded attachment's raw bytes from the host before it is stored as a session blob. */
suspend fun HostClient.readAttachment(id: String): SessionBlob {
    val result = channel.request(
        "attachments.read",
        buildJsonObject {
            put("id", id)
        },
    ) as? JsonObject
    val mimeType = result?.str("mimeType")
    val bytes = result.bytes("bytes")
    if (mimeType == null || bytes == null) {
        throw HostRpcException(
            "internal",
            "Host returned malformed data for attachments.read",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    }
    return SessionBlob(mimeType = mimeType, bytes = bytes)
}

/** The picture of an unsent attachment, asked of the host only when it is not on this device. */
suspend fun HostClient.attachedPicture(id: String): ByteArray {
    val clearing = pictures.clearing
    pictures.bytes(attachmentId = id)?.let { return it }
    val read = readAttachment(id)
    if (read.mimeType.startsWith("image/")) pictures.keep(read.bytes, attachmentId = id, since = clearing)
    return read.bytes
}

/** The picture a thread keeps under [hash], asked of the host only when it is not on this device. */
suspend fun HostClient.sessionPicture(sessionId: String, hash: String): ByteArray {
    pictures.beginSessionUse(sessionId)
    val clearing = pictures.clearing
    try {
        pictures.bytes(hash, sessionId)?.let { return it }
        val read = blob(sessionId, hash)
        if (read.mimeType.startsWith("image/")) pictures.keep(read.bytes, hash, sessionId, since = clearing)
        return read.bytes
    } finally {
        pictures.finishSessionUse(sessionId)
    }
}

/** The host took [content]: the pictures in it are the session's from now on. */
internal fun HostClient.sent(content: List<UserContent>?, sessionId: String) {
    val attachments = content.orEmpty().mapNotNull { part ->
        ((part as? UserContent.Ref)?.ref as? ContentRef.AttachmentRef)?.attachment?.takeIf { it.type == "image" }?.id
    }
    if (attachments.isNotEmpty()) pictures.sent(attachments, sessionId)
}

suspend fun HostClient.blob(sessionId: String, hash: String): SessionBlob {
    val result = channel.request(
        "sessions.blob",
        buildJsonObject {
            put("sessionId", sessionId)
            put("hash", hash)
        },
    ) as? JsonObject
    val mimeType = result?.str("mimeType")
    val bytes = result.bytes("bytes")
    if (mimeType == null || bytes == null) {
        throw HostRpcException(
            "internal",
            "Host returned malformed data for sessions.blob",
            reason = HostRpcException.REASON_MALFORMED_RESPONSE,
        )
    }
    return SessionBlob(mimeType = mimeType, bytes = bytes)
}

// ----------------------------------------------------------------------------
// Overview 会话产出摘要与 GitHub Star 提示
// ----------------------------------------------------------------------------

suspend fun HostClient.sessionOutputs(sessionId: String): SessionOutputs =
    call("sessions.outputs", buildJsonObject { put("sessionId", sessionId) })

suspend fun HostClient.starState(): GitHubStarState = call("star.state")

suspend fun HostClient.star(): Boolean = call("star.add")

suspend fun HostClient.dismissStar() {
    send("star.dismiss")
}

suspend fun HostClient.starOpened() {
    send("star.opened")
}

// ----------------------------------------------------------------------------
// 多屏会话前台声明与延时退订协调器（1:1 对照 SessionScreens.swift）
// ----------------------------------------------------------------------------

/**
 * 协调多个页面同时打开或离开会话时的 `sessions.watch` / `sessions.unwatch` / `sessions.show` 顺序，
 * 避免页面切换竞争导致漏收实时补丁。
 */
class SessionScreens(
    private val client: HostClient,
    private val scope: CoroutineScope,
) {
    private val claims = ScreenClaims()
    private val watchMutex = Mutex()
    private val showMutex = Mutex()
    private var lastShown: List<String>? = null
    private var expiryJob: Job? = null

    val sessionIds: Set<String> get() = synchronized(claims) { claims.sessionIds }

    fun isOnScreen(sessionId: String): Boolean = synchronized(claims) { claims.isOnScreen(sessionId) }

    fun isWatched(sessionId: String): Boolean = synchronized(claims) { claims.isWatched(sessionId) }

    fun appear(screen: UUID, sessionId: String) {
        val requests = synchronized(claims) { claims.appear(screen, sessionId) }
        dispatch(requests)
    }

    fun disappear(screen: UUID, nowMillis: Long = System.currentTimeMillis()) {
        val requests = synchronized(claims) { claims.disappear(screen, nowMillis) }
        dispatch(requests)
        scheduleExpiry()
    }

    /** 主机丢弃离线期间补丁后立即释放全部缓存保留的会话监听。 */
    fun releaseKept() {
        val requests = synchronized(claims) { claims.releaseKept() }
        dispatch(requests)
    }

    /** 顺序排队后执行 `watchAndOpen`；若排队结束时该会话已离开屏幕则返回 null。 */
    suspend fun watchAndOpen(sessionId: String): SessionSnapshot? = watchMutex.withLock {
        if (!isOnScreen(sessionId)) return@withLock null
        client.watchAndOpen(sessionId)
    }

    /** 断线重连后重新监听所有当前在屏会话，并向主机上报最新前台列表。 */
    suspend fun reconnected() {
        val requests = synchronized(claims) {
            lastShown = null
            claims.reconnected()
        }
        val watchIds = requests.filterIsInstance<ScreenRequest.Watch>().map { it.sessionId }
        val showReqs = requests.filterIsInstance<ScreenRequest.Show>()
        watchMutex.withLock {
            for (id in watchIds) {
                runCatching { client.watch(id) }
            }
        }
        for (req in showReqs) {
            dispatchShow(req.sessionIds)
        }
    }

    private fun dispatch(requests: List<ScreenRequest>) {
        for (req in requests) {
            when (req) {
                is ScreenRequest.Watch -> scope.launch {
                    watchMutex.withLock { runCatching { client.watch(req.sessionId) } }
                }
                is ScreenRequest.Unwatch -> scope.launch {
                    watchMutex.withLock { runCatching { client.unwatch(req.sessionId) } }
                }
                is ScreenRequest.Show -> dispatchShow(req.sessionIds)
            }
        }
    }

    private fun dispatchShow(sessionIds: List<String>) {
        val shouldSend = synchronized(claims) {
            if (sessionIds == lastShown) {
                false
            } else {
                lastShown = sessionIds
                true
            }
        }
        if (!shouldSend) return
        scope.launch {
            showMutex.withLock { runCatching { client.show(sessionIds) } }
        }
    }

    private fun scheduleExpiry() {
        expiryJob?.cancel()
        val next = synchronized(claims) { claims.nextExpiryMillis } ?: return
        expiryJob = scope.launch {
            val wait = (next - System.currentTimeMillis()).coerceAtLeast(0L)
            delay(wait)
            val expired = synchronized(claims) { claims.expire(System.currentTimeMillis()) }
            dispatch(expired)
            scheduleExpiry()
        }
    }
}
