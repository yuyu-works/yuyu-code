package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.GeneratedDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import java.io.IOException

/** What the signed records of a server's teams have to match. */
class TeamServer(internal val instance: ByteArray, internal val mode: Int, internal val receiptKeys: List<ByteArray>) {
    init {
        require(instance.size == 16 && mode in 1..2) { "Not a server with teams" }
    }

    companion object {
        /** Null for a server that can have no teams, as its id is not of the kind their records name. */
        fun of(discovery: InstanceDiscovery): TeamServer? {
            if (!TeamIds.isCanonical(discovery.instanceId)) return null
            val mode = if (discovery.mode == InstanceMode.HOSTED) 1 else 2
            return TeamServer(TeamIds.bytes(discovery.instanceId), mode, discovery.receiptKeys)
        }
    }
}

@Serializable
internal data class SavedHead(val seq: Long, val hash: String) {
    constructor(head: ChainHead) : this(head.seq, TeamSuite.hexEncode(head.hash))

    fun toHead() = ChainHead(seq, TeamSuite.hexDecode(hash))
}

/** The highest version of something that was seen, and what it went by. */
@Serializable
internal data class SavedPoint(val version: Long, val team: SavedHead, val project: SavedHead? = null)

/** What an opened object said, in base64. */
@Serializable
internal data class SavedObject(val digest: String, val content: String)

@Serializable
internal data class SavedResource(
    val digest: String,
    val kind: TeamResourceKind,
    val name: String,
    val summary: String? = null,
)

/** What this phone put in to compare digits with a device that waits. It is kept before it is sent. */
@Serializable
internal data class SavedCheck(
    /** In base64. The service takes it once. */
    val nonce: String,
    /** The digest of all that the device asked with when this began. No other request takes its place later. */
    val request: String,
)

/**
 * The invitation that this account came to a team with, while this phone is not in. It is kept before it is
 * taken up, and nobody can take it up with what is kept.
 */
@Serializable
internal data class SavedInvite(
    /** Whether it was taken up. When no answer to that came the server's lists say so later. */
    val isClaimed: Boolean = false,
    /** The account is not in the team yet. That takes somebody who manages it, when anybody could take the invitation up. */
    val isPending: Boolean = true,
    /** The name of who sent it. */
    val inviter: String? = null,
    /** Whether anybody could take it up. */
    val isOpen: Boolean = false,
    /** What was shown about the team before, when nothing could be checked then. */
    val facts: TeamFacts? = null,
    /** A record that the team has to have. */
    val anchor: SavedHead? = null,
    /** Only the reference from a declined request. This cannot be used to claim an invitation. */
    val retryId: String? = null,
) {
    val joinedBy: JoinedBy
        get() = when {
            anchor != null -> JoinedBy.APP_LINK
            isOpen -> JoinedBy.OPEN_INVITE
            else -> JoinedBy.WEB_LINK
        }
}

/** Something that did not pass, still to be told to whoever runs the server. */
@Serializable
internal data class SavedAlarm(val reason: String, val project: String? = null, val head: SavedHead? = null)

