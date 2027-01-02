package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.client.createRoutine
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import java.util.UUID
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * A new routine on its way to its computer. The request goes on after its page is left, and the next
 * page takes up what still waits or was not made. Retrying the same draft after a lost answer reuses
 * its `requestId` so a newer computer returns what it already made, while older computers fall back
 * to checking the routine list.
 */
internal class RoutineCreation private constructor(
    val draft: RoutineDraft,
    val host: HostUiState,
    /** The computer's routines before the first try; null when they were not read. */
    private val known: Set<String>?,
    private val requestId: String,
) {
    private val outcome = CompletableDeferred<Result<Routine>>()

    /** The computer may have made it and not been able to say so. */
    private var unanswered = false

    val isActive: Boolean get() = !outcome.isCompleted

    fun matches(hostId: String?, candidate: RoutineDraft): Boolean =
        host.id == hostId && draft == candidate

    suspend fun await(): Result<Routine> = outcome.await()

    /** Older computers ignore `requestId`, so one already made there is told by being new and the same. */
    private suspend fun alreadyMade(client: HostClient): Routine? = known?.let { before ->
        client.routines().routines.firstOrNull { it.id !in before && it.name == draft.name && it.prompt == draft.prompt }
    }

    companion object {
        /**
         * Sends [draft]. Sending the same one again after [last] got no answer reuses its
         * `requestId` for newer computers and checks the list first for older ones.
         */
        /** Resumes an in-flight or failed creation when opening an empty form or re-opening the same copy. */
        fun resumeFor(
            stagedDraft: RoutineDraft?,
            stagedHostId: String?,
            pending: RoutineCreation?,
        ): Triple<RoutineDraft?, String?, RoutineCreation?> {
            val sent = pending?.takeIf { stagedDraft == null || it.matches(stagedHostId, stagedDraft) }
            return if (sent == null) Triple(stagedDraft, stagedHostId, null) else Triple(sent.draft, sent.host.id, sent)
        }

        fun start(
            scope: CoroutineScope,
            drafts: RoutineTextDrafts,
            client: HostClient,
            draft: RoutineDraft,
            host: HostUiState,
            known: Set<String>?,
            last: RoutineCreation?,
        ): RoutineCreation {
            drafts.creation?.takeIf { it.isActive && it.matches(host.id, draft) }?.let { return it }
            val previous = last ?: drafts.creation?.takeIf { it.matches(host.id, draft) }
            val retried = previous?.takeIf { it.unanswered && it.host.id == host.id && it.draft == draft }
            val creation = RoutineCreation(
                draft = draft,
                host = host,
                known = if (retried != null) retried.known else known,
                requestId = retried?.requestId ?: UUID.randomUUID().toString(),
            )
            drafts.creation = creation
            scope.launch {
                val result = runCatching {
                    (if (retried != null) creation.alreadyMade(client) else null)
                        ?: client.createRoutine(draft, creation.requestId)
                }
                creation.unanswered = result.isFailure && (retried != null || result.exceptionOrNull()?.leavesUnanswered == true)
                if (result.isSuccess) drafts.settle(creation)
                creation.outcome.complete(result)
            }
            return creation
        }

        private val Throwable.leavesUnanswered: Boolean
            get() = this !is HostRpcException || PendingSend.mayHaveArrived(this) ||
                reason == HostRpcException.REASON_MALFORMED_RESPONSE
    }
}
