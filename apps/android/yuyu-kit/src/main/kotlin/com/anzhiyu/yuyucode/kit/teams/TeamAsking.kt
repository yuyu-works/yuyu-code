package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.Scope
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamOperation
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite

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

    /** Asks with new keys, and leaves nothing of what was read while this phone was not in and did not pass. */
    suspend fun ask(scope: Scope): TeamTrouble? {
        if (session.saved.stops.isNotEmpty()) session.forgetRecords(store, account)
        val request = OwnRequest.of(scope, account, hasCode = !session.saved.isDigitsOnly)
        session.keepRequest(store, account, request)
        view = view.copy(standing = TeamStanding.NOT_APPROVED, ending = null, lastRequest = null)
        show(request)
        session.saveState(store, account)
        return try {
            send(request)
            null
        } catch (e: TeamCallException.Refused) {
            if (e.status != TOO_MANY_REQUESTS) throw e
            if (countWaiting() >= MAX_WAITING) TeamTrouble.TOO_MANY_WAITING else TeamTrouble.TOO_OFTEN
        }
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
                e.code == TeamCallException.CONFLICT -> answerTo(request)?.status != DeviceRequestAnswer.APPROVED
                // One that never came through is not there.
                e.isNotThere -> true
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
        return null
    }

    // What came of it.

    /** Goes by the checked records where they have this phone, and else by what the server says. */
    suspend fun look(): Look {
        val request = session.request ?: return Look.OVER
        takeApproval(request)?.let { return it }
        if (request.expiresAtMs != null) return readAnswer(request)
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
                session.dropRequest(store, account)
                throw e
            }
            kept.expiresAtMs
        }
        keep(request.copy(expiresAtMs = expiresAtMs))
    }

    /** Null when the server does not have the request any more. */
    private suspend fun answerTo(request: OwnRequest): DeviceRequestAnswer? = try {
        api.request(team, request.id)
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
        if (request.anchor != null && !ledger.holds(request.anchor)) {
            return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.CHAIN_CONFLICT)
        }

        val isByNamedRecord = approval.method == BY_LINK && request.anchor != null
        if (approval.method == BY_CODE) {
            if (request.secret == null) return refuse(request, RequestEnd.UNCONFIRMED, ProtocolReason.INVALID_SIGNATURE)
            // The server clears a request away some time after it was over, and nothing is left to go by then.
            val answer = answerTo(request) ?: return end(request, RequestEnd.EXPIRED)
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

        if (approval.method == BY_DIGITS_WITH_A_MANAGER) {
            val facts = factsOf(state)
            if (session.confirmed != facts) {
                val shown = request.shown(account, RequestStage.CONFIRMING)
                view = view.copy(
                    request = shown.copy(
                        facts = facts,
                        owner = TeamIds.textOfHex(state.owner),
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

    private fun factsOf(state: ChainState): TeamFacts {
        val company = state.devices.values.firstOrNull { it.kind == COMPANY_RECOVERY && !it.revoked }
        return TeamFacts(isRecoverable = state.recovery == RECOVERY_BY_COMPANY, fingerprint = company?.let { TeamIdentity.fingerprint(it.keys()) })
    }

    private suspend fun readAnswer(request: OwnRequest): Look {
        val answer = answerTo(request) ?: return end(request, RequestEnd.EXPIRED)
        return when (answer.status) {
            DeviceRequestAnswer.PENDING -> readChecks(request, answer)
            DeviceRequestAnswer.APPROVED -> Look.READ_ON
            DeviceRequestAnswer.DECLINED -> {
                val isByMe = answer.declinedBy == account
                val name = answer.declinedBy?.let { session.saved.names[it] } ?: answer.declinedByName
                end(request, RequestEnd.DECLINED, byName = name, isByMe = isByMe)
            }
            DeviceRequestAnswer.WITHDRAWN -> {
                session.dropRequest(store, account)
                Look.OVER
            }
            else -> end(request, RequestEnd.EXPIRED)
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
        val isAllowed = !device.revoked && device.kind <= TeamLedger.MAX_PERSONAL_KIND &&
            (device.account == me || TeamChain.manager(state, device.account))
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
        view = view.copy(request = request.shown(account, stage, session.offers))
    }

    /** The request is over without having let anybody in. */
    private fun end(request: OwnRequest, reason: RequestEnd, byName: String? = null, isByMe: Boolean = false): Look {
        session.dropRequest(store, account)
        view = view.copy(lastRequest = EndedRequest(request.id, reason, byName, isByMe))
        return Look.OVER
    }

    /** Does not take the approval of this phone, or what was put in for the digits, and says so to whoever runs the server. */
    private fun refuse(request: OwnRequest, reason: RequestEnd, alarm: ProtocolReason): Look {
        clear(request, EndedRequest(request.id, reason), SavedAlarm(alarm.code, head = session.ledger?.head?.let(::SavedHead)))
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
            ),
        )
    }

    private companion object {
        // How a device was let in, as the records number it.
        const val BY_CODE = 1
        const val BY_LINK = 3
        const val BY_DIGITS_WITH_A_MANAGER = 4

        const val COMPANY_RECOVERY = 5
        const val RECOVERY_BY_COMPANY = 2
        const val MAX_WAITING = 5
        const val TOO_MANY_REQUESTS = 429
    }
}
