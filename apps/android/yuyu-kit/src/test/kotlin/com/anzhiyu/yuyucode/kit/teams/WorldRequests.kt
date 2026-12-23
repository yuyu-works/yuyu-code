package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.teamcrypto.CborBytes
import com.anzhiyu.yuyucode.kit.teamcrypto.CborUint
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainMember
import com.anzhiyu.yuyucode.kit.teamcrypto.Enrollment
import com.anzhiyu.yuyucode.kit.teamcrypto.GeneratedDevice
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCbor
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** A device's request to be let in to a team, and what came of it. */
internal class Asking(
    val gear: Gear,
    var record: SignedRecord,
    val atMs: Long,
    /** What the digits depend on, for a device that has no app of its own here. */
    val nonce: ByteArray? = null,
) {
    class Check(val by: Gear, val nonce: ByteArray, val untilMs: Long)

    /** What such a device shows as a code. */
    val code: String by lazy { TeamIdentity.scanCode(record.body, secret) }
    private val secret = TeamSuite.randomBytes(16)

    val enrollment: Enrollment by lazy { TeamIdentity.verifyEnrollment(record) }
    val id: String get() = TeamIds.text(enrollment.request)
    val untilMs: Long get() = atMs + 48 * HOUR_MS

    /** What was put in for the digits, or as the answer to a code. */
    val checks = ArrayList<Check>()
    var revealed: ByteArray? = null
    var closedBy: Person? = null
    var approvedBy: Gear? = null

    /** How it ended when somebody ended it. */
    var outcome: String? = null

    fun status(now: Long): String = outcome ?: if (untilMs > now) "pending" else "expired"

    companion object {
        const val HOUR_MS = 3_600_000L
        const val CHECK_MS = 600_000L
    }
}

internal fun bytes(body: JsonObject, key: String) = TeamBytes.decode(body.getValue(key).jsonPrimitive.content)!!

internal fun WorldTeam.isRevoked(gear: Gear) = records.state.devices[gear.hex]?.revoked == true

/** What [person] writes about requests, with the part of the address after the list of them. */
internal fun WorldTeam.write(person: Person, method: String, parts: List<String>, body: JsonObject?): AccountHttpResponse {
    if (isRestoring) return TeamWorld.refusal(409, "restore_replay_mode")
    if (parts.isEmpty()) return file(person, body!!)
    val asking = requests[parts[0]]?.takeIf { it.gear.person === person || manages(person) || isOpenToAll } ?: return TeamWorld.refusal(404, "not_found")
    return when {
        method == "POST" && parts[1] == "sas" -> putIn(person, asking, body!!)
        method == "POST" && parts[1] == "approve" -> letIn(person, asking, body!!)
        method == "POST" && parts[1] == "decline" -> turnDown(person, asking)
        asking.gear.person !== person -> TeamWorld.refusal(404, "not_found")
        method == "DELETE" -> withdraw(asking)
        parts[1] == "reveal" -> reveal(asking, bytes(body!!, "nonce"))
        else -> error("Nothing else is written: $method $parts")
    }
}

internal fun WorldTeam.manages(person: Person) = person !in demoted && TeamChain.manager(records.state, person.hex)

private fun WorldTeam.file(person: Person, body: JsonObject): AccountHttpResponse {
    val record = SignedRecord(bytes(body, "body"), bytes(body, "signature"))
    val enrollment = TeamIdentity.verifyEnrollment(record)
    check(enrollment.instance.contentEquals(world.instance) && enrollment.team.contentEquals(records.scope.team))
    check(enrollment.account.contentEquals(person.id))
    val model = (body["deviceModel"] as? JsonPrimitive)?.content
    if (isOld && model != null) return TeamWorld.refusal(400, "invalid_request")
    val public = GeneratedDevice(seed = ByteArray(32), secret = ByteArray(32), sign = enrollment.sign, kem = enrollment.kem)
    val asking = Asking(Gear(person, enrollment.kind, model, public), record, world.now)
    val own = requests.values.filter { it.gear.person === person && it.outcome != "approved" }
    if (!names(person, enrollment)) return TeamWorld.refusal(400, "invalid_request")
    return when {
        asking.id in requests || asking.gear.hex in records.state.devices -> TeamWorld.refusal(409, "team_conflict")
        gear.values.count { it.person === person && !isRevoked(it) } >= 20 -> TeamWorld.refusal(409, "quota_exceeded")
        own.count { it.status(world.now) == "pending" } >= 5 || own.count { it.atMs > world.now - Asking.HOUR_MS } >= 10 ->
            TeamWorld.tooMany()
        else -> {
            requests[asking.id] = asking
            TeamWorld.answer(201) {
                put("requestId", asking.id)
                put("deviceId", TeamIds.text(asking.gear.id))
                put("expiresAt", TeamWorld.timeOf(asking.untilMs))
            }
        }
    }
}

