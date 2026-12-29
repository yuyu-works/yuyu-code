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
    private class Page(address: String) {
        val state = stateOf(address)
        val redirect = YuyuAccount.parseQueryParams(address)["redirect_uri"] ?: AccountService.DEFAULT_REDIRECT_URI
        val callback = CompletableDeferred<String>()

        /** The answer to another sign-in has just put the app in front of it, and the user has not left it. */
        var isCovered = false
    }

    private var waiting: Page? = null
    private var leaving: Job? = null

    /** Shows the page at [address] with [open], and waits for its callback. */
    suspend fun await(address: String, open: (address: String) -> Unit): String {
        stay()
        val own = Page(address)
        waiting = own
        try {
            open(address)
            return own.callback.await()
        } finally {
            // Its page went away: a callback that comes later completes from the kept sign-in.
            if (waiting === own) waiting = null
        }
    }

    /**
     * Gives [callbackUrl] to the sign-in that waits. The answer to another one is passed over, and the wait goes on.
     * False when none waits.
     */
    fun take(callbackUrl: String): Boolean {
        stay()
        val own = waiting ?: return false
        if (own.state == null || !YuyuAccount.matchesExpectedCallback(callbackUrl, own.state, own.redirect)) {
            own.isCovered = true
            return true
        }
        waiting = null
        return own.callback.complete(callbackUrl)
    }

    /** A link brought the app forward without the user leaving the browser. */
    fun cover() {
        stay()
        waiting?.isCovered = true
    }

    /** The user is back in the app, and has left the browser unless a callback comes right after. */
    fun onReturn() {
        val own = waiting ?: return
        stay()
        if (own.isCovered) {
            own.isCovered = false
            return
        }
        leaving = scope.launch {
            delay(600L)
            if (waiting === own && !own.callback.isCompleted) cancel()
        }
    }

    /** The page is shown again, so the user has not left the browser. */
    fun stay() {
        leaving?.cancel()
    }

    /** Ends the wait without a callback. */
    fun cancel() {
        stay()
        waiting?.callback?.completeExceptionally(SignInCancelledException())
        waiting = null
    }

    private companion object {
        fun stateOf(url: String): String? = YuyuAccount.parseQueryParams(url)["state"]
    }
}