/** What is kept of a team next to its records and keys. */
@Serializable
internal data class SavedTeam(
    val format: Int = FORMAT,
    val position: Int = 0,
    val view: TeamView,
    /** People's names as last heard, by account. */
    val names: Map<String, String> = emptyMap(),
    val objects: Map<String, SavedObject> = emptyMap(),
    val resources: Map<String, SavedResource> = emptyMap(),
    val seen: Map<String, SavedPoint> = emptyMap(),
    val stops: List<TeamStop> = emptyList(),
    val alarms: List<SavedAlarm> = emptyList(),
    val readNotices: Set<String> = emptySet(),
    /** Requests that are over here, which the server has yet to hear. */
    val withdrawals: Set<String> = emptySet(),
    /** Where this phone compares digits with a device that waits, by request. */
    val checks: Map<String, SavedCheck> = emptyMap(),
    /** Requests that this phone can do nothing about any more, which the user has seen. */
    val dismissed: Set<String> = emptySet(),
    /**
     * Where the keys to what is there already have to be wrapped again, for somebody this phone let in:
     * the ids of projects, and [WHOLE_TEAM].
     */
    val unwrapped: Set<String> = emptySet(),
    /** Acknowledged generations for our approvals and partial project deliveries, by [handedName]. */
    val handed: Map<String, Set<Long>> = emptyMap(),
    /** Isolated conflicts, by scope, device and epoch. Never treated as receipts. */
    val conflicts: Map<String, Int> = emptyMap(),
    /** Local progress only. Old caches start by checking the verified history once. */
    val backfill: Map<String, ProjectBackfill> = emptyMap(),
    /** This phone was turned down, or has nothing to tell a scanned code by. Its next requests go by digits only. */
    val isDigitsOnly: Boolean = false,
    /** The devices that this phone was or asked to be, whose keys it has deleted. The records may still have one. */
    val lost: Set<String> = emptySet(),
    val invited: SavedInvite? = null,
    /** The keys and the content are being cleared, and [view] says what is left once they are gone. */
    val isClearing: Boolean = false,
    /** A request without a receipt only hides its scope until membership is checked again. */
    val leavingTeam: Boolean = false,
    val leavingProjects: Set<String> = emptySet(),
    /** A receipt is in, but local cleanup may still need to finish. */
    val clearingProject: String? = null,
    /** When the server last had no such team for this account while it was being put back from a backup. */
    val missingAtMs: Long? = null,
    /** Where the next ordinary refresh starts in the server's list. Never a grant of access. */
    val nextProject: String? = null,
    /** While the resource lists are incomplete, the projects whose lists have already come in. */
    val readResourceLists: Set<String> = emptySet(),
    /** The inbox part of the total, retained while only project content is refreshed. */
    val rejectedRequests: Int = 0,
    /** A request the service said it approved. Only the checked records can admit this device. */
    val approvedRequestId: String? = null,
) {
    fun encoded(): ByteArray = json.encodeToString(serializer(), this).toByteArray(Charsets.UTF_8)

    companion object {
        const val FORMAT = 1

        /** Stands for the team itself in [unwrapped]. */
        const val WHOLE_TEAM = "team"

        fun handedName(project: String?, device: String) = "${project ?: WHOLE_TEAM}/$device"

        private val json = Json { ignoreUnknownKeys = true }

        /** Reads what [encoded] wrote. What a later version of the app wrote is not to be touched. */
        fun decode(raw: ByteArray): SavedTeam = try {
            val kept = json.parseToJsonElement(raw.toString(Charsets.UTF_8))
            val format = (kept.jsonObject["format"] as? JsonPrimitive)?.intOrNull ?: FORMAT
            if (format > FORMAT) throw IOException("Written by a later version")
            json.decodeFromJsonElement(serializer(), kept)
        } catch (e: IllegalArgumentException) {
            // Serialization errors are of this kind too.
            throw IOException("Not what this app writes", e)
        }
    }
}

/** Something that passed and could not be opened for want of a key. */
internal class Unopened(val keys: Int, val atMs: Long, val isOlder: Boolean)

/** One team while the app runs. */
internal class TeamSession(val id: String, var saved: SavedTeam) {
    var leaveConfirmation: TeamLeave.Confirmation? = null
    var keys: TeamKeys = TeamKeys()
    var ledger: TeamLedger? = null
    val projects = LinkedHashMap<String, TeamLedger>()

    /** How many records of each are on the disk, by the name of the file. */
    val written = HashMap<String, Long>()

    /** What was kept has been read, or there was nothing. Until then nothing may be written over it. */
    var isOpen = false

    val unopened = HashMap<String, Unopened>()

    /** This phone's request to be let in, while there is one. */
    var request: OwnRequest? = null
        private set
    private var isRequestRead = false

    /** The devices to compare digits with, as the server last had them. */
    var offers: List<OfferedCheck> = emptyList()

    /** The [DeviceRequestAnswer.mark] of what the server last said about it and this phone went by. */
    var answered: List<String?>? = null

