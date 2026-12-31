package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.teams.TeamWaiting.Companion.devicesOf

/**
 * Gets this phone let in to one team. An approval in the team's records counts once this phone knows
 * who gave it: by the code it showed, by the digits the user compared, or by a record that an
 * invitation named. Everything is kept before the server hears of it, so that nothing is lost when an
 * answer does not come or the app ends.
 */
internal class TeamAsking(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val store: TeamStore,
    /** What this phone is called where devices are listed. */
    private val model: String?,
) {
    private val team = session.id
    private val me = TeamIds.hex(account)

    private var view: TeamView
        get() = session.saved.view
        set(value) {
            session.saved = session.saved.copy(view = value)
        }

    /** Whom the team belongs to, by its checked records. */
    private val owner: String? get() = session.ledger?.state?.owner?.takeIf { it.isNotEmpty() }?.let(TeamIds::textOfHex)

    /** What came of looking after the request. */
    enum class Look {
        /** Nothing that changes whether this phone is in. */
        SAME,

        /** The server says that it was approved, and the records that have it are still to be read. */
        READ_ON,

        /** This phone is in. */
        IN,

        /** There is no request any more. */
        OVER,
    }

    // What the user does.

    /**
     * Asks with new keys, and leaves nothing of what was read while this phone was not in and did not pass.
     * [invite] is the invitation when it was taken up just now.
     */
    suspend fun ask(scope: Scope, invite: InviteProof? = null): TeamTrouble? {
        if (session.saved.stops.isNotEmpty()) session.forgetRecords(store, account)
        val request = begin(scope, invite)
        return try {
            send(request)
            null
        } catch (e: TeamCallException.Refused) {
            if (!e.isTooOften) throw e
            // Who is not in the team yet is not told of any other request.
            if (!session.isGuest && countWaiting() >= MAX_WAITING) TeamTrouble.TOO_MANY_WAITING else TeamTrouble.TOO_OFTEN
        }
    }

    private fun begin(scope: Scope, invite: InviteProof?): OwnRequest {
        val decline = view.lastRequest?.takeIf { it.reason == RequestEnd.DECLINED }
        val proof = if (decline == null) invite else {
            // Keep the project reference and the record to check against, without asking for one-tap approval.
            val id = invite?.id ?: session.saved.invited?.retryId?.takeIf(TeamIds::isCanonical)?.let(TeamIds::bytes)
            id?.let { InviteProof(it, secret = null) }
        }
        val request = OwnRequest.of(scope, account, hasCode = decline == null && !session.saved.isDigitsOnly, proof)
        session.keepRequest(store, account, request)
        view = view.copy(standing = TeamStanding.NOT_APPROVED, ending = null, lastRequest = decline)
        show(request)
        session.saveState(store, account)
        return request
    }

    /** Whether the checked records have the device of the request. */
    fun isApproved(request: OwnRequest): Boolean =
        TeamSuite.hexEncode(request.deviceId) in session.ledger?.state?.devices.orEmpty()

    /** Takes the request back from the server and drops it. False when it was approved before that, and stays. */
    suspend fun takeBack(request: OwnRequest): Boolean {
        val isOver = try {
            api.withdraw(team, request.id)
            true
        } catch (e: TeamCallException.Refused) {
            when {
                // It is over already, one way or another.
                e.code == TeamCallException.CONFLICT -> {
                    val answer = answerTo(request)
                    if (answer?.status == DeviceRequestAnswer.DECLINED) {
                        declined(request, answer)
                        return true
                    }
                    if (answer == null) !sawApproval(request) else answer.status != DeviceRequestAnswer.APPROVED
                }
                // One that never came through is not there.
                e.isNotThere -> !sawApproval(request)
                else -> throw e
            }
        }
        if (isOver) session.dropRequest(store, account)
        return isOver
    }

    /** Settles on [device] to compare digits with. Another one takes a new request. */
    fun choose(device: String): TeamTrouble? {
        val request = session.request ?: return TeamTrouble.GONE
        if (request.check != null) return TeamTrouble.TIMED_OUT.takeIf { TeamIds.text(request.check.id) != device }
        val offer = session.offers.firstOrNull { TeamIds.text(it.id) == device } ?: return TeamTrouble.TIMED_OUT
        keep(request.copy(check = offer))
        return null
    }

    /** What the user says about the digits on both sides. */
    fun answer(isSame: Boolean): TeamTrouble? {
        val request = session.request?.takeIf { it.isRevealed } ?: return TeamTrouble.GONE
        if (isSame) keep(request.copy(isMatched = true)) else refuse(request, RequestEnd.DIFFERENT, ProtocolReason.INVALID_SIGNATURE)
        return null
    }

    /** The user looked at [facts] about the team, and they are right. */
    suspend fun confirm(facts: TeamFacts): TeamTrouble? {
        val request = session.request ?: return TeamTrouble.GONE
        session.confirmed = facts
        return if (takeApproval(request) == Look.IN) null else TeamTrouble.GONE
    }

    /** The user does not want in to this team after all. */
    fun giveUp(): TeamTrouble? {
        val request = session.request ?: return TeamTrouble.GONE
        clear(request, ended = null, alarm = null)
        session.saved = session.saved.copy(invited = null)
        return null
    }

    // What came of it.

    /** Whether there is something to read, or for this phone to do. That takes one question to the server at most. */
    suspend fun hasNews(): Boolean {
        val request = session.request ?: return true
        // By the records it is in, and otherwise waits for its user to say that the digits are the same.
        if (isApproved(request)) return request.stage != RequestStage.COMPARING
        if (request.stage == RequestStage.SENDING || request.stage == RequestStage.CHOSEN) return true
        val answer = try {
            answerTo(request, polling = true) ?: return true
        } catch (_: TeamStoreException) {
            // Let the guarded team read retry storage and report any failure. Keep the mark in memory.
            return true
        }
        return answer.mark != session.answered
    }

    /** Goes by the checked records where they have this phone, and else by what the server says. */
    suspend fun look(): Look {
        val request = session.request ?: return Look.OVER
        takeApproval(request)?.let { return it }
        // A retry may have found the approval just before saving the expiry failed.
        if (request.expiresAtMs != null || sawApproval(request)) return readAnswer(request)
        return try {
            send(request)
            Look.SAME
        } catch (_: TeamCallException.Refused) {
            // Asking again says why.
            Look.OVER
        }
    }

    /** Files the request, as it is each time. The server may have it already, and only its answer did not come. */
    private suspend fun send(request: OwnRequest) {
        val expiresAtMs = try {
            api.ask(team, request.record, model)
        } catch (e: TeamCallException.Refused) {
            val kept = if (e.code == TeamCallException.CONFLICT) answerTo(request) else null
            if (kept == null) {
                // A retry that was not accepted (including a rate limit) has no new outcome.
                session.dropRequest(store, account, keepDecline = true)
                if (e.status == 400 && view.lastRequest?.reason == RequestEnd.DECLINED && request.enrollment.invite != null) {
                    // The account can still ask after the invitation expires. Retry once without its reference.
                    session.saved = session.saved.copy(invited = session.saved.invited?.copy(retryId = null))
                    return send(begin(Scope(request.enrollment.instance, request.enrollment.team), invite = null))
                }
                throw e
            }
            kept.expiresAtMs
        }
        keep(request.copy(expiresAtMs = expiresAtMs))
    }

    private fun sawApproval(request: OwnRequest) = session.saved.approvedRequestId == request.id

    /** Keep the report even if a poll sees it and the next read cannot find this request. */
    private suspend fun answerTo(request: OwnRequest, polling: Boolean = false): DeviceRequestAnswer? = try {
        api.request(team, request.id).also { answer ->
            if (answer.status == DeviceRequestAnswer.APPROVED && !sawApproval(request) && !isApproved(request) &&
                answer.record.body.contentEquals(request.record.body) &&
                answer.record.signature.contentEquals(request.record.signature)
            ) {
                session.saved = session.saved.copy(approvedRequestId = request.id)
                // A cold poll only has the summary. A full resync must not open or replace the old records.
                if (polling && !session.isStateLost) session.open(store, account)
                if (session.isOpen && !session.isStateLost) session.saveState(store, account)
            }
        }
    } catch (e: TeamCallException.Refused) {
        if (!e.isNotThere) throw e
        null
    }

    /** Decides whether the approval in the checked records counts. Null while they have none. */
    private suspend fun takeApproval(request: OwnRequest): Look? {
        val ledger = session.ledger ?: return null
        val state = ledger.state!!
        val device = state.devices[TeamSuite.hexEncode(request.deviceId)] ?: return null
        val commit = ledger.entries[device.added.toInt()].verified.commit
        val approval = commit.ops.filterIsInstance<TeamOperation.DeviceAdd>()
            .first { TeamSuite.deviceId(it.keys).contentEquals(request.deviceId) }
        val asked = request.enrollment
        val isForThis = approval.kind == asked.kind && approval.account?.contentEquals(asked.account) == true &&
            approval.request?.contentEquals(asked.request) == true
        if (!isForThis) return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
        val invited = session.saved.invited
        if (invited?.anchor != null && !ledger.holds(invited.anchor.toHead())) {
            return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.CHAIN_CONFLICT)
        }

        // Whoever let it in by the invitation had to see from the request that this phone has all of that.
        val isByNamedRecord = approval.method == BY_LINK && asked.mac != null && invited?.anchor != null
        // A retry after a decline requires a digit approval even when it names the same invitation.
        if (approval.method == BY_LINK && view.lastRequest?.reason == RequestEnd.DECLINED) {
            return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
        }
        if (approval.method == BY_CODE) {
            if (request.secret == null) return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
            // Even after the records catch up we still need the answer to the code.
            val answer = answerTo(request) ?: return if (sawApproval(request)) Look.SAME else end(request, RequestEnd.EXPIRED)
            val signer = state.devices.getValue(TeamSuite.hexEncode(commit.signer)).keys()
            val given = answer.checks.firstOrNull { it.deviceId == TeamIds.text(commit.signer) }?.nonce
            if (given == null || !request.isAnsweredBy(signer, given)) {
                return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
            }
        } else if (request.check == null) {
            if (!isByNamedRecord) return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
        } else if (!request.check.id.contentEquals(commit.signer)) {
            return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
        } else if (!isByNamedRecord && !request.isMatched) {
            // The digits were there for the other device, even if this phone never heard that.
            keep(request.copy(isRevealed = true))
            return Look.SAME
        }

        val before = invited?.facts
        // Nobody who let in another device of their own has to look at their team again.
        if (approval.method == BY_DIGITS_WITH_A_MANAGER || (approval.method == BY_LINK && before != null)) {
            val facts = TeamJoining.factsOf(state)
            if (before != null && before != facts) return changed(request, before, facts)
            if (session.confirmed != facts) {
                val shown = request.shown(account, owner, RequestStage.CONFIRMING)
                view = view.copy(
                    request = shown.copy(
                        facts = facts,
                        owner = owner,
                        approver = TeamIds.textOfHex(state.devices.getValue(TeamSuite.hexEncode(commit.signer)).account),
                    ),
                )
                return Look.SAME
            }
        }
        session.enter(store, account, request)
        view = view.copy(standing = TeamStanding.APPROVED, ending = null, lastRequest = null)
        return Look.IN
    }

    private suspend fun readAnswer(request: OwnRequest): Look {
        val answer = answerTo(request)
        if (answer == null) {
            if (sawApproval(request)) return Look.SAME
            // A server that is being put back from a backup may not have it yet, and the records can still bring its approval.
            if (!view.isRestoring && !api.isRestoring()) return end(request, RequestEnd.EXPIRED)
            view = view.copy(isRestoring = true)
            return Look.SAME
        }
        return when (answer.status) {
            DeviceRequestAnswer.PENDING -> readChecks(request, answer).also { session.answered = answer.mark }
            DeviceRequestAnswer.APPROVED -> Look.READ_ON
            DeviceRequestAnswer.DECLINED -> declined(request, answer)
            DeviceRequestAnswer.WITHDRAWN -> {
                session.dropRequest(store, account)
                Look.OVER
            }
            DeviceRequestAnswer.EXPIRED -> end(request, RequestEnd.EXPIRED)
            else -> throw TeamCallException.Unreachable()
        }
    }

    /** Goes on with comparing digits, as far as the devices that are there for it allow. */
    private suspend fun readChecks(request: OwnRequest, answer: DeviceRequestAnswer): Look {
        val chosen = request.check
        if (chosen == null) {
            val known = answer.checks.mapNotNull { row -> offered(request, row)?.let { it to row.isOver } }
            session.offers = known.filterNot { it.second }.map { it.first }
            show(
                request,
                when {
                    session.offers.isNotEmpty() -> RequestStage.READY
                    // A device does this once for a request, so none of them can begin again with this one.
                    known.isNotEmpty() -> RequestStage.TIMED_OUT
                    else -> RequestStage.WAITING
                },
            )
            return Look.SAME
        }
        val current = answer.checks.firstOrNull { it.deviceId == TeamIds.text(chosen.id) }
        if (current != null && !current.nonce.contentEquals(chosen.nonce)) {
            return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
        }
        when {
            current == null || current.isOver -> show(request, RequestStage.TIMED_OUT)
            request.isRevealed || !reveal(request, answer) -> show(request)
            else -> keep(request.copy(isRevealed = true))
        }
        return Look.SAME
    }

    /** Who put this in, by the checked records. Null for whoever cannot let this phone in, or only read its code. */
    private fun offered(request: OwnRequest, row: CheckRow): OfferedCheck? {
        val state = session.ledger?.state ?: return null
        val device = state.devices[TeamIds.hex(row.deviceId)] ?: return null
        // Whoever has a device in the team lets the next one in with it, and the owner has a code on paper.
        val isForManagers = me != state.owner && state.devicesOf(me).all { it.revoked }
        val isAllowed = !device.revoked && device.kind <= TeamLedger.MAX_PERSONAL_KIND &&
            (device.account == me || (isForManagers && TeamChain.manager(state, device.account)))
        if (!isAllowed || request.isAnsweredBy(device.keys(), row.nonce)) return null
        val person = TeamIds.textOfHex(device.account)
        return OfferedCheck(device.keys(), device.kind, person, session.saved.names[person] ?: row.name, row.nonce, row.expiresAtMs)
    }

    /**
     * Gives away what the digits depend on, now that the device to compare them with is settled. False
     * when it did not go through.
     */
    private suspend fun reveal(request: OwnRequest, answer: DeviceRequestAnswer): Boolean {
        // The server takes it once, and its answer to that may not have come.
        if (answer.revealed?.contentEquals(request.nonce) == true) return true
        return try {
            api.reveal(team, request.id, request.nonce)
            true
        } catch (e: TeamCallException.Refused) {
            // Something changed since the request was read. The next look says what.
            if (e.code != TeamCallException.CONFLICT) throw e
            false
        }
    }

    private suspend fun countWaiting(): Int = api.deviceRequests(team).count { row ->
        try {
            TeamIdentity.verifyEnrollment(row.record).account.contentEquals(TeamIds.bytes(account))
        } catch (_: TeamCryptoException) {
            false
        }
    }

    // Keeping and ending it.

    private fun keep(request: OwnRequest) {
        session.keepRequest(store, account, request)
        show(request)
    }

    private fun show(request: OwnRequest, stage: RequestStage = request.stage) {
        view = view.copy(request = request.shown(account, owner, stage, session.offers))
    }

    private fun declined(request: OwnRequest, answer: DeviceRequestAnswer): Look {
        val name = answer.declinedBy?.let { session.saved.names[it] } ?: answer.declinedByName
        val last = EndedRequest(request.id, RequestEnd.DECLINED, name, answer.declinedBy == account)
        session.saved = session.saved.copy(
            isDigitsOnly = true,
            invited = session.saved.invited?.copy(retryId = request.enrollment.invite?.let(TeamIds::text)),
            view = view.copy(request = null, lastRequest = last),
        )
        session.saveState(store, account)
        session.dropRequest(store, account, keepDecline = true)
        return Look.OVER
    }

    /** The request is over without having let anybody in. */
    private fun end(request: OwnRequest, reason: RequestEnd): Look {
        session.dropRequest(store, account)
        view = view.copy(lastRequest = EndedRequest(request.id, reason))
        return Look.OVER
    }

    /** Does not take the approval of this phone, or what was put in for the digits, and says so to whoever runs the server. */
    private fun refuse(request: OwnRequest, reason: RequestEnd, alarm: ProtocolReason): Look {
        clear(request, EndedRequest(request.id, reason), SavedAlarm(alarm.code, head = session.ledger?.head?.let(::SavedHead)))
        return Look.OVER
    }

    /** The team is not what was shown [before] the invitation to it was taken up. Once that was said, it counts as it is. */
    private fun changed(request: OwnRequest, before: TeamFacts, now: TeamFacts): Look {
        val ended = EndedRequest(request.id, RequestEnd.CHANGED, before = before, now = now)
        clear(request, ended, SavedAlarm(ProtocolReason.CHAIN_CONFLICT.code, head = session.ledger?.head?.let(::SavedHead)))
        session.saved = session.saved.copy(invited = session.saved.invited?.copy(facts = null))
        return Look.OVER
    }

    /** Clears the keys of the request and all that was read with it. The next one goes by digits only. */
    private fun clear(request: OwnRequest, ended: EndedRequest?, alarm: SavedAlarm?) {
        val saved = session.saved
        session.clear(
            store,
            account,
            SavedTeam(
                position = saved.position,
                view = TeamView(
                    id = view.id,
                    name = view.name,
                    standing = TeamStanding.NOT_APPROVED,
                    projectCount = view.projectCount,
                    lastRequest = ended,
                ),
                alarms = saved.alarms + listOfNotNull(alarm),
                withdrawals = saved.withdrawals + request.id,
                isDigitsOnly = true,
                invited = saved.invited,
            ),
        )
    }

    private companion object {
        // How a device was let in, as the records number it.
        const val BY_CODE = 1
        const val BY_LINK = 3
        const val BY_DIGITS_WITH_A_MANAGER = 4

        const val MAX_WAITING = 5
    }
}
