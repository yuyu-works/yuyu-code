package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.DeviceKeys
import com.anzhiyu.yuyucode.kit.teamcrypto.EnvelopeContext
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamEnvelope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.teams.SavedTeam.Companion.WHOLE_TEAM
import com.anzhiyu.yuyucode.kit.teams.SavedTeam.Companion.handedName

/**
 * Does what follows from letting somebody in: hands their device the keys from before it came that they
 * may have, and wraps the keys to what is there already again for people who are new. What cannot be done
 * now is done another time.
 */
internal class TeamUpkeep(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val store: TeamStore,
    private val sync: TeamSync,
    private val roster: DeliveryRoster? = null,
) {
    private val team = session.id
    private val loginAtStart = api.currentLogin

    /** The devices this phone admitted. Only their approver also owes them earlier team keys. */
    val letIn: Map<String, ChainDevice>
        get() = session.ledger!!.state!!.devices.filterValues {
            !it.revoked && it.kind <= TeamLedger.MAX_PERSONAL_KIND && isByThisPhone(it.added)
        }

    /** On refresh only the projects checked in this pass can enter the handoff. */
    suspend fun handOverPending(
        projects: Collection<String> = session.projects.keys,
        otherApprovals: suspend () -> Unit = {},
    ) {
        val devices = letIn
        if (devices.isEmpty()) return otherApprovals()
        suspend fun deliver(project: String?) {
            if (isStopped(project) || sync.leftAsItWas(project) || project in session.saved.leavingProjects) return
            if (project != null && sync.writesPaused(project)) return
            val reserve = project == null && roster != null && projects.isNotEmpty()
            for ((id, device) in devices) {
                try {
                    handOver(project, TeamIds.textOfHex(id), device, reserve, deferFailedPost = true)
                } catch (e: TeamCallException.Refused) {
                    // A changed recipient or a pending rotation can wait. A failed shared read cannot.
                    if (e.status != 409 || (e.code != TeamCallException.CONFLICT && e.code != TeamCallException.REKEY_PENDING)) throw e
                }
            }
        }
        deliver(null)
        if (loginAtStart != null && !api.isCurrent(loginAtStart)) return
        otherApprovals()
        if (loginAtStart != null && !api.isCurrent(loginAtStart)) return
        for (project in projects) deliver(project)
    }

    /** Only an explicit departure retries a full slot. Rebuild each item from the current chains. */
    suspend fun retryDeferred(progress: DepartureProgress, readProject: suspend (String) -> Unit) {
        val state = session.ledger!!.state!!
        val read = mutableSetOf<String>()
        val fetched = mutableSetOf<String?>()
        val slots = TeamKeyDelivery.deferredSlots(session.saved, progress.project)
        val resumed = slots.intersect(progress.full)
        for (slot in slots) {
            if (slot in resumed || slot in progress.obsolete) continue
            val project = slot.substringBefore('/').takeUnless { it == WHOLE_TEAM }
            if (project in session.saved.leavingProjects) throw TeamTroubleException(TeamTrouble.CHANGED)
            val id = slot.substringAfter('/').substringBefore('/')
            val epoch = slot.substringAfterLast('/').toLongOrNull() ?: throw TeamTroubleException(TeamTrouble.STORAGE)
            val device = state.devices[TeamIds.hex(id)] ?: continue
            if (device.revoked || device.kind > TeamLedger.MAX_PERSONAL_KIND) continue
            if (project != null && read.add(project)) readProject(project)
            val ledger = session.ledgerOf(project) ?: throw TeamTroubleException(TeamTrouble.STOPPED)
            val scope = ledger.state ?: throw TeamTroubleException(TeamTrouble.STOPPED)
            if (!TeamChain.active(scope, state, device.account) || !TeamChain.active(scope, state, TeamIds.hex(account)) ||
                epoch !in scope.members.getValue(device.account).epoch..ledger.epochBefore(device.added)
            ) {
                // Rejoining later cannot restore a grant to these older generations.
                progress.obsolete.add(slot)
                continue
            }
            if (isStopped(project) || (project != null && sync.writesPaused(project))) {
                throw TeamTroubleException(TeamTrouble.STOPPED)
            }
            if (fetched.add(project)) sync.takeKeys(project)
            // Reserve both sets of checks, the post, and one free request after a full slot.
            val retry = TeamKeyDelivery.TEAM_RETRY + if (project == null) 0 else 1
            api.beforeDelivery(progress.login, requests = 2 * retry)
            val key = seal(ledger, session.keys.of(project), id, device.keys(), epoch)
                ?: throw TeamTroubleException(TeamTrouble.FAILED)
            // False here means a single-slot conflict with eligibility verified again after the reply.
            // Keep that slot deferred. A failed check, rate limit or lost reply still throws.
            val delivery = TeamKeyDelivery(account, session, api, store, progress.login, TeamPlace(team, project), null)
            if (!delivery.send(listOf(key))) progress.full.add(slot)
        }
        if (resumed.isNotEmpty()) {
            // A new rotation can pause a previously checked project while the budget refills.
            val places = resumed.mapTo(mutableSetOf()) { it.substringBefore('/') }
            if (session.saved.stops.any { it.project in places }) throw TeamTroubleException(TeamTrouble.STOPPED)
            if (api.keyTasks(team).any { it.project == null || it.project in places }) {
                throw TeamCallException.Refused(409, TeamCallException.REKEY_PENDING)
            }
        }
        if (progress.revoking) prepareApprovals(progress, read, fetched, readProject)
    }

    /** A separate, ordinary approval may still need keys granted since this phone last read a project. */
    private suspend fun prepareApprovals(
        progress: DepartureProgress,
        read: Set<String>,
        fetched: Set<String?>,
        readProject: suspend (String) -> Unit,
    ) {
        val devices = letIn
        val last = devices.values.maxOfOrNull { it.added } ?: return
        if (null !in fetched) sync.takeKeys(null)
        for (row in api.projects(team)) {
            val project = row.id
            if (project in session.saved.leavingProjects || isStopped(project)) continue
            if ((progress.checkedApprovals[project] ?: -1L) >= last) continue
            // The backfill cursor already covers approvals seen by a verified refresh.
            val checked = session.saved.backfill[project]?.nextCommit ?: 0
            if (project !in read && checked <= last) {
                try {
                    readProject(project)
                } catch (e: TeamCallException.Refused) {
                    if (e.code != TeamCallException.NOT_INITIALIZED || project in session.projects) throw e
                }
            }
            val state = session.projects[project]?.state
            if (project !in fetched && state != null && devices.values.any { it.account in state.members }) sync.takeKeys(project)
            progress.checkedApprovals[project] = last
        }
    }

    /** Hands over all there is before this phone leaves the team. What keeps it from that is thrown. */
    suspend fun finish() = handOver(session.projects.keys) { project, id, device -> handOver(project, id, device) }

    private suspend fun handOver(projects: Collection<String>, toEach: suspend (project: String?, id: String, device: ChainDevice) -> Unit) {
        for ((id, device) in letIn) {
            for (project in listOf(null) + projects) {
                if (project !in session.saved.leavingProjects) toEach(project, TeamIds.textOfHex(id), device)
            }
        }
    }

    private fun isStopped(project: String?): Boolean = session.saved.stops.any { it.project == project }

    private fun isByThisPhone(seq: Long): Boolean =
        session.ledger!!.entries[seq.toInt()].verified.commit.signer.contentEquals(session.deviceId)

    private suspend fun handOver(
        project: String?,
        id: String,
        device: ChainDevice,
        reserveForProject: Boolean = false,
        deferFailedPost: Boolean = false,
    ) {
        if (project != null && roster != null) {
            val view = session.saved.view
            if (view.rekeyingSinceMs != null || view.projects.any { it.id == project && it.rekeyingSinceMs != null }) return
        }
        val sealed = earlierKeys(session, device.account, project, session.ledger!!.state!!, id, device.keys(), device.added)
        if (sealed.isEmpty()) return
        // Explicit removal must wait when the device still owes keys for a paused project.
        if (isStopped(project) || (project != null && sync.writesPaused(project))) throw TeamTroubleException(TeamTrouble.STOPPED)
        val login = loginAtStart ?: throw TeamCallException.SignInNeeded()
        val delivery = TeamKeyDelivery(
            account, session, api, store, login, TeamPlace(team, project), roster, reserveForProject, deferFailedPost,
        )
        val ready = sealed.filterNot { delivery.deferred(id, it.epoch!!) }
        // Previously deferred items have their own single attempt on explicit departure.
        var complete = true
        for (part in ready.chunked(MAX_KEYS)) {
            if (!delivery.send(part)) complete = false
        }
        if (!complete && !deferFailedPost) throw TeamCallException.Refused(409, TeamCallException.CONFLICT)
    }

    suspend fun wrapAgain() {
        val me = TeamIds.hex(account)
        val teamState = session.ledger!!.state!!
        for (place in session.saved.unwrapped) {
            val project = place.takeIf { it != WHOLE_TEAM }
            if (isStopped(project) || sync.leftAsItWas(project) || project in session.saved.leavingProjects) continue
            val state = session.ledgerOf(project)?.state ?: continue
            // Only who may write there can do this.
            val isAllowed = if (project == null) TeamChain.manager(state, me) else TeamChain.lead(state, teamState, me)
            if (isAllowed && !orLater { wrapAgain(project) }) continue
            session.saved = session.saved.copy(unwrapped = session.saved.unwrapped - place)
            session.saveState(store, account)
        }
    }

    private suspend fun wrapAgain(project: String?): Boolean {
        val wraps = sync.wrapAgain(project) ?: return false
        for (part in wraps.chunked(MAX_WRAPS)) api.wrap(TeamPlace(team, project), part)
        return true
    }

    /** Runs [block], and leaves it for another time when the service or the records are not ready for it. */
    private suspend fun orLater(block: suspend () -> Any): Boolean = try {
        block() != false
    } catch (_: TeamCallException.Refused) {
        false
    } catch (_: TeamStopException) {
        // Reading the team finds the same, and says so.
        false
    }

    companion object {
        /** How many the service takes at once. */
        const val MAX_KEYS = 500
        const val MAX_WRAPS = 100

        /**
         * The keys from before [device] of [person] came, as far as this phone has them and has not handed
         * them over, the newest first. The team's records say number [added] let it in, and [state] is what
         * they say then.
         */
        fun earlierKeys(
            session: TeamSession,
            person: String,
            project: String?,
            state: ChainState,
            device: String,
            keys: DeviceKeys,
            added: Long,
        ): List<SealedKey> {
            val ledger = session.ledgerOf(project) ?: return emptyList()
            val scopeState = ledger.state ?: return emptyList()
            if (!TeamChain.active(scopeState, state, person)) return emptyList()
            val since = scopeState.members.getValue(person).epoch
            val handed = session.saved.handed[handedName(project, device)].orEmpty()
            return (since..ledger.epochBefore(added)).reversed().filter { it !in handed }.mapNotNull { epoch ->
                seal(ledger, session.keys.of(project), device, keys, epoch)
            }
        }

        /** Never pass on a cached key unless it matches the verified rotation. */
        fun seal(ledger: TeamLedger, held: Map<Long, ByteArray>, device: String, keys: DeviceKeys, epoch: Long): SealedKey? {
            val key = held[epoch] ?: return null
            val check = TeamSuite.keyCheck(ledger.scope, epoch, key)
            if (!check.contentEquals(ledger.checkOf(epoch))) return null
            val context = EnvelopeContext(ledger.scope, epoch, TeamIds.bytes(device), check)
            return SealedKey(device, TeamEnvelope.sealEnvelope(context, keys.kem, key), epoch)
        }
    }
}