    /** What the user looked at and said is right about the team. */
    var confirmed: TeamFacts? = null

    /** The requests of all devices that waited when that was read last, by id. */
    var waiting: Set<String>? = null

    /** Until when this phone leaves it to others to change a key, by project or null for the team's. */
    val leftToOthers = HashMap<String?, Long>()

    /** What the server has been told while the app runs, so that it hears of each thing once. */
    val reported = HashSet<SavedAlarm>()

    /** The number of the reading that it had its last turn in. */
    var lastReading = 0L

    /** Elapsed time, including sleep. Only automatic reads wait. */
    var restoreCheckedAtMs: Long? = null

    /** A rate-limited departure can resume in this login. Never persist these as receipts. */
    var departure: DepartureProgress? = null

    /** The deadline on this run's elapsed clock, valid while saved.missingAtMs is set. */
    var restoreUntilMs = 0L
    var needsAbsenceCheck = false

    /** The server had fewer of its records than this phone when they were read last, so nothing can follow them. */
    var isBehind = false

    /** Why what is kept of the team cannot be read or written now. It passes once it can. */
    var trouble: TeamStop? = null

    /**
     * What was kept next to the records is damaged, and with it whether the team was stopped. Only
     * checking everything again ends that.
     */
    var isStateLost = false

    private var writtenState: SavedTeam? = null

    val device: GeneratedDevice? get() = keys.device

    /** Whether the account is not in the team yet, so that the server lets it see next to nothing of it. */
    val isGuest: Boolean get() = saved.invited?.isPending == true

    /** This phone's id in the team. */
    val deviceId: ByteArray? get() = keys.device?.let { TeamSuite.deviceId(it.keys()) }

    fun ledgerOf(project: String?): TeamLedger? = if (project == null) ledger else projects[project]

    /** Leaves out a project whose keys and files are gone. */
    fun drop(project: String) {
        projects.remove(project)
        written.remove(PROJECT_RECORDS + project)
        leftToOthers.remove(project)
        unopened.keys.removeAll { it.startsWith("$project/") }
        reported.removeAll { it.project == project }
        val requests = saved.view.waiting.filter { it.project == project }.map { it.request }.toSet()
        waiting = waiting?.minus(requests)
        fun <T> Map<String, T>.ofOthers() = filterKeys { !it.startsWith("$project/") }
        saved = saved.copy(
            objects = saved.objects.ofOthers(),
            resources = saved.resources.ofOthers(),
            seen = saved.seen.ofOthers(),
            stops = saved.stops.filter { it.project != project },
            alarms = saved.alarms.filter { it.project != project },
            checks = saved.checks - requests,
            dismissed = saved.dismissed - requests,
            handed = saved.handed.ofOthers(),
            conflicts = saved.conflicts.ofOthers(),
            backfill = saved.backfill - project,
            readResourceLists = saved.readResourceLists - project,
            unwrapped = saved.unwrapped - project,
            // A sync has already set the count from its fresh list, including any new projects.
            view = saved.view.withoutProjects(setOf(project), recount = saved.clearingProject == project),
        )
    }

    /** Reads this phone's request, which says where it was left. */
    fun readRequest(store: TeamStore, account: String) {
        if (isRequestRead) return
        val found = store.request(account, id)
        isRequestRead = true
        request = found
        // A decline is saved before its request is erased. Finish that step after an interruption.
        val last = saved.view.lastRequest
        if (found != null && last?.reason == RequestEnd.DECLINED && last.id == found.id) {
            dropRequest(store, account, keepDecline = true)
            return
        }
        val before = saved.view.request?.takeIf { it.id == found?.id }
        val owner = before?.checks?.firstOrNull { it.isOwner }?.account
        val shown = before?.takeIf { it.stage in SAID_ELSEWHERE } ?: found?.shown(account, owner)
        saved = saved.copy(view = saved.view.copy(request = shown))
    }

