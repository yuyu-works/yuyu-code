package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.teamcrypto.CborMap
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.EnvelopeContext
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommit
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCommitCodec
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamEnvelope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamObject
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.util.UUID

/** An invitation to a team, for [target] alone or for whoever takes it up first. */
internal class WorldInvite(
    val id: String,
    val inviter: Person,
    val project: WorldProject?,
    val untilMs: Long,
    val target: Person? = null,
) {
    /** What it is taken up with. */
    val token: String = webSafe(TeamSuite.randomBytes(32))

    /** What the links for the app bring as well. The server never hears of it. */
    val secret: ByteArray = TeamSuite.randomBytes(16)
    var claimedBy: Person? = null
    var isConfirmed = false
    var isRevoked = false

    fun isOpen(now: Long) = !isConfirmed && !isRevoked && untilMs > now
}

/** A refusal from the middle of a check. */
internal class No(val answer: AccountHttpResponse) : Exception()

internal fun no(status: Int, code: String): Nothing = throw No(TeamWorld.refusal(status, code))

/** What an honest client never sends fails the test there and then. */
internal fun wrong(what: String): Nothing = throw AssertionError("This must not be sent: $what")

internal inline fun checked(block: () -> AccountHttpResponse): AccountHttpResponse = try {
    block()
} catch (e: No) {
    e.answer
} catch (e: TeamCryptoException) {
    wrong("a record that nobody takes (${e.reason})")
}

internal fun JsonObject.record(key: String): SignedRecord? = this[key]?.jsonObject?.let { SignedRecord(bytes(it, "body"), bytes(it, "signature")) }

/** The keys a request brings, by device and for those that have one by generation. */
internal fun JsonObject.keys(key: String): List<Triple<Long?, String, ByteArray>> = this[key]?.jsonArray.orEmpty().map {
    val row = it.jsonObject
    Triple(row["epoch"]?.jsonPrimitive?.long, TeamIds.hex(row.getValue("deviceId").jsonPrimitive.content), bytes(row, "envelope"))
}

/** Takes what a device puts in to compare digits, or as the answer to a code. */
internal fun WorldTeam.putIn(person: Person, asking: Asking, body: JsonObject): AccountHttpResponse = checked {
    val by = gear[TeamIds.hex(body.getValue("approverDeviceId").jsonPrimitive.content)]
    val nonce = bytes(body, "nonce")
    if (asking.status(world.now) != "pending" || asking.revealed != null) no(409, "team_conflict")
    if (by == null || by.person !== person || isRevoked(by)) no(403, "forbidden")
    requireApprover(person, asking.gear.person)
    val before = asking.checks.firstOrNull { it.by === by }
    if (before != null && (!before.nonce.contentEquals(nonce) || before.untilMs <= world.now)) no(409, "team_conflict")
    if (before == null) check(asking.id, by, nonce)
    TeamWorld.answer { put("expiresAt", TeamWorld.timeOf(asking.checks.first { it.by === by }.untilMs)) }
}

/** Passes who may let in a device of [applicant], as the server knows it. */
private fun WorldTeam.requireApprover(person: Person, applicant: Person) {
    if (person === applicant) return
    val hasDevice = gear.values.any { it.person === applicant && it.hex in records.state.devices && !isRevoked(it) }
    val isInvited = invites.values.any { it.target == null && it.claimedBy === applicant && it.isOpen(world.now) }
    if (!manages(person) || applicant === owner.person || hasDevice || !(applicant.account in people || isInvited)) no(403, "forbidden")
}

/** Parses a record that follows the last one of [scope], which is signed by a device of [person]. */
private fun WorldTeam.next(scope: WorldRecords, record: SignedRecord, person: Person, team: ChainState? = null): TeamCommit {
    val commit = TeamCommitCodec.parseCommit(record.body)
    val head = scope.state.head!!
    if (commit.seq != head.seq + 1 || !commit.previous.contentEquals(head.hash)) no(409, "chain_conflict")
    if (team != null && commit.teamHead != team.head) no(409, "chain_conflict")
    if (commit.events.isNotEmpty() || commit.anchors.isNotEmpty()) wrong("reasons for letting somebody in")
    if (gear[TeamSuite.hexEncode(commit.signer)]?.person !== person) no(403, "commit_forbidden")
    return commit
}

