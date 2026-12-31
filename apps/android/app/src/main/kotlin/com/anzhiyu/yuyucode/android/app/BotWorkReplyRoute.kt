package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.android.ui.bots.BotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.isBotRequestAwaitingApproval
import com.anzhiyu.yuyucode.android.ui.bots.isBotWorkHostRestricted
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotMainChatId
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotWorkRequestEntry
import com.anzhiyu.yuyucode.kit.model.PendingElicitation
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolContent
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HexCodec
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive

/** Mirrors remotePermissionId on the Bot's computer. Only a live chat card supplies the id to send. */
internal fun forwardedBotWorkRequestId(workHostId: String, workSessionId: String, requestId: String): String {
    val source = JsonArray(listOf(workHostId, workSessionId, requestId).map { JsonPrimitive(it) })
    return "remote-" + HexCodec.encode(CryptoPrimitives.sha256(source.toString().encodeToByteArray()))
}

/** A remote Bot assigns its own permission id when forwarding a tool request to a chat. */
internal fun matchingBotWorkReply(
    request: ThreadRequest,
    cards: List<BotWorkRequestEntry>,
    jobs: List<BotRequest>,
    workHostId: String,
    workSessionId: String,
    homeHostId: String,
    chatSessionId: String,
    botId: String,
    taskId: String?,
    entryId: String?,
): BotWorkRequestEntry? {
    val (tool, permission) = when (request) {
        is ThreadRequest.Permission -> request.tool to request.permission
        is ThreadRequest.Questions -> {
            if (request.questions != request.permission.questions) return null
            request.tool to request.permission
        }
        is ThreadRequest.PlanApproval -> {
            if (request.plan != request.permission.plan) return null
            request.tool to request.permission
        }
        is ThreadRequest.Elicitation -> {
            if (request.elicitation != request.permission.elicitation) return null
            request.tool to request.permission
        }
        else -> return null
    }
    if (permission.requestId.isBlank() || tool.permission != permission || tool.permissionResult != null) return null
    val job = jobs.singleOrNull {
        it.botId == botId && it.sessionId == workSessionId && (it.targetHostId ?: homeHostId) == workHostId &&
            (taskId.isNullOrBlank() || it.id == taskId) && it.supersededBy == null && isBotRequestAwaitingApproval(it)
    } ?: return null
    if (!job.escalatedSessionId.isNullOrBlank() && job.escalatedSessionId != chatSessionId) return null
    if (!entryId.isNullOrBlank() && job.escalatedEntryId != entryId) return null
    if (workHostId != homeHostId && job.escalatedEntryId.isNullOrBlank()) return null
    val evidence = tool.content.filter { it is ToolContent.Markdown && it.permissionLines != null } +
        tool.content.filterIsInstance<ToolContent.Diff>()
    val remoteId = if (workHostId != homeHostId) {
        forwardedBotWorkRequestId(workHostId, workSessionId, permission.requestId)
    } else null
    return cards.singleOrNull { card ->
        val forwarded = card.permission ?: return@singleOrNull false
        // Older link cards can use opaque ids. Keep their existing binding to the escalated entry.
        val legacyLink = remoteId != null && permission.elicitation is PendingElicitation.Url &&
            !forwarded.requestId.startsWith("remote-")
        card.waits && card.id.isNotBlank() && forwarded.requestId.isNotBlank() &&
            (job.escalatedEntryId.isNullOrBlank() || job.escalatedEntryId == card.id) &&
            (card.workHostId ?: homeHostId) == workHostId && card.workSessionId == workSessionId &&
            (card.askedBy == null || card.askedBy?.botId == botId) &&
            (forwarded.requestId == permission.requestId || forwarded.requestId == remoteId || legacyLink) &&
            forwarded.copy(requestId = permission.requestId) == permission &&
            card.toolTitle == tool.title && card.toolTitleTemplate == tool.titleTemplate &&
            card.toolKind == tool.toolKind && card.locations == tool.locations && card.rawInput == tool.rawInput &&
            card.commandInput == tool.commandInput && card.content == evidence
    }
}

internal suspend fun waitingLinkRequests(client: HostClient, sessionId: String): List<ThreadRequest> {
    val entries = try {
        client.requests(sessionId).entries
    } catch (error: HostRpcException) {
        if (error.code != "unknown_method" && error.code != "method_not_found") throw error
        client.snapshot(sessionId).entries
    }
    return waitingRequests(entries.map { ThreadEntry.fromJson(it) })
}

