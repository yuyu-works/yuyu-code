package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filterNot
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/**
 * The teams on one server, for whoever is signed in there or was last. A server has one of these for as
 * long as the app runs, while the [Line] to it is a new one each time it is taken into use.
 */
class ServerTeams(
    private val server: ServerInstance,
    /** Has to be out of every backup. */
    directory: File,
    secrets: SecretStore,
    /** What this phone is called where devices are listed. */
    private val model: String? = null,
    private val nowMs: () -> Long = System::currentTimeMillis,
    private val elapsedMs: () -> Long = { System.nanoTime() / 1_000_000L },
    private val dispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val log: (String) -> Unit = {},
) {
    /** How the server is reached, and as whom. */
    class Line(val account: YuyuAccount, val fetcher: AccountHttpFetcher)

    private val store = TeamStore(directory, secrets)
    private val directories = ConcurrentHashMap<String, TeamDirectory>()
    private val showing = Mutex()
    private val shown = MutableStateFlow<TeamDirectory?>(null)
    private val known = MutableStateFlow(false)

    @Volatile
    private var line: Line? = null

    /**
     * The teams of the account that is or was signed in. Null when there never was one that can have
     * any, and until [isKnown].
     */
    val directory: StateFlow<TeamDirectory?> = shown.asStateFlow()

    /** Whether it was found out yet whose teams to show. */
    val isKnown: StateFlow<Boolean> = known.asStateFlow()

    /** Takes the server into use over [line], and keeps to whoever is signed in there until it is cancelled. */
    suspend fun follow(line: Line, refresh: suspend (TeamDirectory) -> Unit = { it.refresh() }) {
        this.line = line
        try {
            line.account.status
                .filterNot { it is AccountStatus.SigningIn }
                .map { it.accountId }
                .distinctUntilChanged()
                .collectLatest { account ->
                    showing.withLock { show(account) }
                    shown.value?.let { refresh(it) }
                }
        } finally {
            if (this.line === line) {
                this.line = null
                shown.value?.discardTeamPreview()
            }
        }
    }

    /** The caller owns this one login. Never look up a previous owner on sign-out. */
    suspend fun followHosted(line: Line, id: String, ready: suspend () -> Unit) {
        this.line = line
        try {
            showing.withLock { show(id) }
            if (shown.value != null) ready()
        } finally {
            this.line = null
            shown.value?.discardTeamPreview()
            shown.value = null
        }
    }

    /** Shows what is kept, for a server that is not in use. */
    suspend fun load() = showing.withLock {
        if (line == null && shown.value == null) show(null)
    }

    /** Leaves the disk alone from now on, for when the server was removed from this phone. */
    fun close() {
        shown.value?.discardTeamPreview()
        store.close()
    }

    private suspend fun show(signedIn: String?) {
        val account = withContext(dispatcher) {
            try {
                if (signedIn == null) {
                    store.lastAccount()
                } else {
                    signedIn.takeIf(TeamIds::isCanonical)?.also(store::keepLastAccount)
                }
            } catch (e: TeamStoreException) {
                log("Whose teams were shown last is not known: ${e.message}")
                signedIn
            }
        }
        val next = account?.takeIf(TeamIds::isCanonical)?.let { directories.getOrPut(it) { directoryOf(it) } }
        next?.load()
        shown.value = next
        known.value = true
    }

    private fun directoryOf(account: String) = TeamDirectory(
        account = account,
        api = TeamApi(server.origin, fetcher, SignIn(account), window = TeamRequestWindow(nowMs)),
        store = store,
        server = TeamServerSource(server.discovery?.let(TeamServer::of), ::readServer),
        model = model,
        nowMs = nowMs,
        elapsedMs = elapsedMs,
        dispatcher = dispatcher,
        log = log,
    )

    private val fetcher = AccountHttpFetcher { request ->
        val line = line ?: throw IOException("The server is not in use")
        line.fetcher.fetch(request)
    }

    private suspend fun readServer(): TeamServer? =
        (InstanceDiscoveryClient.fetch(server.origin, server.mode, fetcher) as? InstanceDiscoveryResult.Success)
            ?.discovery?.let(TeamServer::of)

    /** The sign-in of [account], and of nobody else: the answer to another's would be about other teams. */
    private inner class SignIn(private val account: String) : TeamSignIn {
        override val isSignedIn: Boolean get() = line?.account?.status?.value?.accountId == account

        override val session: YuyuAccount.Session?
            get() = line?.account?.let { if (it.status.value.accountId == account) it.sessions.value else null }

        override suspend fun token(refused: String?): String? = line?.account?.accessToken(refused, owner = account)
    }

    private val AccountStatus.accountId: String? get() = (this as? AccountStatus.SignedIn)?.account?.profile?.id
}
