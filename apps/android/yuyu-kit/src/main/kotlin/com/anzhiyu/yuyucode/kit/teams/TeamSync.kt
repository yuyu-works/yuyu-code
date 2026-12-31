package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.CborMap
import com.anzhiyu.yuyucode.kit.teamcrypto.CborText
import com.anzhiyu.yuyucode.kit.teamcrypto.CborValue
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainPublication
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.DeviceKeys
import com.anzhiyu.yuyucode.kit.teamcrypto.EffectiveState
import com.anzhiyu.yuyucode.kit.teamcrypto.EnvelopeContext
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamEnvelope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamLocal
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamObject
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.teamcrypto.VerifiedObjectHeader
import com.anzhiyu.yuyucode.kit.teamcrypto.VersionSnapshot
import kotlinx.coroutines.yield

/** What a server says its records must match. It is read again when a receipt does not. */
internal class TeamServerSource(private var known: TeamServer?, private val read: suspend () -> TeamServer?) {

    suspend fun get(): TeamServer = known?.takeIf { it.receiptKeys.isNotEmpty() } ?: again()

    /**
     * @throws TeamCallException.Unreachable without an answer, or when another server gives it. One
     * without a key for receipts is no answer either: nothing could be checked with it.
     */
    suspend fun again(): TeamServer {
        val found = read()?.takeIf { it.receiptKeys.isNotEmpty() } ?: throw TeamCallException.Unreachable()
        val before = known
        if (before != null && (!before.instance.contentEquals(found.instance) || before.mode != found.mode)) {
            throw TeamCallException.Unreachable()
        }
        known = found
        return found
    }
}

/** Reads signed records on to the last one that the server has. Each is checked before it is taken in. */
internal class RecordReader(private val server: TeamServerSource) {
    private var hasReadServerAgain = false

    /**
     * Reads [ledger] on with the pages that [next] gives. False when the server is behind, or when
     * [next] leaves the remaining pages for the next pass. A partial history cannot authorize a write.
     */
    suspend fun pull(ledger: TeamLedger, next: suspend (from: Long) -> ChainPage?): Boolean {
        while (true) {
            val page = next(ledger.size) ?: return false
            val last = ledger.size - 1
            if (page.head.seq <= last) {
                if (!ledger.holds(page.head)) throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
                return page.head.seq == last
            }
            for (row in page.commits) {
                if (row.seq != ledger.size) throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
                take(ledger, row)
                yield()
            }
            if (page.hasMore && page.commits.isNotEmpty()) continue
            // It names a last record that it does not give.
            if (page.head.seq >= ledger.size) throw TeamCryptoException(ProtocolReason.SYNC_REQUIRED)
            if (!ledger.holds(page.head)) throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
            return true
        }
    }

    private suspend fun take(ledger: TeamLedger, row: CommitRow) {
        try {
            ledger.append(row.record, row.receipt, server.get().receiptKeys)
        } catch (e: TeamCryptoException) {
            if (e.reason != ProtocolReason.INVALID_RECEIPT || hasReadServerAgain) throw e
            // The server may sign its receipts with a new key.
            hasReadServerAgain = true
            ledger.append(row.record, row.receipt, server.again().receiptKeys)
        }
    }
}

/**
 * Brings one team on this phone up to what its server has. Everything is checked before it is kept
 * or shown. What does not pass ends the run with a [TeamStopException], and an answer that does not
 * come with a [TeamCallException]; what was read until then stays.
 */
