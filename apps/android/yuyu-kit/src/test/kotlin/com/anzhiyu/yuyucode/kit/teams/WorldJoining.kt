package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.Enrollment
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.util.Base64
import java.util.UUID

internal fun webSafe(raw: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(raw)

/** Sends an invitation, to [to] alone or to whoever takes it up first. */
internal fun WorldTeam.send(to: Person? = null, by: Person = owner.person, project: WorldProject? = null, hours: Int = 48): WorldInvite =
    WorldInvite(UUID.randomUUID().toString(), by, project, world.now + hours * Asking.HOUR_MS, to).also { invites[it.id] = it }

/** The link that a browser opens as well. */
internal fun WorldInvite.webLink(origin: String = TeamWorld.ORIGIN): String = "$origin/team/invite#$token"

/** The four parts, which name a record of the team. */
internal fun WorldTeam.code(invite: WorldInvite, head: ChainHead = records.state.head!!): String =
    listOf(invite.token, webSafe(invite.secret), head.seq, webSafe(head.hash)).joinToString(".")

/** The link that only the app opens. */
internal fun WorldTeam.appLink(invite: WorldInvite, head: ChainHead = records.state.head!!): String =
    "yuyu://team/invite/${TeamIds.text(world.instance)}#${code(invite, head)}"

/** What [person] does with an invitation. One that is over is as good as none. */
internal fun TeamWorld.invitation(person: Person, action: String, body: JsonObject): AccountHttpResponse {
    val token = body.getValue("token").jsonPrimitive.content
    check(token.length == 43) { "Anything but the token is for nobody" }
    val (team, invite) = teams.values.flatMap { team -> team.invites.values.map { team to it } }
        .firstOrNull { (team, invite) -> invite.token == token && team.isFor(person, invite) } ?: return TeamWorld.refusal(404, "not_found")
    if (team.isRestoring) return TeamWorld.refusal(409, "restore_replay_mode")
    return when (action) {
        "preview" -> TeamWorld.answer {
            put("instanceId", TeamIds.text(instance))
            put("teamId", team.id)
            put("name", team.name)
            put("recovery", "members")
            put("policyVersion", 1)
            put("inviterId", invite.inviter.account)
            invite.inviter.name?.let { put("inviterDisplayName", it) }
            put("projectCode", invite.project?.let { "PAY" }.orEmpty())
            put("requiresConfirmation", invite.target == null)
            put("expiresAt", TeamWorld.timeOf(invite.untilMs))
        }
        "chain" -> team.records.read("chain/from/${body.getValue("fromSeq").jsonPrimitive.int}")
        "claim" -> team.claim(person, invite)
        "decline" -> {
            invite.isRevoked = true
            TeamWorld.answer { put("declined", true) }
        }
        else -> error("Nothing else is done with an invitation: $action")
    }
}

private fun WorldTeam.isFor(person: Person, invite: WorldInvite): Boolean =
    invite.isOpen(world.now) && invite.claimedBy == null && (invite.target == null || invite.target === person) &&
        person.account !in people && manages(invite.inviter)

private fun WorldTeam.claim(person: Person, invite: WorldInvite): AccountHttpResponse {
    val isForOne = invite.target != null
    if (isForOne && isRekeying()) return TeamWorld.refusal(409, "rekey_pending")
    invite.claimedBy = person
    if (isForOne) {
        for (other in invites.values) if (other.target == null && other.claimedBy === person) other.isRevoked = true
        invite.isConfirmed = true
        people[person.account] = person
        invite.project?.let { it.people[person.account] = person }
    }
    return TeamWorld.answer {
        put("teamId", id)
        put("inviteId", invite.id)
        put("status", if (isForOne) "active" else "pending")
    }
}

/** The invitation with which [person] waits to be taken in. */
private fun WorldTeam.pendingOf(person: Person): WorldInvite? = invites.values.lastOrNull {
    it.target == null && it.claimedBy === person && it.isOpen(world.now)
}?.takeIf { person.account !in people }

/** Whether [person] may ask for what is at [parts] of the team. Whoever waits to be taken in can only see to their device. */
internal fun WorldTeam.lets(person: Person, method: String, parts: List<String>): Boolean {
    if (person.account in people) return true
    val isOfDevices = parts == listOf("devices") || (parts.take(2) == listOf("devices", "requests") && (parts.size > 2 || method == "POST"))
    return pendingOf(person) != null && (parts.firstOrNull() == "chain" || isOfDevices)
}

/** Whether a request names an invitation that [person] came with, and one for them alone if it proves something about it. */
internal fun WorldTeam.names(person: Person, enrollment: Enrollment): Boolean {
    val named = enrollment.invite?.let { invites[TeamIds.text(it)] ?: return false } ?: return true
    val isTheirs = !named.isRevoked && named.untilMs > world.now && named.claimedBy === person
    val pending = pendingOf(person)
    return isTheirs && (enrollment.mac == null || named.target != null) && (pending == null || pending === named)
}

/** Has [by], which sent [invite], let in the device of who took it up, without comparing anything. */
internal fun WorldTeam.approveByLink(request: String, invite: WorldInvite, by: Gear = owner) {
    val asked = requests.getValue(request).enrollment
    TeamIdentity.verifyInvite(asked, TeamIds.bytes(invite.id), invite.target!!.id, invite.secret)
    approve(request, by, method = 3)
}

/** Has [by] take in who took up an invitation for anybody, after comparing digits with them. */
internal fun WorldTeam.takeIn(request: String, invite: WorldInvite, by: Gear = owner) {
    approve(request, by, method = 4)
    invite.isConfirmed = true
    val person = invite.claimedBy!!
    people[person.account] = person
}
