package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import kotlin.time.TimeSource
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

internal class LinkDestination(
    val client: HostClient,
    val sessionId: String,
    val bot: BotWorkReplyRoute? = null,
) {
    suspend fun waiting(request: ThreadRequest): Boolean {
        if (bot != null) return bot.stillWaiting(client, sessionId, request)
        val card = waitingLinkRequests(client, sessionId).singleOrNull { it.answerKey == request.answerKey }
        return card?.approvalSubject() == request.approvalSubject()
    }

    fun matches(other: LinkDestination?) =
        other != null && client === other.client && sessionId == other.sessionId && (bot == null) == (other.bot == null)
}

/** One deadline covers the receipt check, the answer and any restricted-host fallback. */
internal class LinkReplies(private val scope: CoroutineScope) {
    private class Attempt(val request: ThreadRequest, var target: LinkDestination)
    private val uncertain = mutableMapOf<Pair<String, String>, Attempt>()

    suspend fun submit(
        key: Pair<String, String>,
        request: ThreadRequest,
        primary: LinkDestination,
        fallback: LinkDestination?,
        decision: String,
        payload: Map<String, Any?>,
        call: suspend () -> Any?,
        retry: (suspend () -> Any?)?,
        stillCurrent: () -> Boolean,
        refresh: () -> Unit,
        lateReceipt: () -> Unit,
    ): Result<Any?>? {
        val previous = uncertain[key]
        val attempt = Attempt(request, previous?.target ?: primary)
        val started = TimeSource.Monotonic.markNow()
        var active = true
        fun timely() = active && started.elapsedNow().inWholeMilliseconds < 15_000L
        fun current() = timely() && stillCurrent()
        fun changed(): Nothing =
            throw HostRpcException("request_changed", YuyuStrings.t("This request changed. Review it and confirm again."))

        suspend fun send(target: LinkDestination, answer: suspend () -> Any?): Any? {
            if (!current()) changed()
            attempt.target = target
            val bot = target.bot ?: return answer()
            return bot.submit(target.client, target.sessionId, request, decision, payload, ::current)
        }

        // The host can still acknowledge the call after the UI has stopped waiting for it.
        val receipt = scope.async(start = CoroutineStart.UNDISPATCHED) {
            runCatching {
                val target = attempt.target
                if (previous != null) {
                    if (previous.request.approvalSubject() != request.approvalSubject() ||
                        (!target.matches(primary) && !target.matches(fallback)) || !target.waiting(request)
                    ) {
                        if (current()) {
                            primary.bot?.openChat()
                            refresh()
                        }
                        changed()
                    }
                    if (uncertain[key] !== previous) changed()
                    if (target.matches(fallback) && retry != null) return@runCatching send(target, retry)
                }
                try {
                    send(target, call)
                } catch (error: HostRpcException) {
                    if (error.code != "restricted" || retry == null || !current()) throw error
                    send(fallback ?: primary, retry)
                }
            }
        }
        val result = withTimeoutOrNull(15_000L) { receipt.await() }
        val timedOut = result == null || !timely()
        active = false
        if (!timedOut && result?.exceptionOrNull()?.let { PendingSend.mayHaveArrived(it) } != true) {
            if (result?.isSuccess == true) uncertain.remove(key)
            return result
        }

        uncertain[key] = attempt
        // A read can update the card, but never authorizes another write or opens a page.
        scope.launch {
            val pending = runCatching { withTimeoutOrNull(5_000L) { attempt.target.waiting(request) } }.getOrNull()
            if (pending == false && isActive && uncertain[key] === attempt) refresh()
        }
        scope.launch {
            try {
                val late = withTimeoutOrNull(45_000L) { receipt.await() }
                if (late?.isSuccess == true && isActive && uncertain[key] === attempt) {
                    uncertain.remove(key)
                    lateReceipt()
                    refresh()
                }
            } finally {
                receipt.cancel()
            }
        }
        return null
    }
}