private fun WorldTeam.withdraw(asking: Asking): AccountHttpResponse {
    if (asking.status(world.now) !in setOf("pending", "withdrawn")) return TeamWorld.refusal(409, "team_conflict")
    asking.outcome = "withdrawn"
    return TeamWorld.answer {
        put("requestId", asking.id)
        put("status", "withdrawn")
    }
}

private fun WorldTeam.reveal(asking: Asking, nonce: ByteArray): AccountHttpResponse {
    val isOpen = asking.status(world.now) == "pending" && asking.revealed == null
    return when {
        !isOpen || asking.checks.none { it.untilMs > world.now && !isRevoked(it.by) } -> TeamWorld.refusal(409, "team_conflict")
        !TeamIdentity.nonceCommit(nonce).contentEquals(asking.enrollment.commitment) -> TeamWorld.refusal(400, "invalid_request")
        else -> {
            asking.revealed = nonce
            TeamWorld.answer { put("revealed", true) }
        }
    }
}

/** All there is about one request, for its own account and for managers. */
internal fun WorldTeam.readRequest(person: Person, id: String): AccountHttpResponse {
    val asking = requests[id]?.takeIf { it.gear.person === person || manages(person) || isOpenToAll } ?: return TeamWorld.refusal(404, "not_found")
    return TeamWorld.answer {
        put("requestId", id)
        put("accountId", asking.gear.person.account)
        put("deviceId", TeamIds.text(asking.gear.id))
        put("kind", asking.gear.kind)
        put("body", TeamBytes.encode(asking.record.body))
        put("signature", TeamBytes.encode(asking.record.signature))
        put("status", asking.status(world.now))
        put("expiresAt", TeamWorld.timeOf(asking.untilMs))
        asking.revealed?.let { put("revealedNonce", TeamBytes.encode(it)) }
        asking.closedBy?.let {
            put("declinedBy", it.account)
            put("declinedByDisplayName", it.name)
        }
        putJsonArray("challenges") {
            // Of the devices that were revoked since, only the one that let this one in is still named.
            for (check in asking.checks) if (namesRevoked || !isRevoked(check.by) || check.by === asking.approvedBy) addJsonObject {
                put("approverAccountId", check.by.person.account)
                put("approverDeviceId", TeamIds.text(check.by.id))
                put("approverDisplayName", check.by.person.name)
                put("signPk", TeamBytes.encode(check.by.keys.sign))
                put("kemPk", TeamBytes.encode(check.by.keys.kem))
                put("nonce", TeamBytes.encode(check.nonce))
                put("expiresAt", TeamWorld.timeOf(check.untilMs))
                put("expired", check.untilMs <= world.now)
            }
        }
    }
}

/** Has [by] put in [nonce] for a request, to compare digits or as the answer to its code. */
internal fun WorldTeam.check(request: String, by: Gear, nonce: ByteArray = TeamSuite.randomBytes(16)): ByteArray {
    requests.getValue(request).checks.add(Asking.Check(by, nonce, world.now + Asking.CHECK_MS))
    return nonce
}

/** Has [by] read a code from a phone's screen and answer it. Gives the id of the request. */
internal fun WorldTeam.answerScan(code: String, by: Gear): String {
    val scanned = TeamIdentity.parseScanCode(code)
    val asking = requests.values.single { it.record.body.contentEquals(scanned.body) }
    check(asking.id, by, TeamIdentity.scanAnswer(asking.enrollment, scanned.secret, by.keys.keys()))
    return asking.id
}

/** The digits on the side of [by], which only has what the server passed on. */
internal fun WorldTeam.digits(request: String, by: Gear): String {
    val asking = requests.getValue(request)
    val nonce = asking.checks.first { it.by === by }.nonce
    return TeamIdentity.safetyCode(asking.enrollment, asking.revealed!!, by.keys.keys(), nonce, nonce)
}

/**
 * Has [by] let the device of a request in, by its code (1) or by digits (2, or 4 for somebody else's).
 * The records name [request] as the one it was for.
 */
internal fun WorldTeam.approve(asked: String, by: Gear, method: Long, request: String = asked) {
    val asking = requests.getValue(asked)
    val gear = asking.gear
    val state = records.state
    val step = addition(gear, method, request)
    this.gear[gear.hex] = gear
    if (method <= 2) {
        records.record(by, listOf(step))
    } else {
        val isNew = gear.person.hex !in state.members
        val join = TeamCbor.fields(CborUint(2), CborBytes(gear.person.id)).takeIf { isNew }
        val joined = if (isNew) mapOf(gear.person.hex to ChainMember(2, records.seq, state.epoch + 1)) else emptyMap()
        val next = state.copy(members = state.members + joined, devices = state.devices + (gear.hex to gear.entry(records.seq)))
        records.record(by, listOfNotNull(join, step) + records.rotation(next))
    }
    for (scope in listOf(records) + projects.values.map { it.records }) scope.handOverAll(gear)
    asking.outcome = "approved"
    asking.approvedBy = by
}

internal fun WorldTeam.decline(request: String, by: Person) {
    val asking = requests.getValue(request)
    asking.outcome = "declined"
    asking.closedBy = by
}
