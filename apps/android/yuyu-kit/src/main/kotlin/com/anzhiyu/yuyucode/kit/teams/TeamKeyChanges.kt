package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.ProjectAnchor
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamWriter
import com.anzhiyu.yuyucode.kit.teamcrypto.WrittenRecord

/**
 * Signs that somebody or some device is out of one team, with a new key for who stays. What the server
 * did already any device in the team can sign, and a device of this account goes when the user says so.
 * Everything is read anew before that.
 */
internal class TeamKeyChanges(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val sync: TeamSync,
    private val nowMs: () -> Long,
    private val log: (String) -> Unit,
    /** Reads the records of the team up to now, or those of a project in it. */
    private val readOn: suspend (project: String?) -> Unit,
) {
    private val team = session.id
    private val login = api.currentLogin
    private val me = TeamIds.hex(account)
    private val state get() = session.ledger!!.state!!

    private fun stuck(trouble: TeamTrouble): Nothing = throw TeamTroubleException(trouble)

    /** Whether some key has to change that is not left to others for now. The ones of projects come after that of the team. */
    val hasTurn: Boolean
        get() = if (session.saved.view.rekeyingSinceMs != null) !isLeftToOthers(null) else projects().isNotEmpty()

    /** The projects whose keys this phone has to change. */
    private fun projects(): List<String> =
        session.saved.view.projects.filter { it.rekeyingSinceMs != null && !isLeftToOthers(it.id) }.map { it.id }

    private fun isLeftToOthers(project: String?): Boolean = session.leftToOthers[project]?.let { nowMs() < it } == true

    /** Signs all that waits, first for the team and then for its projects, none of which holds up another one. */
    suspend fun run() {
        val done = HashSet<String>()
        orLeave(null) { while (changeTeam(done)) Unit }
        for (project in projects()) orLater { orLeave(project) { signing { changeProject(project) } } }
    }

    /** Signs the next of what waits for the team and is not among [done]. False when nothing is left. */
    private suspend fun changeTeam(done: MutableSet<String>): Boolean {
        var isFiled = false
        signing {
            readOn(null)
            val next = tasks(null).firstOrNull { it.id !in done } ?: return@signing
            file(null, recordOf(next), TeamApi.ChainAction.COMPLETE_TASKS)
            isFiled = done.add(next.id)
        }
        return isFiled
    }

    private fun recordOf(task: KeyTask): WrittenRecord {
        val events = listOf(TeamIds.bytes(task.id))
        val outOfTeam = task.reason?.inTeam
        val isDevice = task.reason == KeyReason.DEVICE_REVOKED
        return when {
            outOfTeam != null && task.account != null && TeamIds.hex(task.account) in state.members ->
                writer(null).removeMember(TeamIds.bytes(task.account), outOfTeam, events, checked(task.anchors))
            isDevice && task.device != null && state.devices[TeamIds.hex(task.device)]?.revoked == false ->
                writer(null).revokeDevice(TeamIds.bytes(task.device), events, checked(task.anchors))
            // The records have that already, or nobody is out.
            else -> writer(null).changeKey(events)
        }
    }

    /** Signs all that waits for [project] in one record. */
    private suspend fun changeProject(project: String) {
        readOn(null)
        readOn(project)
        val waiting = tasks(project).take(MAX_TASKS)
        val scope = scopeOf(project)
        if (waiting.isEmpty()) return
        val leaving = waiting.mapNotNull { task ->
            val person = task.account?.let(TeamIds::hex)?.takeIf { it in scope.members } ?: return@mapNotNull null
            task.reason?.inProject?.let { person to it }
        }
        val record = writer(project).removeFromProject(leaving.toMap(), waiting.map { TeamIds.bytes(it.id) })
        file(project, record, TeamApi.ChainAction.COMPLETE_TASKS)
    }

    /**
     * Changes a key that came to this phone as something that does not work. One that came all right since stays,
     * and so does one that is still to come.
     */
    suspend fun renew(project: String?) {
        var isWaiting = false
        signing {
            readOn(null)
            if (project != null) readOn(project)
            if (sync.takeKeys(project) != TeamAccess.BROKEN) return@signing
            // What waits brings a new key as well.
            isWaiting = tasks(project).isNotEmpty()
            if (!isWaiting) file(project, writer(project).changeKey(), TeamApi.ChainAction.ROTATE)
        }
        if (!isWaiting) return
        session.leftToOthers.clear()
        run()
    }

    /** Takes out [device] of this account, which can be this phone itself. */
    suspend fun revoke(device: String) = signing {
        readOn(null)
        val found = state.devices[TeamIds.hex(device)] ?: stuck(TeamTrouble.GONE)
        if (found.account != me) stuck(TeamTrouble.NOT_ALLOWED)
        if (found.revoked) return@signing
        val anchors = checked(api.anchors(team, device))
        file(null, writer(null).revokeDevice(TeamIds.bytes(device), anchors = anchors), TeamApi.ChainAction.REVOKE_DEVICE)
    }

    /** What waits for the team or for [project]. */
    private suspend fun tasks(project: String?): List<KeyTask> {
        val all = sync.readTasks().filter { it.project == null || it.project == project }
        // Whoever signs makes the next key, which nobody has who is on the way out.
        if (all.any(::isAboutThisPhone)) stuck(TeamTrouble.NOT_ALLOWED)
        return all.filter { it.project == project && it.reason != null }
    }

    private fun isAboutThisPhone(task: KeyTask): Boolean =
        if (task.device != null) TeamIds.bytes(task.device).contentEquals(session.deviceId) else task.account == account

    /**
     * The last records of projects that a record is to name. What somebody signed after them does not count any
     * more, so nothing more is taken from a team whose server names another one than this phone has.
     */
    private fun checked(anchors: List<ProjectAnchor>): List<ProjectAnchor> {
        for (anchor in anchors) {
            val project = TeamIds.text(anchor.project)
            val known = session.projects[project]?.head ?: continue
            if (anchor.head.seq > known.seq || anchor.head == known) continue
            if (session.saved.stops.any { it.project == project }) stuck(TeamTrouble.STOPPED)
            throw TeamStopException(ProtocolReason.CHAIN_CONFLICT.code, isAnotherRecord = true, head = session.ledger!!.head)
        }
        return anchors
    }

    private fun scopeOf(project: String?): ChainState = session.ledgerOf(project)!!.state!!

    private fun writer(project: String?) =
        TeamWriter(scopeOf(project), state.takeIf { project != null }, session.device!!, timeS = nowMs() / 1000)

    private suspend fun file(project: String?, written: WrittenRecord, action: TeamApi.ChainAction) = try {
        api.append(TeamPlace(team, project), written, action, login ?: throw TeamCallException.SignInNeeded())
    } catch (e: TeamCallException.Refused) {
        if (e.status == 403) stuck(TeamTrouble.NOT_ALLOWED)
        throw e
    }

    /** Runs [block] about the key of [project], or of the team. What does not go through there is left to others for a while. */
    private suspend fun orLeave(project: String?, block: suspend () -> Unit) = try {
        block()
    } catch (e: Exception) {
        val isRefused = when (e) {
            is TeamCallException.Refused -> !e.isTooOften && e.code != TeamCallException.RESTORING
            is TeamTroubleException -> e.trouble == TeamTrouble.NOT_ALLOWED
            else -> e is TeamCryptoException
        }
        if (isRefused) session.leftToOthers[project] = nowMs() + LEFT_MS
        throw e
    }

    /** Runs [block] for one project, and leaves that for another time when nothing comes of it. */
    private suspend fun orLater(block: suspend () -> Unit) = try {
        block()
    } catch (e: Exception) {
        if (e !is TeamCallException.Refused && e !is TeamTroubleException && e !is TeamCryptoException) throw e
        log("The key of a project was not changed: ${e.message}")
    }

    private companion object {
        /** A record takes 64 steps, and two of them can be the code kept for the project and the new key. */
        const val MAX_TASKS = 62
        const val LEFT_MS = 10 * 60_000L
    }
}
