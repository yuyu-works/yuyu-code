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
    /** How it ended, while its keys and content are being cleared. */
    val clearing: TeamEnding? = null,
    /** When the server last had no such team for this account while it was being put back from a backup. */
    val missingAtMs: Long? = null,
) {
    fun encoded(): ByteArray = json.encodeToString(serializer(), this).toByteArray(Charsets.UTF_8)

    companion object {
        const val FORMAT = 1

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
    var keys: TeamKeys = TeamKeys()
    var ledger: TeamLedger? = null
    val projects = LinkedHashMap<String, TeamLedger>()

    /** How many records of each are on the disk, by the name of the file. */
    val written = HashMap<String, Long>()

    /** What was kept has been read, or there was nothing. Until then nothing may be written over it. */
    var isOpen = false

    val unopened = HashMap<String, Unopened>()

    /** What the server has been told while the app runs, so that it hears of each thing once. */
    val reported = HashSet<SavedAlarm>()

    /** The number of the reading that it had its last turn in. */
    var lastReading = 0L

    /** Why what is kept of the team cannot be read or written now. It passes once it can. */
    var trouble: TeamStop? = null

    /**
     * What was kept next to the records is damaged, and with it whether the team was stopped. Only
     * checking everything again ends that.
     */
    var isStateLost = false

    val device: GeneratedDevice? get() = keys.device

    /** This phone's id in the team. */
    val deviceId: ByteArray? get() = keys.device?.let { TeamSuite.deviceId(it.keys()) }

    fun ledgerOf(project: String?): TeamLedger? = if (project == null) ledger else projects[project]

    /** Leaves out a project whose keys and files are gone. */
    fun drop(project: String) {
        projects.remove(project)
        written.remove(PROJECT_RECORDS + project)
        fun <T> Map<String, T>.ofOthers() = filterKeys { !it.startsWith("$project/") }
        saved = saved.copy(
            objects = saved.objects.ofOthers(),
            resources = saved.resources.ofOthers(),
            seen = saved.seen.ofOthers(),
            stops = saved.stops.filter { it.project != project },
            view = saved.view.copy(
                projects = saved.view.projects.filter { it.id != project },
                resources = saved.view.resources.filter { it.project != project },
            ),
        )
    }

    /** Reads the keys and the checked records, all of them or none. */
    fun open(store: TeamStore, account: String) {
        if (isOpen) return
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

    /** Writes the records first and then what goes by them. */
    fun save(store: TeamStore, account: String) {
        check(isOpen) { "What is kept has not been read" }
        fun save(name: String, ledger: TeamLedger) {
            if (written[name] == ledger.size) return
            store.write(account, id, name, ledger.encoded())
            written[name] = ledger.size
        }
        ledger?.let { save(TEAM_RECORDS, it) }
        for ((project, ledger) in projects) save(PROJECT_RECORDS + project, ledger)
        // Only a phone with an identity here has something to lose when the records are gone.
        if (keys.device != null && keys.head != ledger?.head) {
            val upToNow = keys.upTo(ledger?.head)
            store.saveKeys(account, id, upToNow)
            keys = upToNow
        }
        saveState(store, account)
    }

    fun saveState(store: TeamStore, account: String) {
        check(isOpen) { "What is kept has not been read" }
        store.write(account, id, STATE, saved.encoded())
    }

    companion object {
        const val STATE = "state"
        const val TEAM_RECORDS = "records"
        const val PROJECT_RECORDS = "records-"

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
