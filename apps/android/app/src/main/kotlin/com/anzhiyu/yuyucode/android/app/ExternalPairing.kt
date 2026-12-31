package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.account.DaemonApproval
import com.anzhiyu.yuyucode.kit.account.DaemonReapproval
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.remote.AccountPairing
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.OwnRelay
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.PairingRollbackOutcome
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.ShortPairingCode
import com.anzhiyu.yuyucode.kit.yuyu.KeyFingerprint
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import com.anzhiyu.yuyucode.kit.yuyu.YuyuPairingLink
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.job
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** Main-thread owner of one pairing request. No request or approval goes in saved navigation. */
internal class ExternalPairing(
    private val scope: CoroutineScope,
    private val unlocked: () -> Boolean,
    private val session: () -> Long,
    private val redeem: suspend (String) -> Result<PairingCode>,
    private val pair: suspend (PairingCode, (String) -> Unit, Working) -> Result<KnownHost>,
    private val onPaired: (KnownHost) -> Unit,
    private val accountLabel: () -> String? = { null },
    private val companyOwner: () -> CompanyOwner? = { null },
    private val reviewDaemon: (String, Long) -> DaemonApproval?,
) {
    enum class Route { Other, Scan, Handled }

    // Identity matters: two deliveries of the same link must never share a button callback.
    sealed interface State
    class Invalid : State
    // A profile refresh can change the company account without starting a new sign-in generation.
    data class CompanyOwner(val server: String, val profile: String?, val identity: Any)
    sealed class Bound(val session: Long, val owner: CompanyOwner?) : State
    class Lookup(val shortCode: String, session: Long, val account: String?, owner: CompanyOwner?) : Bound(session, owner)
    class Prompt(code: PairingCode, session: Long, val account: String?, owner: CompanyOwner? = null) : Bound(session, owner) {
        val addresses = code.addresses.map { (host, port) ->
            if (':' in host) "[$host]:$port" else "$host:$port"
        }.distinct()
        val relayOrigins = code.relay?.let { relay ->
            // The protocol parser accepts only canonical origins without credentials or paths.
            (relay.urls + relay.owns.orEmpty().map { it.url } + listOfNotNull(relay.own?.url))
                .ifEmpty { listOf(Relay.MAIN) }.distinct()
        }.orEmpty()
        val relays = relayOrigins.map(OwnRelay::name)
        val fingerprint = KeyFingerprint.of(code.hostKey)
    }
    class Discovery(hosts: List<AccountHost>, session: Long, val account: String?, owner: CompanyOwner?) : Bound(session, owner) {
        private val targets = hosts.groupBy { KnownHost.deviceId(it.publicKey) }
        private val pending = mutableListOf<AccountPairing>()

        fun track(pairing: AccountPairing) {
            pending.add(pairing)
            cancellations += pairing::cancel
        }

        fun relayPolicyChanged() = pending.forEach { it.relayPolicyChanged() }

        fun includes(host: KnownHost, allowsOwnRelay: (String) -> Boolean): Boolean {
            val sources = targets[host.id] ?: return false
            val origin = host.lastRelay
            if (origin != null && sources.any { it.ownRelay?.let { own -> Relay.origin(own.url) } == origin }) {
                return allowsOwnRelay(origin)
            }
            return sources.any { it.ownRelay == null }
        }

        val fingerprints = hosts.map { KeyFingerprint.of(it.publicKey) }
        val relayOrigins = hosts.flatMap { host ->
            host.ownRelay?.let { listOf(it.url) } ?: host.relays.ifEmpty { listOf(Relay.MAIN) }
        }.mapNotNull { Relay.origin(it) }.distinct()
        val accepted = MutableStateFlow<Boolean?>(null)
        val cancellations = mutableListOf<() -> Unit>()
    }
    class Challenge(val reason: DaemonReapproval, val prompt: Prompt) {
        internal val answer = CompletableDeferred<Boolean>()
    }
    class Working(
        val resolving: Boolean,
        session: Long,
        val approval: DaemonApproval? = null,
        val prompt: Prompt? = null,
        val deviceName: String? = null,
        val shortCode: String? = null,
        owner: CompanyOwner? = prompt?.owner,
    ) : Bound(session, owner) {
        val challenge = MutableStateFlow<Challenge?>(null)
        val verification = MutableStateFlow<String?>(null)
        // A dismissed request can finish cleanup after another link has taken its place.
        val rollback = MutableStateFlow<PairingRollbackOutcome?>(null)
        var abort: (() -> Unit)? = null
    }

    /** The input a failed try may ask about again, with the name typed for it. */
    internal class Again(work: Working, val code: PairingCode?, val shortCode: String?, val name: String?) {
        val session = work.session
        val owner = work.owner
    }

    class Failed(
        val error: PairingException?,
        val rollback: PairingRollbackOutcome? = null,
        val prompt: Prompt? = null,
        val shortCode: String? = null,
        again: Again? = null,
    ) : State {
        // Only a lookup or a dial that got nowhere may use its input again. Once the computer had
        // something to take back, it has used the code up.
        internal val again = again.takeIf {
            rollback == null && (error is PairingException.Unreachable || error is PairingException.Dropped ||
                error is PairingException.CompanyRelayDenied)
        }
        val canRetry get() = again != null
    }

    private val current = MutableStateFlow<State?>(null)
    val state = current.asStateFlow()
    private var target: PairingCode? = null
    private var retriedName: String? = null
    private var job: Job? = null
    private class Submission(
        val owner: Job,
        val name: String?,
        val verifying: (String) -> Unit,
        val cleanup: (PairingRollbackOutcome) -> Unit,
    ) {
        val result = CompletableDeferred<Result<KnownHost>>()
    }
    private var submission: Submission? = null
    private var discovery: Discovery? = null
    private val pendingCheck = MutableStateFlow<Failed?>(null)
    val reminder = pendingCheck.asStateFlow()

    /** The form owns its request until disposal, cancellation or a terminal result. */
    suspend fun submit(
        input: String,
        name: String? = null,
        verifying: (String) -> Unit = {},
        cleanup: (PairingRollbackOutcome) -> Unit = {},
    ): Result<KnownHost> {
        val owner = currentCoroutineContext().job
        if (!owner.isActive || !unlocked()) return Result.failure(CancellationException())
        clear()
        val raw = input.trim()
        val code = PairingCode.parseLink(raw) ?: PairingCode.parseFragment(raw)
        val form = Submission(owner, name, verifying, cleanup)
        submission = form
        try {
            if (code != null) preview(code) else lookup(raw)
            if (current.value is Invalid) return Result.failure(IllegalArgumentException())
            return form.result.await()
        } finally {
            if (submission === form) clear()
        }
    }

    fun discover(request: Discovery) {
        if (current.value != null || discovery != null || request.accepted.value != null || !valid(request)) {
            request.accepted.value = false
            return
        }
        clear()
        discovery = request
        current.value = request
    }

    fun discoveryRequest(hosts: List<AccountHost>) = Discovery(hosts, session(), accountLabel(), companyOwner())

    fun confirm(request: Discovery) {
        if (!canStart(request)) return
        current.value = null
        request.accepted.value = true
    }

    fun isCurrent(request: Discovery) =
        discovery === request && request.accepted.value == true && valid(request)

    fun close(request: Discovery) {
        if (discovery === request) clear()
    }

    fun relayPolicyChanged() {
        discovery?.relayPolicyChanged()
    }

    fun invalidateSession() {
        val request = (current.value as? Bound) ?: discovery ?: return
        if (!sameAccount(request)) clear()
    }

    private fun lookup(raw: String) {
        current.value = ShortPairingCode.normalize(raw)?.let { Lookup(it, session(), accountLabel(), companyOwner()) } ?: Invalid()
    }

    private fun sameAccount(request: Bound) = request.session == session() && request.owner == companyOwner()

    private fun valid(request: Bound) = sameAccount(request) && unlocked() && submission?.owner?.isActive != false

    private fun canStart(request: Bound): Boolean {
        if (current.value !== request) return false
        if (valid(request)) return true
        clear()
        return false
    }

    fun open(
        scheme: String?,
        host: String?,
        path: String?,
        fragment: String?,
        fromHistory: Boolean = false,
    ): Route {
        clear()
        val website = scheme.equals("https", ignoreCase = true) &&
            (host == YuyuBrand.HOST || host == YuyuBrand.APP_HOST) &&
            (path == "/pair" || path.orEmpty().startsWith("/pair/"))
        if (!website && YuyuPairingLink.page(scheme, host, fragment) == null) return Route.Other
        // Recents can deliver the original VIEW intent even without saved instance state.
        if (fromHistory) return Route.Handled
        if (fragment.isNullOrEmpty()) return Route.Scan

        val parsed = PairingCode.parseFragment(fragment)
        if (parsed != null) {
            preview(parsed)
        } else {
            lookup(fragment)
        }
        return Route.Handled
    }

    private fun preview(code: PairingCode) {
        if (code.addresses.isEmpty() && code.relay == null) {
            current.value = Invalid()
            return
        }
        target = code
        current.value = Prompt(code, session(), accountLabel(), companyOwner())
    }

    /** Back to the question about the same input, never straight to the computer. */
    fun retry(request: Failed) {
        val again = request.again ?: return
        if (current.value !== request) return
        clear()
        if (again.session != session() || again.owner != companyOwner() || !unlocked()) return
        if (again.code != null) preview(again.code) else again.shortCode?.let(::lookup)
        retriedName = again.name
    }

    fun isCurrent(work: Working): Boolean = current.value === work && valid(work)

    fun resolve(request: Lookup) {
        if (!canStart(request)) return
        val work = Working(resolving = true, session = request.session, shortCode = request.shortCode, owner = request.owner)
        val name = submission?.name ?: retriedName
        current.value = work
        job = scope.launch {
            if (!isCurrent(work)) return@launch dismiss(work)
            val result = redeem(request.shortCode)
            if (!isCurrent(work)) return@launch dismiss(work)
            result.onSuccess {
                preview(it)
                if (current.value is Invalid) finish(Result.failure(IllegalArgumentException()))
            }.onFailure {
                val again = Again(work, null, request.shortCode, name)
                current.value = Failed(it as? PairingException, shortCode = request.shortCode, again = again)
                finish(Result.failure(it))
            }
        }
    }

    private fun finish(result: Result<KnownHost>) {
        val form = submission
        submission = null
        if (form == null) result.onSuccess(onPaired) else form.result.complete(result)
    }

    suspend fun askAgain(work: Working, reason: DaemonReapproval): Boolean {
        if (!isCurrent(work)) return false
        val challenge = Challenge(reason, work.prompt ?: return false)
        work.challenge.value = challenge
        return try {
            withTimeoutOrNull(60_000) { challenge.answer.await() } == true && isCurrent(work)
        } finally {
            work.challenge.value = null
        }
    }

    fun accept(work: Working, challenge: Challenge) {
        if (isCurrent(work) && work.challenge.value === challenge) challenge.answer.complete(true)
    }

    fun confirm(request: Prompt) {
        if (!canStart(request)) return
        val code = target ?: return
        target = null
        val form = submission
        val approval = reviewDaemon(KnownHost.deviceId(code.hostKey), request.session)
        val work = Working(false, request.session, approval, request, form?.name ?: retriedName)
        current.value = work
        job = scope.launch {
            try {
                if (!isCurrent(work)) return@launch dismiss(work)
                val result = pair(code, {
                    work.verification.value = it
                    if (form != null) scope.launch { if (isCurrent(work)) form.verifying(it) }
                }, work)
                if (!isCurrent(work)) return@launch dismiss(work)
                current.value = result.exceptionOrNull()?.let {
                    val again = Again(work, code, null, work.deviceName)
                    Failed(it as? PairingException, work.rollback.value, request, again = again)
                }
                finish(result)
            } finally {
                val outcome = work.rollback.value
                if (outcome != null) form?.cleanup?.invoke(outcome)
                if (outcome == PairingRollbackOutcome.UNCONFIRMED && current.value !== work &&
                    (current.value as? Failed)?.rollback != outcome
                ) {
                    pendingCheck.value = Failed(null, outcome)
                }
            }
        }
    }

    fun dismiss(request: State) {
        if (current.value === request) clear()
        if (pendingCheck.value === request) pendingCheck.value = null
    }

    fun clear() {
        val work = current.value as? Working
        val old = job
        val form = submission
        val discovered = discovery
        current.value = null
        target = null
        retriedName = null
        job = null
        submission = null
        discovery = null
        work?.abort?.invoke()
        old?.cancel()
        form?.result?.complete(Result.failure(CancellationException()))
        discovered?.accepted?.value = false
        discovered?.cancellations?.forEach { it() }
    }
}
