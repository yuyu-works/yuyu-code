package com.anzhiyu.yuyucode.kit.account

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * The browser that a sign-in is open in, until it comes back to the app with a callback. There is one sign-in at a
 * time, and everything runs on [scope]'s one thread.
 */
class SignInBrowser(private val scope: CoroutineScope) {
    private var waiting: CompletableDeferred<String>? = null
    private var leaving: Job? = null

    /** Shows the page at [address] with [open], and waits for its callback. */
    suspend fun await(address: String, open: (address: String) -> Unit): String {
        stay()
        val own = CompletableDeferred<String>()
        waiting = own
        try {
            open(address)
            return own.await()
        } finally {
            // Its page went away: a callback that comes later completes from the kept sign-in.
            if (waiting === own) waiting = null
        }
    }

    /** Gives [callbackUrl] to the sign-in that waits. False when none does. */
    fun take(callbackUrl: String): Boolean {
        stay()
        val own = waiting
        waiting = null
        return own != null && own.complete(callbackUrl)
    }

    /** The user is back in the app, and has left the browser unless a callback comes right after. */
    fun onReturn() {
        val own = waiting ?: return
        stay()
        leaving = scope.launch {
            delay(600L)
            if (waiting === own && !own.isCompleted) cancel()
        }
    }

    /** The page is shown again, so the user has not left the browser. */
    fun stay() {
        leaving?.cancel()
    }

    /** Ends the wait without a callback. */
    fun cancel() {
        stay()
        waiting?.completeExceptionally(SignInCancelledException())
        waiting = null
    }
}