/** Finds the one device that [commit] lets in, which has to be the one of the request and let in the right way. */
private fun WorldTeam.requireDevice(commit: TeamCommit, person: Person, asking: Asking) {
    val step = commit.ops.filterIsInstance<TeamOperation.DeviceAdd>().singleOrNull() ?: wrong("no device, or several")
    val asked = asking.enrollment
    val isAsked = step.kind == asked.kind && step.account.contentEquals(asked.account) && step.request.contentEquals(asked.request) &&
        step.keys.sign.contentEquals(asked.sign) && step.keys.kem.contentEquals(asked.kem)
    if (!isAsked) wrong("another device than the one that asked")
    val isOwn = asking.gear.person === person
    if (gear.values.count { it.person === asking.gear.person && it.hex in records.state.devices && !isRevoked(it) } >= 20) no(409, "quota_exceeded")
    when (step.method) {
        1 -> if (!isOwn) no(403, "commit_forbidden")
        2, 4 -> {
            if (isOwn != (step.method == 2) || !(isOwn || manages(person))) no(403, "commit_forbidden")
            val check = asking.checks.firstOrNull { it.by.id.contentEquals(commit.signer) }
            if (asking.revealed == null || check == null || check.untilMs <= world.now) no(409, "team_conflict")
        }
        else -> no(403, "commit_forbidden")
    }
}

/** Files a record with the keys it brings, sealed for exactly those who get them. */
internal fun WorldTeam.take(scope: WorldRecords, record: SignedRecord, sealed: List<Triple<Long?, String, ByteArray>>) {
    val before = scope.state.epoch
    val after = scope.add(record)
    if (after.epoch == before) return if (sealed.isEmpty()) Unit else wrong("keys that no record brings")
    val envelopes = sealed.associate { it.second to it.third }
    TeamChain.checkEnvelopes(after, envelopes)
    // Everybody here who has private keys can open what is sealed for them, and gets the same.
    val readers = gear.values.filter { it.hex in envelopes && it.keys.secret.any { byte -> byte != 0.toByte() } }
    for (reader in readers) scope.keys[after.epoch] = open(scope, after.epoch, reader, envelopes.getValue(reader.hex))
    if (readers.isEmpty()) wrong("a key that nobody here can open")
    for ((device, envelope) in envelopes) scope.envelopes[after.epoch to device] = envelope
}

private fun open(scope: WorldRecords, epoch: Long, reader: Gear, sealed: ByteArray): ByteArray {
    val check = scope.rows.asReversed().firstNotNullOf { row ->
        TeamCommitCodec.parseCommit(row.record.body).ops.firstNotNullOfOrNull { op ->
            when {
                op is TeamOperation.TeamRotate && op.epoch == epoch -> op.check
                op is TeamOperation.ProjectRotate && op.epoch == epoch -> op.check
                else -> null
            }
        }
    }
    return TeamEnvelope.openEnvelope(EnvelopeContext(scope.scope, epoch, reader.id, check), reader.keys.secret, sealed)
}

/** Takes the record that lets in a device of somebody who is a member already. */
internal fun WorldTeam.letIn(person: Person, asking: Asking, body: JsonObject): AccountHttpResponse = checked {
    if (isRekeying()) no(409, "rekey_pending")
    if (asking.status(world.now) != "pending") no(409, "team_conflict")
    if (asking.gear.person.account !in people) no(403, "commit_forbidden")
    val record = body.record("teamCommit")!!
    val commit = next(records, record, person)
    requireDevice(commit, person, asking)
    take(records, record, body.keys("teamEnvelopes"))
    gear[asking.gear.hex] = asking.gear
    keep(records, null, person, TeamSuite.hexEncode(commit.signer), body.keys("backfillEnvelopes"))
    asking.outcome = "approved"
    asking.approvedBy = gear.getValue(TeamSuite.hexEncode(commit.signer))
    TeamWorld.answer { put("teamSeq", records.state.head!!.seq) }
}

