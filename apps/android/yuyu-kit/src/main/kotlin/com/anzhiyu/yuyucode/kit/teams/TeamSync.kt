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
    /** The team as this phone had it, when [session] reads it again from its first record. */
    private val former: TeamSession? = null,
) {
    private val team = session.id
    private val me = TeamIds.hex(account)
    private var hasReadServerAgain = false
    private var rejected = 0
    private var isFilling = false
    private val used = HashSet<String>()

    /** The projects that were not read to the end, of which everything stays. */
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

    /** How a run came out, when nothing about the whole team stood in its way. */
    enum class Outcome {
        READ,

        /** A server that is being put back from a backup knows less than this phone, so it has no news. */
        BEHIND,

        /** This phone was taken out, or its account was. */
        OUT,
    }

    /** Reads the team. Projects in [skipped] stay as they are. */
    suspend fun run(isRestoring: Boolean, skipped: Set<String>, onProgress: () -> Unit): Outcome {
        view = view.copy(isRestoring = isRestoring)
        try {
            if (!pull(null, isRestoring)) return Outcome.BEHIND
        } catch (e: TeamCallException.Refused) {
            if (e.code != TeamCallException.NOT_INITIALIZED) throw e
            val known = session.ledger?.head ?: former?.ledger?.head ?: session.keys.head
            if (known != null) {
                if (isRestoring) return Outcome.BEHIND
                throw TeamStopException(ProtocolReason.CHAIN_CONFLICT.code, isAnotherRecord = true, head = known)
            }
            // A team without any records has nothing yet that this phone could be let in to.
            view = view.copy(standing = TeamStanding.NOT_APPROVED, savedAtMs = nowMs())
            return Outcome.READ
        }
        val ledger = session.ledger!!
        val state = ledger.state!!
        val deviceId = session.deviceId
        if (deviceId == null) {
            view = view.copy(standing = TeamStanding.NOT_APPROVED)
        } else {
            val device = state.devices[TeamSuite.hexEncode(deviceId)]
                ?: throw TeamStopException(DEVICE_MISSING, isAlarm = false, head = ledger.head)
            // Someone who left and came back has to have the phone let in again as well.
            if (device.revoked || me !in state.members) return Outcome.OUT
            view = view.copy(standing = TeamStanding.APPROVED, ending = null)
        }
        readPeople(ledger, state)
        val projects = api.projects(team).map { it.id }.distinct()
        view = view.copy(projectCount = projects.size)
        onProgress()
        if (view.standing == TeamStanding.APPROVED) readContent(state, projects, skipped, onProgress)
        view = view.copy(savedAtMs = nowMs(), rejected = rejected, isFilling = isFilling)
        return Outcome.READ
    }

    private suspend fun readContent(state: ChainState, projects: List<String>, skipped: Set<String>, onProgress: () -> Unit) {
        view = view.copy(access = takeKeys(null))
        untouched.addAll(skipped)
        leaveProjects(projects.toSet())
        withdrawn[null] = openWithdrawals(null, listOfNotNull(state.publications[withdrawalsOf(null)]?.version))
        for (project in projects) reading(project) { readProject(project, projects) }
        view = view.copy(projects = view.projects.filter { it.id in projects || it.id in session.projects })
        onProgress()
        val known = view.resources.groupBy { it.project }
        val shown = (listOf(null) + projects).flatMap { project ->
            val before = known[project].orEmpty()
            reading(project) { readResources(project, before) } ?: before
        }
        view = view.copy(resources = shown)
        dropUnused()
    }

    /** Runs [block] for one project. What goes wrong there leaves it as it was, and the others go on. */
    private suspend fun <T : Any> reading(project: String?, block: suspend () -> T): T? {
        if (project in untouched) return null
        try {
            return block()
        } catch (e: TeamStopException) {
            if (e.project == null) throw e
            stopped.add(e)
        } catch (e: TeamCallException.Refused) {
            // Someone taken out of it meanwhile finds it gone from the next list.
            if (!e.isNotThere) throw e
        }
        untouched.add(project)
        return null
    }

    // Signed records.

    /** Reads on to the server's last record. False when this phone has checked later ones than that. */
    private suspend fun pull(project: String?, isRestoring: Boolean = false): Boolean {
        val ledger = session.ledgerOf(project) ?: TeamLedger(
            TeamSession.scope(server.get(), team, project),
            server.get().mode,
            if (project == null) null else session.ledger,
        )
        if (!ledger.scope.instance.contentEquals(server.get().instance)) throw TeamCallException.Unreachable()
        val known = listOfNotNull(ledger.head, former?.ledgerOf(project)?.head, session.keys.head.takeIf { project == null })
        try {
            val isCurrent = pull(ledger, TeamPlace(team, project), isRestoring)
            val later = known.filter { it.seq >= ledger.size }
            if ((later.isNotEmpty() && !isRestoring) || !(known - later.toSet()).all(ledger::holds)) {
                throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
            }
            return isCurrent && later.isEmpty()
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

    private suspend fun pull(ledger: TeamLedger, place: TeamPlace, isRestoring: Boolean): Boolean {
        while (true) {
            val page = api.chain(place, ledger.size)
            val last = ledger.size - 1
            if (page.head.seq <= last) {
                // Fewer records than there were before are only right while the server is put back.
                val isRight = ledger.holds(page.head) && (page.head.seq == last || isRestoring)
                if (!isRight) throw TeamCryptoException(ProtocolReason.CHAIN_CONFLICT)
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

    private inline fun <T> checking(project: String?, block: () -> T): T = try {
        block()
    } catch (e: TeamCryptoException) {
        throw TeamStopException(e, project, session.ledgerOf(project), isAnotherRecord = false)
    }

    /** Runs [block], and once more after reading on when it went by a record that is not here yet. */
    private suspend fun <T> withNewest(project: String?, block: suspend (isNewest: Boolean) -> T): T {
        try {
            return block(false)
        } catch (e: TeamStopException) {
            if (e.reason != ProtocolReason.SYNC_REQUIRED.code) throw e
        }
        pull(null)
        if (project != null) pull(project)
        return block(true)
    }

    // People and devices.

    private fun nameOf(hexAccount: String): String? = saved.names[TeamIds.textOfHex(hexAccount)]

    private suspend fun readPeople(ledger: TeamLedger, state: ChainState) {
        val rows = api.members(team).filterNot { it.isRemoved }
        // A name that is missing once is still the last one heard.
        val heard = rows.mapNotNull { row -> row.name?.let { row.accountId to it } }
        saved = saved.copy(names = saved.names + heard)
        val role = roleOf(state, me)
        val members = rows.map { row ->
            val id = TeamIds.hex(row.accountId)
            TeamMemberView(
                account = row.accountId,
                name = nameOf(id),
                role = roleOf(state, id),
                deviceCount = state.devices.values.count { !it.revoked && it.isPersonal() && it.account == id },
                isSuspended = row.isSuspended,
                isMe = id == me,
            )
        }
        val models = api.devices(team).associate { it.deviceId to (it.model ?: it.name) }
        view = view.copy(
            role = role,
            members = members.sortedBy { it.role },
            devices = ownDevices(ledger, state, models),
            waiting = waitingDevices(ledger, state, canApproveOthers = role != TeamRole.MEMBER),
            notices = notices(ledger, state),
        )
    }

    private fun ownDevices(ledger: TeamLedger, state: ChainState, models: Map<String, String?>): List<TeamDeviceView> {
        val phone = session.deviceId?.let(TeamSuite::hexEncode)
        return state.devices.filterValues { !it.revoked && it.isPersonal() && it.account == me }.map { (id, device) ->
            val approval = ledger.entries[device.added.toInt()].verified
            TeamDeviceView(
                id = TeamIds.textOfHex(id),
                kind = kindOf(device.kind),
                model = models[TeamIds.textOfHex(id)],
                approvedAtMs = approval.commit.time * 1000,
                approvedBy = approval.account?.takeIf { device.added > 0 }?.let { nameOf(TeamSuite.hexEncode(it)) },
                fingerprint = TeamIdentity.fingerprint(device.keys()),
                isThisPhone = id == phone,
            )
        }.sortedWith(compareByDescending<TeamDeviceView> { it.isThisPhone }.thenByDescending { it.approvedAtMs })
    }

    private suspend fun waitingDevices(
        ledger: TeamLedger,
        state: ChainState,
        canApproveOthers: Boolean,
    ): List<WaitingDevice> = api.deviceRequests(team).mapNotNull { row ->
        val asked = try {
            TeamIdentity.verifyEnrollment(row.record)
        } catch (_: TeamCryptoException) {
            null
        }
        val isForThis = asked != null && TeamIds.text(asked.request) == row.requestId &&
            asked.instance.contentEquals(ledger.scope.instance) && asked.team.contentEquals(ledger.scope.team)
        if (!isForThis) {
            rejected++
            return@mapNotNull null
        }
        val person = TeamSuite.hexEncode(asked!!.account)
        // Let in between the two answers.
        val device = TeamSuite.deviceId(DeviceKeys(asked.sign, asked.kem))
        if (TeamSuite.hexEncode(device) in state.devices) return@mapNotNull null
        if (person != me && !canApproveOthers) return@mapNotNull null
        WaitingDevice(
            request = row.requestId,
            account = TeamIds.textOfHex(person),
            name = nameOf(person) ?: row.name,
            kind = kindOf(asked.kind),
            isMine = person == me,
            isFromWeb = asked.invite != null && asked.mac == null,
            askedAtMs = row.expiresAtMs - REQUEST_LIFETIME_MS,
            expiresAtMs = row.expiresAtMs,
        )
    }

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

    /** Fetches the keys this phone lacks. The one in use now decides whether new content opens. */
    private suspend fun takeKeys(project: String?): TeamAccess {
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
        while (from != null) {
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
        rejected += wrong.size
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

    /** Clears the projects this account is no longer in. */
    private fun leaveProjects(listed: Set<String>) {
        val teamState = session.ledger!!.state!!
        for ((project, ledger) in (former ?: session).projects.toMap()) {
            if (project in listed || project in untouched) continue
            val state = ledger.state ?: continue
            // Its only lead cannot have been taken out, and nobody else could bring the keys back.
            val others = state.members.keys.any { it != me && TeamChain.lead(state, teamState, it) }
            if (TeamChain.lead(state, teamState, me) && !others) {
                stopped.add(TeamStopException(PROJECT_MISSING, project, isAlarm = false, head = ledger.head))
                untouched.add(project)
                continue
            }
            val keys = session.keys.without(project)
            store.saveKeys(account, team, keys)
            session.keys = keys
            for (name in store.names(account, team)) {
                if (name == TeamSession.PROJECT_RECORDS + project || name.startsWith("$RESOURCE_FILES$project-")) {
                    store.delete(account, team, name)
                }
            }
            session.drop(project)
            former?.drop(project)
        }
    }

    private suspend fun readProject(project: String, listed: List<String>) {
        val effective = withNewest(project) {
            pull(project)
            effective(project)
        }
        val ledger = session.projects.getValue(project)
        val state = ledger.state!!
        val teamState = session.ledger!!.state!!
        val access = takeKeys(project)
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
        val active = content(ACTIVATIONS)?.let { found ->
            TeamCbor.list(found.field(0)).mapNotNull { item ->
                val row = TeamCbor.list(item, 4, 4)
                val ref = refOf(row)
                if (isWithdrawn(ref, project)) return@mapNotNull null
                val home = if (ref.isTeams) null else project
                val resource = orMissing(project) { openResource(ref, home) } ?: return@mapNotNull null
                // The project switches on one exact text, and no other may take its place.
                if (resource.digest != TeamSuite.hexEncode(TeamCbor.bytes(row[3], 32))) {
                    throw TeamStopException(ProtocolReason.INVALID_OBJECT.code, project, head = ledger.head)
                }
                resource.asView(ref, home)
            }
        }
        fun isPublished(type: Int) = effective.versions.keys.any { it.startsWith("$type-") }
        val members = state.members.keys.filter { TeamChain.active(state, teamState, it) }.map { id ->
            TeamProjectMember(TeamIds.textOfHex(id), nameOf(id), isLead = TeamChain.lead(state, teamState, id), isMe = id == me)
        }
        val now = TeamProjectView(
            id = project,
            // What was readable with an earlier key stays, until the newer one is here.
            name = name ?: known?.name,
            access = access,
            members = members.sortedByDescending { it.isLead },
            repository = repository ?: known?.repository?.takeIf { isPublished(REPOSITORY) },
            resources = active ?: known?.resources.orEmpty().filter { resource ->
                isPublished(ACTIVATIONS) && !isWithdrawn(ResourceRef(resource.id, resource.project == null, resource.version), project)
            },
        )
        val order = listed.withIndex().associate { (index, id) -> id to index }
        view = view.copy(
            projects = (view.projects.filter { it.id != project } + now).sortedBy { order[it.id] ?: Int.MAX_VALUE },
        )
    }

    private fun effective(project: String): EffectiveState {
        val ledger = session.projects.getValue(project)
        return checking(project) { TeamLocal.effective(ledger.history(), session.ledger!!.history()) }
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
    ): Pair<ByteArray, VerifiedObjectHeader>? = withNewest(project) { isNewest ->
        val ledger = session.ledgerOf(project)!!
        checking(project) {
            val (scopeState, teamState) = statesFor(project, answer.record)
            val header = TeamObject.verifyObject(scopeState, teamState, answer.record, answer.ciphertext, publication)
            if (TeamChain.objectKey(header.ctx.type, header.ctx.id) != key || header.ctx.version != version) {
                throw TeamCryptoException(ProtocolReason.INVALID_OBJECT)
            }
            val dek = contentKey(project, header, answer.wraps, isNewest)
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
        isNewest: Boolean,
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
                if (e.reason == ProtocolReason.SYNC_REQUIRED && !isNewest) throw e
                // One wrap that does not pass takes nothing from the others.
                rejected++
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
        val rows = versions.mapNotNull { version ->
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

    private suspend fun readResources(project: String?, before: List<TeamResourceView>): List<TeamResourceView> =
        listed(project).mapNotNull { row ->
            val ref = ResourceRef(row.id, project == null, row.version)
            val resource = try {
                openResource(ref, project)
            } catch (e: TeamCallException.Refused) {
                // One that is gone since the list was made, or everything is for who has just been taken out.
                if (!e.isNotThere) throw e
                null
            }
            resource?.asView(ref, project) ?: before.firstOrNull { it.id == row.id }
        }

    /** The newest version of each resource. One older than was seen before is asked for again once. */
    private suspend fun listed(project: String?): List<ResourceRow> {
        repeat(2) {
            val rows = api.resources(TeamPlace(team, project)).distinctBy { it.id }
            val isOlder = rows.any { row -> row.version < (saved.seen[seenName(project, row.id)]?.version ?: 0) }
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
        TeamResourceView(ref.id, ref.version, kind, name, summary, project, isWithdrawn(ref, project))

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

    /** Keeps the texts that can be opened from a page, and the versions the records go by. */
    private fun dropUnused() {
        val shown = (view.resources + view.projects.flatMap { it.resources }).mapTo(HashSet()) { resource ->
            objectName(resource.project, TeamChain.objectKey(RESOURCE, TeamIds.bytes(resource.id)), resource.version) to
                resourceFile(resource.project, resource.id, resource.version)
        }
        val names = shown.mapTo(HashSet()) { it.first }
        val files = shown.mapTo(HashSet()) { it.second }
        saved = saved.copy(
            resources = saved.resources.filterKeys { it in names },
            objects = saved.objects.filterKeys { it in used || it.substringBefore('/') in untouched },
        )
        for (file in store.names(account, team)) {
            if (file.startsWith(RESOURCE_FILES) && file !in files) store.delete(account, team, file)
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
        private val REPLACING_METHODS = 3..5
        private const val REQUEST_LIFETIME_MS = 48L * 60 * 60 * 1000
        private const val RETRY_MS = 5L * 60 * 1000
        private const val TEAM = "team"
        const val RESOURCE_FILES = "text-"

        /** Where the text of a resource is kept. */
        fun resourceFile(project: String?, id: String, version: Long): String = "$RESOURCE_FILES${project ?: TEAM}-$id-$version"

        private fun objectName(project: String?, key: String, version: Long) = "${project ?: TEAM}/$key/$version"

        private fun seenName(project: String?, id: String) = "${project ?: TEAM}/$id"

        private fun roleOf(state: ChainState, account: String): TeamRole = when {
            account !in state.members -> TeamRole.MEMBER
            state.owner == account -> TeamRole.OWNER
            TeamChain.manager(state, account) -> TeamRole.ADMIN
            else -> TeamRole.MEMBER
        }

        private fun kindOf(kind: Int) = if (kind == 1) TeamDeviceKind.COMPUTER else TeamDeviceKind.PHONE

        private fun CborValue.field(key: Int): CborValue? = (this as? CborMap)?.entries?.get(key)
    }
}
