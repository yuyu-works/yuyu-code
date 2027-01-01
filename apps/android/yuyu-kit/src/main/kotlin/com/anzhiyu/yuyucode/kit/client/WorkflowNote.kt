package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.flow.updateAndGet
import kotlinx.coroutines.withContext
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.model.UserContent

/**
 * What is typed to a workflow's steps and has not gone. This device keeps it as it keeps a session's
 * draft, with the send whose answer never came, so the same words sent again run once, also after
 * the app was closed.
 */
class WorkflowNote(
    workflow: String,
    private val hostId: String,
    /** Asked each time: a computer that was removed keeps nothing any more. */
    private val drafts: () -> DraftStore?,
) {
    /** Where a workflow note goes: a step session or the workflow itself, and the computer running it. */
    data class Target(
        val scope: String,
        val hostId: String? = null,
    )

    data class State(
        val text: String = "",
        val sending: Boolean = false,
        /** The send that may have arrived: its answer is on its way or never came. */
        val unsure: PendingSend? = null,
    ) {
        val ready: Boolean get() = !sending && text.isNotBlank()
    }

    private val key = key(workflow)
    private val _state = MutableStateFlow(
        drafts()?.read(hostId, key).let { saved -> State(text = saved?.text.orEmpty(), unsure = saved?.pending) },
    )
    val state: StateFlow<State> = _state.asStateFlow()

    fun write(text: String) {
        if (text == _state.value.text) return
        // With nothing left to send there is nothing to ask about either.
        keep { it.copy(text = text, unsure = it.unsure?.takeIf { text.isNotBlank() }) }
    }

    /**
     * Sends it to what [find] says it goes to now, a step's session or the workflow itself. Returns
     * where it went, null with nothing to send, and throws why it did not; it stays then.
     */
    suspend fun send(
        clientFor: (hostId: String?) -> HostClient?,
        find: suspend () -> Target,
        run: suspend (client: HostClient, words: String, requestId: String) -> Unit,
    ): Target? {
        if (!_state.value.ready) return null
        _state.update { it.copy(sending = true) }
        try {
            val words = _state.value.text.trim()
            val message = message(words)
            val before = _state.value.unsure
            // The step it went to can be over by now, and the next one must not get it as well.
            if (before != null && before.message == message) {
                val priorClient = clientFor(before.hostId)
                if (priorClient != null && arrived(before, priorClient)) {
                    finish(before)
                    return Target(before.scope, before.hostId)
                }
            }
            val target = find()
            val targetHostId = target.hostId?.takeIf { it.isNotBlank() && it != hostId }
            val targetClient = clientFor(targetHostId)
                ?: throw IllegalStateException("Target computer is not paired on this device.")
            val send = PendingSend.next(before, target.scope, message, hostId = targetHostId)
            // On the disk before it goes, for an app that is closed before the answer comes.
            keep { it.copy(unsure = send.copy(unsure = true)) }
            withContext(Dispatchers.IO) { drafts()?.flushNow() }
            try {
                run(targetClient, words, send.requestId)
            } catch (error: Throwable) {
                if (_state.value.unsure?.requestId == send.requestId) {
                    keep { it.copy(unsure = send.failed(error)) }
                    drafts()?.flush()
                }
                throw error
            }
            finish(send)
            return Target(target.scope, targetHostId)
        } finally {
            _state.update { it.copy(sending = false) }
        }
    }

    /** Asks the host about a send without an answer until it says that it arrived. */
    suspend fun check(client: HostClient, wait: suspend (Long) -> Unit = { delay(it) }) {
        val sent = _state.value.takeUnless { it.sending }?.unsure ?: return
        val came = sent.confirm(
            client, isCurrent = { _state.value.let { !it.sending && it.unsure?.requestId == sent.requestId } }, wait = wait,
        )
        if (came) finish(sent)
    }

    private suspend fun arrived(send: PendingSend, client: HostClient): Boolean = try {
        client.checkSend(send.scope, send.requestId)
    } catch (error: HostRpcException) {
        if (error.code != "unknown_method") throw error
        false
    }

    /** The host has it, so it goes unless something else is written by now. */
    private fun finish(send: PendingSend) {
        if (_state.value.unsure?.requestId != send.requestId) return
        keep { it.copy(text = it.text.takeUnless { text -> message(text) == send.message }.orEmpty(), unsure = null) }
        drafts()?.flush()
    }

    private fun keep(change: (State) -> State) {
        val now = _state.updateAndGet(change)
        drafts()?.save(hostId, key, SessionDraft(text = now.text, pending = now.unsure))
    }

    companion object {
        /** Where the drafts of a computer hold it. */
        fun key(workflow: String): String = "workflow/$workflow"

        private fun message(words: String): String = PendingSend.message(listOf(UserContent.Text(words)))
    }
}
