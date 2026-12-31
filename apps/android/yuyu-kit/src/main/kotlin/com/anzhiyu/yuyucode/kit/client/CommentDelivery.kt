package com.anzhiyu.yuyucode.kit.client

import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.ArtifactComment
import com.anzhiyu.yuyucode.kit.model.ArtifactComments
import com.anzhiyu.yuyucode.kit.model.CommentThread
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.UserContent
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

/** The task and artifact sheets share a document's receipts even after changing the target session. */
class CommentDelivery internal constructor(
    private val client: HostClient,
    private val scope: CoroutineScope,
    private val wait: suspend (Long) -> Unit,
    private val store: CommentDeliveryStore?,
) {
    private inner class Document(val id: String) {
        private val owner = store?.account
        fun current() = store?.current(owner) != false
        val sending = Mutex()
        val writing = Mutex()
        @Volatile var batches = emptyList<CommentBatch>()

        suspend fun load() {
            batches = store?.load(id, owner) ?: batches
        }

        suspend fun save(next: List<CommentBatch>) {
            store?.save(id, next, owner)
            batches = next
        }

        suspend fun received(batch: CommentBatch) {
            save(batches.map { if (it == batch) it.copy(received = true) else it })
        }
    }

    private val documents = ConcurrentHashMap<String, Document>()

    // The paired computer can finish signing in while the same host model stays alive.
    private fun document(id: String): Document = documents.compute(id) { _, previous ->
        previous?.takeIf { it.current() } ?: Document(id)
    }!!

    suspend fun reply(id: String, threadId: String, body: String): CommentThread {
        val document = document(id)
        return document.writing.withLock {
            if (!document.current()) throw CancellationException()
            client.reply(id, threadId, body)
        }
    }

    private data class Snapshot(val threads: Map<String, CommentThread>, val complete: Boolean)

    private suspend fun read(id: String): Snapshot {
        val rows = client.call<JsonArray>("artifacts.comments", buildJsonObject { put("id", id) })
        val threads = rows.mapNotNull { row ->
            try {
                ModelJson.decodeFromJsonElement<CommentThread>(row).takeIf { thread ->
                    !thread.indexed || thread.drafts.all { validCommentReference(it.n, it.createdAt) }
                }
            } catch (_: IllegalArgumentException) {
                null
            }
        }
        return Snapshot(threads.associateBy { it.id }, complete = threads.size == rows.size)
    }

    // A pending, missing or unreadable result is not a miss.
    private suspend fun receipt(send: PendingSend): Boolean {
        val result = client.request("sessions.checkSend", buildJsonObject {
            put("scope", send.scope)
            put("requestId", send.requestId)
        }) as? JsonObject ?: throw UnconfirmedComments()
        if ("pending" in result && result["pending"] != JsonPrimitive(false)) throw UnconfirmedComments()
        return when (result["sent"]) {
            JsonPrimitive(true) -> true
            JsonPrimitive(false) -> false
            else -> throw UnconfirmedComments()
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
        val document = document(id)
        return document.sending.withLock {
            document.load()
            val ids = shown.mapTo(mutableSetOf()) { it.id }
            val missed = mutableListOf<CommentBatch>()
            for (batch in document.batches) {
                if (batch.received || batch.threads.none { it.id in ids }) continue
                if (!document.current()) throw CancellationException()
                val received = try {
                    receipt(batch.send)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: HostRpcException) {
                    // Only a user retry may proceed when an older host cannot check the receipt.
                    if (!e.isMethodUnavailable) throw UnconfirmedComments()
                    false
                } catch (_: Exception) {
                    throw UnconfirmedComments()
                }
                if (received) document.received(batch) else missed.add(batch)
            }

            if (!document.current()) throw CancellationException()
            val current = read(id).threads
            val selected = shown.distinctBy { it.id }.mapNotNull { thread ->
                current[thread.id]?.let { thread.selection(it) }
            }
            val delivered = document.batches.filter { it.received }.flatMap { it.threads }.groupBy { it.id }
            val outgoing = selected.mapNotNull { it.newText(current.getValue(it.id), delivered[it.id].orEmpty()) }
            if (outgoing.isNotEmpty()) {
                val identity = PendingSend.fingerprint(listOf(
                    ArtifactComments.sent(id, title, version, outgoing),
                    ModelJson.encodeToString(outgoing.map { it.comments }),
                ))
                val previous = missed.firstOrNull { it.send.scope == session && it.send.message == identity }
                val pending = PendingSend.next(previous?.send, session, identity)
                val batch = CommentBatch(pending, outgoing.map { thread ->
                    // A legacy mark covers the whole thread, including any previously queued prefix.
                    if (thread.indexed) thread.snapshot() else selected.first { it.id == thread.id }.snapshot()
                })
                val prompt = ArtifactComments.prompt(id, title, version, outgoing)
                // Flush before queueing. A process killed while awaiting the RPC can now check this ID.
                document.save(document.batches - missed.toSet() + batch)
                currentCoroutineContext().ensureActive()
                try {
                    client.queue(session, listOf(UserContent.Text(prompt)), requestId = pending.requestId)
                } catch (error: Throwable) {
                    if (previous == null && error is HostRpcException && !PendingSend.mayHaveArrived(error)) {
                        document.save(document.batches - batch)
                    } else {
                        confirm(document, batch, onConfirmed)
                    }
                    throw error
                }
                document.received(batch)
            } else if (missed.isNotEmpty()) {
                document.save(document.batches - missed.toSet())
            }
            val sentToSelection = document.batches.any {
                it.received && it.send.scope == session && it.threads.any { thread -> thread.id in ids }
            }
            mark(document, ids)
            selected.isNotEmpty() && sentToSelection
        }
    }

    private fun confirm(document: Document, batch: CommentBatch, onConfirmed: suspend () -> Unit) {
        scope.launch {
            val received = batch.send.confirmVia({ document.current() && batch in document.batches }, wait) { receipt(batch.send) }
            if (!received) return@launch
            document.sending.withLock {
                runCatching {
                    document.load()
                    if (batch !in document.batches) return@withLock
                    document.received(batch)
                    mark(document, batch.threads.mapTo(mutableSetOf()) { it.id })
                    onConfirmed()
                }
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

    private fun fingerprint(rows: List<ArtifactComment>): String =
        PendingSend.fingerprint(listOf(ModelJson.encodeToString(rows.map { it.copy(n = null) })))

    private fun CommentThread.snapshot(): SentThread {
        if (!indexed) return SentThread(id, emptyList(), userComments.size, fingerprint(userComments))
        val refs = drafts.map { SentComment(checkNotNull(it.n), it.createdAt) }
        return SentThread(id, refs, history = if (refs.isEmpty()) fingerprint(comments) else null)
    }

    private fun CommentThread.coveredBy(earlier: List<SentThread>): Set<ArtifactComment> {
        val numbered = earlier.flatMapTo(mutableSetOf()) { it.comments }
        val covered = drafts.filterTo(mutableSetOf()) { comment ->
            comment.n?.let { SentComment(it, comment.createdAt) in numbered } == true
        }
        // A new host may have assigned numbers since an older host accepted the prefix.
        for (sent in earlier) {
            if (sent.legacyFingerprint == null) continue
            val prefix = userComments.take(sent.legacyCount)
            if (fingerprint(prefix) == sent.legacyFingerprint) covered.addAll(prefix.filter { it.sentAt == null })
        }
        return covered
    }

    private fun CommentThread.newText(live: CommentThread, earlier: List<SentThread>): CommentThread? {
        if (earlier.isEmpty()) return this
        if (drafts.isEmpty()) return takeUnless { snapshot() in earlier }
        // A shorter selection may be contained in a longer, already delivered legacy prefix.
        val added = drafts - live.coveredBy(earlier)
        return if (added.isEmpty()) null else copy(comments = added)
    }

    private suspend fun mark(document: Document, ids: Set<String>) {
        val delivered = document.batches.filter { it.received && it.threads.any { thread -> thread.id in ids } }
        if (delivered.isEmpty()) return
        // Only a legacy whole-thread mark could include a reply that arrives during the write.
        if (delivered.any { batch -> batch.threads.any { it.legacyFingerprint != null } }) {
            document.writing.withLock { markDelivered(document, delivered) }
        } else {
            markDelivered(document, delivered)
        }
    }

    private suspend fun markDelivered(document: Document, delivered: List<CommentBatch>) {
        if (!document.current()) throw CancellationException()
        val latest = read(document.id)
        for ((session, batches) in delivered.groupBy { it.send.scope }) {
            val done = mutableSetOf<String>()
            val ready = batches.flatMap { it.threads }.groupBy { it.id }.mapNotNull { (id, scopes) ->
                val live = latest.threads[id]
                // A missing row in a partial read is not proof that the thread was deleted.
                if (live == null && !latest.complete) return@mapNotNull null
                if (live == null || !live.isPending) {
                    done.add(id)
                    return@mapNotNull null
                }
                val exact = live.snapshot() in scopes
                if (!live.indexed && !exact) return@mapNotNull null
                done.add(id)
                if (exact) return@mapNotNull live
                // Only mark references still pending, never a reply added after queueing.
                val covered = live.coveredBy(scopes)
                val remaining = live.drafts.filter { it in covered }
                if (remaining.isEmpty()) null else live.copy(comments = remaining)
            }
            if (!document.current()) throw CancellationException()
            if (ready.isNotEmpty()) client.markSent(document.id, ready, session)
            if (done.isNotEmpty()) {
                document.save(document.batches.mapNotNull { batch ->
                    if (batch !in batches) return@mapNotNull batch
                    val left = batch.threads.filterNot { it.id in done }
                    if (left.isEmpty()) null else batch.copy(threads = left)
                })
            }
        }
    }
}