/** Keeps the work request as the tracking key and binds this attempt to a single receiving card. */
class BotWorkReplyRoute internal constructor(
    private val work: HostClient,
    private val home: HostClient,
    private val workSessionId: String,
    private val chatSessionId: String,
    private val paired: () -> Boolean,
    private val match: (ThreadRequest, List<BotWorkRequestEntry>) -> BotWorkRequestEntry?,
    private val show: () -> Unit,
) {
    private var boundCard: Pair<String, String>? = null

    /** Retry with the current connection checks, but never switch to a replacement card. */
    internal fun retainCardFrom(previous: BotWorkReplyRoute): Boolean {
        if (work !== previous.work || home !== previous.home || workSessionId != previous.workSessionId ||
            chatSessionId != previous.chatSessionId
        ) return false
        val bound = previous.boundCard ?: return true
        if (boundCard != null && boundCard != bound) return false
        boundCard = bound
        return true
    }

    private suspend fun chatCard(request: ThreadRequest): ThreadRequest.BotWorkRequest? {
        if (!request.isBotWorkHostRestricted || !paired()) return null
        val cards = waitingLinkRequests(home, chatSessionId).filterIsInstance<ThreadRequest.BotWorkRequest>()
        currentCoroutineContext().ensureActive()
        if (!paired()) return null
        val card = match(request, cards.map { it.entry }) ?: return null
        val key = card.id to (card.permission?.requestId ?: return null)
        if (boundCard != null && boundCard != key) return null
        boundCard = key
        return ThreadRequest.BotWorkRequest(card)
    }

    internal fun openChat() {
        if (paired()) show()
    }

    internal suspend fun stillWaiting(client: HostClient, sessionId: String, request: ThreadRequest): Boolean = try {
        when {
            client === work && sessionId == workSessionId -> {
                val card = waitingLinkRequests(client, sessionId).singleOrNull { it.answerKey == request.answerKey }
                card != null && card.approvalSubject() == request.approvalSubject()
            }
            client === home && sessionId == chatSessionId -> chatCard(request) != null
            else -> false
        }
    } catch (error: HostRpcException) {
        if (error.code != "not_found") throw error
        false
    }

    internal suspend fun submit(
        client: HostClient,
        sessionId: String,
        request: ThreadRequest,
        decision: String,
        payload: Map<String, Any?>,
        stillCurrent: () -> Boolean = { true },
    ): Any? {
        fun changed(): Nothing =
            throw HostRpcException("request_changed", YuyuStrings.t("Respond to this request in the Bot's chat."))

        currentCoroutineContext().ensureActive()
        if (!stillCurrent()) changed()
        if (client === work && sessionId == workSessionId) {
            val call = answerCall(sessionId, request, decision, payload) ?: changed()
            return call(client)
        }
        if (client !== home || sessionId != chatSessionId) changed()
        try {
            val card = chatCard(request)
            currentCoroutineContext().ensureActive()
            if (!stillCurrent() || !paired()) changed()
            val call = card?.let { answerCall(sessionId, it, decision, payload) }
            if (call != null) return call(client)
        } catch (error: HostRpcException) {
            if (error.code != "not_found") throw error
        }
        // Losing a receiving card does not establish that the work request was withdrawn.
        currentCoroutineContext().ensureActive()
        if (stillCurrent()) openChat()
        changed()
    }
}

internal fun botWorkReplyRoute(
    work: HostModel,
    workSessionId: String,
    home: HostModel?,
    request: ThreadRequest,
    botRef: BotSessionRef?,
    job: BotRequest?,
    route: BotWorkApprovalRoute.Direct,
    taskId: String? = botRef?.requestId,
): BotWorkReplyRoute? {
    if (!request.isBotWorkHostRestricted) return null
    val isLink = request is ThreadRequest.Elicitation && request.elicitation is PendingElicitation.Url
    if (!isLink && (home == null || home.id == work.id)) return null
    val chatSessionId = if (route.targetHostId == work.id && route.targetSessionId == workSessionId) {
        route.fallbackSessionId ?: return null
    } else {
        route.targetSessionId
    }
    val app = work.app ?: return null
    val receiver = home ?: work
    val workEpoch = work.state.value.connectionEpoch
    val homeEpoch = receiver.state.value.connectionEpoch
    val botId = botRef?.botId ?: job?.botId.orEmpty()
    return BotWorkReplyRoute(
        work.client, receiver.client, workSessionId, chatSessionId,
        paired = {
            // The receiving computer can answer for a work computer that is currently offline.
            app.pairedBotHomeHostById(work.id) === work && app.pairedBotHomeHostById(receiver.id) === receiver &&
                work.state.value.connectionEpoch == workEpoch && receiver.state.value.onlineEpoch == homeEpoch &&
                !app.lock.locked.value
        },
        match = { ask, cards ->
            val ref = work.state.value.session(workSessionId)?.bot ?: botRef
            val expectedHome = if (!ref?.homeHostId.isNullOrBlank()) {
                resolveBotHomeHostId(work.id, ref, app.state.value.hosts.associate { it.id to it.state.value })
            } else {
                receiver.id
            }
            if (expectedHome != receiver.id || botId.isBlank() ||
                (ref != null && (ref.botId != botId || ref.role != BotSessionRef.Role.WORK)) ||
                (!ref?.requestId.isNullOrBlank() && ref?.requestId != taskId)
            ) null else matchingBotWorkReply(
                ask, cards, receiver.state.value.botRequests, work.id, workSessionId, receiver.id,
                chatSessionId, botId, taskId, job?.escalatedEntryId,
            )
        },
        show = {
            val state = receiver.state.value
            val focus = taskId ?: job?.id
            val session = state.botRequests.singleOrNull {
                it.id == focus && it.botId == botId && it.sessionId == workSessionId &&
                    (it.targetHostId ?: receiver.id) == work.id && isBotRequestAwaitingApproval(it)
            }?.escalatedSessionId?.takeIf { it.isNotBlank() } ?: chatSessionId
            val bot = state.bots.singleOrNull {
                it.chatForSessionId(session) != null || it.mainSessionId == session
            } ?: state.bot(botId)
            app.requests.closeSheet()
            app.navigateTo(
                AppRoute.BotChat(
                    hostId = receiver.id,
                    botId = bot?.id ?: botId,
                    chatId = bot?.chatForSessionId(session)?.id ?: resolveBotMainChatId(bot),
                    focusRequestId = focus,
                ),
            )
        },
    )
}
