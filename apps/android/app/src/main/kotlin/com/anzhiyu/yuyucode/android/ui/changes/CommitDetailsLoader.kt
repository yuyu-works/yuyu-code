package com.anzhiyu.yuyucode.android.ui.changes

import androidx.compose.runtime.mutableStateMapOf
import com.anzhiyu.yuyucode.android.app.runCatchingActive
import com.anzhiyu.yuyucode.kit.model.CommitDetails
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Load state for one expanded commit in the Changes commit tree. */
internal sealed interface CommitDetailState {
    data object Loading : CommitDetailState
    data class Ready(val details: CommitDetails) : CommitDetailState
    data class Failed(val message: String) : CommitDetailState
}

/**
 * Manages expanded commit detail loads, recording failures so the row shows an error with retry
 * instead of an endless spinner, reloading expanded failures on host reconnect, and preserving
 * coroutine cancellation via [runCatchingActive].
 */
internal class CommitDetailsLoader(
    private val scope: CoroutineScope,
    private val fetchCommit: suspend (oid: String) -> CommitDetails,
    private val errorMessage: (Throwable) -> String,
    initialOnlineEpoch: Long? = null,
) {
    val expanded = mutableStateMapOf<String, Boolean>()
    val states = mutableStateMapOf<String, CommitDetailState>()

    private var nextAttempt = 0L
    private var currentOnlineEpoch: Long? = initialOnlineEpoch
    private val attempts = mutableMapOf<String, Long>()
    private val loadEpochs = mutableMapOf<String, Long?>()
    private val jobs = mutableMapOf<String, Job>()

    fun toggle(oid: String) {
        val next = expanded[oid] != true
        expanded[oid] = next
        if (!next) {
            jobs.remove(oid)?.cancel()
            if (states[oid] is CommitDetailState.Loading) {
                states.remove(oid)
                attempts.remove(oid)
                loadEpochs.remove(oid)
            }
            return
        }
        when (states[oid]) {
            is CommitDetailState.Ready,
            CommitDetailState.Loading,
            -> Unit
            null,
            is CommitDetailState.Failed,
            -> load(oid)
        }
    }

    fun retry(oid: String) {
        if (states[oid] is CommitDetailState.Ready) return
        load(oid, force = true)
    }

    /**
     * Tracks host connection epochs; when the computer comes online, retries expanded commits that
     * failed or were still loading from an earlier connection without reloading ready entries.
     */
    fun onOnlineEpoch(epoch: Long?) {
        val previous = currentOnlineEpoch
        currentOnlineEpoch = epoch
        if (epoch == null) return
        val reconnected = epoch != previous
        val expandedOids = expanded.entries.filter { it.value }.map { it.key }
        for (oid in expandedOids) {
            when (states[oid]) {
                is CommitDetailState.Ready -> Unit
                null,
                is CommitDetailState.Failed,
                -> load(oid)
                CommitDetailState.Loading -> {
                    if (reconnected && loadEpochs[oid] != epoch) {
                        load(oid, force = true)
                    }
                }
            }
        }
    }

    fun cancelAll() {
        val running = jobs.values.toList()
        jobs.clear()
        for (job in running) job.cancel()
    }

    private fun load(oid: String, force: Boolean = false) {
        if (!force && (states[oid] is CommitDetailState.Ready || states[oid] is CommitDetailState.Loading)) {
            return
        }
        jobs.remove(oid)?.cancel()
        val attempt = ++nextAttempt
        attempts[oid] = attempt
        loadEpochs[oid] = currentOnlineEpoch
        states[oid] = CommitDetailState.Loading
        val job = scope.launch {
            val result = runCatchingActive { fetchCommit(oid) }
            if (attempts[oid] != attempt) return@launch
            result
                .onSuccess { details ->
                    states[oid] = CommitDetailState.Ready(details)
                }
                .onFailure { err ->
                    states[oid] = CommitDetailState.Failed(errorMessage(err))
                }
        }
        jobs[oid] = job
        job.invokeOnCompletion {
            if (jobs[oid] === job) jobs.remove(oid)
        }
    }
}
