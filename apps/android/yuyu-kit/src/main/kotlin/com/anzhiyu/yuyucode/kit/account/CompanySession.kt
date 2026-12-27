package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlin.math.abs
import kotlin.random.Random

/** The clocks a company sign-in goes by. Tests bring their own. */
class SessionTime(
    /** Runs on while the device sleeps, and nobody can set it. */
    val elapsedMs: () -> Long = { System.nanoTime() / 1_000_000L },
    /** What the device shows, which can be off. */
    val wallMs: () -> Long = System::currentTimeMillis,
    val random: () -> Double = { Random.nextDouble() },
)

/** A server's time, which is the device's own until the server says how far that is off. Only for signing. */
internal class ServerClock(private val wallMs: () -> Long) {
    @Volatile
    private var aheadMs = 0L

    val seconds: Long get() = Math.floorDiv(wallMs() + aheadMs, 1000L)

    fun follow(serverSeconds: Long) {
        aheadMs = serverSeconds * 1000L - wallMs()
    }

    companion object {
        /** From late 2023 to 2100. Nothing is signed for a time that no server can mean. */
        val PLAUSIBLE_SECONDS = 1_700_000_000L..4_102_444_800L
    }
}

/**
 * The sign-in to one company server, renewed without the browser for as long as the server allows.
 *
 * All of the app shares one of these for each server's store. A refresh token works once, and the server
 * ends a sign-in whose token comes back late, so there is one renewal at a time, what it gives is saved
 * before anything uses it, and one whose answer got lost is made again in time. Only the server's word ends
 * a sign-in: one that does not answer, or cannot tell for now, never costs it. The access token stays in
 * memory.
 *
 * What touches the store can block, so it is not for the main thread.
 */
