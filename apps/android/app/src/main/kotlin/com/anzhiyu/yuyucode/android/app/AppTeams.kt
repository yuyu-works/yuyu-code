package com.anzhiyu.yuyucode.android.app

import android.content.SharedPreferences
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teams.InvitePreview
import com.anzhiyu.yuyucode.kit.teams.ScanResult
import com.anzhiyu.yuyucode.kit.teams.ScannedDevice
import com.anzhiyu.yuyucode.kit.teams.ServerTeams
import com.anzhiyu.yuyucode.kit.teams.TeamDeviceKind
import com.anzhiyu.yuyucode.kit.teams.TeamDirectory
import com.anzhiyu.yuyucode.kit.teams.TeamFacts
import com.anzhiyu.yuyucode.kit.teams.TeamInvitation
import com.anzhiyu.yuyucode.kit.teams.TeamLeave
import com.anzhiyu.yuyucode.kit.teams.TeamProgress
import com.anzhiyu.yuyucode.kit.teams.TeamResourceView
import com.anzhiyu.yuyucode.kit.teams.TeamStanding
import com.anzhiyu.yuyucode.kit.teams.TeamTask
import com.anzhiyu.yuyucode.kit.teams.TeamTrouble
import com.anzhiyu.yuyucode.kit.teams.TeamView
import com.anzhiyu.yuyucode.kit.teams.TeamWork
import com.anzhiyu.yuyucode.kit.teams.WaitingDevice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** What the user is doing about a team on pages of its own, which stand over all others. */
internal sealed interface TeamErrand {
    val team: String

    /** Getting this phone let in. */
    data class Enter(override val team: String) : TeamErrand

    /** Looking through the user's own devices that wait, to take back what is not needed. */
    data class OwnRequests(override val team: String) : TeamErrand

    /** Going on without any of the devices that were let in before. */
    data class WithoutDevices(override val team: String) : TeamErrand

    /** Letting in the device that sent [request], by its digits. */
    data class LetIn(override val team: String, val request: String) : TeamErrand

    /** Pointing the camera at another device, which sent [request] when the user came from that one. */
    data class Scan(override val team: String, val request: String? = null) : TeamErrand

    /** Letting in the device whose code was read. */
    data class Scanned(override val team: String, val device: ScannedDevice) : TeamErrand

    /** Being told that a device of this [kind], one of which was taken out of another team, is in [team] as well. */
    data class AlsoRevoke(override val team: String, val kind: TeamDeviceKind) : TeamErrand
}

/** Why this phone is through with a device that it did not let in. */
internal enum class LettingInEnd {
    /** The user said that the digits are not the same. */
    OTHER_DIGITS,

    /** The request is not about the device any more that it was about before. */
    OTHER_DEVICE,
    TIMED_OUT,
}

/** A team and the server that it is on. */
internal class FoundTeam(val server: ServerInstance, val view: TeamView)

/** What the user did so far to let in one device. It outlives the page and is only in memory. */
@Stable
internal class LettingIn {
    /** The device when it last waited. */
    var device: WaitingDevice? by mutableStateOf(null)

    /** The digits typed in so far, in the order of the groups. */
    var typed by mutableStateOf("")

    var end: LettingInEnd? by mutableStateOf(null)
}

internal data class LeaveTarget(val server: String, val account: String, val team: String, val project: String?)

@Stable
internal class LeaveRequest {
    var busy by mutableStateOf(false)
    var answer by mutableStateOf<TeamLeave?>(null)
}

/** Only a submitted leave outlives its page. Reopening it never runs the request again. */
internal class TeamLeaveRequests(private val leftTeam: (LeaveTarget) -> Unit) {
    private class Submitted(val request: LeaveRequest, val isCurrent: () -> Boolean)
    private val submitted = HashMap<LeaveTarget, Submitted>()

