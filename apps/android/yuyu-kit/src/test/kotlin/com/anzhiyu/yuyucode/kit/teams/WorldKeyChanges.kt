package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.ProjectAnchor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommit
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommitCodec
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.util.UUID

/** Somebody or some device is out by the server's word, and a device in the team has yet to sign that with a new key. */
internal class WorldTask(
    val reason: String,
    /** Null when it is about the whole team. */
    val project: WorldProject?,
    val person: Person?,
    val device: Gear?,
    val atMs: Long,
) {
    val id: String = UUID.randomUUID().toString()
}

/** How the records number the reasons why somebody is out, of the team and of a project. */
private val OUT_OF_TEAM = mapOf("member_removed" to 1, "member_suspended" to 2, "account_disabled" to 3, "account_erased" to 4)
private val OUT_OF_PROJECT =
    mapOf("project_member_removed" to 1, "member_removed" to 2, "member_suspended" to 2, "account_disabled" to 3, "account_erased" to 4)

internal fun WorldTeam.demand(reason: String, project: WorldProject? = null, person: Person? = null, device: Gear? = null): WorldTask =
    WorldTask(reason, project, person, device, world.now).also(tasks::add)

internal fun WorldTeam.isRekeying(project: WorldProject? = null): Boolean = tasks.any { it.project === project }

/** Has the server let somebody go, from the team or from [project] alone, as it does from a browser: without a record. */
internal fun WorldTeam.letGo(person: Person, reason: String = "member_removed", project: WorldProject? = null) {
    if (project != null) {
        project.people.remove(person.account)
        demand("project_member_removed", project, person)
        return
    }
    people.remove(person.account)
    demand(reason, person = person)
    for (other in projects.values) if (other.people.remove(person.account) != null) demand(reason, other, person)
}

/** The same with a device. */
internal fun WorldTeam.shutOut(gear: Gear): WorldTask = demand("device_revoked", device = gear)

/** What waits, as far as [person] may know it. Whoever owns the team also hears of projects that nobody is in. */
internal fun WorldTeam.readTasks(person: Person): AccountHttpResponse = TeamWorld.answer {
    putJsonArray("tasks") {
        for (task in tasks) {
            val project = task.project
            if (project != null && person.account !in project.people && (person !== owner.person || project.people.isNotEmpty())) continue
            addJsonObject {
                put("id", task.id)
                project?.let { put("projectId", it.id) }
                put("reason", task.reason)
                // Whose device it is comes along when it is about the whole team.
                (task.person ?: task.device?.person?.takeIf { project == null })?.let { put("targetAccountId", it.account) }
                task.device?.let { put("targetDeviceId", TeamIds.text(it.id)) }
                val anchors = if (project == null) anchors(setOfNotNull(task.person?.hex), setOfNotNull(task.device?.hex)) else emptyList()
                if (anchors.isNotEmpty()) putAnchors("projectAnchors", anchors.map(anchorsAre))
                put("createdAt", TeamWorld.timeOf(task.atMs))
            }
        }
    }
}

private fun JsonObjectBuilder.putAnchors(key: String, anchors: List<ProjectAnchor>) = putJsonArray(key) {
    for (anchor in anchors) addJsonObject {
        put("projectId", TeamIds.text(anchor.project))
        put("seq", anchor.head.seq)
        put("hash", TeamBytes.encode(anchor.head.hash))
    }
}

/** The last record of each project in which one of [devices], or any device of [people], signed something. */
private fun WorldTeam.anchors(people: Set<String>, devices: Set<String>): List<ProjectAnchor> {
    val signers = records.state.devices.filter { (id, device) -> id in devices || (device.kind <= 2 && device.account in people) }.keys
    return projects.values.map { it.records }
        .filter { project -> project.rows.any { TeamSuite.hexEncode(TeamCommitCodec.parseCommit(it.record.body).signer) in signers } }
        .map { ProjectAnchor(it.scope.project!!, it.state.head!!) }
        .sortedWith { a, b -> TeamSuite.compareUnsigned(a.project, b.project) }
}

internal fun WorldTeam.readAnchors(person: Person, body: JsonObject): AccountHttpResponse = checked {
    if (isRestoring) no(409, "restore_replay_mode")
    val devices = body.getValue("deviceIds").jsonArray.mapTo(HashSet()) { TeamIds.hex(it.jsonPrimitive.content) }
    if (devices.isEmpty() || devices.any { records.state.devices[it]?.account != person.hex }) no(403, "forbidden")
    TeamWorld.answer { putAnchors("anchors", anchors(emptySet(), devices).map(anchorsAre)) }
}

