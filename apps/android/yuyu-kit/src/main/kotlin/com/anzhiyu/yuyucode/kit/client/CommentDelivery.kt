package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ArtifactComments
import com.anzhiyu.yuyucode.kit.model.CommentThread
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.UserContent
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** The task and artifact sheets share one delivery record per computer, document and session. */
class CommentDelivery internal constructor(
    private val client: HostClient,
    private val scope: CoroutineScope,
    private val wait: suspend (Long) -> Unit,
) {
    private class Document {
        val sending = Mutex()
        val writing = Mutex()
        val targets = mutableMapOf<String, Target>()
    }

    private class Target {
        val delivered = mutableMapOf<String, CommentThread>()
        @Volatile var waiting: Attempt? = null

        fun received(threads: List<CommentThread>) {
            waiting = null
            for (thread in threads) {
                val previous = delivered[thread.id]
                if (previous == null || !previous.comments.containsAll(thread.comments)) delivered[thread.id] = thread
            }
        }
    }

    private class Attempt(val send: PendingSend, val threads: List<CommentThread>, val error: Throwable)
    private val documents = ConcurrentHashMap<String, Document>()

    suspend fun reply(id: String, threadId: String, body: String): CommentThread =
        documents.getOrPut(id) { Document() }.writing.withLock { client.reply(id, threadId, body) }

    // Delivery needs a complete read. A partial preview is not a receipt.
    private suspend fun read(id: String): Map<String, CommentThread> =
        client.call<List<CommentThread>>("artifacts.comments", buildJsonObject { put("id", id) }).associateBy { it.id }

    // Only a definitive miss permits replacing the request with a different set of comments.
    private suspend fun receipt(session: String, requestId: String): Boolean? {
        val result = client.request("sessions.checkSend", buildJsonObject {
            put("scope", session)
            put("requestId", requestId)
        }) as? JsonObject ?: return null
        if ("pending" in result && result["pending"] != JsonPrimitive(false)) return null
        return when (result["sent"]) {
            JsonPrimitive(true) -> true
            JsonPrimitive(false) -> false
            else -> null
        }
    }

    suspend fun send(
        id: String,
        title: String,
        version: Int,
        shown: List<CommentThread>,
        session: String,
        onConfirmed: suspend () -> Unit = {},
    ): Boolean {
        val document = documents.getOrPut(id) { Document() }
        return document.sending.withLock {
            val target = document.targets.getOrPut(session) { Target() }
            try {
                val before = target.waiting
                val received = if (before == null) null else {
                    try {
                        receipt(session, before.send.requestId)
                    } catch (error: HostRpcException) {
                        if (error.code != "unknown_method") throw error
                        null
                    }
                }
                if (before != null && received == true) target.received(before.threads)
                val current = read(id)
                val selected = shown.distinctBy { it.id }.mapNotNull { thread ->
                    val live = current[thread.id] ?: return@mapNotNull null
                    thread.selection(live)
                }
                if (selected.isEmpty()) return@withLock false
                val outgoing = selected.mapNotNull { it.newText(target.delivered[it.id]) }
                if (outgoing.isNotEmpty()) {
                    val identity = PendingSend.fingerprint(listOf(
                        ArtifactComments.sent(id, title, version, outgoing),
                        ModelJson.encodeToString(outgoing.map { it.comments }),
                    ))
                    if (received == false && before?.send?.message != identity) target.waiting = null
                    val prior = target.waiting
                    if (prior != null && prior.send.message != identity) throw prior.error
                    val pending = PendingSend.next(prior?.send, session, identity)
                    val prompt = ArtifactComments.prompt(id, title, version, outgoing)
                    try {
                        client.queue(session, listOf(UserContent.Text(prompt)), requestId = pending.requestId)
                    } catch (error: Throwable) {
                        if (prior == null) pending.failed(error)?.let { failed ->
                            val attempt = Attempt(failed, selected, error)
                            target.waiting = attempt
                            scope.launch {
                                if (!failed.confirm(client, { target.waiting === attempt }, wait)) return@launch
                                document.sending.withLock {
                                    if (target.waiting !== attempt) return@launch
                                    target.received(selected)
                                    runCatching {
                                        mark(id, document, session, target, selected)
                                        onConfirmed()
                                    }
                                }
                            }
                        }
                        throw error
                    }
                    target.received(selected)
                }
                mark(id, document, session, target, selected)
                true
            } finally {
                if (target.delivered.isEmpty() && target.waiting == null) document.targets.remove(session)
            }
        }
    }

    private val CommentThread.drafts get() = comments.filter { !it.byAgent && it.sentAt == null }
    private val CommentThread.userComments get() = comments.filterNot { it.byAgent }
    private val CommentThread.indexed get() = comments.any { it.n != null }

    private fun CommentThread.selection(live: CommentThread): CommentThread? {
        if (!isPending || !live.isPending || indexed != live.indexed) return null
        if (!indexed) return takeIf { live.comments.take(comments.size) == comments }
        val chosen = drafts.toSet()
        if (chosen.isEmpty()) return takeIf { live.comments == comments }
        val remaining = live.drafts.filter { it in chosen }
        return if (remaining.isEmpty()) null else copy(comments = remaining)
    }

    private fun CommentThread.newText(previous: CommentThread?): CommentThread? {
        if (this == previous) return null
        val pending = drafts
        // Reopening a thread without adding a draft explicitly sends its history again.
        if (pending.isEmpty()) return this
        val already = previous?.drafts.orEmpty()
        val added = when {
            indexed -> pending - already.toSet()
            already.take(pending.size) == pending -> return null
            pending.take(already.size) == already -> pending.drop(already.size)
            else -> pending
        }
        return if (added.isEmpty()) null else copy(comments = added)
    }

    private suspend fun mark(
        id: String,
        document: Document,
        session: String,
        target: Target,
        selected: List<CommentThread>,
    ) = document.writing.withLock {
        val latest = read(id)
        val ready = selected.mapNotNull { target.delivered[it.id] }.mapNotNull { thread ->
            val live = latest[thread.id]
            when {
                live == null || !live.isPending -> {
                    target.delivered.remove(thread.id)
                    null
                }
                !thread.indexed -> thread.takeIf { !live.indexed && live.userComments == thread.userComments }
                else -> thread.selection(live)
            }
        }
        if (ready.isNotEmpty()) {
            client.markSent(id, ready, session)
            for (thread in ready) target.delivered.remove(thread.id)
        }
    }
}