class CompanySession(
    private val store: SecretStore,
    internal val time: SessionTime = SessionTime(),
    private val log: (String) -> Unit = {},
    dispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    /** How an account asks its server for a renewal. */
    internal class Renewer(val service: AccountService, val clientVersion: suspend () -> String)

    /** What the server gave for a code, asked for it at [askedAtMs]. */
    internal class Given(val tokens: SessionTokens, val key: SessionKey, val askedAtMs: Long)

    /** What the store holds; [record] comes without its secrets when [signIn] is one that is renewed. */
    internal class Kept(val signIn: Long?, val record: AccountStore.Stored)

    /** What there is of the sign-in now. */
    internal class View(
        /** Null once it is over here. */
        val signIn: Long?,
        val account: SignedInAccount?,
        /** Why the server ended the last one. */
        val ended: SignedOutReason?,
        val renewal: SignInRenewal,
    )

    private class SignIn(
        val id: Long,
        val key: SessionKey,
        /** What the store is to hold. Without a refresh token the server renews it no more, and nothing is kept. */
        var record: AccountStore.Stored,
        var access: Access?,
    ) {
        var renewal: Job? = null

        /** Why the last renewal failed; null once one went through. */
        var failure: Failure? = null

        /** How many failed in a row. */
        var failures = 0

        /** The next try, unless something asks for one sooner. */
        var retryAtMs: Long? = null

        /** No try at all before this, as the server asked. */
        var notBeforeMs: Long? = null

        /** Since when the server may have taken the refresh token, with the new one lost on its way. */
        var maybeTakenMs: Long? = null
    }

    private class Failure(val error: Throwable, val trouble: RenewalTrouble?)

    /** [renewAtMs] is null where a renewal would not add anything. */
    private class Access(val token: String, val untilMs: Long, val renewAtMs: Long?)

    /** A credential that is gone from this device and still counts at the server. */
    private class Unrevoked(val token: String, val isRefresh: Boolean)

    /** Any answer to a renewal but new tokens. */
    private sealed interface Refusal {
        class Over(val reason: SignedOutReason) : Refusal

        /** The server renews no more. The access it gave still counts. */
        data object Off : Refusal

        /** There are no new tokens, though the sign-in goes on. */
        class Failed(
            val error: Throwable,
            val word: Word,
            /** Null for what passes, or has words of its own. */
            val trouble: RenewalTrouble? = null,
            /** How long to wait at least. */
            val waitMs: Long = 0L,
        ) : Refusal
    }

    /** What a failed renewal says of the refresh token it sent. */
    private enum class Word {
        /** Nothing of the server's own came back, so it may or may not have taken the token. */
        LOST,

        /** The server failed, which can be after it took the token. */
        BROKEN,

        /** Another renewal of this sign-in is under way, as one whose connection broke. */
        BUSY,

        /** The server takes no request at all for a while. */
        LIMITED,

        /** The server could not renew, which it says only of a token it has not taken yet. */
        UNTAKEN,

        /** Nothing, as when the request did not get to where tokens are read. */
        NONE,
    }

    /** What has to come after a renewal that failed. */
    private sealed interface Next {
        /** The same one asks again, and everyone goes on waiting for it. */
        class Again(val pauseMs: Long) : Next

        /** Another one follows then, whether the app is still in front or not. */
        class Resend(val atMs: Long) : Next
    }

    internal val clock = ServerClock(time.wallMs)

    // Not tied to a page or an account: what the server answers has to be saved whoever still waits for it.
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val lock = Any()
    private var signIn: SignIn? = null
    private var ended: SignedOutReason? = null
    private var unrevoked = emptyList<Unrevoked>()
    private var lastId = 0L

    /** The store refused the last change, so it does not hold what there is here. */
    private var isBehind = false
    private var isClosed = false

    private val _changes = MutableStateFlow(0L)

    /** Another number after each change. */
    internal val changes: StateFlow<Long> = _changes.asStateFlow()

    private fun changed() = _changes.update { it + 1L }

    // The sign-in on this device

    /**
     * What this device has: the sign-in at hand, or what the store holds. The sign-in to another server
     * than [instanceId] is of no use and does not stay.
     */
    internal fun resume(instanceId: String?): Kept? = synchronized(lock) {
        val current = signIn ?: run {
            // What could not be removed is no sign-in any more, and a store that was let go is another session's.
            if (isBehind || isClosed) return null
            val record = AccountStore.decode(store.read(AccountStore.ITEM_KEY) ?: return null)
            val key = record.session?.let { SessionKey.fromStore(it.key) }
            if (record.refreshToken.isNullOrEmpty() || key == null) return Kept(null, record)
            if (instanceId == null) return null
            if (record.account.instanceId != instanceId) {
                store.delete(AccountStore.ITEM_KEY)
                return null
            }
            SignIn(id = ++lastId, key = key, record = record, access = null).also { signIn = it }
        }
        Kept(current.id, current.record.copy(refreshToken = null, session = null))
    }

    /**
     * Whether the store takes a secret and gives it back now. A sign-in it could not hold is not made to
     * be renewed.
     */
    internal fun canKeep(): Boolean = synchronized(lock) {
        if (isClosed) return false
        val secret = randomToken(16).toByteArray(Charsets.US_ASCII)
        try {
            store.write(secret, PROBE_KEY)
            store.read(PROBE_KEY).contentEquals(secret)
        } catch (_: Exception) {
            false
        } finally {
            runCatching { store.delete(PROBE_KEY) }
        }
    }

    /**
     * Keeps a new sign-in in place of the one before, which [giveBack] then ends at the server. [given] is
     * null for a sign-in the server does not renew, which [record] then holds all of. Returns the id of
     * one that is renewed.
     */
    internal fun adopt(record: AccountStore.Stored, given: Given?): Long? {
        val kept = if (given == null) record else record.copy(
            refreshToken = given.tokens.refreshToken,
            session = AccountStore.Session(
                key = given.key.forStore(),
                endsAtMs = given.tokens.endsInMs?.let { time.wallMs() + it },
            ),
        )
        val id = synchronized(lock) {
            check(!isClosed) { "The server is no longer in this app" }
            val before = signIn
            try {
                store.write(AccountStore.encode(kept), AccountStore.ITEM_KEY)
            } catch (e: Exception) {
                // The store can still show what it could not save, and write it out later.
                settle()
                throw e
            }
            isBehind = false
            if (before != null) leave(before)
            ended = null
            signIn = given?.let {
                SignIn(id = ++lastId, key = it.key, record = kept, access = access(it.tokens, it.askedAtMs))
            }
            signIn?.id
        }
        changed()
        return id
    }

    /** Keeps the [account] of the sign-in with [id] as the server describes it now. */
    internal fun update(account: SignedInAccount, id: Long) {
        synchronized(lock) {
            val current = current(id) ?: return
            if (current.record.account == account && !isBehind) return
            current.record = current.record.copy(account = account)
            settle()
        }
    }

    /**
     * Takes the sign-in with [id] off this device at once, also from a renewal under way. The server hears of
     * it through [giveBack].
     */
    internal fun discard(id: Long) {
        synchronized(lock) {
            leave(current(id) ?: return)
            signIn = null
            ended = null
            settle()
        }
        changed()
    }

    /** Makes the store hold what there is here, where it refused that before. */
    internal fun catchUp() {
        synchronized(lock) { if (isBehind) settle() }
    }

    /** Ends at the server what is gone from this device. What does not get through waits for the next time. */
    internal suspend fun giveBack(service: AccountService) {
        tryGiveBack(service)
    }

    /** The same, and returns what the last one that did not get through ran into. */
    internal suspend fun tryGiveBack(service: AccountService): Throwable? {
        var failure: Throwable? = null
        val gone = synchronized(lock) { unrevoked.also { unrevoked = emptyList() } }
        for (credential in gone) {
            try {
                if (credential.isRefresh) service.revoke(credential.token) else service.revokeAccessToken(credential.token)
            } catch (e: Exception) {
                currentCoroutineContext().ensureActive()
                val why = (e as? AccountServiceException)?.forLog ?: "no answer"
                log("A company sign-in ended here, but not at its server: $why")
                synchronized(lock) { unrevoked = unrevoked + credential }
                failure = e
            }
        }
        return failure
    }

    /** The server leaves this app: from now on nothing is written to its store, whatever still comes in. */
    fun close() {
        synchronized(lock) {
            signIn?.let(::leave)
            signIn = null
            isClosed = true
        }
        changed()
    }

    private fun leave(signIn: SignIn) {
        val token = signIn.record.refreshToken
        val gone = if (token != null) Unrevoked(token, isRefresh = true)
        else signIn.access?.let { Unrevoked(it.token, isRefresh = false) }
        unrevoked = unrevoked + listOfNotNull(gone)
    }

    // What accounts see of it

    internal fun view(): View = synchronized(lock) {
        val current = signIn ?: return View(null, null, ended, SignInRenewal())
        val trouble = current.failure?.trouble
        val ends = current.record.session?.endsAtMs
        View(
            signIn = current.id,
            account = current.record.account,
            ended = null,
            renewal = SignInRenewal(
                // The server serves nothing to an app that is too old. Anything else can wait until the access is over.
                trouble = trouble?.takeIf { it is RenewalTrouble.UpdateRequired || !hasAccess(current) },
                endsSoonAtMs = ends?.takeIf { it - time.wallMs() in 0L..SOON_MS },
            ),
        )
    }

    /** When there is something to renew or to say next, if nothing else happens before. */
    internal fun nextWakeMs(): Long? = synchronized(lock) {
        val current = signIn?.takeIf { it.renewal == null } ?: return null
        val now = time.elapsedMs()
        val access = current.access
        val wakes = ArrayList<Long>()
        if (access != null && hasAccess(current)) {
            // Then a failure starts to show, or the sign-in turns out to be over.
            if (current.failure != null || access.renewAtMs == null) wakes += access.untilMs
            access.renewAtMs?.let { wakes += allowed(current, from = it) }
        } else {
            wakes += allowed(current, from = maxOf(now, access?.renewAtMs ?: now))
        }
        current.record.session?.endsAtMs?.let { ends ->
            val leftMs = ends - time.wallMs() - SOON_MS
            if (leftMs > 0L) wakes += now + leftMs
        }
        wakes.min()
    }

    private fun hasAccess(signIn: SignIn): Boolean = signIn.access?.let { it.untilMs > time.elapsedMs() } ?: false

    /** The first moment from [from] on when a renewal may be tried by itself. */
    private fun allowed(signIn: SignIn, from: Long): Long =
        maxOf(from, signIn.retryAtMs ?: from, signIn.notBeforeMs ?: from)

    // Renewing

    /**
     * Access for the sign-in with [id], renewed first when little of it is left, it is over, or it is
     * [refused], the one the server just refused. Throws [AccountNotSignedInException] once the sign-in is
     * over, and why there is no access otherwise.
     */
    internal suspend fun access(id: Long, refused: String?, renewer: Renewer): String {
        // Refused, it is no good to anyone else either, however long it was to last.
        val isRefused = synchronized(lock) {
            val current = current(id) ?: throw AccountNotSignedInException()
            val isRefused = refused != null && current.access?.token == refused
            if (isRefused) current.access = null
            isRefused
        }
        // Twice, since another request can find the access refused just before this one gets to take it.
        repeat(2) {
            renewIfDue(renewer, urgently = isRefused)
            synchronized(lock) {
                val current = current(id) ?: throw AccountNotSignedInException()
                current.access?.takeIf { hasAccess(current) }?.let { return it.token }
                current.failure?.let { throw it.error }
            }
        }
        throw AccountNetworkException("No access to ${renewer.service.baseUrl} for now")
    }

    /**
     * Renews what is due, or joins the renewal under way, and returns once that is over, whatever came of
     * it. [urgently] tries before the next try was to come, too, though never before the server allows one.
     */
    internal suspend fun renewIfDue(renewer: Renewer, urgently: Boolean = false) {
        var isOver = false
        val renewal = synchronized(lock) {
            val current = signIn ?: return
            current.renewal ?: run {
                val now = time.elapsedMs()
                if (hasAccess(current)) {
                    val isDue = current.access?.renewAtMs?.let { it <= now } ?: false
                    if (!isDue && !(urgently && current.failure != null)) return
                }
                if (current.record.refreshToken == null) {
                    end(SignedOutReason.EXPIRED)
                    isOver = true
                    return@run null
                }
                if ((current.notBeforeMs ?: now) > now) return
                if (!urgently && (current.retryAtMs ?: now) > now) return
                // On its own, so that a caller that gives up does not lose the answer.
                scope.launch(start = CoroutineStart.LAZY) { renew(current.id, renewer) }.also { current.renewal = it }
            }
        }
        if (isOver) changed()
        renewal?.start()
        renewal?.join()
    }

    private suspend fun renew(id: Long, renewer: Renewer) {
        var next: Next? = Next.Again(pauseMs = 0L)
        try {
            while (next is Next.Again) {
                delay(next.pauseMs)
                next = null
                val (token, key) = synchronized(lock) {
                    current(id)?.let { signIn -> signIn.record.refreshToken?.let { it to signIn.key } }
                } ?: break
                val askedAtMs = time.elapsedMs()
                val result = runCatching { renewer.service.renew(token, renewer.clientVersion(), key, clock) }
                currentCoroutineContext().ensureActive()
                result.onSuccess { keep(it, askedAtMs, id) }
                next = result.exceptionOrNull()?.let { take(refusal(it), askedAtMs, id) }
            }
        } finally {
            synchronized(lock) { current(id)?.renewal = null }
            changed()
        }
        // Nobody has to wait for the rest.
        val resend = next as? Next.Resend
        scope.launch {
            if (resend != null) {
                delay(resend.atMs - time.elapsedMs())
                renewIfDue(renewer)
            } else {
                // Signed out or replaced meanwhile: what came back too late ends as well.
                giveBack(renewer.service)
            }
        }
    }

    private fun current(id: Long): SignIn? = signIn?.takeIf { it.id == id }

    private fun refusal(error: Throwable): Refusal {
        if (error is AccountNetworkException) return Refusal.Failed(error, Word.LOST, RenewalTrouble.Unreachable)
        // As with another certificate, or against the company's rules.
        if (error !is AccountServiceException) return Refusal.Failed(error, Word.NONE)
        log("Company sign-in renewal: ${error.forLog}")
        val askedMs = error.retryAfterMs
        return when {
            error.status == 426 -> Refusal.Failed(
                error,
                Word.NONE,
                RenewalTrouble.UpdateRequired(error.minimumClientVersion),
                waitMs = PAUSES_MS.last(),
            )
            error.status == 429 -> Refusal.Failed(error, Word.LIMITED, waitMs = askedMs ?: 60_000L)
            error.isUnread -> Refusal.Failed(error, Word.LOST, RenewalTrouble.ServerError)
            error.status >= 500 && error.code == "idp_unavailable" ->
                Refusal.Failed(error, Word.UNTAKEN, RenewalTrouble.Unconfirmed, waitMs = askedMs ?: 0L)
            error.status >= 500 -> Refusal.Failed(error, Word.BROKEN, RenewalTrouble.ServerError, waitMs = askedMs ?: 0L)
            else -> when ("${error.status} ${error.code}") {
                "409 refresh_in_progress" ->
                    Refusal.Failed(error, Word.BUSY, waitMs = minOf(askedMs ?: 2_000L, 5_000L))
                "400 unsupported_grant_type" -> Refusal.Off
                "403 group_not_allowed" -> Refusal.Over(SignedOutReason.NO_ACCESS)
                "403 account_disabled" -> Refusal.Over(SignedOutReason.DISABLED)
                // A renewal in the last second of a sign-in is answered with 200.
                "400 invalid_grant", "200 invalid_grant" ->
                    Refusal.Over(SignedOutReason.fromServiceReason(error.reason))
                // The other reasons were tried again already, and say nothing of the key.
                "400 invalid_session_proof" ->
                    if (error.reason == "signature") Refusal.Over(SignedOutReason.EXPIRED) else unsaid(error)
                else -> unsaid(error)
            }
        }
    }

    /**
     * An answer that does not say what became of the sign-in, which goes on. A proxy in between can refuse every
     * request with words of its own.
     */
    private fun unsaid(error: AccountServiceException) =
        Refusal.Failed(error, Word.NONE, RenewalTrouble.ServerError, waitMs = error.retryAfterMs ?: 0L)

    /** Saves what the server gave in place of the old token before anything can use it. */
    private fun keep(tokens: SessionTokens, askedAtMs: Long, id: Long) {
        synchronized(lock) {
            val current = current(id)
            if (current == null) {
                tokens.refreshToken?.let { unrevoked = unrevoked + Unrevoked(it, isRefresh = true) }
                return
            }
            var session = current.record.session
            tokens.endsInMs?.let { time.wallMs() + it }?.let { ends ->
                // Each answer takes a moment, which would move the end a little every time.
                val isMoved = session?.endsAtMs?.let { abs(it - ends) > 60_000L } ?: true
                if (isMoved) session = session?.copy(endsAtMs = ends)
            }
            current.record = current.record.copy(refreshToken = tokens.refreshToken, session = session)
            settle()
            current.access = access(tokens, askedAtMs)
            current.failure = null
            current.failures = 0
            current.retryAtMs = null
            current.notBeforeMs = null
            current.maybeTakenMs = null
        }
    }

    private fun take(refusal: Refusal, askedAtMs: Long, id: Long): Next? = synchronized(lock) {
        val current = current(id) ?: return null
        when (refusal) {
            is Refusal.Over -> end(refusal.reason)
            is Refusal.Off -> {
                current.record = current.record.copy(refreshToken = null)
                current.access = current.access?.let { Access(it.token, it.untilMs, renewAtMs = null) }
                current.failure = null
                if (hasAccess(current)) settle() else end(SignedOutReason.EXPIRED)
            }
            is Refusal.Failed -> return fail(current, refusal, askedAtMs)
        }
        null
    }

    private fun end(reason: SignedOutReason) {
        signIn = null
        ended = reason
        settle()
    }

    /** Plans the next try. A token the server may have taken has to be back there before it looks stolen. */
    private fun fail(signIn: SignIn, refusal: Refusal.Failed, askedAtMs: Long): Next? {
        val now = time.elapsedMs()
        // One that was taken longer ago is past help, so this request counts for itself.
        val before = signIn.maybeTakenMs?.takeIf { askedAtMs - it <= RESEND_WINDOW_MS }
        val sinceMs = when (refusal.word) {
            Word.LOST, Word.BROKEN, Word.BUSY -> before ?: askedAtMs
            Word.LIMITED, Word.NONE -> before
            Word.UNTAKEN -> null
        }
        signIn.maybeTakenMs = sinceMs
        if (refusal.word == Word.LIMITED) signIn.notBeforeMs = now + refusal.waitMs
        if (refusal.word == Word.LOST && before == null) return Next.Again(pauseMs = 0L)
        if (refusal.word == Word.BUSY && now + refusal.waitMs - (before ?: askedAtMs) < PATIENCE_MS) {
            return Next.Again(refusal.waitMs)
        }

        val shown = signIn.failure?.trouble
        val resendAtMs = sinceMs?.let { since ->
            RESENDS_MS.map { since + it }.firstOrNull { it > now }
                ?.let { maxOf(it, now + refusal.waitMs) }?.takeIf { it - since <= RESEND_WINDOW_MS }
        }
        if (resendAtMs != null) {
            // Answers that get lost for some seconds pass without a word, as after sleep, when the network is not
            // back yet.
            val trouble = if (refusal.word == Word.LOST) null else refusal.trouble
            signIn.failure = Failure(refusal.error, trouble ?: shown)
            signIn.retryAtMs = resendAtMs
            return Next.Resend(resendAtMs)
        }
        signIn.failure = Failure(refusal.error, refusal.trouble ?: shown)
        if (refusal.word == Word.LIMITED) {
            signIn.retryAtMs = signIn.notBeforeMs
        } else {
            // Longer after each failure in a row.
            val pauseMs = maxOf(PAUSES_MS[minOf(signIn.failures, PAUSES_MS.lastIndex)], refusal.waitMs)
            signIn.retryAtMs = now + (pauseMs * (1 + time.random() * 0.2)).toLong()
            if (refusal.trouble != null) signIn.failures += 1
        }
        return null
    }

    /** Counted from the request, since the server's count began before its answer got here. */
    private fun access(tokens: SessionTokens, askedAtMs: Long): Access {
        val lifetimeMs = tokens.lifetimeMs - minOf(MARGIN_MS, tokens.lifetimeMs / 10)
        val untilMs = askedAtMs + lifetimeMs
        val leadMs = minOf(lifetimeMs / 3, LONGEST_LEAD_MS) +
            (time.random() * minOf(lifetimeMs / 6, SPREAD_MS)).toLong()
        // Close to the end the server gives what is left, and asking again would only give less.
        val isLast = tokens.endsInMs?.let { it <= tokens.lifetimeMs + 1_000L } ?: false
        return Access(
            token = tokens.accessToken,
            untilMs = untilMs,
            renewAtMs = if (isLast || tokens.refreshToken == null) null
            else maxOf(untilMs - leadMs, askedAtMs + SHORTEST_PACE_MS),
        )
    }

    /** Makes the store hold what there is here and nothing else. */
    private fun settle() {
        if (isClosed) return
        val record = signIn?.record?.takeIf { it.refreshToken != null }
        try {
            if (record == null) store.delete(AccountStore.ITEM_KEY)
            else store.write(AccountStore.encode(record), AccountStore.ITEM_KEY)
            isBehind = false
        } catch (_: Exception) {
            if (!isBehind) log("Could not change what is kept of a company sign-in")
            isBehind = true
            // The server took the token in there already. Sent after a restart, it would look stolen.
            runCatching { store.delete(AccountStore.ITEM_KEY) }
        }
    }

    private companion object {
        const val PROBE_KEY = "kettu-account-probe"

        /** Access counts as over this much sooner, for the time a request is on its way. */
        const val MARGIN_MS = 5_000L
        const val LONGEST_LEAD_MS = 180_000L

        /** Spreads the renewals of an office that signed in at the same time. */
        const val SPREAD_MS = 30_000L

        /** However short the access, the app by itself renews it no more often. */
        const val SHORTEST_PACE_MS = 15_000L
        val PAUSES_MS = longArrayOf(30_000L, 60_000L, 120_000L, 300_000L)

        /**
         * A token whose answer got lost can be sent again for at least 30 seconds after the server took it.
         * Much later, the server takes it for a copy.
         */
        const val RESEND_WINDOW_MS = 28_000L

        /**
         * When to send it, counted from when the server may have taken it, after once at once. The server allows
         * six renewals a minute.
         */
        val RESENDS_MS = longArrayOf(5_000L, 15_000L, 25_000L)

        /** How long everyone goes on waiting for a renewal of this sign-in that the server is still at. */
        const val PATIENCE_MS = 3_000L
        const val SOON_MS = 3_600_000L
    }
}
