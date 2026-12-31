package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.transformLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlin.random.Random

/**
 * The teams of one account on one server, as this phone knows them. What was read stays on the phone
 * and can be read without the server. It is cleared only when a team's checked records say that this
 * phone is out, or the server's own list of teams says that the account is and the server is not being
 * put back from a backup. A team that somebody invited this account to is on no list until they take it
 * in, and is there while the server goes on giving its records.
 */
class TeamDirectory internal constructor(
    /** Whose teams they are. */
    val account: String,
    private val api: TeamApi,
    private val store: TeamStore,
    private val server: TeamServerSource,
    /** What this phone is called where devices are listed, if it may be told. */
    private val model: String?,
    private val nowMs: () -> Long,
    private val elapsedMs: () -> Long,
    private val dispatcher: CoroutineDispatcher,
    private val log: (String) -> Unit,
) {
    private val me = TeamIds.hex(account)
    private val joining = TeamJoining(api, server)
    private val mutex = Mutex()

    /** How many things the user did are still to be dealt with, ahead of what is only read. */
    private val acting = MutableStateFlow(0)

    @Volatile private var lastReadMs: Long? = null

    fun hostedResumeDelay(): Long =
        HostedTeamGate.resumeDelay(lastReadMs, elapsedMs(), state.value.teams.isNotEmpty())

    /** The number of the last reading of all teams that began, and of the last one that came to its end. */
    private val begun = AtomicLong()
    private var completed = 0L
    private var completedOnDemand = 0L
    private val sessions = LinkedHashMap<String, TeamSession>()

    /** What the digits of the devices that wait have to be, by request. It is in no state and on no disk. */
    private val digits: MutableMap<String, String> = ConcurrentHashMap()
    private val current = MutableStateFlow(TeamsState())

    val state: StateFlow<TeamsState> = current.asStateFlow()

    /** Shows what is kept, without asking the server. */
    suspend fun load() = alone { readKept() }

    /** A timed pass can skip teams, so it cannot satisfy a queued request to read them all. */
    suspend fun refresh(timed: Boolean = false) {
        val asked = begun.get()
        reading {
            if (api.updateRequired()) return@reading
            if ((if (timed) completed else completedOnDemand) > asked) return@reading
            val number = begun.incrementAndGet()
            lastReadMs = elapsedMs()
            if (readKept()) {
                // A receipt already on disk needs no network to finish the work.
                sessions.values.forEach { finishClearing(it) }
                current.update { it.copy(isRefreshing = true) }
                try {
                    calling("Teams were not read") { readTeams(number, timed) }
                } finally {
                    current.update { it.copy(isRefreshing = false) }
                    publish()
                }
            }
            completed = number
            if (!timed) completedOnDemand = number
        }
    }

    /**
     * Finds out what became of this phone's request in [team], and reads the team once it is in. One that is gone
     * is left to the next reading of all teams.
     */
    suspend fun look(team: String) = looking(team) { readRequest(it) }

    // These two are asked every few seconds, so they read the team only when the server says something new.

    /** Does what [look] does once something became of this phone's request in [team]. */
    suspend fun lookAtRequest(team: String) = looking(team) { if (asking(it).hasNews()) readRequest(it) }

    /** Reads [team] once others wait to be let in to it than before. */
    suspend fun lookAtWaiting(team: String) = looking(team) { session ->
        if (!TeamWaiting(account, session, api).hasNews()) return@looking
        api.teams().firstOrNull { it.id == team }?.let { readTeam(session, it.isRestoring) }
    }

    private suspend fun looking(team: String, block: suspend (TeamSession) -> Unit) = reading {
        if (api.updateRequired(team)) return@reading
        val session = sessions[team] ?: return@reading
        try {
            calling("A team was not looked at") { block(session) }
        } finally {
            publish()
        }
    }

    /**
     * Checks a stopped team and its projects again, each from its first record. One goes on only when
     * all of it passes, and nothing does unless all of it came. What was kept stays until then.
     */
    suspend fun resync(team: String) = reading {
        if (api.updateRequired(team)) return@reading
        val session = sessions[team] ?: return@reading
        try {
            calling("A team was not checked again") {
                val rows = api.teams()
                val listed = rows.withIndex().firstOrNull { it.value.id == team }
                when {
                    !finishClearing(session) -> Unit
                    listed != null && session.saved.leavingTeam && listed.value.isRestoring -> Unit
                    listed != null || session.isGuest -> startOver(session, listed)
                    else -> leave(session)
                }
            }
        } finally {
            publish()
        }
    }

    /**
     * Asks for this phone to be let in to a team, with new keys each time. The request before that is
     * taken back. When it turns out that it was approved, it goes on and nothing new is asked.
     */
    suspend fun ask(team: String): TeamTrouble? = act(team) { askAnew(it) }

    private suspend fun askAnew(session: TeamSession, invite: InviteProof? = null): TeamTrouble? {
        val asking = asking(session)
        fun isApproved() = session.device != null || session.request?.let(asking::isApproved) == true
        val before = session.request
        if (before != null) {
            if (!readRequest(session)) return if (session.saved.view.isRestoring) TeamTrouble.RESTORING else TeamTrouble.GONE
            if (session.trouble != null) return TeamTrouble.STORAGE
            if (!isApproved() && session.request?.id == before.id && !asking.takeBack(before)) {
                // The records that have it are only a moment behind, unless they do not pass.
                readRequest(session)
                if (!isApproved()) return if (session.saved.stops.isEmpty()) TeamTrouble.FAILED else TeamTrouble.STOPPED
            }
            // The first word of a decline may have come just now, even during withdrawal.
            if (invite != null && session.request == null) session.saveInvitation(invite)
        }
        return if (isApproved()) null else asking.ask(TeamSession.scope(server.get(), session.id), invite)
    }

    /** Takes back a request that this phone or another device of the same person made. */
    suspend fun withdraw(team: String, request: String): TeamTrouble? = act(team) { session ->
        val own = session.request?.takeIf { it.id == request }
        if (own == null) {
            try {
                api.withdraw(team, request)
            } catch (e: TeamCallException.Refused) {
                if (!e.isNotThere && e.code != TeamCallException.CONFLICT) throw e
            }
            val view = session.saved.view
            session.saved = session.saved.copy(view = view.copy(waiting = view.waiting.filter { it.request != request }))
        } else if (!asking(session).takeBack(own)) {
            return@act TeamTrouble.GONE
        }
        null
    }

    // These four count on this phone at once, without the server. [look] sees what comes of them.

    /** Settles on one device to compare digits with. They are there once the server passed on what they need. */
    suspend fun showDigits(team: String, device: String): TeamTrouble? = act(team) { asking(it).choose(device) }

    /** What the user says about the digits on both sides. */
    suspend fun answer(team: String, isSame: Boolean): TeamTrouble? = act(team) { asking(it).answer(isSame) }

    /** Opens a team after the user looked at [facts] about it, which have to be what its records say now. */
    suspend fun confirm(team: String, facts: TeamFacts): TeamTrouble? = act(team) { asking(it).confirm(facts) }

    /** Leaves alone a team that let this phone in and is not the one the user meant. */
    suspend fun giveUp(team: String): TeamTrouble? = act(team) { asking(it).giveUp() }

    private fun asking(session: TeamSession, through: TeamApi = api) = TeamAsking(account, session, through, store, model)

    // Invitations.

    /** Finds out what [invitation] is to. That leaves it as it is, and nothing of it is kept. */
    suspend fun read(invitation: TeamInvitation): InviteAnswer {
        var found: InvitePreview? = null
        val trouble = doing {
            found = joining.read(invitation)
            null
        }
        return trouble?.let(InviteAnswer::Stuck) ?: InviteAnswer.Shown(found!!)
    }

    /**
     * Takes [invitation] up once the user has seen [preview] of it, and asks for this phone to be let in to the
     * team. Null as soon as it was taken up: a request that does not come through is sent again later. When
     * it is not known whether it was, [read] or this can be tried again, and the server's lists say so as well.
     */
    suspend fun join(invitation: TeamInvitation, preview: InvitePreview): TeamTrouble? = doing {
        if (api.updateRequired(preview.team)) return@doing TeamTrouble.UPDATE_REQUIRED
        if (!readKept()) return@doing TeamTrouble.STORAGE
        val team = preview.team
        val former = sessions[team]
        var isAwaited = false
        if (former != null) {
            if (!finishClearing(former)) return@doing TeamTrouble.STORAGE
            // Nobody is invited to a team they are in, so what is kept is of the time before.
            if (former.isIn && api.teams().none { it.id == team }) isAwaited = leave(former)
            if (former.isIn && !isAwaited) return@doing if (former.isStateLost) TeamTrouble.STOPPED else TeamTrouble.ALREADY
        }
        val invited = TeamJoining.kept(invitation, preview)
        var session = former?.takeIf { it.isLive } ?: begin(preview, invited)
        val taken = try {
            joining.claim(invitation, team, isGuest = session === former)
        } catch (e: TeamCallException) {
            // Without an answer nobody knows yet.
            if (session !== former && e !is TeamCallException.Unreachable) putBack(team, former)
            throw e
        } catch (e: TeamTroubleException) {
            if (session !== former) putBack(team, former)
            throw e
        }
        if (isAwaited) {
            // This phone is somebody new there now, and the team as it was does not come back.
            if (!guarded(session) { clear(session, TeamEnding.REMOVED) }) return@doing TeamTrouble.STORAGE
            session = begin(preview, invited)
        }
        note(session, invited, taken.isIn, taken.proof)
        publish()
        try {
            about(session) { askAnew(it, taken.proof) }?.let { log("Nothing was asked after an invitation was taken up: $it") }
        } catch (e: TeamCallException) {
            // The invitation was taken. Keep it, but don't ask for approval again on this version.
            if (e is TeamCallException.UpdateRequired) throw e
            log("The request did not come through after an invitation was taken up: ${e.message}")
        }
        null
    }

    /** Turns [invitation] down. */
    suspend fun turnDown(invitation: TeamInvitation, preview: InvitePreview): TeamTrouble? = doing {
        if (api.updateRequired(preview.team)) return@doing TeamTrouble.UPDATE_REQUIRED
        val tried = sessions[preview.team]?.takeIf { it.saved.invited?.isClaimed == false }
        if (tried != null) {
            // It may have been taken up before, without an answer to that.
            joining.isIn(preview.team)?.let { isIn ->
                note(tried, tried.saved.invited!!, isIn)
                return@doing TeamTrouble.ALREADY
            }
        }
        joining.decline(invitation, preview.team)
        tried?.let(::drop)
        null
    }

    /** Whether this phone was let in to the team and has not heard that it is out, or cannot tell. */
    private val TeamSession.isIn: Boolean
        get() = isStateLost || (saved.view.standing == TeamStanding.APPROVED && saved.view.ending == null)

    /** Whether this account is in the team or waits to be, as far as this phone has heard. */
    private val TeamSession.isLive: Boolean get() = saved.view.ending == null && saved.invited?.isClaimed != false

    /** Keeps what there is to know about an invitation before it is taken up, as the answer to that can get lost. */
    private fun begin(preview: InvitePreview, invited: SavedInvite): TeamSession {
        val saved = SavedTeam(
            position = (sessions.values.maxOfOrNull { it.saved.position } ?: -1) + 1,
            view = TeamView(preview.team, preview.name, standing = TeamStanding.NOT_APPROVED),
            isDigitsOnly = sessions[preview.team]?.saved?.isDigitsOnly == true,
            invited = invited,
        )
        return TeamSession(preview.team, saved).also { session ->
            session.open(store, account)
            session.saveState(store, account)
            sessions[preview.team] = session
        }
    }

    /** Leaves a team as it was before an invitation to it that came to nothing. */
    private fun putBack(team: String, former: TeamSession?) {
        if (former == null) return drop(sessions.getValue(team))
        sessions[team] = TeamSession(team, former.saved).also { session ->
            session.restoreUntilMs = former.restoreUntilMs
            session.needsAbsenceCheck = former.needsAbsenceCheck
            guarded(session) {
                session.open(store, account)
                session.saveState(store, account)
            }
        }
    }

    private fun drop(session: TeamSession) {
        guarded(session) {
            store.forget(account, session.id)
            sessions.remove(session.id)
        }
    }

    /** Keeps that the account came to a team with an invitation. */
    private fun note(session: TeamSession, invited: SavedInvite, isIn: Boolean, proof: InviteProof? = null) {
        session.open(store, account)
        val saved = session.saved
        val retryId = saved.invited?.retryId?.takeIf { saved.view.lastRequest?.reason == RequestEnd.DECLINED }
        session.saved = saved.copy(invited = invited.copy(isClaimed = true, isPending = !isIn, retryId = retryId))
        session.saveInvitation(proof)
    }

    /** Only a receipt for a different invitation ends a retry. The phone still cannot show a scan code. */
    private fun TeamSession.saveInvitation(proof: InviteProof?) {
        val invited = saved.invited
        if (proof != null && invited != null && request == null && saved.view.lastRequest?.reason == RequestEnd.DECLINED &&
            TeamIds.text(proof.id) != invited.retryId
        ) {
            saved = saved.copy(invited = invited.copy(retryId = null), view = saved.view.copy(lastRequest = null))
        }
        saveState(store, account)
    }

    // Letting others in. [tend] hands them what they lack after that, and [look] shows how things are then.

    /** Finds out whose device showed a code, and compares that with the request that the server has. */
    suspend fun recognise(device: ScannedDevice): ScanResult {
        var found: ScanResult? = null
        val trouble = act(device.team) { session ->
            found = approving(session).recognise(device.code)
            null
        }
        return trouble?.let(ScanResult::Stuck) ?: found!!
    }

    /** Lets in another device of this account by the code that it showed to this phone. */
    suspend fun approve(device: ScannedDevice): TeamTrouble? = act(device.team) { session ->
        approving(session).approve(device.code)
        null
    }

    /** Begins to compare digits with a device that waits, which can be done once and takes ten minutes at most. */
    suspend fun startCheck(team: String, request: String): TeamTrouble? = act(team) { session ->
        approving(session).startCheck(request)
        null
    }

    /**
     * Finds out whether the other device shows its digits by now. This is asked every few seconds, so it
     * leaves everything else alone while there is nothing new.
     */
    suspend fun lookAtCheck(team: String, request: String): TeamTrouble? {
        val view = current.value.teams.firstOrNull { it.id == team } ?: return null
        val check = view.waiting.firstOrNull { it.request == request }?.check
        if (check == null || check.isReady || check.isOver) return null
        val phone = view.devices.firstOrNull { it.isThisPhone }?.id
        val answer = try {
            withContext(dispatcher) { api.request(team, request) }
        } catch (e: TeamCallException) {
            log("A request was not read: ${e.message}")
            // Unlike other reads, this poll runs outside the directory lock.
            if (e is TeamCallException.UpdateRequired) alone { publish() }
            if (e !is TeamCallException.Refused) current.update { it.copy(reach = reachAfter(e, it.reach)) }
            return troubleOf(e)
        }
        current.update { it.copy(reach = TeamReach.ANSWERED) }
        val own = answer.checks.firstOrNull { it.deviceId == phone }
        if (answer.status == DeviceRequestAnswer.PENDING && answer.revealed == null && own?.isOver == false) return null
        return act(team) { session ->
            approving(session).takeCheck(request, answer)
            null
        }
    }

    /** Whether [typed] is what group [group] of three has to be, from 0 on. What it has to be is told to nobody. */
    fun isRight(request: String, group: Int, typed: String): Boolean {
        val expected = digits[request]?.split(' ')?.getOrNull(group) ?: return false
        return TeamSuite.equalConstantTime(expected.toByteArray(), typed.toByteArray())
    }

    /**
     * Lets in a device after its digits were typed in here as [groups], with [project] as far as the user
     * was told that the invitation brings one.
     */
    suspend fun approve(team: String, request: String, groups: List<String>, project: String? = null): TeamTrouble? =
        act(team) { session ->
            approving(session).approve(request, groups, project)
            null
        }

    /** Takes a request off the list that this phone can do nothing about any more, once the user has seen that. */
    suspend fun dismiss(team: String, request: String): TeamTrouble? = act(team) { session ->
        approving(session).dismiss(request)
        null
    }

    /** Turns down a device that asks to be let in. */
    suspend fun decline(team: String, request: String): TeamTrouble? = act(team) { session ->
        approving(session).decline(request)
        null
    }

    /** Gives the devices that this phone let in the keys they still lack. Reading the team does so as well. */
    suspend fun tend(team: String) = reading {
        if (api.updateRequired(team)) return@reading
        val session = sessions[team] ?: return@reading
        try {
            calling("Keys were not handed over") {
                val row = api.teams().firstOrNull { it.id == team } ?: return@calling
                readTeam(session, row.isRestoring, TeamSync.Depth.RECORDS)
                if (session.trouble == null) guarded(session) {
                    pendingUpkeep(session, syncOf(session, row.isRestoring), api)?.let {
                        it.handOverPending()
                        it.wrapAgain()
                    }
                }
            }
        } finally {
            publish()
        }
    }

    private fun approving(session: TeamSession) =
        TeamApproving(account, session, api, store, nowMs, digits, readOn = { project -> readOn(session, project) })

    // Taking out devices, and the keys that change with it.

    /**
     * Signs what the server did already in the teams that this phone is in: somebody or some device is out, and
     * who stays gets a new key. Any device in a team can do that, so this phone waits a while and leaves alone
     * what another one did by then.
     */
    suspend fun changeKeys() {
        fun waiting() = current.value.teams.filter { it.canSign && it.isRekeying }.map { it.id }
        if (waiting().isEmpty()) return
        delay(Random.nextLong(SHORTEST_WAIT_MS, LONGEST_WAIT_MS))
        for (team in waiting()) reading {
            val session = sessions[team]?.takeIf { changes(it).hasTurn } ?: return@reading
            val trouble = settled {
                about(session) {
                    changes(it).run()
                    null
                }
            }
            if (trouble != null) log("Keys were not changed: $trouble")
            if (trouble == TeamTrouble.UPDATE_REQUIRED) return@reading
            try {
                calling("A team was not read after its keys changed") { readRequest(session) }
            } finally {
                publish()
            }
        }
    }

    /** Changes the key of a team, or of [project] in it, that came to this phone as something that does not work. */
    suspend fun renewKey(team: String, project: String? = null): TeamTrouble? = act(team) { session ->
        changes(session).renew(project)
        null
    }

    /**
     * Takes out a device of this account. It can be this phone, which has nothing of the team left after the next
     * look. It first gives the devices that it let in what they still lack, and stays in when it cannot.
     */
    suspend fun revoke(team: String, device: String): TeamTrouble? = act(team) { session ->
        if (session.deviceId?.let(TeamIds::text) == device) {
            depart(session, project = null, revoking = true) { changes(session, it).revoke(device) }
        } else changes(session).revoke(device)
        null
    }

    /** Resume only a rate-limited pass over the same slots, including a limit on the final request. */
    private suspend fun depart(session: TeamSession, project: String?, revoking: Boolean, submit: suspend (TeamApi) -> Unit) {
        val previous = session.departure?.takeIf {
            it.project == project && it.revoking == revoking && api.isCurrent(it.login)
        }
        if (previous == null && TeamKeyDelivery.deferredSlots(session.saved, project).isEmpty()) {
            if (revoking) handAllOver(session)
            return submit(api)
        }
        val login = api.currentLogin ?: throw TeamCallException.SignInNeeded()
        val progress = previous ?: DepartureProgress(login, project, revoking)
        session.departure = null
        try {
            val limited = api.forDeparture(login)
            val upkeep = upkeep(session, syncOf(session, isRestoring = false, limited), limited)
            readOn(session, project = null, through = limited)
            upkeep.retryDeferred(progress) { readOn(session, it, through = limited) }
            if (revoking) upkeep.finish()
            if (!api.isCurrent(login)) throw TeamTroubleException(TeamTrouble.CHANGED)
            submit(limited)
        } catch (e: TeamCallException) {
            if (e.isEnough && api.isCurrent(login)) session.departure = progress
            throw e
        }
    }

    /** Ordinary approvals may have acquired new keys since the last reading. */
    private suspend fun handAllOver(session: TeamSession) {
        val upkeep = upkeep(session, syncOf(session, isRestoring = false))
        readOn(session, project = null)
        if (upkeep.letIn.isEmpty()) return
        readOn(session, project = null, depth = TeamSync.Depth.BEFORE_REVOKE)
        upkeep.finish()
    }

    /**
     * For somebody who has none of their devices at hand: has the server shut out those in [lost], and asks anew
     * for this phone to be let in. Whoever manages the team can do that once the records have it.
     */
    suspend fun replace(team: String, lost: Set<String>): TeamTrouble? = act(team) { session ->
        if (session.device != null) return@act TeamTrouble.NOT_ALLOWED
        for (device in lost) {
            try {
                api.shutOut(team, device)
            } catch (e: TeamCallException.Refused) {
                // A sign-in whose own device is out can take out no other one, and a new sign-in can.
                if (e.code == TeamCallException.DEVICE_NOT_ALLOWED) return@act TeamTrouble.SIGN_IN_AGAIN
                // It is out already.
                if (e.status != 404 && e.code != TeamCallException.CONFLICT) throw e
            }
            val view = session.saved.view
            session.saved = session.saved.copy(view = view.copy(devices = view.devices.filter { it.id != device }))
        }
        askAnew(session)
    }

    /**
     * Takes this phone out of every team it is in, as far as the server answers, before that is forgotten here. Its
     * keys go in any case, so it does not stay for those that it cannot hand over.
     */
    suspend fun leaveAll() = urgently {
        for (session in sessions.values.filter { it.saved.view.standing == TeamStanding.APPROVED && it.saved.view.ending == null }) {
            val trouble = settled {
                about(session) {
                    val phone = it.deviceId?.let(TeamIds::text) ?: return@about null
                    try {
                        depart(it, project = null, revoking = true) {}
                    } catch (e: Exception) {
                        if (e !is TeamCallException.Refused && e !is TeamTroubleException) throw e
                        log("Keys were not handed over before leaving: ${e.message}")
                    }
                    changes(it).revoke(phone)
                    null
                }
            }
            if (trouble == TeamTrouble.UNREACHABLE || trouble == TeamTrouble.SIGN_IN) break
        }
    }

    private fun changes(session: TeamSession, through: TeamApi = api): TeamKeyChanges {
        val sync = syncOf(session, isRestoring = false, through)
        return TeamKeyChanges(account, session, through, sync, nowMs, log, readOn = { project -> readOn(session, project, through = through) })
    }

    @Volatile
    private var teamPreview: TeamLeave.Confirmation? = null

    internal fun discardTeamPreview() {
        teamPreview?.discard()
    }

    /** Checks the current grants without changing them. Only the resulting confirmation can be submitted. */
    suspend fun checkLeave(team: String, project: String? = null): TeamLeave = leaving(team, project, null)

    /** Signing back in to the same account reuses this directory. */
    fun isLeaveLoginCurrent(confirmation: TeamLeave.Confirmation): Boolean =
        confirmation.project != null || confirmation.scope?.let { api.isCurrent(it.login) } == true

    suspend fun confirmLeave(confirmation: TeamLeave.Confirmation): TeamLeave = try {
        leaving(confirmation.team, confirmation.project, confirmation)
    } finally {
        confirmation.discard()
    }

    private suspend fun leaving(team: String, project: String?, confirmation: TeamLeave.Confirmation?): TeamLeave {
        var answer: TeamLeave? = null
        val trouble = act(team) { session ->
            if (confirmation != null && session.leaveConfirmation !== confirmation) return@act TeamTrouble.CHANGED
            if (confirmation == null) discardTeamPreview()
            session.leaveConfirmation = null
            val saved = session.saved
            val view = saved.view
            if (view.isRestoring) return@act TeamTrouble.RESTORING
            if (!view.canSign || session.device == null || saved.stops.any { it.project == null }) return@act TeamTrouble.STOPPED
            if (project != null && (project in saved.leavingProjects || view.projects.none { it.id == project })) {
                return@act TeamTrouble.CHANGED
            }
            if (project == null && view.role == TeamRole.OWNER) return@act TeamTrouble.TEAM_OWNER
            if (project != null) {
                val checked = api.checkProjectLeave(account, view, project)
                if (confirmation == null || checked !is TeamLeave.Confirmation) {
                    session.leaveConfirmation = checked as? TeamLeave.Confirmation
                    answer = checked
                    return@act null
                }
            }
            try {
                if (confirmation == null) {
                    val checked = api.checkTeamLeave(team)
                    teamPreview = checked as? TeamLeave.Confirmation
                    session.leaveConfirmation = teamPreview
                    answer = checked
                    return@act null
                }

                currentCoroutineContext().ensureActive()
                if (TeamKeyDelivery.deferredSlots(session.saved, project).isNotEmpty()) {
                    confirmation.scope?.checkCurrent()
                    if (!isLeaveLoginCurrent(confirmation)) return@act TeamTrouble.CHANGED
                }
                depart(session, project, revoking = false) {
                    session.sendLeave(it, store, account, confirmation)
                }
            } catch (e: TeamCallException.Refused) {
                if (project == null && e.status == 409 && e.code == LEAVE_SCOPE_UNAVAILABLE) {
                    answer = TeamLeave.Blocked(TeamTrouble.STOPPED, scopeUnavailable = true)
                    return@act null
                }
                if (e.code != "last_lead" || e.projectIds.isEmpty()) throw e
                val reviewed = confirmation?.projects?.associateBy { it.id }
                val visible = session.shown().projects.associateBy { it.id }
                val names = e.projectIds.map { id ->
                    if (reviewed != null && id !in reviewed) throw e
                    val row = visible[id]
                    if (row != null && (row.stop != null || row.members.none { it.isMe })) throw e
                    // A project shown in the preview may not have a local name yet.
                    row?.name?.takeIf { it.isNotBlank() && it != id }
                        ?: reviewed?.get(id)?.code?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{1,100}")) }
                        ?: throw e
                }
                answer = TeamLeave.Blocked(TeamTrouble.LAST_LEAD, names)
                return@act null
            }
            val done = guarded(session) {
                if (project == null) clear(session, TeamEnding.LEFT)
                else session.clearProject(store, account, project)
            }
            answer = TeamLeave.Left(cleanupPending = !done)
            null
        }
        return answer ?: TeamLeave.Blocked(trouble ?: TeamTrouble.FAILED)
    }

    /** Takes a team that is over off the list. */
    suspend fun forget(team: String) = urgently {
        val session = sessions[team]?.takeIf { it.saved.view.ending?.isOver == true } ?: return@urgently
        drop(session)
        publish()
    }

    /** Remembers that a notice was read. It stays findable. */
    suspend fun markRead(team: String, notice: String) = urgently {
        val session = sessions[team] ?: return@urgently
        val view = session.saved.view
        session.saved = session.saved.copy(
            readNotices = session.saved.readNotices + notice,
            view = view.copy(notices = view.notices.map { if (it.id == notice) it.copy(isRead = true) else it }),
        )
        publish()
        if (session.isStateLost) return@urgently
        guarded(session) {
            session.open(store, account)
            session.saveState(store, account)
        }
        publish()
    }

    /** The text of a resource, or null when it is not on this phone. */
    suspend fun text(team: String, resource: TeamResourceView): String? = withContext(dispatcher) {
        fun visible(): Boolean {
            val view = current.value.teams.firstOrNull { it.id == team } ?: return false
            return resource in view.resources || view.projects.any { resource in it.resources }
        }
        if (!visible()) return@withContext null
        try {
            store.read(account, team, TeamSync.resourceFile(resource.project, resource.id, resource.version))
                ?.takeIf { visible() }?.toString(Charsets.UTF_8)
        } catch (e: TeamStoreException) {
            log("A text was not read: ${e.message}")
            null
        }
    }

    /** Whether the service answers, after [e] ended a request to it. */
    private fun reachAfter(e: TeamCallException, before: TeamReach): TeamReach = when {
        e is TeamCallException.UpdateRequired -> TeamReach.ANSWERED
        e is TeamCallException.SignInNeeded -> TeamReach.SIGN_IN
        !e.isEnough -> TeamReach.UNREACHABLE
        // It is there, and what it has is known no better than before.
        before == TeamReach.UNREACHABLE -> TeamReach.UNKNOWN
        else -> before
    }

    private suspend fun alone(block: suspend () -> Unit) = withContext(dispatcher) {
        mutex.withLock { if (!store.isClosed) block() }
    }

    /** Runs what is only read. It makes way for what the user does, and begins again after that. */
    @OptIn(ExperimentalCoroutinesApi::class)
    private suspend fun reading(block: suspend () -> Unit) {
        acting.map { it == 0 }.distinctUntilChanged().transformLatest { isFree ->
            if (isFree) {
                alone(block)
                emit(Unit)
            }
        }.first()
    }

    /** Runs what the user did ahead of whatever is being read. */
    private suspend fun urgently(block: suspend () -> Unit) {
        acting.update { it + 1 }
        try {
            alone(block)
        } finally {
            acting.update { it - 1 }
        }
    }

    /** Runs what the user did about [team], and gives what stood in its way. Null when it is done. */
    private suspend fun act(team: String, block: suspend (TeamSession) -> TeamTrouble?): TeamTrouble? = doing {
        val session = sessions[team]
        if (session == null) TeamTrouble.GONE else about(session, block)
    }

    /** Runs [block] once what is kept of a team is there, and keeps what came of it. */
    private suspend fun about(session: TeamSession, block: suspend (TeamSession) -> TeamTrouble?): TeamTrouble? = try {
        when {
            api.updateRequired(session.id) -> TeamTrouble.UPDATE_REQUIRED
            !finishClearing(session) -> TeamTrouble.STORAGE
            session.saved.view.ending == TeamEnding.LEFT -> TeamTrouble.GONE
            session.saved.leavingTeam -> TeamTrouble.CHANGED
            session.isStateLost -> TeamTrouble.STOPPED
            !guarded(session) { session.open(store, account) } -> TeamTrouble.STORAGE
            else -> block(session)
        }
    } catch (e: TeamStopException) {
        stop(session, e)
        TeamTrouble.DIFFERENT
    } finally {
        if (session.isOpen && sessions[session.id] === session) guardedSave(session)
    }

    /** Runs something the user did, and gives what stood in its way. Null when it is done. */
    private suspend fun doing(block: suspend () -> TeamTrouble?): TeamTrouble? {
        var trouble: TeamTrouble? = TeamTrouble.GONE
        urgently { trouble = settled(block) }
        return trouble
    }

    private suspend fun settled(block: suspend () -> TeamTrouble?): TeamTrouble? = try {
        block()
    } catch (e: TeamCallException) {
        log("Something about a team was not done: ${e.message}")
        if (e !is TeamCallException.Refused) current.update { it.copy(reach = reachAfter(e, it.reach)) }
        troubleOf(e)
    } catch (e: TeamStoreException) {
        log("Something about a team was not kept: ${e.message}")
        TeamTrouble.STORAGE
    } catch (e: TeamTroubleException) {
        e.trouble
    } catch (e: TeamCryptoException) {
        // The records do not allow what was about to be signed.
        log("Something about a team was not signed: ${e.message}")
        TeamTrouble.FAILED
    } finally {
        publish()
    }

    /** Runs [block], which asks the server, and shows whether that answered. */
    private suspend fun calling(what: String, block: suspend () -> Unit) {
        try {
            block()
            current.update { it.copy(reach = TeamReach.ANSWERED) }
        } catch (e: TeamCallException) {
            log("$what: ${e.message}")
            current.update { it.copy(reach = reachAfter(e, it.reach)) }
        }
    }

    private fun troubleOf(e: TeamCallException): TeamTrouble = when (e) {
        is TeamCallException.UpdateRequired -> TeamTrouble.UPDATE_REQUIRED
        is TeamCallException.Unreachable -> TeamTrouble.UNREACHABLE
        is TeamCallException.SignInNeeded -> TeamTrouble.SIGN_IN
        is TeamCallException.Spent -> TeamTrouble.TOO_OFTEN
        is TeamCallException.Refused -> when {
            e.code == "team_owner" -> TeamTrouble.TEAM_OWNER
            e.code == "last_member" -> TeamTrouble.LAST_MEMBER
            e.code == "last_lead" -> TeamTrouble.LAST_LEAD
            e.code == TeamCallException.RESTORING -> TeamTrouble.RESTORING
            e.code == TeamCallException.QUOTA_EXCEEDED -> TeamTrouble.TOO_MANY_DEVICES
            e.code == TeamCallException.REKEY_PENDING -> TeamTrouble.REKEYING
            e.code == TeamCallException.REAUTH_REQUIRED -> TeamTrouble.SIGN_IN_AGAIN
            e.code == TeamCallException.DEVICE_NOT_ALLOWED || e.code == TeamCallException.OWNER_DEVICE -> TeamTrouble.NOT_ALLOWED
            e.isTooOften -> TeamTrouble.TOO_OFTEN
            e.isNotThere -> TeamTrouble.GONE
            else -> TeamTrouble.FAILED
        }
    }

    private fun publish() {
        // Nobody knows yet whether an invitation without an answer brought this account to a team.
        val shown = sessions.values.filter {
            it.saved.invited?.isClaimed != false && !it.saved.leavingTeam && it.saved.view.ending != TeamEnding.LEFT
        }.sortedBy { it.saved.position }
        digits.keys.retainAll(shown.flatMapTo(HashSet()) { session -> session.saved.view.waiting.map { it.request } })
        current.update { state ->
            state.copy(
                updateRequired = api.updateRequired(),
                teams = shown.map { it.shown() },
                codes = shown.mapNotNull { session -> session.codes()?.let { session.id to it } }.toMap(),
            )
        }
    }

    private fun TeamSession.shown(): TeamView {
        val stops = saved.stops.associateBy { it.project }
        // How it ended is only said once everything is gone.
        val hidden = saved.leavingProjects + listOfNotNull(saved.clearingProject)
        val view = if (saved.isClearing) {
            saved.view.copy(ending = null, lastRequest = null)
        } else {
            saved.view.withoutProjects(hidden)
        }
        return view.copy(
            updateRequired = api.updateRequired(id),
            pendingProjectLeaves = hidden,
            // Keep the previous outcome locally through a retry, but show only the new request.
            request = view.request?.let { if (view.lastRequest?.reason == RequestEnd.DECLINED) it.copy(followsDecline = true) else it },
            lastRequest = view.lastRequest.takeIf { view.request == null },
            invitedBy = saved.invited?.inviter,
            joinedBy = saved.invited?.joinedBy,
            isGuest = isGuest,
            goesByDigits = saved.isDigitsOnly && view.standing == TeamStanding.NOT_APPROVED,
            stop = stops[null] ?: trouble,
            projects = view.projects.map { it.copy(stop = stops[it.id]) },
            waiting = view.waiting.map { device ->
                // The digits are gone with the app, and are there again after the next look.
                if (device.check?.isReady != true || device.request in digits) return@map device
                device.copy(check = device.check.copy(isReady = false))
            },
        )
    }

    private fun TeamSession.codes(): RequestCodes? {
        val request = request ?: return null
        val isInUse = saved.view.request?.stage in setOf(RequestStage.COMPARING, RequestStage.MATCHED)
        return RequestCodes(scan = request.code, digits = request.digits.takeIf { isInUse })
    }

    /** Reads what is kept once. False while it cannot be read, as that is not to be taken for nothing. */
    private fun readKept(): Boolean {
        if (current.value.isLoaded) return true
        val teams = try {
            store.teams(account)
        } catch (e: TeamStoreException) {
            log("What is kept of teams was not read: ${e.message}")
            return false
        }
        for (team in teams) {
            val session = try {
                TeamSession.read(store, account, team) ?: continue
            } catch (e: TeamStoreException) {
                log("What is kept of a team was not read: ${e.message}")
                TeamSession(team, SavedTeam(view = TeamView(team, name = ""), isDigitsOnly = true)).also {
                    it.isStateLost = true
                    it.trouble = damage()
                }
            }
            sessions[team] = session
            if (finishClearing(session)) guarded(session) {
                resumeRestore(session)
                session.readRequest(store, account)
            }
        }
        current.update { it.copy(isLoaded = true) }
        publish()
        return true
    }

    /** Goes on with clearing a team when the app ended before all of it was gone. False while it cannot. */
    private fun finishClearing(session: TeamSession): Boolean {
        val project = session.saved.clearingProject
        return when {
            session.saved.isClearing -> guarded(session) { session.clear(store, account, session.saved) }
            project != null -> guarded(session) { session.clearProject(store, account, project) }
            else -> true
        }
    }

    private fun damage() = TeamStop(STATE_DAMAGED, atMs = nowMs())

    /** Runs [block], and holds the team when what is kept of it cannot be read or written. False then. */
    private inline fun guarded(session: TeamSession, block: () -> Unit): Boolean = try {
        block()
        if (!session.isStateLost) session.trouble = null
        true
    } catch (e: TeamStoreException) {
        log("What is kept of a team is out of reach: ${e.message}")
        session.trouble = damage()
        false
    }

    /** Reads the list of teams, and then each of them unless that is too much for one reading. */
    private suspend fun readTeams(number: Long, timed: Boolean) {
        val once = api.forOneReading()
        val rows = try {
            once.teams()
        } catch (e: TeamCallException.Refused) {
            // A server without teams. One that had them before does not answer as it should.
            if (e.isNotThere && sessions.isEmpty()) return
            throw e
        }
        val now = elapsedMs()
        fun waiting(session: TeamSession): Boolean = api.updateRequired(session.id) ||
            (timed && session.saved.view.isRestoring && session.restoreCheckedAtMs?.let { now - it in 0L until RESTORE_RETRY_MS } == true)

        for ((position, row) in rows.withIndex()) {
            val session = sessions.getOrPut(row.id) { TeamSession(row.id, SavedTeam(view = TeamView(row.id, row.name))) }
            if (!waiting(session)) session.rename(row, position)
        }
        publish()
        untilEnough {
            // A team at the tail may only get as far as its first page. Give it priority
            // until it has had a full budget of its own or finished its reading.
            var first = true
            for (row in rows.sortedBy { sessions.getValue(it.id).lastReading }) {
                val session = sessions.getValue(row.id)
                if (waiting(session)) continue
                if (first) session.lastReading = number
                first = false
                try {
                    readTeam(session, row.isRestoring, through = once)
                    if (session.saved.nextProject == null) session.lastReading = number
                } catch (e: TeamCallException.UpdateRequired) {
                    // The other teams still get a turn unless the list itself requires an update.
                    if (api.updateRequired()) throw e
                } catch (e: TeamCallException.Refused) {
                    if (!e.isTooOften) throw e
                    session.lastReading = number
                }
                publish()
            }
        }
        val listed = rows.mapTo(HashSet()) { it.id }
        untilEnough {
            for (session in sessions.values.filter { it.id !in listed && !waiting(it) }) {
                try {
                    if (session.isGuest) visit(session) else leave(session)
                } catch (e: TeamCallException.UpdateRequired) {
                    // A missing team still needs a conclusive answer before any cleanup.
                    if (api.updateRequired()) throw e
                }
            }
        }
    }

    /** Runs [block] up to where enough was asked for. The rest has its turn the next time. */
    private inline fun untilEnough(block: () -> Unit) = try {
        block()
    } catch (e: TeamCallException) {
        if (!e.isEnough) throw e
        log("Not all was read: ${e.message}")
    }

    /** Reads what became of this phone's request in a team. False when the server has no such team for this account. */
    private suspend fun readRequest(session: TeamSession): Boolean {
        val rows = api.teams()
        val row = rows.firstOrNull { it.id == session.id }
        return when {
            row != null -> {
                session.takeIn()
                readTeam(session, row.isRestoring, TeamSync.Depth.REQUEST) != false && !session.saved.view.isRestoring
            }
            session.isGuest -> visit(session)
            else -> {
                leave(session)
                false
            }
        }
    }

    /**
     * Reads a team that this account was invited to and has not been taken in to, as far as the server lets it.
     * False when it does not any more. Nothing comes of the invitation then, unless the server is being put back
     * from a backup and may not have it yet.
     */
    private suspend fun visit(session: TeamSession): Boolean {
        val invited = session.saved.invited!!
        val isRead = readTeam(session, isRestoring = false, TeamSync.Depth.REQUEST)
        if (isRead == true && !invited.isClaimed) session.saved = session.saved.copy(invited = invited.copy(isClaimed = true))
        if (isRead != false) return !session.saved.view.isRestoring
        when {
            api.isRestoring() -> {
                waitForRestore(session)
                guardedSave(session)
            }
            invited.isClaimed -> guarded(session) { clear(session, TeamEnding.INVITE_OVER) }
            else -> drop(session)
        }
        return false
    }

    /** Only the time before this run needs the saved date. Anchor it before the first network read. */
    private fun resumeRestore(session: TeamSession) {
        val start = session.saved.missingAtMs ?: return
        val now = nowMs()
        val age = (now - start).coerceIn(0L, RESTORE_MS)
        session.restoreUntilMs = elapsedMs() + (RESTORE_MS - age)
        session.needsAbsenceCheck = true
        if (start > now) {
            session.saved = session.saved.copy(missingAtMs = now)
            session.open(store, account)
            session.saveState(store, account)
        }
    }

    private fun waitForRestore(session: TeamSession, reported: Boolean = false) {
        val now = elapsedMs()
        session.restoreCheckedAtMs = now
        if (reported) {
            session.restoreUntilMs = now + RESTORE_MS
            session.needsAbsenceCheck = false
        }
        session.saved = session.saved.copy(
            view = session.saved.view.copy(isRestoring = true),
            missingAtMs = if (reported) nowMs() else session.saved.missingAtMs,
        )
    }

    private fun stillProtected(session: TeamSession): Boolean {
        if (session.saved.missingAtMs == null) return false
        val now = elapsedMs()
        if (session.needsAbsenceCheck) {
            // A saved date alone cannot establish how much time passed while the app was closed.
            session.restoreUntilMs = maxOf(session.restoreUntilMs, now + RESTORE_RETRY_MS)
            session.needsAbsenceCheck = false
        }
        return now < session.restoreUntilMs
    }

    /** The server has the account in the team by now. */
    private fun TeamSession.takeIn() {
        saved = saved.copy(invited = saved.invited?.copy(isClaimed = true, isPending = false))
    }

    private fun TeamSession.rename(row: TeamRow, position: Int) {
        val view = saved.view
        saved = if (view.ending?.isOfAccount == true) {
            // Asked back in, it starts anew.
            SavedTeam(
                position = position,
                view = TeamView(id, row.name),
                isDigitsOnly = saved.isDigitsOnly,
                lost = saved.lost,
                isClearing = saved.isClearing,
            )
        } else {
            saved.copy(
                position = position,
                view = view.copy(name = row.name),
                leavingTeam = saved.leavingTeam && row.isRestoring,
            )
        }
        takeIn()
    }

    /** Null when it was not read for want of what is kept or of a device that counts, and false when the server refuses it to this account. */
    private suspend fun readTeam(
        session: TeamSession,
        isRestoring: Boolean,
        depth: TeamSync.Depth = TeamSync.Depth.ALL,
        through: TeamApi = api,
    ): Boolean? {
        if (!finishClearing(session) || session.isStateLost || session.saved.leavingTeam) return null
        if (!guarded(session) { session.open(store, account) }) return null
        var isRead: Boolean? = false
        try {
            isRead = guarded(session) { take(session, isRestoring, depth, through) }.takeIf { it }
            if (session.saved.view.isRestoring) session.restoreCheckedAtMs = elapsedMs()
        } catch (e: TeamCallException.Refused) {
            if (e.isRestoring) {
                waitForRestore(session, reported = true)
                return null
            }
            if (e.code == TeamCallException.DEVICE_NOT_ALLOWED) {
                // The server has shut this phone out. It is over here once the records say so.
                isRead = null
            } else if (!e.isNotThere) {
                throw e
            }
            // Otherwise it was taken out since the list was made, and the next one will not have the team.
        } finally {
            if (session.isOpen) guardedSave(session)
        }
        report(session)
        return isRead
    }

    private fun guardedSave(session: TeamSession) {
        val trouble = session.trouble
        guarded(session) { session.save(store, account) }
        if (trouble != null) session.trouble = trouble
    }

    private suspend fun take(session: TeamSession, isRestoring: Boolean, depth: TeamSync.Depth, through: TeamApi) {
        val sync = syncOf(session, isRestoring, through)
        if (session.saved.stops.any { it.project == null }) {
            // All that counts in a stopped team is whether this phone is still in it.
            sync.findEnding()?.let { clear(session, it) }
            return
        }
        val skipped = session.saved.stops.mapNotNullTo(HashSet()) { it.project }
        try {
            val outcome = sync.run(skipped, depth, onProgress = ::publish)
            if (outcome is TeamSync.Outcome.Out) return clear(session, outcome.ending)
            session.isBehind = outcome is TeamSync.Outcome.Behind
        } catch (e: TeamStopException) {
            stop(session, e)
        } finally {
            for (e in sync.stopped) stop(session, e)
        }
        if (depth != TeamSync.Depth.RECORDS) pendingUpkeep(session, sync, through)?.wrapAgain()
    }

    private fun syncOf(session: TeamSession, isRestoring: Boolean, through: TeamApi = api) =
        TeamSync(account, session, through, store, server, nowMs, isRestoring, asking = asking(session, through))

    private fun pendingUpkeep(session: TeamSession, sync: TeamSync, through: TeamApi): TeamUpkeep? {
        val isReady = session.device != null && !session.isBehind && !session.saved.view.isRestoring
        if (!isReady || session.saved.leavingTeam || session.saved.clearingProject != null) return null
        if (session.saved.stops.any { it.project == null }) return null
        return upkeep(session, sync, through)
    }

    private fun upkeep(session: TeamSession, sync: TeamSync, through: TeamApi = api) =
        TeamUpkeep(account, session, through, store, sync)

    /**
     * Reads the records of a team on, or those of [project] in it, so that what is signed follows the last
     * of them. Whatever keeps this phone from signing anything there is thrown.
     */
    private suspend fun readOn(
        session: TeamSession,
        project: String?,
        depth: TeamSync.Depth = TeamSync.Depth.RECORDS,
        through: TeamApi = api,
    ) {
        fun stuck(trouble: TeamTrouble): Nothing = throw TeamTroubleException(trouble)
        if (project != null) {
            if (project in session.saved.leavingProjects || session.saved.stops.any { it.project == project }) {
                stuck(TeamTrouble.STOPPED)
            }
            val isCurrent = try {
                syncOf(session, isRestoring = false, through).readRecords(project)
            } catch (e: TeamStopException) {
                stop(session, e)
                stuck(TeamTrouble.STOPPED)
            }
            if (!isCurrent) stuck(TeamTrouble.FAILED)
            return
        }
        if (session.device == null) stuck(TeamTrouble.NOT_ALLOWED)
        val rows = through.teams()
        val row = rows.firstOrNull { it.id == session.id }
        if (row == null) {
            val isAwaited = leave(session)
            stuck(if (isAwaited) TeamTrouble.RESTORING else TeamTrouble.NOT_ALLOWED)
        }
        if (row.isRestoring) stuck(TeamTrouble.RESTORING)
        val read = readTeam(session, row.isRestoring, depth, through)
        when {
            session.trouble != null -> stuck(TeamTrouble.STORAGE)
            // A short chain keeps the restore window, but signing still reports the incomplete read.
            session.saved.view.isRestoring && (read != true || !session.isBehind) -> stuck(TeamTrouble.RESTORING)
            session.saved.stops.any { it.project == null } -> stuck(TeamTrouble.STOPPED)
            session.saved.view.ending != null || session.device == null -> stuck(TeamTrouble.NOT_ALLOWED)
            // What the server lacks may be the very thing that somebody did meanwhile.
            session.isBehind -> stuck(TeamTrouble.FAILED)
        }
    }

    private fun stop(session: TeamSession, e: TeamStopException) {
        log("A team did not pass: ${e.reason}")
        val alarm = SavedAlarm(e.reason, e.project, e.head?.let(::SavedHead)).takeIf { e.isAlarm }
        val before = session.saved.stops.firstOrNull { it.project == e.project }
        // One that is found again counts from when it was found first.
        val stop = before?.takeIf { it.reason == e.reason } ?: TeamStop(e.reason, e.project, nowMs(), e.isAnotherRecord)
        session.saved = session.saved.copy(
            stops = session.saved.stops - setOfNotNull(before) + stop.copy(isConfirmed = before != null),
            alarms = session.saved.alarms + listOfNotNull(alarm?.takeIf { it !in session.saved.alarms && it !in session.reported }),
        )
    }

    /** [listed] is where the server's list has the team, or null for one that this account is not taken in to yet. */
    private suspend fun startOver(session: TeamSession, listed: IndexedValue<TeamRow>?) {
        val isRestoring = listed?.value?.isRestoring == true
        // What was opened stays good, as the records only pass when they go on from the ones it went by.
        val fresh = TeamSession(session.id, session.saved.copy(stops = emptyList()))
        listed?.let { (position, row) -> fresh.rename(row, position) }
        fresh.takeRequest(session)
        fresh.reported.addAll(session.reported)
        if (!guarded(session) { fresh.keys = store.keys(account, session.id) ?: TeamKeys() }) return
        try {
            session.open(store, account)
        } catch (e: TeamStoreException) {
            // Records that are lost left their last one with the keys.
            log("What is kept of a team is out of reach: ${e.message}")
        }
        val sync = TeamSync(account, fresh, api, store, server, nowMs, isRestoring, former = session)
        var found: TeamStopException? = null
        val outcome = try {
            sync.run(emptySet(), if (listed == null) TeamSync.Depth.REQUEST else TeamSync.Depth.ALL, onProgress = {})
        } catch (e: TeamCallException.Refused) {
            if (!e.isRestoring) throw e
            waitForRestore(session, reported = true)
            if (session.isOpen && !session.isStateLost) guardedSave(session)
            return
        } catch (e: TeamStopException) {
            found = e
            null
        } catch (e: TeamStoreException) {
            log("What is kept of a team is out of reach: ${e.message}")
            session.trouble = damage()
            return
        } finally {
            // Any key that came meanwhile is on the disk already.
            if (session.isOpen) session.keys = fresh.keys
        }
        when (outcome) {
            is TeamSync.Outcome.Out -> guarded(session) { clear(session, outcome.ending) }
            // There is nothing yet to check it against.
            TeamSync.Outcome.Behind -> if (isRestoring || session.saved.missingAtMs != null) waitForRestore(session)
            TeamSync.Outcome.Read -> {
                // A project that does not pass, or was not there to be checked, holds up neither the team nor the others.
                fresh.saved = fresh.saved.copy(stops = session.saved.stops.filter { sync.leftAsItWas(it.project) })
                for (e in sync.stopped) stop(fresh, e)
                fresh.isOpen = true
                sessions[session.id] = fresh
                guarded(fresh) {
                    for (project in session.projects.keys) fresh.keepRecords(session, project)
                    // Records of projects that could not be read before, and are not there any more.
                    for (name in store.names(account, fresh.id)) {
                        val project = name.removePrefix(TeamSession.PROJECT_RECORDS)
                        if (project != name && project !in fresh.projects) store.delete(account, fresh.id, name)
                    }
                    fresh.save(store, account)
                }
                report(fresh)
            }
            null -> {
                session.saved = session.saved.copy(stops = session.saved.stops.map { it.copy(isConfirmed = true) })
                for (e in sync.stopped + found!!) stop(session, e)
                if (session.isOpen && !session.isStateLost) guardedSave(session)
                report(session)
            }
        }
    }

    /** A team missing from the account's list. True while it may still come back after a restore. */
    private suspend fun leave(session: TeamSession): Boolean {
        if (session.isStateLost || !finishClearing(session) || session.saved.view.ending?.isOfAccount == true) return false
        if (!guarded(session) { session.open(store, account) }) return false
        // The list and the team itself have to agree.
        val restoring = try {
            api.chain(TeamPlace(session.id), session.ledger?.size ?: 0)
            return false
        } catch (e: TeamCallException.Refused) {
            when {
                e.isRestoring -> true
                // Older servers only report a restore through the server-wide probe.
                e.isNotThere -> api.isRestoring()
                else -> return false
            }
        }
        val isOwners = session.ledger?.state?.owner == me && session.device != null
        if (restoring || (!isOwners && stillProtected(session))) {
            waitForRestore(session, reported = restoring)
            guardedSave(session)
            return true
        }
        session.saved = session.saved.copy(view = session.saved.view.copy(isRestoring = false))
        // Nobody can take the owner out, and a phone of the owner may hold the only keys there are.
        if (isOwners) {
            if (session.saved.stops.none { it.project == null }) {
                stop(
                    session,
                    TeamStopException(TeamSync.TEAM_MISSING, isAlarm = false, isAnotherRecord = true, head = session.ledger?.head),
                )
            }
            guardedSave(session)
            return false
        }
        guarded(session) { clear(session, TeamEnding.REMOVED) }
        return false
    }

    /** Clears the keys and the content of a team that is over for this phone. */
    private fun clear(session: TeamSession, ending: TeamEnding) {
        val saved = session.saved
        val name = if (ending == TeamEnding.LEFT) "" else saved.view.name
        val view = TeamView(saved.view.id, name, ending = ending)
        session.clear(store, account, SavedTeam(position = saved.position, view = view, isDigitsOnly = true))
    }

    /**
     * Tells the server what it has yet to hear: what did not pass, for whoever runs it, and which
     * requests are over here. What it does not hear now is told again later.
     */
    private suspend fun report(session: TeamSession) {
        if (session.saved.alarms.isEmpty() && session.saved.withdrawals.isEmpty()) return
        for (alarm in session.saved.alarms) {
            if (!isHeard { api.reportAlarm(session.id, alarm.reason, alarm.project, alarm.head?.toHead()) }) break
            session.reported.add(alarm)
            session.saved = session.saved.copy(alarms = session.saved.alarms - alarm)
        }
        for (request in session.saved.withdrawals) {
            if (!isHeard { api.withdraw(session.id, request) }) break
            session.saved = session.saved.copy(withdrawals = session.saved.withdrawals - request)
        }
        if (!session.isStateLost && guarded(session) { session.open(store, account) }) guardedSave(session)
    }

    private suspend fun isHeard(block: suspend () -> Unit): Boolean = try {
        block()
        true
    } catch (e: TeamCallException) {
        if (e is TeamCallException.UpdateRequired) throw e
        // A server that will not have it will not have it later either.
        e is TeamCallException.Refused && !e.isTooOften
    }

    companion object {
        const val STATE_DAMAGED: String = "state_damaged"

        // How long a phone leaves it to others to change a key. Computers begin sooner.
        private const val SHORTEST_WAIT_MS = 8_000L
        private const val LONGEST_WAIT_MS = 20_000L

        private const val RESTORE_RETRY_MS = 10 * 60_000L

        /** For how long after a restore a team may still come back. */
        private const val RESTORE_MS = 7 * 24 * 60 * 60_000L
    }
}
