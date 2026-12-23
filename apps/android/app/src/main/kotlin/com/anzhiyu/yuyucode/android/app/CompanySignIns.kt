package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.SignInBrowser
import com.anzhiyu.yuyucode.kit.account.SignInCancelledException
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** A browser sign-in to a company server: the one under way, or how the last one failed. */
internal data class CompanySignIn(
    val instanceKey: String,
    val phase: Phase = Phase.Waiting(),
    /** The page the browser was sent to. */
    val address: String? = null,
) {
    sealed interface Phase {
        /** The server has to answer before the browser opens. */
        data object Starting : Phase

        /** Without a browser on this device the user has to open the address on their own. */
        data class Waiting(val hasBrowser: Boolean = true) : Phase
        data object TimedOut : Phase
        data class Failed(val failure: SignInFailure) : Phase
    }
}

/** Signs in to company servers in the [browser], one at a time. Everything runs on [scope]'s main thread. */
internal class CompanySignIns(
    private val scope: CoroutineScope,
    private val browser: SignInBrowser,
    /** Makes the server that a sign-in has worked for the one in use. False when this device may not use it. */
    private val use: (InstanceScope) -> Boolean,
) {
    private class Attempt(val account: YuyuAccount)

    private val _latest = MutableStateFlow<CompanySignIn?>(null)

    /**
     * The sign-in that is under way, or how the last one failed, for whichever page shows that server. It goes on
     * while the browser covers the app.
     */
    val latest: StateFlow<CompanySignIn?> = _latest.asStateFlow()

    /** The sign-in under way. Another one takes its place at once. */
    private var attempt: Attempt? = null

    /** Signs in to [target]. [open] shows an address in the browser. */
    fun start(target: InstanceScope, open: (address: String) -> Unit) {
        val key = target.instance.key
        val own = Attempt(target.account)
        attempt = own
        _latest.value = CompanySignIn(key, CompanySignIn.Phase.Starting)
        scope.launch {
            // One that was cancelled a moment ago gives the account up before the next one takes it.
            target.account.cancelSignIn()
            var timedOut = false
            val status = target.account.signIn(isWanted = { attempt === own }) { address ->
                if (attempt !== own) throw SignInCancelledException()
                withTimeoutOrNull(TIMEOUT_MS) {
                    browser.await(address) { show(CompanySignIn(key, address = it), open) }
                } ?: run {
                    timedOut = true
                    throw SignInCancelledException()
                }
            }
            if (attempt === own) finish(target, status, timedOut)
        }
    }

    private fun show(signIn: CompanySignIn, open: (address: String) -> Unit) {
        val opened = runCatching { open(checkNotNull(signIn.address)) }.isSuccess
        _latest.value = signIn.copy(phase = CompanySignIn.Phase.Waiting(hasBrowser = opened))
    }

    /** Shows the browser again for the sign-in under way. False when none waits for it. */
    fun showAgain(open: (address: String) -> Unit): Boolean {
        val signIn = _latest.value ?: return false
        if (signIn.phase !is CompanySignIn.Phase.Waiting || signIn.address == null) return false
        browser.stay()
        show(signIn, open)
        return true
    }

    /** Ends a sign-in to [target] whose page is gone, as after Android ended the app behind the browser. */
    suspend fun resume(target: InstanceScope, callbackUrl: String, onBegin: () -> Unit) {
        // One begun since then goes first, and the same callback can come twice.
        if (attempt != null) return
        val own = Attempt(target.account)
        attempt = own
        _latest.value = CompanySignIn(target.instance.key)
        onBegin()
        val status = target.account.completeSignIn(callbackUrl, isWanted = { attempt === own })
        if (attempt === own) finish(target, status)
    }

    /** Ends the sign-in under way without a word, or puts away how the last one failed. */
    fun cancel() {
        _latest.value = null
        val own = attempt ?: return
        attempt = null
        browser.cancel()
        scope.launch { own.account.cancelSignIn() }
    }

    private suspend fun finish(target: InstanceScope, status: AccountStatus?, timedOut: Boolean = false) {
        attempt = null
        val key = target.instance.key
        if (status is AccountStatus.SignedIn) {
            if (use(target)) {
                _latest.value = null
            } else {
                target.account.signOut()
                _latest.value = CompanySignIn(key, CompanySignIn.Phase.Failed(SignInFailure.POLICY_BLOCKED))
            }
            return
        }
        val failure = (status as? AccountStatus.SignedOut)?.failure
        _latest.value = when {
            timedOut -> CompanySignIn(key, CompanySignIn.Phase.TimedOut)
            failure != null -> CompanySignIn(key, CompanySignIn.Phase.Failed(failure))
            else -> null
        }
    }

    private companion object {
        const val TIMEOUT_MS = 10 * 60_000L
    }
}
