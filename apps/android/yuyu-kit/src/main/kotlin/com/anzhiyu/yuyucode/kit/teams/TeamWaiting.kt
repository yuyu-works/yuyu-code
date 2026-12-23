package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.DeviceKeys
import com.anzhiyu.yuyucode.kit.teamcrypto.Enrollment
import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite

/**
 * The devices that wait to be let in to one team, as far as this account can let them in: its own, and
 * the first one of anybody else when it manages the team.
 */
internal class TeamWaiting(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
) {
    private val team = session.id
    private val me = TeamIds.hex(account)
    private val ledger get() = session.ledger!!
    private val state get() = ledger.state!!

    private var view: TeamView
        get() = session.saved.view
        set(value) {
            session.saved = session.saved.copy(view = value)
        }

    /** Whether others wait than the last time, or the server does not tell this account any more. */
    suspend fun hasNews(): Boolean = try {
        api.deviceRequests(team).mapTo(HashSet()) { it.requestId } != session.waiting
    } catch (e: TeamCallException.Refused) {
        if (!e.isNotThere) throw e
        true
    }

    /**
     * Reads who waits now, and what became of those that do not any more. [members] is who the server has
     * in the team now. Gives how many did not pass.
     */
    suspend fun read(members: List<MemberRow>): Int {
        val present = members.filterNot { it.isRemoved || it.isSuspended }.mapTo(HashSet()) { it.accountId }
        val rows = api.deviceRequests(team)
        val asked = rows.mapNotNull { row -> enrollmentOf(row.record, row.requestId)?.let { row to it } }
        // Whoever is not in the team yet waits for an invitation to be confirmed.
        val isInvited = asked.any { (_, asked) -> asked.invite != null || TeamIds.text(asked.account) !in present }
        val invites = if (isInvited) openInvites() else emptyList()
        val now = asked.mapNotNull { (row, asked) ->
            val invite = inviteOf(asked, invites)
            if (isOpen(row.requestId, asked, invite, present)) shown(asked, row.name, row.expiresAtMs, invite) else null
        }
        val listed = now.mapTo(HashSet()) { it.request }
        val left = view.waiting.filter { it.request !in listed }
        view = view.copy(waiting = now)
        for (device in left) letInBy(device.request)?.let { close(device, isApproved = true, by = it) }
        val requests = rows.mapTo(HashSet()) { it.requestId }
        session.waiting = requests
        session.saved = session.saved.copy(
            checks = session.saved.checks.filterKeys { it in requests },
            dismissed = session.saved.dismissed.filterTo(HashSet()) { it in requests },
        )
        return rows.size - asked.size
    }

    /** What a request says, when it passes and is one to this team. */
    fun enrollmentOf(record: SignedRecord, id: String): Enrollment? {
        val asked = try {
            TeamIdentity.verifyEnrollment(record)
        } catch (_: TeamCryptoException) {
            return null
        }
        val isForThis = TeamIds.text(asked.request) == id &&
            asked.instance.contentEquals(ledger.scope.instance) && asked.team.contentEquals(ledger.scope.team)
        return asked.takeIf { isForThis }
    }

    /** Whether there is something for this account to do about a request that passes. */
    private fun isOpen(id: String, asked: Enrollment, invite: InviteRow?, present: Set<String>): Boolean {
        val person = TeamSuite.hexEncode(asked.account)
        return when {
            // This phone's own is shown apart, and one that is over here is on its way out.
            id == session.request?.id || id in session.saved.withdrawals || id in session.saved.dismissed -> false
            // Let in between the two answers.
            TeamSuite.hexEncode(TeamSuite.deviceId(asked.keys())) in state.devices -> false
            person == me -> true
            // Whoever has a device in the team lets the next one in with it, and the owner has a code on paper.
            !TeamChain.manager(state, me) || person == state.owner || state.devicesOf(person).any { !it.revoked } -> false
            // An invitation can be over before the request is, and then nobody can let the device in.
            else -> invite != null || TeamIds.text(asked.account) in present
        }
    }

    /** The invitations that nobody was let in with so far, as far as this account may know them. */
    private suspend fun openInvites(): List<InviteRow> {
        if (!TeamChain.manager(state, me)) return emptyList()
        return try {
            api.invites(team)
        } catch (e: TeamCallException.Refused) {
            // Not a manager any more, which the records will say.
            if (!e.isNotThere) throw e
            emptyList()
        }
    }

    /** The invitation for anybody that [asked] came with, while nobody was let in with it. A request does not have to name it. */
    fun inviteOf(asked: Enrollment, invites: List<InviteRow>): InviteRow? {
        val named = asked.invite?.let(TeamIds::text)
        val person = TeamIds.text(asked.account)
        return invites.firstOrNull { it.accountId == null && it.claimedBy == person && (named == null || it.id == named) }
    }

    suspend fun openInvite(asked: Enrollment): InviteRow? = inviteOf(asked, openInvites())

    /** How the device that sent [asked] is shown to who can let it in. */
    fun shown(asked: Enrollment, name: String?, expiresAtMs: Long, invite: InviteRow?): WaitingDevice {
        val person = TeamSuite.hexEncode(asked.account)
        val id = TeamIds.text(asked.request)
        val isMine = person == me
        val project = invite?.project
        val projectState = project?.let { session.projects[it]?.state }
        val before = view.waiting.firstOrNull { it.request == id }
        return WaitingDevice(
            request = id,
            account = TeamIds.text(asked.account),
            name = session.saved.names[TeamIds.text(asked.account)] ?: name,
            kind = deviceKindOf(asked.kind),
            fingerprint = TeamIdentity.fingerprint(asked.keys()),
            isMine = isMine,
            joinedBy = when {
                isMine -> null
                invite != null -> JoinedBy.OPEN_INVITE
                asked.invite == null -> null
                asked.mac != null -> JoinedBy.APP_LINK
                else -> JoinedBy.WEB_LINK
            },
            project = project,
            invitedBy = invite?.inviterName,
            needsLead = projectState != null && !TeamChain.lead(projectState, state, me),
            isReplacement = !isMine && state.devicesOf(person).let { all -> all.isNotEmpty() && all.all { it.revoked } },
            askedAtMs = expiresAtMs - REQUEST_LIFETIME_MS,
            // An invitation that runs out takes the request with it.
            expiresAtMs = minOf(expiresAtMs, invite?.expiresAtMs ?: expiresAtMs),
            check = before?.check,
            otherCheck = before?.otherCheck,
        )
    }

    /** The record that let in the device of a request, or null when there is none. */
    fun letInBy(request: String): LedgerEntry? {
        val id = TeamIds.bytes(request)
        return ledger.entries.lastOrNull { entry ->
            entry.verified.commit.ops.any { it is TeamOperation.DeviceAdd && it.request?.contentEquals(id) == true }
        }
    }

    fun isByMe(entry: LedgerEntry): Boolean = entry.verified.account?.contentEquals(TeamIds.bytes(account)) == true

    /** Moves a device from those that wait to those that do not any more. Without [by] it was this phone, just now. */
    fun close(device: WaitingDevice, isApproved: Boolean, by: LedgerEntry? = null, atMs: Long? = null) {
        val isByMe = by == null || isByMe(by)
        val other = by?.verified?.account?.takeIf { !isByMe }
        val handled = HandledDevice(
            request = device.request,
            name = device.name,
            kind = device.kind,
            isMine = device.isMine,
            isApproved = isApproved,
            isByMe = isByMe,
            byName = other?.let { session.saved.names[TeamIds.text(it)] },
            isByOwner = other != null && TeamSuite.hexEncode(other) == state.owner,
            atMs = atMs ?: (by!!.verified.commit.time * 1000),
        )
        view = view.copy(
            waiting = view.waiting.filter { it.request != device.request },
            handled = (listOf(handled) + view.handled.filter { it.request != device.request })
                .sortedByDescending { it.atMs }.take(MAX_HANDLED),
        )
    }

    companion object {
        const val REQUEST_LIFETIME_MS = 48L * 60 * 60 * 1000
        private const val MAX_HANDLED = 20

        fun Enrollment.keys() = DeviceKeys(sign, kem)

        /** The computers and phones somebody has or had in the team. */
        fun ChainState.devicesOf(person: String) =
            devices.values.filter { it.kind <= TeamLedger.MAX_PERSONAL_KIND && it.account == person }
    }
}
