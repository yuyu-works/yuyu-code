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
import kotlinx.coroutines.yield

private const val LINK_REPLY_MS = 15_000L

internal sealed interface LinkReply {
    data class Confirmed(val result: Any?) : LinkReply
    data class Failed(val error: Throwable) : LinkReply
    data object Unconfirmed : LinkReply
    data object ConfirmedEarlier : LinkReply
}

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
    ): LinkReply {
        val previous = uncertain[key]
        // A second tap may time out while it is only reading. The original receipt
        // can still settle this request, and only the first confirmation should count.
        val attempt = previous ?: Attempt(request, primary)
        val started = TimeSource.Monotonic.markNow()
        var active = true
        fun timely() = active && started.elapsedNow().inWholeMilliseconds < LINK_REPLY_MS
        fun confirmedEarlier() = previous != null && uncertain[key] !== previous
        fun current() = timely() && !confirmedEarlier() && stillCurrent()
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
                var target = primary
                if (previous != null) {
                    val last = previous.target
                    val fresh = primary.takeIf { last.matches(it) } ?: fallback?.takeIf { last.matches(it) }
                    if (previous.request.approvalSubject() != request.approvalSubject() ||
                        fresh == null || (last.bot != null && fresh.bot?.retainCardFrom(last.bot) != true) ||
                        !fresh.waiting(request)
                    ) {
                        if (current()) {
                            primary.bot?.openChat()
                            refresh()
                        }
                        changed()
                    }
                    target = fresh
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
        val result = withTimeoutOrNull(LINK_REPLY_MS) { receipt.await() }
        val timedOut = result == null || !timely()
        active = false
        if (confirmedEarlier()) {
            receipt.cancel()
            return LinkReply.ConfirmedEarlier
        }
        if (!timedOut && result != null) {
            val error = result.exceptionOrNull()
            if (error == null) {
                uncertain.remove(key)
                return LinkReply.Confirmed(result.getOrNull())
            }
            if (!PendingSend.mayHaveArrived(error)) return LinkReply.Failed(error)
        }

        uncertain[key] = attempt
        // A read can update the card, but never authorizes another write or opens a page.
        scope.launch {
            val pending = runCatching { withTimeoutOrNull(5_000L) { attempt.target.waiting(request) } }.getOrNull()
            if (pending == false && isActive && uncertain[key] === attempt) refresh()
        }
        scope.launch {
            try {
                // Publish the timeout before a receipt that became ready on the same turn.
                yield()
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
        return LinkReply.Unconfirmed
    }
}