    /** Keeps the request before anything else is done about it. */
    fun keepRequest(store: TeamStore, account: String, request: OwnRequest) {
        if (request != this.request) store.saveRequest(account, id, request)
        isRequestRead = true
        this.request = request
    }

    fun dropRequest(store: TeamStore, account: String, keepDecline: Boolean = false) {
        // Once this phone is in, the keys of the request are its own.
        val lost = request?.deviceId.takeIf { keys.device == null }
        store.deleteRequest(account, id)
        forgetRequest()
        val previous = saved.view.lastRequest?.takeIf { keepDecline && it.reason == RequestEnd.DECLINED }
        saved = saved.copy(
            view = saved.view.copy(request = null, lastRequest = previous),
            approvedRequestId = null,
            lost = saved.lost + listOfNotNull(lost).map(TeamIds::text),
        )
    }

    private fun forgetRequest() {
        isRequestRead = true
        request = null
        offers = emptyList()
        answered = null
        confirmed = null
    }

    /** Takes over what [former] has of the request, for the same team read anew. */
    fun takeRequest(former: TeamSession) {
        request = former.request
        isRequestRead = former.isRequestRead
        offers = former.offers
        answered = former.answered
        confirmed = former.confirmed
    }

    /** Makes the keys of the request this phone's own in the team, once its approval counts. */
    fun enter(store: TeamStore, account: String, request: OwnRequest) {
        // The records come first, as the keys say how far these go.
        saveRecords(store, account)
        val entered = TeamKeys(device = request.device, head = ledger!!.head)
        store.saveKeys(account, id, entered)
        keys = entered
        dropRequest(store, account)
        saved = saved.copy(invited = null)
    }

    /** Reads the keys and the checked records, all of them or none. */
    fun open(store: TeamStore, account: String) {
        if (isOpen) return
        readRequest(store, account)
        val foundKeys = store.keys(account, id) ?: TeamKeys()
        val foundProjects = LinkedHashMap<String, TeamLedger>()
        val found = store.read(account, id, TEAM_RECORDS)?.let { restored(it, TEAM_RECORDS, null) }
        if (found != null) {
            for (name in store.names(account, id)) {
                val project = name.removePrefix(PROJECT_RECORDS).takeIf { it != name && TeamIds.isCanonical(it) } ?: continue
                foundProjects[project] = restored(store.read(account, id, name)!!, name, found)
            }
        }
        // The keys outlive the records, and know how far these went.
        foundKeys.head?.let { head -> if (found?.holds(head) != true) throw TeamStoreException("Checked records are missing") }
        keys = foundKeys
        ledger = found
        projects.clear()
        projects.putAll(foundProjects)
        written.clear()
        found?.let { written[TEAM_RECORDS] = it.size }
        for ((project, ledger) in foundProjects) written[PROJECT_RECORDS + project] = ledger.size
        isOpen = true
        // It was in, and what it was in with is gone.
        if (device == null && saved.view.standing == TeamStanding.APPROVED) saved = saved.copy(isDigitsOnly = true)
    }

    /**
     * Clears the keys and the content of the team, and leaves [left] of it. What that says about how it
     * ended is shown only once they are gone.
     */
    fun clear(store: TeamStore, account: String, left: SavedTeam) {
        val lost = saved.lost + listOfNotNull(deviceId, request?.deviceId).map(TeamIds::text)
        saved = left.copy(isClearing = true, lost = lost)
        leaveConfirmation?.discard()
        leaveConfirmation = null
        departure = null
        leftToOthers.clear()
        reported.clear()
        keys = TeamKeys()
        forgetRequest()
        waiting = null
        ledger = null
        projects.clear()
        written.clear()
        unopened.clear()
        isOpen = true
        isStateLost = false
        // A full disk may not take the note, and is no reason to keep the keys.
        val note = runCatching { saveState(store, account) }
        store.deleteKeys(account, id)
        note.getOrThrow()
        deleteFiles(store, account)
        saved = left.copy(isClearing = false, lost = lost)
        saveState(store, account)
    }

