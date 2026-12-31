package com.anzhiyu.yuyucode.android.app

import android.content.SharedPreferences
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.teams.HostedTeamGate
import com.anzhiyu.yuyucode.kit.teams.ServerTeams
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/** The personal service has no last-signed-in fallback. Keep dormant team files out of ordinary startup. */
internal class HostedTeams(
    private val scope: CoroutineScope,
    private val prefs: SharedPreferences,
    private val instances: InstanceManager,
    private val teams: AppTeams,
) {
    private class Login(val target: InstanceScope, val id: String, val session: YuyuAccount.Session) {
        val gate = HostedTeamGate()
        val key = "hostedTeams.$id"
        val current: Boolean get() = session.isCurrent && target.account.sessions.value === session &&
            (target.account.status.value as? AccountStatus.SignedIn)?.account?.profile?.id == id
        var check: Job? = null
    }

    private var login by mutableStateOf<Login?>(null)
    private var granted by mutableStateOf(false)
    private var service by mutableStateOf<ServerTeams?>(null)
    private var reader: Job? = null
    private var poll: Job? = null
    private var foreground = false
    var updatePrompt by mutableStateOf(false)
    val session get() = login?.session
    val visible get() = granted && login?.current == true
    val active get() = service?.takeIf { login?.current == true }

    suspend fun observe(target: InstanceScope) {
        val account = target.account
        try {
            combine(account.status, account.sessions) { status, session ->
                (status as? AccountStatus.SignedIn)?.account?.profile?.id to session
            }.distinctUntilChanged().collect { (id, session) ->
                reset()
                if (id != null) {
                    login = Login(target, id, session)
                    check()
                }
            }
        } finally {
            reset()
        }
    }

    private fun reset() {
        updatePrompt = false
        login?.check?.cancel()
        if (login != null) teams.closeInvitation()
        login = null
        stop()
    }

    private fun stop() {
        granted = false
        poll?.cancel()
        poll = null
        reader?.cancel()
        reader = null
        if (service != null) teams.detachHosted()
        service = null
    }

    fun setForeground(value: Boolean) {
        if (foreground == value) return
        foreground = value
        if (value) check()
    }

    private fun check() {
        val owner = login ?: return
        // A live directory already asks for the list as part of each poll.
        if (!foreground || !owner.current || visible || owner.check?.isActive == true ||
            !owner.gate.begin(owner.id, SystemClock.elapsedRealtime())) return
        owner.check = scope.launch {
            val target = owner.target
            val result = owner.gate.read(target.instance.origin, target.accountFetcher) {
                target.account.accessToken(owner = owner.id)
            }
            if (login !== owner || !owner.current || granted) return@launch
            if (result == true || (result == null && prefs.getBoolean(owner.key, false))) {
                allow(owner)
            } else if (owner.gate.updateRequired) {
                // The probe can request an update before this account has a team directory.
                updatePrompt = true
            } else if (result == false) {
                forget(owner)
            }
        }
    }

    private fun forget(owner: Login) {
        if (prefs.contains(owner.key)) prefs.edit().remove(owner.key).apply()
        if (granted) stop()
    }

    fun prepareInvitation() {
        login?.takeIf { it.current }?.let(::start)
    }

    fun closeInvitation() {
        if (!granted && service != null) stop()
    }

    fun joined() {
        login?.takeIf { it.current && service != null }?.let(::allow)
    }

    private fun allow(owner: Login) {
        if (granted) return
        if (!prefs.getBoolean(owner.key, false)) prefs.edit().putBoolean(owner.key, true).apply()
        granted = true
        start(owner)
    }

    private fun start(owner: Login) {
        if (reader == null) {
            val target = owner.target
            val server = instances.newHostedTeams(target.instance)
            val fetcher = owner.gate.forSync(target.accountFetcher) {
                scope.launch {
                    if (login === owner && owner.current && service === server) forget(owner)
                }
            }
            service = server
            reader = scope.launch {
                launch { teams.follow(server) }
                server.followHosted(ServerTeams.Line(target.account, fetcher), owner.id) {
                    if (service === server && granted) startPolling()
                    awaitCancellation()
                }
            }
        }
        if (granted && active?.directory?.value != null) startPolling()
    }

    private fun startPolling() {
        if (poll != null) return
        poll = scope.launch {
            var timed = false
            teams.reads.repeatWhileActive {
                val directory = active?.directory?.value ?: return@repeatWhileActive
                // The directory also knows about manual refreshes between polls.
                if (timed) delay(directory.hostedResumeDelay())
                while (!directory.state.value.updateRequired) {
                    val isTimed = timed
                    timed = true
                    teams.reads.read(isTimed)
                    if (directory.state.value.updateRequired) break
                    delay(60_000L)
                }
            }
        }
    }
}