internal class TeamSync(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val store: TeamStore,
    private val server: TeamServerSource,
    private val nowMs: () -> Long,
    /** The server is being put back from a backup, and may know less than this phone until that is done. */
    private val isRestoring: Boolean,
    /** The team as this phone had it, when [session] reads it again from its first record. */
    private val former: TeamSession? = null,
    /** Looks after this phone's request to be let in. */
    private val asking: TeamAsking? = null,
) {
    private val team = session.id
    private val me = TeamIds.hex(account)
    private val reader = RecordReader(server)
    private val login = api.currentLogin
    private var rejected = 0
    private var isFilling = false

    /** Scopes with a missing resource list or text, and projects waiting only for their turn. */
    private val lacksResources = HashSet<String?>()
    private val deferred = HashSet<String>()
    private val used = HashSet<String>()

    /** The projects that are not read, or not to the end, of which everything stays. */
    private val untouched = HashSet<String?>()

    /** What was taken back, by the project that did it or null for the team. */
    private val withdrawn = HashMap<String?, Set<ResourceRef>>()

    private var saved: SavedTeam
        get() = session.saved
        set(value) {
            session.saved = value
        }

    private var view: TeamView
        get() = session.saved.view
        set(value) {
            session.saved = session.saved.copy(view = value)
        }

    /** What did not pass in single projects. The rest of the team is read all the same. */
    val stopped = ArrayList<TeamStopException>()

    /** Whether [project] was not read to the end, for whatever reason. */
    fun leftAsItWas(project: String?): Boolean = project in untouched

    /** How a run came out, when nothing about the whole team stood in its way. */
    sealed interface Outcome {
        data object Read : Outcome

        /** The server has fewer of the same records than this phone checked, so it has no news. */
        data object Behind : Outcome

        /** By the records this phone was taken out, or its account was. */
        data class Out(val ending: TeamEnding) : Outcome
    }

    /** How much of a team is read. */
    enum class Depth {
        /** Its records, to sign what follows them. */
        RECORDS,

        /** What became of this phone's request, and all of the team once it is in. */
        REQUEST,
        ALL,

        /** Read everything before deciding whether this device can finish its handoffs and leave. */
        BEFORE_REVOKE,
    }

    /** Reads the team. Projects in [skipped] stay as they are. */
    suspend fun run(skipped: Set<String>, depth: Depth = Depth.ALL, onProgress: () -> Unit): Outcome {
        if (isRestoring) view = view.copy(isRestoring = true)
        try {
            // Only verified records at least as recent as the ones here settle membership.
            if (!withNewest(null) { pull(null) }) return Outcome.Behind
            saved = saved.copy(view = view.copy(isRestoring = isRestoring), missingAtMs = null)
        } catch (e: TeamCallException.Refused) {
            if (e.code != TeamCallException.NOT_INITIALIZED) throw e
            if (saved.missingAtMs != null) return Outcome.Behind
            // A team without any records has nothing yet that this phone could be let in to.
            view = view.copy(standing = TeamStanding.NOT_APPROVED, savedAtMs = nowMs(), isRestoring = isRestoring)
            return Outcome.Read
        } catch (e: TeamStopException) {
            if (isRestoring && e.isShortage) return Outcome.Behind
            throw e
        }
        ending()?.let { return Outcome.Out(it) }
        if (depth == Depth.RECORDS) return Outcome.Read
        if (asking != null && session.device == null && session.request != null) {
            if (asking.look() == TeamAsking.Look.READ_ON) {
                if (!withNewest(null) { pull(null) }) return Outcome.Behind
                ending()?.let { return Outcome.Out(it) }
                asking.look()
            }
            onProgress()
            // An approval that does not count leaves nothing of what was read.
            if (session.ledger == null) return Outcome.Read
        }
        if (depth == Depth.REQUEST && session.device == null && view.request?.facts == null) return Outcome.Read
        val ledger = session.ledger!!
        val state = ledger.state!!
        val deviceId = session.deviceId
        if (deviceId == null) {
            view = view.copy(standing = TeamStanding.NOT_APPROVED)
        } else {
            if (TeamSuite.hexEncode(deviceId) !in state.devices) {
                throw TeamStopException(DEVICE_MISSING, isAlarm = false, isAnotherRecord = true, head = ledger.head)
            }
            view = view.copy(standing = TeamStanding.APPROVED, ending = null)
        }
        val roster = readPeople(ledger, state)
        val projects = api.projects(team).map { it.id }.distinct()
        // A missing grant alone cannot settle a lost reply. Keep that project isolated until
        // this account is listed again outside a restore.
        if (!isRestoring && saved.leavingProjects.isNotEmpty()) {
            saved = saved.copy(leavingProjects = saved.leavingProjects - projects.toSet())
        }
        view = view.copy(projectCount = projects.size)
        onProgress()
        val taskLimit = if (view.standing == TeamStanding.APPROVED) {
            readContent(state, projects, skipped, roster, depth != Depth.BEFORE_REVOKE, onProgress)
        } else null
        view = view.copy(savedAtMs = nowMs(), rejected = rejected, isFilling = isFilling)
        // Publish the reading, but skip further writes until key tasks can be checked.
        taskLimit?.let { throw it }
        return Outcome.Read
    }

    /** Reads the records of a project on as well. False while the server is behind this phone. */
    suspend fun readRecords(project: String): Boolean = withNewest(project) { pull(project) }

    /** Reads nothing but the records of a stopped team on, for how this phone came to be out of it. Null while it is in. */
    suspend fun findEnding(): TeamEnding? {
        try {
            pull(null)
        } catch (_: TeamStopException) {
            // It is stopped already, and the records before the one that does not pass count.
        } catch (e: TeamCallException.Refused) {
            if (e.code != TeamCallException.NOT_INITIALIZED) throw e
        }
        return ending()
    }

    /** How this phone came to be out of the team by the checked records. Null while it is in, or never was. */
    private fun ending(): TeamEnding? {
        val ledger = session.ledger ?: return null
        val state = ledger.state!!
        // One that was let in and out again meanwhile only has its request.
        val id = session.deviceId ?: session.request?.deviceId
        val device = id?.let { state.devices[TeamSuite.hexEncode(it)] } ?: return null
        // Someone who left and came back has to have the phone let in again as well.
        if (me in state.members) return TeamEnding.REVOKED.takeIf { device.revoked }
        val removal = ledger.entries.asReversed().firstNotNullOfOrNull { entry ->
            entry.verified.commit.ops.firstNotNullOfOrNull { op ->
                (op as? TeamOperation.MemberRemove)?.takeIf { TeamSuite.hexEncode(it.account) == me }
            }
        }
        return if (removal?.reason in SUSPENSIONS) TeamEnding.SUSPENDED else TeamEnding.REMOVED
    }

    private suspend fun readContent(
        state: ChainState,
        listed: List<String>,
        skipped: Set<String>,
        roster: DeliveryRoster,
        deliver: Boolean,
        onProgress: () -> Unit,
    ): TeamCallException.Refused? {
        view = view.copy(access = takeKeys(null))
        untouched.addAll(skipped)
        untouched.addAll(saved.leavingProjects)
        leaveProjects(listed.toSet())
        val upkeep = TeamUpkeep(account, session, api, store, this, roster)
        val grants = readGrants(listed, reserveTeam = deliver && api.requestsLeft != null && upkeep.letIn.isNotEmpty())
        val known = view.projects.associateBy { it.id }
        val kept = session.projects.keys + former?.projects?.keys.orEmpty()
        view = view.copy(
            // One that could not be read is there all the same, and so is one that is kept without the list.
            projects = listed.map { known[it] ?: TeamProjectView(it) } +
                known.values.filter { it.id !in listed && it.id in kept },
        )
        onProgress()
        // A routine refresh can still open verified content while key tasks are throttled.
        // An explicit action such as revoking this device must see the failure immediately.
        var taskLimit: TeamCallException.Refused? = null
        val tasks = try {
            api.keyTasks(team)
        } catch (e: TeamCallException.Refused) {
            if (!e.isTooOften || api.requestsLeft == null) throw e
            taskLimit = e
            null
        }
        if (tasks != null) checkTasks(tasks)
        // Both handoffs come before opening any texts, including those activated by a project.
        if (tasks != null && deliver && login != null && former == null && !isRestoring && !saved.leavingTeam &&
            saved.clearingProject == null && api.isCurrent(login)
        ) {
            upkeep.handOverPending(grants.keys) {
                TeamProjectBackfill(account, session, api, store, login, roster).run(grants.keys, ::writesPaused)
            }
        }
        withdrawn[null] = openWithdrawals(null, listOfNotNull(state.publications[withdrawalsOf(null)]?.version))
        for ((project, grant) in grants) {
            val read = reading(project) { readProject(project, grant) } ?: continue
            view = view.copy(projects = view.projects.map { if (it.id == project) read else it })
        }
        onProgress()
        val before = view.resources.groupBy { it.project }
        val readBefore = if (view.areResourcesRead) known.keys else saved.readResourceLists
        val shown = (listOf(null) + view.projects.map { it.id }).flatMap { project ->
            val kept = before[project].orEmpty()
            if (project in deferred && project in readBefore) kept
            else reading(project) { readResources(project, kept) } ?: kept.also { lacksResources.add(project) }
        }
        saved = saved.copy(
            view = view.copy(resources = shown, areResourcesRead = lacksResources.isEmpty()),
            readResourceLists = if (lacksResources.isEmpty()) emptySet() else listed.filterTo(HashSet()) { it !in lacksResources },
        )
        dropUnused()
        return taskLimit
    }

    /**
     * Runs [block] for one project. When it comes to nothing or goes wrong the project stays as it
     * was, and the others go on.
     */
    private suspend fun <T : Any> reading(project: String?, block: suspend () -> T?): T? {
        if (project in untouched) return null
        try {
            block()?.let { return it }
        } catch (e: TeamStopException) {
            if (e.project == null) throw e
            // A server that is being put back still has to get the rest.
            if (!isRestoring || !e.isShortage) stopped.add(e)
        } catch (e: TeamCallException.Refused) {
            // Someone taken out of it meanwhile finds it gone from the next list.
            if (!e.isNotThere && e.code != TeamCallException.NOT_INITIALIZED) throw e
        }
        untouched.add(project)
        return null
    }

    // Signed records.

    /**
     * Reads on to the server's last record. False when this phone has checked later ones than that. As they are
     * the same up to there, the server is only behind and gets the rest again.
     */
    private suspend fun pull(project: String?): Boolean {
        val ledger = session.ledgerOf(project) ?: TeamLedger(
            TeamSession.scope(server.get(), team, project),
            server.get().mode,
            if (project == null) null else session.ledger,
        )
        if (!ledger.scope.instance.contentEquals(server.get().instance)) throw TeamCallException.Unreachable()
        val before = former?.ledgerOf(project)
        val known = listOfNotNull(ledger.head, before?.head, session.keys.head.takeIf { project == null })
        try {
            val isCurrent = reader.pull(ledger) { if (reserved()) null else api.chain(TeamPlace(team, project), it) }
            val (later, shared) = known.partition { it.seq >= ledger.size }
            // Read again from the first, the records can also end before those that were there.
            val isPartOfThem = before == null || ledger.size > before.size || before.holds(ledger.head!!)
            if (!isPartOfThem || !shared.all(ledger::holds)) throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
            return isCurrent && later.isEmpty()
        } catch (e: TeamCallException.Refused) {
            // It has not even the first one.
            if (e.code != TeamCallException.NOT_INITIALIZED || known.isEmpty()) throw e
            return false
        } catch (e: TeamCryptoException) {
            // Only what was checked before can tell another record from one that contradicts itself.
            val isAnother = known.isNotEmpty() && e.reason == ProtocolReason.CHAIN_CONFLICT
            throw TeamStopException(e, project, ledger, isAnother)
        } finally {
            // The records before one that does not pass are good.
            if (ledger.size > 0) {
                if (project == null) session.ledger = ledger else session.projects[project] = ledger
            }
        }
    }

    private inline fun <T> checking(project: String?, block: () -> T): T = try {
        block()
    } catch (e: TeamCryptoException) {
        throw TeamStopException(e, project, session.ledgerOf(project), isAnotherRecord = false)
    }

    /**
     * Runs [block], and again after reading on when it went by a record that is not here yet. A record
     * that was made in between comes with the next look. The server holds back one that never comes.
     */
    private suspend fun <T> withNewest(project: String?, block: suspend (isLast: Boolean) -> T): T {
        var looks = 0
        while (true) {
            try {
                if (looks > 0) {
                    pull(null)
                    if (project != null) pull(project)
                }
                return block(looks == MORE_LOOKS)
            } catch (e: TeamStopException) {
                if (!e.isShortage || looks++ == MORE_LOOKS) throw e
            }
        }
    }

    // People and devices.

    private fun nameOf(hexAccount: String): String? = saved.names[TeamIds.textOfHex(hexAccount)]

    private suspend fun readPeople(ledger: TeamLedger, state: ChainState): DeliveryRoster {
        val people = api.members(team)
        val rows = people.filterNot { it.isRemoved }
        // A name that is missing once is still the last one heard.
        val heard = rows.mapNotNull { row -> row.name?.let { row.accountId to it } }
        saved = saved.copy(names = saved.names + heard)
        val role = roleOf(state, me)
        val counts = state.devices.values.asSequence().filter { !it.revoked && it.isPersonal() }
            .groupingBy { it.account }.eachCount()
        val members = rows.map { row ->
            val id = TeamIds.hex(row.accountId)
            TeamMemberView(
                account = row.accountId,
                name = nameOf(id),
                role = roleOf(state, id),
                deviceCount = counts[id] ?: 0,
                isSuspended = row.isSuspended,
                isMe = id == me,
            )
        }
        val listed = api.devices(team)
        val models = listed.associate { it.deviceId to (it.model ?: it.name) }
        val devices = ownDevices(ledger, state, models)
        val gone = if (session.device == null && devices.isNotEmpty()) shutOut(api.keyTasks(team)) else emptySet()
        view = view.copy(
            role = role,
            members = members.sortedBy { it.role },
            devices = devices.filterNot { it.id in gone },
            notices = notices(ledger, state),
        )
        try {
            val inbox = TeamWaiting(account, session, api).read(rows)
            saved = saved.copy(rejectedRequests = inbox)
        } catch (e: TeamCallException.Refused) {
            // A throttled approval inbox has no bearing on the verified members or their devices.
            if (!e.isTooOften) throw e
        }
        // Project texts are checked afresh. The previous total already included them.
        rejected += saved.rejectedRequests
        return DeliveryRoster(people, listed)
    }

    private fun ownDevices(ledger: TeamLedger, state: ChainState, models: Map<String, String?>): List<TeamDeviceView> {
        val phone = session.deviceId?.let(TeamSuite::hexEncode)
        val leaving = view.devices.filter { it.isLeaving }.mapTo(HashSet()) { it.id }
        return state.devices.filterValues { !it.revoked && it.isPersonal() && it.account == me }.map { (id, device) ->
            val approval = ledger.entries[device.added.toInt()].verified
            TeamDeviceView(
                id = TeamIds.textOfHex(id),
                kind = deviceKindOf(device.kind),
                model = models[TeamIds.textOfHex(id)],
                approvedAtMs = approval.commit.time * 1000,
                approvedBy = approval.account?.takeIf { device.added > 0 }?.let { nameOf(TeamSuite.hexEncode(it)) },
                fingerprint = TeamIdentity.fingerprint(device.keys()),
                isThisPhone = id == phone,
                isLost = TeamIds.textOfHex(id) in saved.lost,
                isLeaving = TeamIds.textOfHex(id) in leaving,
            )
        }.sortedWith(compareByDescending<TeamDeviceView> { it.isThisPhone }.thenByDescending { it.approvedAtMs })
    }

    /** The devices that can let nobody in any more, as the server shut them out, while the records have yet to say so. */
    private fun shutOut(tasks: List<KeyTask>): Set<String> =
        tasks.filter { it.project == null && it.reason == KeyReason.DEVICE_REVOKED }.mapNotNullTo(HashSet()) { it.device }

    /** What happened since this phone was let in that everybody should hear about. */
    private fun notices(ledger: TeamLedger, state: ChainState): List<TeamNotice> {
        val since = session.deviceId?.let { state.devices[TeamSuite.hexEncode(it)]?.added } ?: return emptyList()
        val found = ArrayList<TeamNotice>()
        val devices = HashMap<String, HashSet<String>>()
        val emptied = HashSet<String>()
        var owner = ""
        for ((seq, entry) in ledger.entries.withIndex()) {
            val commit = entry.verified.commit
            fun note(kind: TeamNoticeKind, person: String, other: String? = null) {
                if (seq <= since) return
                val id = "$seq-$person"
                found.add(
                    TeamNotice(id, kind, nameOf(person), other?.let(::nameOf), commit.time * 1000, id in saved.readNotices),
                )
            }
            for (op in commit.ops) {
                when (op) {
                    is TeamOperation.TeamGenesis -> owner = TeamSuite.hexEncode(op.owner)
                    is TeamOperation.OwnerTransfer -> {
                        val former = owner
                        owner = TeamSuite.hexEncode(op.newOwner)
                        val signer = state.devices[TeamSuite.hexEncode(commit.signer)]
                        if (signer?.kind == COMPANY_RECOVERY) note(TeamNoticeKind.OWNER_RECOVERED, former, owner)
                    }
                    is TeamOperation.DeviceAdd -> {
                        val person = op.account?.let(TeamSuite::hexEncode) ?: continue
                        if (op.method in REPLACING_METHODS && emptied.remove(person) && person != me) {
                            note(TeamNoticeKind.DEVICES_REPLACED, person)
                        }
                        devices.getOrPut(person) { HashSet() }.add(TeamSuite.hexEncode(TeamSuite.deviceId(op.keys)))
                    }
                    is TeamOperation.DeviceRevoke -> {
                        val id = TeamSuite.hexEncode(op.device)
                        val person = state.devices[id]?.account ?: continue
                        val left = devices[person] ?: continue
                        if (left.remove(id) && left.isEmpty()) emptied.add(person)
                    }
                    else -> Unit
                }
            }
        }
        return found
    }

    // Keys.

    /**
     * Reads which keys have to change, and shows since when. The owner of a team, their devices and the codes on
     * paper stay in whatever the server says, so one that wants them out is not followed in anything.
     */
    suspend fun readTasks(): List<KeyTask> = checkTasks(api.keyTasks(team))

    private suspend fun checkTasks(tasks: List<KeyTask>): List<KeyTask> {
        fun isForbidden(task: KeyTask): Boolean {
            val state = session.ledger!!.state!!
            if (task.project != null) return false
            if (task.reason?.inTeam != null) return task.account?.let(TeamIds::hex) == state.owner
            if (task.reason != KeyReason.DEVICE_REVOKED) return false
            val device = task.device?.let { state.devices[TeamIds.hex(it)] } ?: return false
            return !device.isPersonal() || device.account == state.owner
        }
        if (tasks.any(::isForbidden)) {
            // Somebody else can own the team since its records were read.
            pull(null)
            if (tasks.any(::isForbidden)) throw TeamStopException(ProtocolReason.COMMIT_FORBIDDEN.code, head = session.ledger!!.head)
        }
        fun since(project: String?) = tasks.filter { it.project == project }.minOfOrNull { it.createdAtMs }
        val leaving = shutOut(tasks)
        view = view.copy(
            rekeyingSinceMs = since(null),
            projects = view.projects.map { it.copy(rekeyingSinceMs = since(it.id)) },
            devices = view.devices.map { it.copy(isLeaving = it.id in leaving) },
        )
        return tasks
    }

    /** Fetches the keys this phone lacks. The one in use now decides whether new content opens. */
    suspend fun takeKeys(project: String?): TeamAccess {
        val ledger = session.ledgerOf(project)!!
        val state = ledger.state!!
        val since = state.members[me]?.epoch ?: return TeamAccess.WAITING
        val device = session.device!!
        val deviceId = session.deviceId!!
        val wanted = (since..state.epoch).filterTo(HashSet()) { epoch ->
            val check = ledger.checkOf(epoch) ?: return@filterTo false
            val key = session.keys.of(project)[epoch]
            key == null || !TeamSuite.keyCheck(ledger.scope, epoch, key).contentEquals(check)
        }
        val found = HashMap<Long, ByteArray>()
        val wrong = HashSet<Long>()
        var from = wanted.minOrNull()
        while (from != null && !reserved()) {
            val page = api.envelopes(TeamPlace(team, project), TeamIds.text(deviceId), from)
            for (row in page.envelopes) {
                if (row.epoch !in wanted || row.epoch in found) continue
                val context = EnvelopeContext(ledger.scope, row.epoch, deviceId, ledger.checkOf(row.epoch)!!)
                try {
                    found[row.epoch] = TeamEnvelope.openEnvelope(context, device.secret, row.sealed)
                } catch (_: TeamCryptoException) {
                    wrong.add(row.epoch)
                }
            }
            val start = from
            from = page.nextEpoch?.takeIf { it > start && page.envelopes.isNotEmpty() }
        }
        if (found.isNotEmpty()) {
            val keys = session.keys.with(project, found)
            store.saveKeys(account, team, keys)
            session.keys = keys
        }
        val isCurrentWrong = state.epoch in wrong && state.epoch !in found
        if (isCurrentWrong) noteAlarm(ProtocolReason.INVALID_ENVELOPE.code, project, ledger)
        if (wanted.any { it != state.epoch && it !in found }) isFilling = true
        return when {
            state.epoch !in wanted || state.epoch in found -> TeamAccess.READY
            isCurrentWrong -> TeamAccess.BROKEN
            else -> TeamAccess.WAITING
        }
    }

    private fun noteAlarm(reason: String, project: String?, ledger: TeamLedger) {
        val alarm = SavedAlarm(reason, project, ledger.head?.let(::SavedHead))
        if (alarm !in saved.alarms && alarm !in session.reported) saved = saved.copy(alarms = saved.alarms + alarm)
    }

    // Projects.

    /** Clears the projects this account is no longer in, once the list and the project itself agree on that. */
    private suspend fun leaveProjects(listed: Set<String>) {
        val teamState = session.ledger!!.state!!
        for ((project, known) in (former ?: session).projects.toMap()) {
            if (project in listed || project in saved.leavingProjects) continue
            if (isRestoring || !isOutOf(project)) {
                untouched.add(project)
                continue
            }
            val state = (session.projects[project] ?: known).state ?: continue
            // Its only lead cannot have been taken out, and nobody else could bring the keys back.
            val others = state.members.keys.any { it != me && TeamChain.lead(state, teamState, it) }
            if (TeamChain.lead(state, teamState, me) && !others) {
                if (untouched.add(project)) {
                    stopped.add(TeamStopException(PROJECT_MISSING, project, isAlarm = false, head = state.head))
                }
                continue
            }
            session.deleteProjectData(store, account, project)
            former?.drop(project)
        }
    }

    /** Whether the server refuses the records of a project, or these say that this account was taken out. */
    private suspend fun isOutOf(project: String): Boolean = try {
        withNewest(project) { pull(project) }
        val state = session.projects[project]?.state
        state != null && !TeamChain.active(state, session.ledger!!.state!!, me)
    } catch (e: TeamCallException.Refused) {
        if (!e.isNotThere) throw e
        true
    } catch (e: TeamStopException) {
        if (e.project == null) throw e
        // One that is stopped already is not stopped anew.
        if (project !in untouched) stopped.add(e)
        false
    }

    private class ProjectGrant(val effective: EffectiveState, val access: TeamAccess)

    /** Kept aside only while paging through the projects of one bounded refresh. */
    private var reservedRequests = 0
    private fun reserved(): Boolean = reservedRequests > 0 && (api.requestsLeft ?: Int.MAX_VALUE) <= reservedRequests

    private suspend fun readGrants(listed: List<String>, reserveTeam: Boolean): Map<String, ProjectGrant> {
        val bounded = api.requestsLeft != null
        if (bounded && listed.isEmpty()) saved = saved.copy(nextProject = null)
        val start = if (bounded) listed.indexOfFirst { it == saved.nextProject }.coerceAtLeast(0) else 0
        val order = listed.drop(start) + listed.take(start)
        val grants = LinkedHashMap<String, ProjectGrant>()
        fun leaveForLater(from: Int) {
            order.drop(from).filterTo(deferred) { it !in untouched }
            untouched.addAll(deferred)
        }
        try {
            for ((index, project) in order.withIndex()) {
                if (bounded) {
                    // One task list and one team resource list. Per project leave room for both
                    // chain heads, tasks and submission, then its name and resource list.
                    reservedRequests = 2 + (grants.size + 1) * 6
                    if (reserveTeam) reservedRequests += TeamKeyDelivery.TEAM_RETRY
                    if (reserved()) {
                        saved = saved.copy(nextProject = project)
                        leaveForLater(index)
                        break
                    }
                    saved = saved.copy(nextProject = order.getOrNull(index + 1))
                }
                reading(project) { readGrant(project) }?.let { grants[project] = it }
                // A project at the end can otherwise get just its chain head every time,
                // never the next page of keys. Let it start once with the full budget.
                if (index > 0 && reserved()) {
                    saved = saved.copy(nextProject = project)
                    leaveForLater(index + 1)
                    break
                }
            }
        } finally {
            reservedRequests = 0
        }
        // Never displace a project still waiting for its first turn in a bounded reading.
        if (bounded && saved.nextProject == null && deferred.isNotEmpty()) {
            saved = saved.copy(nextProject = order.firstOrNull { it in deferred })
        }
        return grants
    }

    /** Only a grant checked against both current histories can enter this pass. */
    private suspend fun readGrant(project: String): ProjectGrant? {
        val effective = withNewest(project) {
            if (pull(project)) effective(project) else null
        } ?: return null
        val state = session.projects.getValue(project).state!!
        val teamState = session.ledger!!.state!!
        if (!TeamChain.active(state, teamState, me)) return null
        return try {
            ProjectGrant(effective, takeKeys(project))
        } catch (e: TeamCallException.Refused) {
            // Only a project's own key page can be deferred here. Never substitute old grants
            // for this reading, or let a departure continue on incomplete information.
            if (!e.isTooOften || api.requestsLeft == null || isRestoring || former != null) throw e
            deferred.add(project)
            null
        }
    }

    private suspend fun readProject(project: String, grant: ProjectGrant): TeamProjectView {
        val state = session.projects.getValue(project).state!!
        val teamState = session.ledger!!.state!!
        val effective = grant.effective
        for ((key, latest) in effective.latest) {
            for (version in TeamLocal.requiredVersions(effective.versions[key].orEmpty(), latest)) openControl(project, key, version)
        }
        fun content(type: Int): CborValue? {
            val (key, versions) = effective.versions.entries.firstOrNull { it.key.startsWith("$type-") } ?: return null
            return contentOf(project, key, versions.last())
        }
        val known = view.projects.firstOrNull { it.id == project }
        val name = content(PROJECT)?.let { (it.field(0) as CborText).value }
        val repository = content(REPOSITORY)?.let { found ->
            TeamRepositoryView(
                address = (found.field(1) as CborText).value,
                branch = (found.field(3) as? CborText)?.value,
                name = (found.field(4) as? CborText)?.value,
            )
        }
        withdrawn[project] = openWithdrawals(project, effective.versions[withdrawalsOf(project)].orEmpty())
        var lacksTexts = false
        val active = content(ACTIVATIONS)?.let { found ->
            TeamCbor.list(found.field(0)).mapNotNull { item ->
                val row = TeamCbor.list(item, 4, 4)
                val ref = refOf(row)
                if (isWithdrawn(ref, project)) return@mapNotNull null
                val home = if (ref.isTeams) null else project
                val resource = orNone { openResource(ref, home) }
                if (resource == null) {
                    lacksTexts = true
                    return@mapNotNull null
                }
                // The project switches on one exact text, and no other may take its place.
                if (resource.digest != TeamSuite.hexEncode(TeamCbor.bytes(row[3], 32))) {
                    rejected++
                    return@mapNotNull null
                }
                resource.asView(ref, home)
            }
        }
        fun isPublished(type: Int) = effective.versions.keys.any { it.startsWith("$type-") }
        val members = state.members.keys.filter { TeamChain.active(state, teamState, it) }.map { id ->
            TeamProjectMember(TeamIds.textOfHex(id), nameOf(id), isLead = TeamChain.lead(state, teamState, id), isMe = id == me)
        }
        return TeamProjectView(
            id = project,
            // What was readable with an earlier key stays, until the newer one is here.
            name = name ?: known?.name,
            access = grant.access,
            members = members.sortedByDescending { it.isLead },
            repository = repository ?: known?.repository?.takeIf { isPublished(REPOSITORY) },
            resources = active ?: known?.resources.orEmpty().filter { isPublished(ACTIVATIONS) && !isWithdrawn(it.ref, project) },
            isRepositoryRead = repository != null || !isPublished(REPOSITORY),
            areResourcesRead = active != null || !isPublished(ACTIVATIONS),
            lacksTexts = if (active == null) known?.lacksTexts == true else lacksTexts,
            rekeyingSinceMs = known?.rekeyingSinceMs,
        )
    }

    // A later team revocation can change the effect of an unchanged project grant.
    private class WriteStatus(val team: ChainState?, val project: ChainState?, val paused: Boolean)
    private val writes = HashMap<String, WriteStatus>()

    fun writesPaused(project: String): Boolean {
        val state = session.projects[project]?.state ?: return true
        val status = writes[project]
        if (status != null && status.team === session.ledger?.state && status.project === state) return status.paused
        return effective(project).pauseWrites
    }

    private fun effective(project: String): EffectiveState {
        val ledger = session.projects.getValue(project)
        val result = checking(project) { TeamLocal.effective(ledger.history(), session.ledger!!.history()) }
        writes[project] = WriteStatus(session.ledger?.state, ledger.state, result.pauseWrites)
        return result
    }

    // Objects.

    /** Opens a version that the signed records announce. The server cannot say it has none. */
    private suspend fun openControl(project: String?, key: String, version: Long) {
        val ledger = session.ledgerOf(project)!!
        val publication = ledger.publicationOf(key, version)!!
        val digest = TeamSuite.hexEncode(publication.digest)
        val name = objectName(project, key, version)
        used.add(name)
        if (saved.objects[name]?.digest == digest || !isWorthTrying(name, project)) return
        val answer = orMissing(project) {
            api.item(TeamPlace(team, project), publication.type, TeamIds.text(publication.id), version)
        }
        val content = open(name, project, key, version, answer, publication)?.first ?: return
        saved = saved.copy(objects = saved.objects + (name to SavedObject(digest, TeamBytes.encode(content))))
    }

    /** Runs [block], or gives null when the server says that what it asks for is not there. */
    private suspend fun <T> orNone(block: suspend () -> T?): T? = try {
        block()
    } catch (e: TeamCallException.Refused) {
        if (!e.isNotThere) throw e
        null
    }

    /** Runs [block] for something the signed records of [project] name, which has to be there. */
    private suspend fun <T> orMissing(project: String?, block: suspend () -> T): T = try {
        block()
    } catch (e: TeamCallException.Refused) {
        if (!e.isNotThere) throw e
        // Whoever is out by now is refused the records as well.
        val ledger = session.ledgerOf(project)!!
        api.chain(TeamPlace(team, project), ledger.size)
        throw TeamStopException(ProtocolReason.INVALID_OBJECT.code, project, head = ledger.head)
    }

    /**
     * Checks one version of an object and opens it. Null when it passes, and this phone has no key
     * to it yet.
     */
    private suspend fun open(
        name: String,
        project: String?,
        key: String,
        version: Long,
        answer: ObjectAnswer,
        publication: ChainPublication?,
    ): Pair<ByteArray, VerifiedObjectHeader>? = withNewest(project) { isLast ->
        val ledger = session.ledgerOf(project)!!
        checking(project) {
            val (scopeState, teamState) = statesFor(project, answer.record)
            val header = TeamObject.verifyObject(scopeState, teamState, answer.record, answer.ciphertext, publication)
            if (TeamChain.objectKey(header.ctx.type, header.ctx.id) != key || header.ctx.version != version) {
                throw TeamCryptoException(ProtocolReason.INVALID_OBJECT)
            }
            val dek = contentKey(project, header, answer.wraps, isLast)
            if (dek == null) {
                val isOlder = header.ctx.epoch < ledger.state!!.epoch
                session.unopened[name] = Unopened(session.keys.of(project).size, nowMs(), isOlder)
                if (isOlder) isFilling = true
                return@withNewest null
            }
            try {
                val content = TeamObject.decryptObject(dek, header.nonce, answer.record.body, answer.ciphertext, header.ctx.type)
                TeamObject.payload(header.ctx.type, content)
                session.unopened.remove(name)
                content to header
            } finally {
                dek.fill(0)
            }
        }
    }

    /** The states an object names: the one of its scope, and for a project's the team's as well. */
    private fun statesFor(project: String?, record: SignedRecord): Pair<ChainState, ChainState?> {
        val header = TeamCbor.decode(record.body)
        val teamState = session.ledger!!.stateFor(TeamSuite.head(header.field(9)))
        if (project == null) return teamState to null
        return session.projects.getValue(project).stateFor(TeamSuite.head(header.field(10))) to teamState
    }

    private fun contentKey(
        project: String?,
        header: VerifiedObjectHeader,
        wraps: List<SignedRecord>,
        isLast: Boolean,
    ): ByteArray? {
        val keys = session.keys.of(project)
        keys[header.ctx.epoch]?.let {
            return TeamObject.unwrapDek(it, header.wrapNonce, header.wrapped, TeamObject.wrapAad(header.ctx))
        }
        for (wrap in wraps) {
            val again = try {
                val (scopeState, teamState) = statesFor(project, wrap)
                TeamObject.verifyRewrap(scopeState, teamState, wrap, header.ctx)
            } catch (e: TeamCryptoException) {
                if (e.reason == ProtocolReason.SYNC_REQUIRED && !isLast) throw e
                // One wrap that does not pass takes nothing from the others.
                continue
            }
            val key = keys[again.ctx.epoch] ?: continue
            return TeamObject.unwrapDek(key, again.wrapNonce, again.wrapped, TeamObject.wrapAad(again.ctx))
        }
        return null
    }

    /** Asks again for what did not open only once there is a new key, or after a while. */
    private fun isWorthTrying(name: String, project: String?): Boolean {
        val before = session.unopened[name] ?: return true
        if (before.keys != session.keys.of(project).size || nowMs() - before.atMs !in 0 until RETRY_MS) return true
        if (before.isOlder) isFilling = true
        return false
    }

    private fun contentOf(project: String?, key: String, version: Long): CborValue? {
        val kept = saved.objects[objectName(project, key, version)] ?: return null
        val raw = TeamBytes.decode(kept.content) ?: return null
        return TeamObject.payload(key.substringBefore('-').toInt(), raw)
    }

    /** Everything taken back in a scope, as far as this phone can read it. */
    private suspend fun openWithdrawals(project: String?, versions: List<Long>): Set<ResourceRef> {
        val key = withdrawalsOf(project)
        for (version in versions) openControl(project, key, version)
        val open = if (versions.all { objectName(project, key, it) in saved.objects }) {
            versions
        } else {
            // What the last lists took back stays so while a newer one cannot be opened.
            val place = objectPlace(project, key)
            saved.objects.keys.filter { it.startsWith(place) }.onEach(used::add).map { it.removePrefix(place).toLong() }
        }
        val rows = open.mapNotNull { version ->
            contentOf(project, key, version)?.let { version to TeamCbor.list(it.field(0)) }
        }.toMap()
        return TeamLocal.mergeWithdrawals(rows.keys.toList(), rows).map { refOf(it) }.toSet()
    }

    private fun withdrawalsOf(project: String?): String =
        TeamChain.objectKey(WITHDRAWALS, TeamIds.bytes(project ?: team))

    /** Whether a version was taken back for [project], or for the whole team. */
    private fun isWithdrawn(ref: ResourceRef, project: String?): Boolean =
        ref in withdrawn[null].orEmpty() || ref in withdrawn[project].orEmpty()

    // Resources.

    /** One version of a skill or prompt, of the team's own or of the project that names it. */
    private data class ResourceRef(val id: String, val isTeams: Boolean, val version: Long)

    private fun refOf(row: List<CborValue>) = ResourceRef(
        id = TeamIds.text(TeamCbor.bytes(row[0], 16)),
        isTeams = TeamCbor.uint(row[1], 1, 2) == 1L,
        version = TeamCbor.uint(row[2], 1),
    )

    private val TeamResourceView.ref get() = ResourceRef(id, project == null, version)

    /**
     * The newest version of each resource. In the place of one that was taken back stands the version
     * that a project still uses, and in the place of one that is not here what was here [before].
     */
    private suspend fun readResources(project: String?, before: List<TeamResourceView>): List<TeamResourceView> {
        val inUse = view.projects.flatMap { it.resources }.filter { it.project == project }
        return listed(project).mapNotNull { row ->
            val ref = ResourceRef(row.id, project == null, row.version)
            fun newestOf(versions: List<TeamResourceView>) =
                versions.filter { it.id == row.id && !isWithdrawn(it.ref, project) }.maxByOrNull { it.version }
            if (isWithdrawn(ref, project)) {
                // It is still checked once, as no older version is to be taken for the newest later.
                if (row.version > newestSeen(project, row.id)) orNone { openResource(ref, project) }
                return@mapNotNull newestOf(inUse)
            }
            // One can be gone since the list was made, and everything is for who has just been taken out.
            val resource = orNone { openResource(ref, project) }
            if (resource == null) lacksResources.add(project)
            resource?.asView(ref, project) ?: newestOf(before + inUse)
        }
    }

    private fun newestSeen(project: String?, id: String): Long = saved.seen[seenName(project, id)]?.version ?: 0

    /** The newest version of each resource. One older than was seen before is asked for again once. */
    private suspend fun listed(project: String?): List<ResourceRow> {
        repeat(2) {
            val rows = api.resources(TeamPlace(team, project)).distinctBy { it.id }
            val isOlder = rows.any { it.version < newestSeen(project, it.id) }
            if (!isOlder) return rows
        }
        throw TeamStopException(VERSION_ROLLBACK, project, isAlarm = false, head = session.ledgerOf(project)?.head)
    }

    /** Null while this phone has no key to it. */
    private suspend fun openResource(ref: ResourceRef, project: String?): SavedResource? {
        val key = TeamChain.objectKey(RESOURCE, TeamIds.bytes(ref.id))
        val name = objectName(project, key, ref.version)
        saved.resources[name]?.let { return it }
        if (!isWorthTrying(name, project)) return null
        val answer = api.item(TeamPlace(team, project), RESOURCE, ref.id, ref.version)
        val (content, header) = open(name, project, key, ref.version, answer, publication = null) ?: return null
        see(project, ref, header)
        val payload = TeamObject.payload(RESOURCE, content)
        val resource = SavedResource(
            digest = TeamSuite.hexEncode(TeamObject.objectDigest(answer.record.body, answer.ciphertext)),
            kind = if (TeamCbor.uint(payload.field(0)) == 1L) TeamResourceKind.SKILL else TeamResourceKind.PROMPT,
            name = (payload.field(1) as CborText).value,
            summary = (payload.field(3) as? CborText)?.value?.takeIf { it.isNotBlank() },
        )
        val text = (payload.field(2) as CborText).value
        store.write(account, team, resourceFile(project, ref.id, ref.version), text.toByteArray(Charsets.UTF_8))
        saved = saved.copy(resources = saved.resources + (name to resource))
        return resource
    }

    private fun SavedResource.asView(ref: ResourceRef, project: String?) =
        TeamResourceView(ref.id, ref.version, kind, name, summary, project)

    /** A newer version goes by records at least as new as those of the older ones. */
    private fun see(project: String?, ref: ResourceRef, header: VerifiedObjectHeader) {
        val name = seenName(project, ref.id)
        val before = saved.seen[name]
        if (before != null && ref.version <= before.version) return
        if (before != null) {
            checking(project) {
                TeamLocal.checkVersion(
                    VersionSnapshot(before.version, before.team.toHead(), before.project?.toHead()),
                    VersionSnapshot(ref.version, header.teamHead, header.projectHead),
                )
            }
        }
        val point = SavedPoint(ref.version, SavedHead(header.teamHead), header.projectHead?.let(::SavedHead))
        saved = saved.copy(seen = saved.seen + (name to point))
    }

    // For who came later.

    /**
     * Wraps the keys to what the records of [project], or of the team, name now with the newest key there. The
     * texts of skills and prompts stay as they are. Null while this phone does not have that key itself.
     */
    suspend fun wrapAgain(project: String?): List<SignedRecord>? {
        // Its records may be from before somebody was let in.
        if (project != null && !readRecords(project)) return null
        val ledger = session.ledgerOf(project)!!
        val state = ledger.state!!
        val key = session.keys.of(project)[state.epoch] ?: return null
        val wraps = ArrayList<SignedRecord>()
        for ((name, version) in named(project)) {
            val type = name.substringBefore('-').toInt()
            val id = TeamIds.textOfHex(name.substringAfter('-'))
            val answer = orNone { api.item(TeamPlace(team, project), type, id, version) } ?: continue
            checking(project) {
                val (scopeState, teamState) = statesFor(project, answer.record)
                val published = ledger.publicationOf(name, version)
                val header = TeamObject.verifyObject(scopeState, teamState, answer.record, answer.ciphertext, published)
                if (header.ctx.epoch >= state.epoch || isWrapped(project, header, answer.wraps, state.epoch)) return@checking
                // What this phone cannot open is for somebody who can.
                val dek = contentKey(project, header, answer.wraps, isLast = true) ?: return@checking
                try {
                    val teamNow = session.ledger!!.state.takeIf { project != null }
                    wraps.add(TeamObject.rewrap(header.ctx, state, teamNow, session.deviceId!!, session.device!!.seed, key, dek))
                } finally {
                    dek.fill(0)
                }
            }
            yield()
        }
        return wraps
    }

    /** The items that have to be read to know what counts. */
    private fun named(project: String?): List<Pair<String, Long>> {
        if (project == null) {
            return session.ledger!!.state!!.publications.values.map { TeamChain.objectKey(it.type, it.id) to it.version }
        }
        val effective = effective(project)
        return effective.latest.flatMap { (name, latest) ->
            TeamLocal.requiredVersions(effective.versions[name].orEmpty(), latest).map { name to it }
        }
    }

    /** Whether a wrap that passes is there for generation [epoch]. */
    private fun isWrapped(project: String?, header: VerifiedObjectHeader, wraps: List<SignedRecord>, epoch: Long) = wraps.any { wrap ->
        try {
            val (scopeState, teamState) = statesFor(project, wrap)
            TeamObject.verifyRewrap(scopeState, teamState, wrap, header.ctx).ctx.epoch == epoch
        } catch (_: TeamCryptoException) {
            false
        }
    }

    /** Keeps the texts that can be opened from a page, and the versions the records go by. */
    private fun dropUnused() {
        val shown = (view.resources + view.projects.flatMap { it.resources }).mapTo(HashSet()) { resource ->
            objectName(resource.project, TeamChain.objectKey(RESOURCE, TeamIds.bytes(resource.id)), resource.version) to
                resourceFile(resource.project, resource.id, resource.version)
        }
        val names = shown.mapTo(HashSet()) { it.first }
        val files = shown.mapTo(HashSet()) { it.second }
        saved = saved.copy(
            resources = saved.resources.filterKeys { it in names || it.substringBefore('/') in deferred },
            objects = saved.objects.filterKeys { it in used || it.substringBefore('/') in untouched },
        )
        for (file in store.names(account, team)) {
            if (file.startsWith(RESOURCE_FILES) && file !in files && deferred.none { file.startsWith("$RESOURCE_FILES$it-") }) {
                store.delete(account, team, file)
            }
        }
    }

    private fun ChainDevice.isPersonal() = kind <= TeamLedger.MAX_PERSONAL_KIND

    companion object {
        const val DEVICE_MISSING = "device_missing"
        const val PROJECT_MISSING = "project_missing"
        const val TEAM_MISSING = "team_missing"
        const val VERSION_ROLLBACK = "version_rollback"

        private const val PROJECT = 1
        private const val REPOSITORY = 2
        private const val RESOURCE = 3
        private const val ACTIVATIONS = 4
        private const val WITHDRAWALS = 5
        private const val COMPANY_RECOVERY = 5

        /** The reasons to take somebody out for now only: the team's own, and the server's. */
        private val SUSPENSIONS = 2..3
        private val REPLACING_METHODS = 3..5
        private const val RETRY_MS = 5L * 60 * 1000

        /** How often more is asked for something that has to be there. */
        private const val MORE_LOOKS = 3
        private const val TEAM = "team"
        const val RESOURCE_FILES = "text-"

        /** Where the text of a resource is kept. */
        fun resourceFile(project: String?, id: String, version: Long): String = "$RESOURCE_FILES${project ?: TEAM}-$id-$version"

        private fun objectPlace(project: String?, key: String) = "${project ?: TEAM}/$key/"

        private fun objectName(project: String?, key: String, version: Long) = objectPlace(project, key) + version

        private fun seenName(project: String?, id: String) = "${project ?: TEAM}/$id"

        private fun roleOf(state: ChainState, account: String): TeamRole = when {
            account !in state.members -> TeamRole.MEMBER
            state.owner == account -> TeamRole.OWNER
            TeamChain.manager(state, account) -> TeamRole.ADMIN
            else -> TeamRole.MEMBER
        }

        private fun CborValue.field(key: Int): CborValue? = (this as? CborMap)?.entries?.get(key)
    }
}