    fun request(target: LeaveTarget): LeaveRequest {
        val kept = submitted[target] ?: return LeaveRequest()
        if (kept.isCurrent()) return kept.request
        submitted.remove(target)
        return LeaveRequest()
    }

    fun dismiss(target: LeaveTarget, request: LeaveRequest) {
        if (!request.busy && submitted[target]?.request === request) submitted.remove(target)
    }

    suspend fun submit(
        target: LeaveTarget,
        request: LeaveRequest,
        isCurrent: () -> Boolean,
        send: suspend () -> TeamLeave,
    ): TeamLeave? {
        if (target in submitted || !isCurrent()) return null
        submitted[target] = Submitted(request, isCurrent)
        request.busy = true
        try {
            val result = send()
            if (result is TeamLeave.Left && target.project == null) leftTeam(target)
            if (!isCurrent()) return null
            request.answer = result
            return result
        } finally {
            request.busy = false
            if (request.answer !is TeamLeave.Blocked) dismiss(target, request)
        }
    }
}

/** A pause cancels reads while their callers keep observing the account or page. Main thread only. */
internal class TeamReads(private val refresh: suspend (timed: Boolean) -> Unit) {
    // Each return must restart polling even if the collector missed the pause between two returns.
    private class Period {
        val pending = mutableSetOf<Job>()
    }

    private val active = MutableStateFlow<Period?>(null)

    fun setActive(value: Boolean) {
        val previous = active.value
        if (value == (previous != null)) return
        active.value = if (value) Period() else null
        previous?.pending?.toList()?.forEach { it.cancel() }
    }

    suspend fun read(timed: Boolean = false) = whileActive { refresh(timed) }

    suspend fun whileActive(block: suspend () -> Unit) = coroutineScope {
        val pending = active.value?.pending ?: return@coroutineScope
        val job = launch(start = CoroutineStart.LAZY) { block() }
        pending.add(job)
        try {
            job.join()
        } finally {
            pending.remove(job)
        }
    }

    suspend fun repeatWhileActive(block: suspend () -> Unit) = active.collectLatest { period ->
        if (period != null && period === active.value) whileActive(block)
    }

    suspend fun poll(interval: Long) = repeatWhileActive {
        refresh(false)
        while (true) {
            delay(interval)
            refresh(true)
        }
    }
}