/** Lets in who took up an invitation for anybody, and into its project as well. */
internal fun WorldTeam.confirm(person: Person, invite: String, body: JsonObject): AccountHttpResponse = checked {
    if (!manages(person)) no(403, "forbidden")
    val found = invites[invite]?.takeIf { it.target == null && it.isOpen(world.now) } ?: no(404, "not_found")
    val joining = found.claimedBy?.takeIf { it.account == body.getValue("accountId").jsonPrimitive.content } ?: no(404, "not_found")
    val project = found.project
    if (project != null && !TeamChain.lead(project.records.state, records.state, person.hex)) no(404, "not_found")
    val record = body.record("teamCommit")!!
    val granted = body.record("projectCommit")
    if (project == null && granted != null) no(400, "invalid_request")
    if (isRekeying() || (project != null && isRekeying(project))) no(409, "rekey_pending")
    if (project != null && granted == null) no(400, "invalid_commit")
    val commit = next(records, record, person)
    if (commit.ops.none { it is TeamOperation.MemberAdd } || commit.ops.none { it is TeamOperation.TeamRotate }) no(400, "invalid_commit")
    val request = commit.ops.filterIsInstance<TeamOperation.DeviceAdd>().single().request!!
    val asking = requests.getValue(TeamIds.text(request))
    if (asking.status(world.now) != "pending") no(409, "team_conflict")
    requireDevice(commit, person, asking)
    if (granted != null) {
        val after = TeamChain.apply(records.state, record)
        val step = next(project!!.records, granted, person, after).ops
        val isGrant = step.size == 2 && (step[0] as? TeamOperation.ProjectRole)?.let { it.role == 2 && it.account.contentEquals(joining.id) } == true
        if (!isGrant) wrong("anything but a place in the project")
    }
    take(records, record, body.keys("teamEnvelopes"))
    gear[asking.gear.hex] = asking.gear
    people[joining.account] = joining
    if (granted != null) {
        take(project!!.records, granted, body.keys("projectEnvelopes"))
        project.people[joining.account] = joining
    }
    found.isConfirmed = true
    asking.outcome = "approved"
    asking.approvedBy = gear.getValue(TeamSuite.hexEncode(commit.signer))
    TeamWorld.answer { put("status", "active") }
}

/** Keeps keys that [person] hands over from a device that has them, for devices that may have them. */
private fun WorldTeam.keep(scope: WorldRecords, project: String?, person: Person, sender: String, sealed: List<Triple<Long?, String, ByteArray>>) {
    if (sealed.size > 500) no(400, "invalid_request")
    for ((epoch, device, envelope) in sealed) {
        val to = records.state.devices[device]?.takeIf { !it.revoked && it.kind <= 2 } ?: no(403, "forbidden")
        val since = scope.state.members[to.account]?.epoch ?: no(403, "forbidden")
        val mayHave = to.account in records.state.members && epoch!! in since..scope.state.epoch
        if (!mayHave || gear.getValue(sender).person !== person || scope.envelopes[epoch to sender] == null) no(403, "forbidden")
        handedOver.add(Triple(project, epoch!!, device))
        scope.envelopes.putIfAbsent(epoch to device, envelope)
    }
}

/** Takes keys that a member hands to another device. */
internal fun WorldTeam.takeKeys(person: Person, project: String?, body: JsonObject): AccountHttpResponse = checked {
    val place = project?.let { id -> projects[id]?.takeIf { person.account in it.people } ?: no(404, "not_found") }
    if (isRekeying(place)) no(409, "rekey_pending")
    val sealed = body.keys("envelopes")
    if (sealed.isEmpty()) no(400, "invalid_request")
    // A full slot rolls the whole batch back. Replaying an account already present is allowed.
    val slots = sealed.map { (epoch, device, _) -> Triple(project, epoch!!, device) }
    if (slots.any { senders[it]?.let { accounts -> accounts.size >= 3 && person.account !in accounts } == true }) {
        no(409, "team_conflict")
    }
    keep(place?.records ?: records, project, person, TeamIds.hex(body.getValue("senderDeviceId").jsonPrimitive.content), sealed)
    for (slot in slots) senders.getOrPut(slot) { mutableSetOf() }.add(person.account)
    TeamWorld.answer { put("stored", sealed.size) }
}

