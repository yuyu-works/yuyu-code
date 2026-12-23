package com.anzhiyu.yuyucode.android.share

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.ui.bots.localizePersonalAgentError
import com.anzhiyu.yuyucode.kit.model.FleetUpdateCoordinator

/** The longest text a computer before 0.2.7 takes with `bots.sendMain`; it refuses the whole message over that. */
internal const val MAX_HAND_OVER_TEXT = 4_096

/** Whether a computer on [hostVersion] takes a text of any length. A prerelease or an unknown version may not. */
internal fun takesLongHandOver(hostVersion: String?): Boolean =
    hostVersion != null && '-' !in hostVersion && FleetUpdateCoordinator.compareVersions(hostVersion, "0.2.6") > 0

/** How many characters [text] is over what the computer takes at once, 0 when it fits. */
internal fun handOverTextExcess(text: String, takesLongText: Boolean): Int =
    if (takesLongText) 0 else (text.trim().length - MAX_HAND_OVER_TEXT).coerceAtLeast(0)

/** A share and the Bot it goes to. */
internal data class ShareToBot(
    val hostId: String,
    val botId: String,
    val botName: String,
    val text: String,
    val files: List<SharedFile> = emptyList(),
    val takesLongText: Boolean = false,
)

/** Where handing a share over stands, for the share page to show. */
internal sealed class ShareHandOverState {
    data object Idle : ShareHandOverState()
    data object Sending : ShareHandOverState()
    data class Failed(val reason: String) : ShareHandOverState()

    /** Sent, or waiting in the outbox for its computer: the page has nothing left to do. */
    data object Done : ShareHandOverState()
}

/**
 * Hands a share over to a Bot. The app does the sending, so leaving the share page or turning the screen does
 * not stop it. A page in sight shows a failure and takes the share back, to change it or try again. Out of
 * sight, the user is told, and the share stays in the outbox until the page returns, if it does.
 */
internal class ShareHandOver(
    private val launch: (suspend () -> Unit) -> Job,
    private val submit: suspend (ShareToBot) -> SubmitBotShareOutcome,
    private val takeBack: (shareId: String, stillNeeded: List<SharedFile>) -> Unit,
    private val tell: (String) -> Unit,
) {
    private val _state = MutableStateFlow<ShareHandOverState>(ShareHandOverState.Idle)
    val state: StateFlow<ShareHandOverState> = _state.asStateFlow()

    private var pageInSight = false

    /** A failed share's place in the outbox, with the files the page needs to try again. */
    private var failed: Pair<String, List<SharedFile>>? = null
    private var sending: Job? = null

    /** Starts sending, unless a send is under way or done, or the text is one the computer would refuse. */
    fun start(share: ShareToBot) {
        val busy = _state.value.let { it is ShareHandOverState.Sending || it is ShareHandOverState.Done }
        if (busy || handOverTextExcess(share.text, share.takesLongText) > 0) return
        _state.value = ShareHandOverState.Sending
        sending = launch {
            val outcome = try {
                submit(share)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            settle(share, outcome)
        }
    }

    private fun settle(share: ShareToBot, outcome: SubmitBotShareOutcome?) {
        when (outcome) {
            is SubmitBotShareOutcome.Sent -> {
                tell(YuyuStrings.tf("Handed over to %@", share.botName))
                _state.value = ShareHandOverState.Done
            }
            is SubmitBotShareOutcome.QueuedOffline -> {
                tell(YuyuStrings.tf("Queued for %@. It will send next time you open Yuyu Code.", share.botName))
                _state.value = ShareHandOverState.Done
            }
            is SubmitBotShareOutcome.Failed, null -> {
                val failure = outcome as? SubmitBotShareOutcome.Failed
                val reason = localizePersonalAgentError(
                    RuntimeException(failure?.reason),
                    YuyuStrings.t("Failed to send message"),
                )
                failed = failure?.let { it.item.id to share.files }
                _state.value = ShareHandOverState.Failed(reason)
                if (pageInSight) giveBack() else tell(YuyuStrings.tf("Couldn't send to %@: %@", share.botName, reason))
            }
        }
    }

    fun onPageShown() {
        pageInSight = true
        giveBack()
    }

    fun onPageHidden() {
        pageInSight = false
    }

    private fun giveBack() {
        failed?.let { (shareId, files) -> takeBack(shareId, files) }
        failed = null
    }

    fun dismissFailure() {
        if (_state.value is ShareHandOverState.Failed) _state.value = ShareHandOverState.Idle
    }

    /** Runs [block] when no send needs the shared files any more: now, or once the one under way ends. */
    fun whenSettled(block: () -> Unit) {
        val job = sending
        if (job == null) block() else job.invokeOnCompletion { block() }
    }
}