    /** Has a team that this phone is not in read from its first record again. */
    fun forgetRecords(store: TeamStore, account: String) {
        check(device == null) { "The records of a team this phone is in stay" }
        ledger = null
        projects.clear()
        written.clear()
        deleteFiles(store, account)
        saved = saved.copy(stops = emptyList())
    }

    private fun deleteFiles(store: TeamStore, account: String) {
        for (name in store.names(account, id)) if (name != STATE) store.delete(account, id, name)
    }

    private fun restored(raw: ByteArray, name: String, team: TeamLedger?): TeamLedger = try {
        TeamLedger.restored(raw, team)
    } catch (e: IOException) {
        throw TeamStoreException("Could not read $name", e)
    } catch (e: TeamCryptoException) {
        throw TeamStoreException("Could not read $name", e)
    }

    /** Keeps the checked records that [former] has of a project when not all of them were read again. */
    fun keepRecords(former: TeamSession, project: String) {
        val known = former.projects[project] ?: return
        if (known.size <= (projects[project]?.size ?: 0)) return
        projects[project] = restored(known.encoded(), PROJECT_RECORDS + project, ledger)
    }

    private fun saveRecords(store: TeamStore, account: String) {
        check(isOpen) { "What is kept has not been read" }
        fun save(name: String, ledger: TeamLedger) {
            if (written[name] == ledger.size) return
            store.write(account, id, name, ledger.encoded())
            written[name] = ledger.size
        }
        ledger?.let { save(TEAM_RECORDS, it) }
        for ((project, ledger) in projects) save(PROJECT_RECORDS + project, ledger)
    }

    /** Writes the records first and then what goes by them. */
    fun save(store: TeamStore, account: String) {
        saveRecords(store, account)
        if (keys.device != null) {
            // Only a phone with an identity here has something to lose when the records are gone.
            if (keys.head != ledger?.head) {
                val upToNow = keys.upTo(ledger?.head)
                store.saveKeys(account, id, upToNow)
                keys = upToNow
            }
            // What let it in is of no more use.
            if (request != null) dropRequest(store, account)
        }
        saveState(store, account)
    }

    fun saveState(store: TeamStore, account: String) {
        check(isOpen) { "What is kept has not been read" }
        val state = saved
        if (state == writtenState) return
        store.write(account, id, STATE, state.encoded())
        writtenState = state
    }

    companion object {
        const val STATE = "state"
        const val TEAM_RECORDS = "records"
        const val PROJECT_RECORDS = "records-"

        /** What the request itself does not say, as it came from the server or the records. */
        private val SAID_ELSEWHERE = setOf(RequestStage.CONFIRMING, RequestStage.TIMED_OUT)

        /** Null when nothing is kept of the team. */
        fun read(store: TeamStore, account: String, team: String): TeamSession? {
            val raw = store.read(account, team, STATE) ?: return null
            return try {
                TeamSession(team, SavedTeam.decode(raw))
            } catch (e: IOException) {
                throw TeamStoreException("Could not read $STATE", e)
            }
        }

        fun scope(server: TeamServer, team: String, project: String? = null) =
            Scope(server.instance, TeamIds.bytes(team), project?.let(TeamIds::bytes))
    }
}

/** Why a team is stopped, thrown where the check fails. */
internal class TeamStopException(
    val reason: String,
    val project: String? = null,
    /** Whether whoever runs the server should hear about it. */
    val isAlarm: Boolean = true,
    val isAnotherRecord: Boolean = false,
    val head: ChainHead? = null,
) : Exception("A team did not pass: $reason") {
    /** Something is named that the server did not give, which proves nothing yet. */
    val isShortage: Boolean get() = reason == ProtocolReason.SYNC_REQUIRED.code

    constructor(e: TeamCryptoException, project: String?, ledger: TeamLedger?, isAnotherRecord: Boolean) : this(
        reason = e.reason.code,
        project = project,
        // What the server did not give yet is no proof of anything.
        isAlarm = e.reason != ProtocolReason.SYNC_REQUIRED,
        isAnotherRecord = isAnotherRecord,
        head = ledger?.head,
    )
}