/** Takes keys to items that were wrapped again. */
internal fun WorldTeam.takeWraps(person: Person, project: String?, body: JsonObject): AccountHttpResponse = checked {
    val place = project?.let { id -> projects[id]?.takeIf { person.account in it.people } ?: no(404, "not_found") }
    if (isRekeying(place)) no(409, "rekey_pending")
    val scope = place?.records ?: records
    val teamState = if (place == null) null else records.state
    val rows = body.getValue("wraps").jsonArray.map { row -> SignedRecord(bytes(row.jsonObject, "record"), bytes(row.jsonObject, "signature")) }
    if (rows.isEmpty() || rows.size > 100) no(400, "invalid_request")
    var stored = 0
    for (row in rows) {
        val header = (TeamCbor.decode(row.body) as CborMap).entries
        if (TeamSuite.head(header[9]) != records.state.head) no(409, "chain_conflict")
        val item = scope.items.values.single {
            it.context.type.toLong() == TeamCbor.uint(header[4]) && it.context.id.contentEquals(TeamCbor.bytes(header[5])) &&
                it.context.version == TeamCbor.uint(header[6])
        }
        val again = TeamObject.verifyRewrap(scope.state, teamState, row, item.context)
        val wrapped = item.wraps.map { TeamCbor.uint((TeamCbor.decode(it.body) as CborMap).entries[7]) }
        if (again.ctx.epoch in wrapped) continue
        item.wraps.add(row)
        stored++
    }
    TeamWorld.answer { put("stored", stored) }
}

internal fun WorldTeam.turnDown(person: Person, asking: Asking): AccountHttpResponse = checked {
    if (asking.status(world.now) == "declined") return@checked TeamWorld.answer { put("status", "declined") }
    if (asking.status(world.now) != "pending") no(409, "team_conflict")
    val applicant = asking.gear.person
    if (applicant !== person) {
        val hasDevice = gear.values.any { it.person === applicant && it.hex in records.state.devices && !isRevoked(it) }
        val invite = invites.values.firstOrNull { it.target == null && it.claimedBy === applicant && it.isOpen(world.now) }
        val isBarred = invite?.project?.let { !TeamChain.lead(it.records.state, records.state, person.hex) } == true
        if (!manages(person) || applicant === owner.person || hasDevice || isBarred) no(403, "forbidden")
    }
    decline(asking.id, by = person)
    TeamWorld.answer { put("status", "declined") }
}

/** The invitations that are still open. A project is only named to who is in it. */
internal fun WorldTeam.readInvites(person: Person): AccountHttpResponse {
    if (!manages(person)) return TeamWorld.refusal(403, "forbidden")
    return TeamWorld.answer {
        putJsonArray("invites") {
            for (invite in invites.values) if (invite.isOpen(world.now)) addJsonObject {
                put("id", invite.id)
                put("inviterId", invite.inviter.account)
                invite.inviter.name?.let { put("inviterDisplayName", it) }
                invite.target?.let { put("accountId", it.account) }
                invite.project?.takeIf { person.account in it.people }?.let { put("projectId", it.id) }
                invite.claimedBy?.let { put("claimedBy", it.account) }
                put("expiresAt", TeamWorld.timeOf(invite.untilMs))
            }
        }
    }
}

/** Has the device of a request settle on [to] and show its digits, as [to] has to be told them. */
internal fun WorldTeam.show(request: String, to: Gear): List<String> {
    val asking = requests.getValue(request)
    val nonce = asking.checks.first { it.by === to }.nonce
    asking.revealed = asking.nonce!!
    return TeamIdentity.safetyCode(asking.enrollment, asking.nonce, to.keys.keys(), nonce, nonce).split(' ')
}

/** Has [person] take up an invitation, one for them alone unless it [isOpen] to anybody. */
internal fun WorldTeam.invite(
    person: Person,
    isOpen: Boolean = false,
    project: WorldProject? = null,
    by: Person = owner.person,
    hours: Int = 7 * 24,
): WorldInvite {
    val invite = WorldInvite(UUID.randomUUID().toString(), by, project, world.now + hours * Asking.HOUR_MS, person.takeIf { !isOpen })
    invite.claimedBy = person
    if (!isOpen) {
        // For the server they are a member from then on.
        invite.isConfirmed = true
        people[person.account] = person
    }
    invites[invite.id] = invite
    return invite
}