/** Which team is open on each server, and what the pages about teams ask of the server in use. */
@Stable
internal class AppTeams(
    private val scope: CoroutineScope,
    private val prefs: SharedPreferences,
    /** The teams of the server in use, or null without any in the app. */
    private val inUse: () -> ServerTeams?,
) {
    private val _open = MutableStateFlow(readOpen())
    private val _checking = MutableStateFlow<Set<String>>(emptySet())
    private val _passed = MutableStateFlow<Set<String>>(emptySet())
    private val _errand = MutableStateFlow<TeamErrand?>(null)
    private val _reminded = MutableStateFlow<Map<String, Long>>(emptyMap())
    private val _entered = MutableStateFlow(prefs.getStringSet(KEY_ENTERED, null).orEmpty().toSet())
    private val lettingIn = HashMap<String, LettingIn>()
    private var changingKeys: Job? = null

    /** The teams that the errand, the work and what was typed in are about. */
    private var current: TeamDirectory? = null

    /** What was opened last, by the server's key: a team's id, or [COMPUTERS]. */
    val open: StateFlow<Map<String, String>> = _open.asStateFlow()

    /** The stopped teams that are being checked again. */
    val checking: StateFlow<Set<String>> = _checking.asStateFlow()

    /** The stops whose page the user went past to what is saved, until the app starts anew. */
    val passed: StateFlow<Set<String>> = _passed.asStateFlow()

    val errand: StateFlow<TeamErrand?> = _errand.asStateFlow()

    /** When somebody was last reminded of a request, by its id. */
    val reminded: StateFlow<Map<String, Long>> = _reminded.asStateFlow()

    /** What the user asked for and has not seen the end of. */
    val work = TeamWork(scope)

    val leaves = TeamLeaveRequests { target ->
        // The receipt still belongs to the original account even if another one is now in use.
        saveEntered(_entered.value - enteredKey(target.account, target.team))
    }

    val invitation = OpenInvitation()
    var updatePrompt by mutableStateOf(false)

    fun open(serverKey: String, team: String) {
        if (inUse() != null && _open.value[serverKey] != team) remember(_open.value + (serverKey to team))
    }

    /** Forgets what was open on a server that was removed. */
    fun forgetServer(serverKey: String) {
        if (serverKey in _open.value) remember(_open.value - serverKey)
    }

    /** Follows the teams of [teams], a server that was taken into use, for what is kept here about them. */
    suspend fun follow(teams: ServerTeams) = teams.directory.collectLatest { directory ->
        turnTo(directory)
        var prompted = false
        directory?.state?.collect { state ->
            // A new login can reuse this directory after its update notice has expired.
            val needsUpdate = state.updateRequired || state.teams.any { it.updateRequired }
            if (prompted && !needsUpdate) {
                prompted = false
                updatePrompt = false
            } else if (!prompted && needsUpdate) {
                prompted = true
                // The invitation page has its own update action after a claim.
                val invite = invitation.preview?.team
                updatePrompt = invite == null || state.teams.none { it.id == invite && it.updateRequired }
            }
            noteEntered(directory.account, state.teams)
            for (device in state.teams.flatMap { it.waiting }) letIn(device.request).device = device
        }
    }

    fun detachHosted() = turnTo(null)

    /** Lets go of what was about the teams of another server or account. */
    private fun turnTo(directory: TeamDirectory?) {
        if (current === directory) return
        current = directory
        updatePrompt = false
        _errand.value = null
        work.endAll()
        lettingIn.clear()
        invitation.forgetAnswer()
    }

    /** Reads the teams of the server in use again, and has this phone do its share about their keys after that. */
    val reads = TeamReads(::read)

    private suspend fun read(timed: Boolean) {
        val directory = directory ?: return
        directory.refresh(timed)
        if (directory.state.value.updateRequired) return
        if (changingKeys?.isActive != true) changingKeys = scope.launch { reads.whileActive { directory.changeKeys() } }
    }

    fun readSoon() {
        scope.launch { reads.read() }
    }

    private suspend fun TeamDirectory.lookIfActive(team: String) = reads.whileActive { look(team) }

    fun pass(stop: String) = _passed.update { it + stop }

    fun checkAgain(team: String) {
        val directory = directory ?: return
        if (team in _checking.value) return
        _checking.update { it + team }
        scope.launch {
            try {
                reads.whileActive { directory.resync(team) }
            } finally {
                _checking.update { it - team }
            }
        }
    }

    /** Finish a confirmed request even when its page closes. TeamWork retries, which a leave must never do. */
    fun confirmLeave(
        checked: TeamDirectory,
        login: YuyuAccount.Session,
        serverKey: String,
        confirmation: TeamLeave.Confirmation,
        request: LeaveRequest,
        onResult: (TeamLeave) -> Unit,
    ) {
        scope.launch {
            val team = confirmation.team
            val project = confirmation.project
            val view = checked.state.value.teams.firstOrNull { it.id == team }
            val target = LeaveTarget(serverKey, checked.account, team, project)
            val result = leaves.submit(target, request, isCurrent = {
                login.isCurrent && directory === checked && checked.isLeaveLoginCurrent(confirmation)
            }) {
                checked.confirmLeave(confirmation)
            } ?: run {
                confirmation.discard()
                request.busy = false
                return@launch
            }
            if (result is TeamLeave.Left) {
                val requests = view?.waiting.orEmpty().filter { project == null || it.project == project }.map { it.request }
                requests.forEach { lettingIn.remove(it) }
                _reminded.update { it - requests.toSet() }
                for (task in work.progress.value.keys) {
                    if (task.team == team && (project == null || task.about == project || task.about in requests)) work.end(task)
                }
                if (project == null) {
                    if (_errand.value?.team == team) _errand.value = null
                    if (_open.value[serverKey] == team) remember(_open.value - serverKey)
                    _passed.update { stops -> stops.filterNot { it.startsWith("$team/") }.toSet() }
                }
            }
            onResult(result)
            if (result is TeamLeave.Blocked && result.reason in setOf(TeamTrouble.UNREACHABLE, TeamTrouble.GONE)) {
                reads.whileActive { checked.refresh() }
            }
        }
    }

    /** Takes a team that is over off the list. */
    fun forget(team: String) {
        val directory = directory ?: return
        scope.launch { directory.forget(team) }
    }

    fun markRead(team: String, notice: String) {
        val directory = directory ?: return
        scope.launch { directory.markRead(team, notice) }
    }

    fun begin(errand: TeamErrand) {
        turnTo(directory ?: return)
        endSteps()
        _errand.value = errand
    }

    fun leave() {
        endSteps()
        _errand.value = null
    }

    /** Returns once nothing is open here any more, with its pages out of sight. */
    suspend fun awaitNoErrand() {
        while (_errand.value != null) {
            _errand.first { it == null }
            delay(PAGES_GO_MS)
        }
    }

    /** Nobody waits any more for what was asked for on the pages of an errand. What takes something back goes on. */
    private fun endSteps() {
        for ((task, progress) in work.progress.value) {
            val goesOn = progress is TeamProgress.Running && task.kind in setOf(TeamTask.Kind.WITHDRAW, TeamTask.Kind.DECLINE)
            if (task.kind in STEPS && !goesOn) work.end(task)
        }
    }

    // Getting this phone in.

    /** Goes on with getting this phone in to [team], and asks for it unless it did or something came of that. */
    fun enter(team: String) {
        val view = directory?.state?.value?.teams?.firstOrNull { it.id == team } ?: return
        begin(TeamErrand.Enter(team))
        if (view.request == null && view.lastRequest == null) ask(team)
    }

    /** Begins anew after a request of this phone came to nothing. */
    fun enterAnew(team: String) {
        begin(TeamErrand.Enter(team))
        ask(team)
    }

    fun ask(team: String) = run(TeamTask.Kind.ASK, team) { teams ->
        val trouble = teams.ask(team)
        // One that is there is sent again whenever it is looked after.
        val isThere = teams.state.value.teams.any { it.id == team && it.request != null }
        trouble.takeUnless { it == TeamTrouble.UNREACHABLE && isThere }
    }

    fun withdraw(team: String, request: String) = run(TeamTask.Kind.WITHDRAW, team, request) { it.withdraw(team, request) }

    /** Has the server shut out the user's [devices], none of which is at hand, and asks anew. */
    fun replace(team: String, devices: Set<String>) = run(TeamTask.Kind.REPLACE, team) { it.replace(team, devices) }

    fun showDigits(team: String, device: String) = here { directory ->
        directory.showDigits(team, device)
        directory.lookIfActive(team)
    }

    /** What the user says about the digits. It counts at once, and the rest follows. */
    fun answer(team: String, isSame: Boolean) = here { directory ->
        directory.answer(team, isSame)
        reads.whileActive { if (isSame) directory.look(team) else directory.refresh() }
    }

    fun confirm(team: String, facts: TeamFacts) = here { directory ->
        directory.confirm(team, facts)
        directory.lookIfActive(team)
    }

    fun giveUp(team: String) = here { directory ->
        directory.giveUp(team)
        reads.whileActive { directory.refresh() }
    }

    suspend fun lookAtRequest(team: String) {
        directory?.lookAtRequest(team)
    }

    /** Whether this phone, or the one it was moved from, was in [team] and heard of no end to that. */
    fun wasIn(team: String): Boolean = directory?.let { enteredKey(it.account, team) in _entered.value } == true

    fun noteReminder(request: String) = _reminded.update { it + (request to System.currentTimeMillis()) }

    // Letting others in.

    /** Begins with letting [device] in to [team], over its code when it is the user's own. */
    fun beginWith(team: String, device: WaitingDevice) =
        begin(if (device.isMine) TeamErrand.Scan(team, device.request) else TeamErrand.LetIn(team, device.request))

    fun letIn(request: String): LettingIn = lettingIn.getOrPut(request, ::LettingIn)

    suspend fun lookAtWaiting(team: String) {
        val directory = directory ?: return
        // An open approval page polls every few seconds. Leave restores to the directory's timer.
        if (directory.state.value.teams.any { it.id == team && it.isRestoring }) return
        directory.lookAtWaiting(team)
    }

    /** Null without teams to look it up in. */
    suspend fun recognise(device: ScannedDevice): ScanResult? = directory?.recognise(device)

    fun approve(device: ScannedDevice) = run(TeamTask.Kind.APPROVE, device.team, device.request) { teams ->
        teams.approve(device).also { if (it == null) handOver(teams, device.team) }
    }

    fun approve(team: String, request: String, groups: List<String>, project: String?) =
        run(TeamTask.Kind.APPROVE, team, request) { teams ->
            teams.approve(team, request, groups, project).also { if (it == null) handOver(teams, team) }
        }

    fun startCheck(team: String, request: String) = run(TeamTask.Kind.CHECK, team, request) { it.startCheck(team, request) }

    suspend fun lookAtCheck(team: String, request: String): TeamTrouble? = directory?.lookAtCheck(team, request)

    fun isRight(request: String, group: Int, typed: String): Boolean = directory?.isRight(request, group, typed) == true

    fun decline(team: String, request: String) = run(TeamTask.Kind.DECLINE, team, request) { it.decline(team, request) }

    /** Takes [request] off the list, as this phone can do nothing more about it. */
    fun endLettingIn(team: String, request: String, end: LettingInEnd) {
        val letting = letIn(request)
        if (letting.end != null) return
        letting.end = end
        here { it.dismiss(team, request) }
    }

    /** What a device that was just let in still lacks. The page does not wait for that. */
    private fun handOver(teams: TeamDirectory, team: String) {
        scope.launch {
            teams.tend(team)
            teams.lookIfActive(team)
        }
    }

    // Devices and keys.

    fun revoke(team: String, device: String) = run(TeamTask.Kind.REVOKE, team, device) { teams ->
        teams.revoke(team, device).also { if (it == null) scope.launch { teams.lookIfActive(team) } }
    }

    fun renewKey(team: String, project: String?) = run(TeamTask.Kind.RENEW_KEY, team, project.orEmpty()) { teams ->
        teams.renewKey(team, project).also { if (it == null) scope.launch { teams.lookIfActive(team) } }
    }

    /** Takes this phone out of the teams on the server in use, as far as that answers in time. */
    suspend fun leaveAll() {
        withTimeoutOrNull(LEAVING_MS) { directory?.leaveAll() }
    }

    // Invitations.

    /** Finds out what the invitation is to. Nothing comes of that before anybody is signed in whose it could be. */
    suspend fun readInvitation() {
        val asked = invitation.invitation ?: return
        val directory = directory ?: return
        turnTo(directory)
        val answer = directory.read(asked)
        if (current === directory) invitation.note(asked, answer)
    }

    /** Takes the invitation up, as the user saw it. */
    fun join() = aboutInvitation(TeamTask.Kind.JOIN) { teams, asked, preview -> teams.join(asked, preview) }

    fun turnDown() = aboutInvitation(TeamTask.Kind.TURN_DOWN) { teams, asked, preview -> teams.turnDown(asked, preview) }

    private fun aboutInvitation(
        kind: TeamTask.Kind,
        block: suspend (TeamDirectory, TeamInvitation, InvitePreview) -> TeamTrouble?,
    ) {
        val asked = invitation.invitation ?: return
        val preview = invitation.preview ?: return
        run(kind, preview.team) { block(it, asked, preview) }
    }

    /** Takes the server that the user chose, by its key, for the one of the invitation, or lets them choose anew. */
    fun chooseInvitationServer(key: String?) {
        endInvitationWork()
        invitation.server = key
        invitation.forgetAnswer()
    }

    /** Goes back to where the invitation is put in, with what is there or without it. */
    fun editInvitation(isAnew: Boolean = false) {
        endInvitationWork()
        invitation.edit(isAnew)
    }

    /** The user is through with the invitation. */
    fun closeInvitation() {
        endInvitationWork()
        invitation.clear()
    }

    /** Nobody waits any more for what was asked for about the invitation. */
    private fun endInvitationWork() {
        val team = invitation.preview?.team ?: return
        for (kind in listOf(TeamTask.Kind.JOIN, TeamTask.Kind.TURN_DOWN)) work.end(TeamTask(kind, team))
    }

    fun canCopy(view: TeamView, resource: TeamResourceView, fromProject: String?): Boolean {
        val current = directory?.state?.value?.teams?.firstOrNull { it.id == view.id } ?: return false
        return current === view && current.canCopy(resource, fromProject)
    }

    /** The text of a resource, or null when it is not on this phone. */
    suspend fun text(team: String, resource: TeamResourceView): String? = directory?.text(team, resource)

    private val directory: TeamDirectory? get() = inUse()?.directory?.value

    private fun run(kind: TeamTask.Kind, team: String, about: String = "", block: suspend (TeamDirectory) -> TeamTrouble?) {
        val directory = directory ?: return
        turnTo(directory)
        work.start(directory, TeamTask(kind, team, about), block)
    }

    /** Does something that is over at once, as it only counts on this phone for now. */
    private fun here(block: suspend (TeamDirectory) -> Unit) {
        val directory = directory ?: return
        scope.launch { block(directory) }
    }

    /**
     * Remembers which teams this phone is in, apart from their keys: these stay behind when the phone is moved
     * to a new one, which is told apart that way from a phone that was never in.
     */
    private fun noteEntered(account: String, teams: List<TeamView>) {
        val (over, others) = teams.partition { it.ending != null }
        val entered = _entered.value - over.map { enteredKey(account, it.id) }.toSet() +
            others.filter { it.standing == TeamStanding.APPROVED }.map { enteredKey(account, it.id) }
        saveEntered(entered)
    }

    private fun saveEntered(entered: Set<String>) {
        if (entered == _entered.value) return
        _entered.value = entered
        prefs.edit().putStringSet(KEY_ENTERED, entered).apply()
    }

    private fun enteredKey(account: String, team: String) = "$account/$team"

    private fun remember(open: Map<String, String>) {
        _open.value = open
        prefs.edit().putString(KEY_OPEN, YuyuJson.encodeToString(open)).apply()
    }

    private fun readOpen(): Map<String, String> = prefs.getString(KEY_OPEN, null)
        ?.let { saved -> runCatching { YuyuJson.decodeFromString<Map<String, String>>(saved) }.getOrNull() }
        .orEmpty()

    companion object {
        /** Stands for the computers of a server where a team could be open. */
        const val COMPUTERS = ""
        private const val KEY_OPEN = "openTeams"
        private const val KEY_ENTERED = "enteredTeams"
        private const val LEAVING_MS = 10_000L
        private const val PAGES_GO_MS = 600L

        /** What is asked for on the pages of an errand, and shown nowhere else. */
        private val STEPS = setOf(
            TeamTask.Kind.ASK,
            TeamTask.Kind.WITHDRAW,
            TeamTask.Kind.REPLACE,
            TeamTask.Kind.CHECK,
            TeamTask.Kind.APPROVE,
            TeamTask.Kind.DECLINE,
        )
    }
}