/** Takes a record by which somebody or some device leaves, or that changes nothing but the key. */
internal fun WorldTeam.append(person: Person, projectId: String?, body: JsonObject): AccountHttpResponse = checked {
    if (isRestoring) no(409, "restore_replay_mode")
    val project = projectId?.let { id -> projects[id]?.takeIf { person.account in it.people } ?: no(404, "not_found") }
    val scope = project?.records ?: records
    val record = body.record("commit")!!
    val commit = TeamCommitCodec.parseCommit(record.body)
    val head = scope.state.head!!
    if (commit.seq != head.seq + 1 || !commit.previous.contentEquals(head.hash)) no(409, "chain_conflict")
    if (project != null && commit.teamHead != records.state.head) no(409, "chain_conflict")

    val left = commit.ops.filterIsInstance<TeamOperation.MemberRemove>().mapTo(HashSet()) { TeamSuite.hexEncode(it.account) }
    val revoked = commit.ops.filterIsInstance<TeamOperation.DeviceRevoke>().mapTo(HashSet()) { TeamSuite.hexEncode(it.device) }
    if (left.isEmpty() && revoked.isEmpty()) {
        if (commit.anchors.isNotEmpty()) wrong("the last records of projects where nobody leaves")
    } else if (commit.anchors != anchors(left, revoked)) {
        no(409, "chain_conflict")
    }
    val by = gear[TeamSuite.hexEncode(commit.signer)]
    if (by == null || by.person !== person || isRevoked(by) || tasks.any { it.project == null && it.device === by }) no(403, "commit_forbidden")

    val open = tasks.filter { it.project === project }
    val named = commit.events.map { event -> open.firstOrNull { TeamIds.bytes(it.id).contentEquals(event) } ?: no(409, "chain_conflict") }
    if (named.isEmpty()) {
        if (open.isNotEmpty()) no(409, "rekey_pending")
        val isForOneself = revoked.all { records.state.devices.getValue(it).account == person.hex }
        if (left.isNotEmpty() || !isForOneself || project != null && commit.ops.size > 1) wrong("somebody or something else that leaves by this record alone")
        if (commit.ops.size == 1 && rotations.add(world.now) && rotations.count { it > world.now - Asking.HOUR_MS } > 6) throw No(TeamWorld.tooMany())
    } else {
        requireAsked(commit, project, named)
    }
    take(scope, record, body.keys("envelopes"))
    if (named.any { !isDone(it) }) wrong("the name of something that this record does not do")
    if (!forgetsWhatIsDone) tasks.removeAll { it.project === project && isDone(it) }
    for (device in revoked) {
        for (other in projects.values.filter { it.records.state.recipients.any { id -> TeamSuite.hexEncode(id) == device } }) {
            demand("device_revoked", other, device = gear.getValue(device))
        }
        for (place in listOf(records) + projects.values.map { it.records }) place.envelopes.keys.removeAll { it.second == device }
    }
    TeamWorld.answer { put("seq", scope.state.head!!.seq) }
}

/** A record that names tasks does what these ask for and nothing else, and changes the key at its end. */
private fun WorldTeam.requireAsked(commit: TeamCommit, project: WorldProject?, named: List<WorldTask>) {
    val reasons = if (project == null) OUT_OF_TEAM else OUT_OF_PROJECT
    fun isOut(account: ByteArray, reason: Int) = named.any { it.person?.id.contentEquals(account) && reasons[it.reason] == reason }
    for ((index, step) in commit.ops.withIndex()) {
        val isAsked = when (step) {
            is TeamOperation.MemberRemove -> isOut(step.account, step.reason)
            is TeamOperation.ProjectRevokeMember -> isOut(step.account, step.reason)
            is TeamOperation.DeviceRevoke -> {
                val account = records.state.devices.getValue(TeamSuite.hexEncode(step.device)).account
                val reason = if (named.any { it.person?.hex == account }) 2 else 1
                step.reason == reason && named.any { it.person?.hex == account || it.device?.id.contentEquals(step.device) }
            }
            is TeamOperation.ProjectRecoveryRevoke -> true
            is TeamOperation.TeamRotate, is TeamOperation.ProjectRotate -> index == commit.ops.lastIndex
            else -> false
        }
        if (!isAsked) wrong("a step that nobody asked for: $step")
    }
}

/** Whether the records have by now what a task asks for, as far as they show that. */
private fun WorldTeam.isDone(task: WorldTask): Boolean {
    val state = (task.project?.records ?: records).state
    return task.person?.hex !in state.members && state.recipients.none { it.contentEquals(task.device?.id) }
}

/** Shuts out a device of [person] at once. The records have it once somebody in the team has signed that. */
internal fun WorldTeam.shutOut(person: Person, device: String, confirmed: String?): AccountHttpResponse = checked {
    if (isRestoring) no(409, "restore_replay_mode")
    val found = gear[TeamIds.hex(device)]?.takeIf { it.person === person } ?: no(404, "not_found")
    if (person === owner.person) no(403, "owner_device")
    if (world.isSignInOld) no(403, "reauth_required")
    if (isRevoked(found)) no(409, "team_conflict")
    fun isOut(gear: Gear) = isRevoked(gear) || tasks.any { it.project == null && it.device === gear }
    if (!isOut(found)) {
        val isLast = gear.values.none { it !== found && it.person === person && it.hex in records.state.devices && !isOut(it) }
        if (isLast && confirmed != "last_device") no(409, "last_device")
        shutOut(found)
    }
    TeamWorld.answer {
        put("deviceId", device)
        put("revoked", true)
        put("rekeyPending", true)
    }
}

/** Has [by], who leads the project, keep a code for it on paper. */
internal fun WorldProject.keepCode(by: Gear) {
    val code = TeamSuite.generateDevice()
    val state = records.state
    val id = TeamSuite.hexEncode(TeamSuite.deviceId(code.keys()))
    val next = state.copy(devices = state.devices + (id to Gear(by.person, kind = 4, keys = code).entry(records.seq)))
    val step = TeamCbor.fields(CborUint(24), CborBytes(code.sign), CborBytes(code.kem), CborBytes(by.person.id))
    records.record(by, listOf(step, records.rotation(next)))
}
