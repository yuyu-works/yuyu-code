package com.anzhiyu.yuyucode.android.ui.routines.cards

import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.client.PendingSend
import com.anzhiyu.yuyucode.kit.client.createRoutine
import com.anzhiyu.yuyucode.kit.client.routines
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.Routine
import com.anzhiyu.yuyucode.kit.model.RoutineDraft
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * A new routine on its way to its computer. The request goes on after its page is left, and the next
 * page takes up what still waits or was not made.
 */
internal class RoutineCreation private constructor(
    val draft: RoutineDraft,
    val host: HostUiState,
    /** The computer's routines before the first try; null when they were not read. */
    private val known: Set<String>?,
) {
    private val outcome = CompletableDeferred<Result<Routine>>()

    /** The computer may have made it and not been able to say so. */
    private var unanswered = false

    suspend fun await(): Result<Routine> = outcome.await()

    /** `routines.create` carries no id of its own, so one already made is told by being new and the same. */
    private suspend fun alreadyMade(client: HostClient): Routine? = known?.let { before ->
        client.routines().routines.firstOrNull { it.id !in before && it.name == draft.name && it.prompt == draft.prompt }
    }

    companion object {
        /** Sends [draft]. The same one sent again after [last] got no answer is looked for first. */
        fun start(
            scope: CoroutineScope,
            drafts: RoutineTextDrafts,
            client: HostClient,
            draft: RoutineDraft,
            host: HostUiState,
            known: Set<String>?,
            last: RoutineCreation?,
        ): RoutineCreation {
            val retried = last?.takeIf { it.unanswered && it.host.id == host.id && it.draft == draft }
            val creation = RoutineCreation(draft, host, if (retried != null) retried.known else known)
            drafts.creation = creation
            scope.launch {
                val result = runCatching {
                    (if (retried != null) creation.alreadyMade(client) else null) ?: client.createRoutine(draft)
                }
                creation.unanswered = retried != null || result.exceptionOrNull()?.leavesUnanswered == true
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
