package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.Enrollment
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.ScannedRequest
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamWriter
import com.anzhiyu.yuyucode.kit.teamcrypto.WrittenRecord
import com.anzhiyu.yuyucode.kit.teams.TeamWaiting.Companion.devicesOf
import com.anzhiyu.yuyucode.kit.teams.TeamWaiting.Companion.keys

/**
 * Lets other devices in to one team: another one of this account by the code that it shows or by digits,
 * and the first one of anybody else by digits. Everything is read anew before something is signed, and
 * what the user cannot go on with ends it with a [TeamTroubleException].
 */
internal class TeamApproving(
    private val account: String,
    private val session: TeamSession,
    private val api: TeamApi,
    private val store: TeamStore,
    private val nowMs: () -> Long,
    /** What the digits of each request have to be. They are only compared, and never shown or kept. */
    private val digits: MutableMap<String, String>,
    /** Reads the records of the team up to now, or those of a project in it. */
    private val readOn: suspend (project: String?) -> Unit,
) {
    private val team = session.id
    private val me = TeamIds.hex(account)
    private val waiting = TeamWaiting(account, session, api)
    private val state get() = session.ledger!!.state!!
    private val phone get() = TeamIds.text(session.deviceId!!)

    private var view: TeamView
        get() = session.saved.view
        set(value) {
            session.saved = session.saved.copy(view = value)
        }

    /** A request that still waits, as the server has it now. */
    private class Asked(val id: String, val enrollment: Enrollment, val answer: DeviceRequestAnswer) {
        val account = TeamIds.text(enrollment.account)
        val person = TeamIds.hex(account)
        val digest get() = TeamBytes.encode(TeamSuite.sha256(answer.record.body))

        fun checkOf(device: String): CheckRow? = answer.checks.firstOrNull { it.deviceId == device }
    }

    private fun stuck(trouble: TeamTrouble): Nothing = throw TeamTroubleException(trouble)

    /** The server passed on something else than was there before, so nothing more is taken from this team. */
    private fun different(): Nothing =
        throw TeamStopException(ProtocolReason.INVALID_SIGNATURE.code, head = session.ledger!!.head)

    // By a code.

    /** Finds out whose device showed [code], and compares it with the request that the server has. */
    suspend fun recognise(code: ScannedRequest): ScanResult {
        val id = TeamIds.text(code.enrollment.request)
        readOn(null)
        if (TeamSuite.hexEncode(code.enrollment.account) != me) {
            waiting.read(api.members(team))
            return ScanResult.NotMine(view.waiting.firstOrNull { it.request == id })
        }
        val asked = pending(id, code) ?: stuck(TeamTrouble.ALREADY)
        requireAllowed(asked)
        return ScanResult.Mine(shown(asked).also(::put))
    }

    /** Lets in the device of this account that showed [code]. */
    suspend fun approve(code: ScannedRequest) = signing {
        readOn(null)
        if (TeamSuite.hexEncode(code.enrollment.account) != me) stuck(TeamTrouble.NOT_ALLOWED)
        val asked = pending(TeamIds.text(code.enrollment.request), code) ?: return@signing
        requireAllowed(asked)
        put(shown(asked))
        // The device takes no approval by its code without this, so it has to be there first.
        answer(code, asked)
        letInOwn(asked, BY_CODE)
    }

    /** Shows the device that this phone has read its code. */
    private suspend fun answer(code: ScannedRequest, asked: Asked) {
        val answer = TeamIdentity.scanAnswer(asked.enrollment, code.secret, session.device!!.keys())
        // The server takes one value from this phone, and what it took counts for good.
        fun isThere(found: Asked): Boolean {
            val kept = found.checkOf(phone) ?: return false
            return kept.nonce.contentEquals(answer) || stuck(TeamTrouble.CHECK_STARTED)
        }
        if (isThere(asked)) return
        try {
            api.check(team, asked.id, phone, answer)
        } catch (e: TeamCallException.Refused) {
            if (e.code != TeamCallException.CONFLICT) throw e.explained(asked, TeamTrouble.NOT_ALLOWED)
            val now = pending(asked.id, code) ?: stuck(TeamTrouble.ALREADY)
            // Its digits are being compared already, by this phone or by another device.
            if (!isThere(now)) stuck(TeamTrouble.CHECK_STARTED)
        }
    }

    // By digits.

    /** Begins to compare digits. A device can do that once for a request, and has ten minutes for it. */
    suspend fun startCheck(id: String) {
        readOn(null)
        val asked = pending(id) ?: return
        requireAllowed(asked)
        val own = asked.checkOf(phone)
        val kept = session.saved.checks[id]
        when {
            own == null -> if (asked.answer.revealed != null) elsewhere(asked)
            // What this phone put in was the answer to the code.
            kept == null -> stuck(TeamTrouble.CODE_ANSWERED)
            own.isOver -> runOut(asked)
        }
        val check = kept ?: SavedCheck(TeamBytes.encode(TeamSuite.randomBytes(16)), asked.digest)
        requireSame(check, asked)
        session.saved = session.saved.copy(checks = session.saved.checks + (id to check))
        session.saveState(store, account)
        val expiresAtMs = own?.expiresAtMs ?: try {
            api.check(team, id, phone, TeamBytes.decode(check.nonce)!!)
        } catch (e: TeamCallException.Refused) {
            if (e.code != TeamCallException.CONFLICT) throw e.explained(asked, TeamTrouble.NOT_ALLOWED)
            val now = pending(id) ?: return
            if (now.checkOf(phone) == null && now.answer.revealed != null) elsewhere(now) else runOut(now)
        }
        show(asked, ApprovalCheck(expiresAtMs))
    }

    /** Goes on with comparing digits by what the server says about the request now. */
    suspend fun takeCheck(id: String, answer: DeviceRequestAnswer) {
        take(pending(id, answer) ?: return)
    }

    private fun take(asked: Asked) {
        val kept = session.saved.checks[asked.id] ?: runOut(asked)
        requireSame(kept, asked)
        val own = asked.checkOf(phone)
        if (own == null || own.isOver) runOut(asked)
        val revealed = asked.answer.revealed ?: return show(asked, ApprovalCheck(own.expiresAtMs))
        val nonce = TeamBytes.decode(kept.nonce)!!
        digits[asked.id] = try {
            TeamIdentity.safetyCode(asked.enrollment, revealed, session.device!!.keys(), nonce, own.nonce)
        } catch (_: TeamCryptoException) {
            // It is not what the device said that it would show.
            different()
        }
        show(asked, ApprovalCheck(own.expiresAtMs, isReady = true))
    }

    /** The request and what this phone put in are the ones from the beginning, or nothing goes on. */
    private fun requireSame(kept: SavedCheck, asked: Asked) {
        val own = asked.checkOf(phone)
        if (kept.request != asked.digest || (own != null && TeamBytes.encode(own.nonce) != kept.nonce)) different()
    }

    /** Nothing comes of this check any more. The device has to ask anew. */
    private fun runOut(asked: Asked): Nothing {
        digits.remove(asked.id)
        show(asked, ApprovalCheck(asked.checkOf(phone)?.expiresAtMs ?: nowMs(), isOver = true))
        stuck(TeamTrouble.TIMED_OUT)
    }

    /** The device compares digits with another one. When there is no time left for that either, it has to ask anew. */
    private fun elsewhere(asked: Asked): Nothing {
        val others = asked.answer.checks.filterNot { it.isOver }
            .groupBy { state.devices[TeamIds.hex(it.deviceId)]?.account }
        if (others.isEmpty()) runOut(asked)
        // Which one the device chose is only known when there is just one that it could be.
        val only = others.entries.singleOrNull()
        val by = only?.key
        val name = by?.let { session.saved.names[TeamIds.textOfHex(it)] } ?: only?.value?.firstNotNullOfOrNull { it.name }
        val other = OtherCheck(isByMe = by == me, byName = name.takeUnless { by == me }, isByOwner = by != me && by == state.owner)
        put(shown(asked).copy(otherCheck = other))
        stuck(TeamTrouble.ELSEWHERE)
    }

    /**
     * Lets in the device whose digits were typed in as [groups]. [project] is what the user was told that
     * the invitation brings as well.
     */
    suspend fun approve(id: String, groups: List<String>, project: String?) = signing {
        readOn(null)
        val asked = pending(id) ?: return@signing
        requireAllowed(asked)
        take(asked)
        val expected = digits[id] ?: stuck(TeamTrouble.WRONG_DIGITS)
        try {
            TeamIdentity.confirmCode(expected, groups)
        } catch (_: TeamCryptoException) {
            stuck(TeamTrouble.WRONG_DIGITS)
        }
        if (asked.person == me) letInOwn(asked, BY_DIGITS) else letInMember(asked, project)
    }

    /** The user has seen that nothing comes of a request on this phone, which does not list it any more. */
    fun dismiss(id: String) {
        digits.remove(id)
        view = view.copy(waiting = view.waiting.filter { it.request != id })
        session.saved = session.saved.copy(
            checks = session.saved.checks - id,
            dismissed = session.saved.dismissed + id,
        )
    }

    /** Turns a request down. */
    suspend fun decline(id: String) {
        val device = view.waiting.firstOrNull { it.request == id }
        try {
            api.decline(team, id)
        } catch (e: TeamCallException.Refused) {
            if (!e.isNotThere && e.code != TeamCallException.CONFLICT) throw e
            val asked = pending(id) ?: stuck(TeamTrouble.ALREADY)
            throw e.explained(asked, TeamTrouble.NEEDS_LEAD)
        }
        digits.remove(id)
        device?.let { waiting.close(it, isApproved = false, atMs = nowMs()) }
    }

    // What the server has.

    /**
     * The request as the server has it now, which is to be the one of [code] when one was read. Null when
     * this account let the device in already, as nothing is left to do then.
     */
    private suspend fun pending(id: String, code: ScannedRequest? = null): Asked? {
        val answer = try {
            api.request(team, id)
        } catch (e: TeamCallException.Refused) {
            if (!e.isNotThere) throw e
            // The server can have forgotten a request that the records have an answer to.
            waiting.letInBy(id)?.let { return letIn(by = it, view.waiting.firstOrNull { row -> row.request == id }) }
            val isMine = code != null || view.waiting.any { it.request == id && it.isMine }
            if (!isMine && !TeamChain.manager(state, me)) stuck(TeamTrouble.NOT_ALLOWED)
            gone(id)
        }
        return pending(id, answer, code)
    }

    private suspend fun pending(id: String, answer: DeviceRequestAnswer, code: ScannedRequest? = null): Asked? {
        if (answer.status == DeviceRequestAnswer.APPROVED) {
            val by = waiting.letInBy(id) ?: run {
                readOn(null)
                // The server says that somebody let it in, and has no record of that.
                waiting.letInBy(id) ?: stuck(TeamTrouble.FAILED)
            }
            val device = view.waiting.firstOrNull { it.request == id }
                ?: waiting.enrollmentOf(answer.record, id)?.let { waiting.shown(it, name = null, answer.expiresAtMs, invite = null) }
            return letIn(by, device)
        }
        // One that was put aside here stays so, as this phone compares digits with a request only once.
        if (answer.status != DeviceRequestAnswer.PENDING || id in session.saved.dismissed) gone(id)
        val asked = waiting.enrollmentOf(answer.record, id)
        if (code != null && (asked == null || !code.body.contentEquals(answer.record.body))) different()
        return Asked(id, asked ?: stuck(TeamTrouble.FAILED), answer)
    }

    private fun letIn(by: LedgerEntry, device: WaitingDevice?): Asked? {
        device?.let { waiting.close(it, isApproved = true, by = by) }
        return if (waiting.isByMe(by)) null else stuck(TeamTrouble.ALREADY)
    }

    private fun gone(id: String): Nothing {
        view = view.copy(waiting = view.waiting.filter { it.request != id })
        stuck(TeamTrouble.GONE)
    }

    /** Goes no further when the records do not let this account let in the device of [asked]. */
    private fun requireAllowed(asked: Asked) {
        val active = state.devicesOf(asked.person).count { !it.revoked }
        when {
            asked.person == me -> if (active >= MAX_DEVICES) stuck(TeamTrouble.TOO_MANY_DEVICES)
            !TeamChain.manager(state, me) -> stuck(TeamTrouble.NOT_ALLOWED)
            // They let their devices in themselves by now.
            active > 0 || asked.person == state.owner -> gone(asked.id)
        }
    }

    /**
     * What stands in the way when the server says no to letting in the device of [asked], as it does not say.
     * [ofInvited] is that for somebody whose invitation for anybody is still open.
     */
    private suspend fun TeamCallException.Refused.explained(asked: Asked, ofInvited: TeamTrouble): Exception {
        if (!isNotThere && code != TeamCallException.DEVICE_NOT_ALLOWED) return this
        if (asked.person == me) return TeamTroubleException(TeamTrouble.NOT_ALLOWED)
        val invites = try {
            api.invites(team)
        } catch (e: TeamCallException.Refused) {
            return if (e.isNotThere) TeamTroubleException(TeamTrouble.NOT_ALLOWED) else e
        }
        if (waiting.inviteOf(asked.enrollment, invites) != null) return TeamTroubleException(ofInvited)
        val isMember = api.members(team).any { it.accountId == asked.account && !it.isRemoved && !it.isSuspended }
        if (!isMember) gone(asked.id)
        return TeamTroubleException(TeamTrouble.NOT_ALLOWED)
    }

    // Signing.

    private fun writer(state: ChainState, teamState: ChainState? = null) =
        TeamWriter(state, teamState, session.device!!, timeS = nowMs() / 1000)

    /** Lets in another device of this account, with the keys to what was there before it. */
    private suspend fun letInOwn(asked: Asked, method: Int) {
        val new = asked.enrollment
        val written = writer(state).addOwnDevice(new.account, new.keys(), new.kind, new.request, method)
        val device = TeamIds.text(TeamSuite.deviceId(new.keys()))
        val earlier = TeamUpkeep.earlierKeys(session, me, null, written.state, device, new.keys(), written.state.head!!.seq)
            .take(TeamUpkeep.MAX_KEYS)
        if (!file(asked) { api.approve(team, asked.id, written.record, keys = emptyList(), earlier) }) return
        val name = SavedTeam.handedName(null, device)
        session.saved = session.saved.copy(handed = session.saved.handed + (name to earlier.mapTo(HashSet()) { it.epoch!! }))
        close(asked)
    }

    /** Lets in the first device of somebody else, and them with it when they are new, with a new key for all. */
    private suspend fun letInMember(asked: Asked, project: String?) {
        val new = asked.enrollment
        val invite = waiting.openInvite(new)
        if (invite?.project != project) {
            // The user has to know what else comes with it.
            show(asked, view.waiting.firstOrNull { it.request == asked.id }?.check, invite)
            stuck(TeamTrouble.OTHER_PROJECT)
        }
        val written = writer(state).addMember(new.account, new.keys(), new.kind, new.request)
        val granted = project?.let { granted(it, asked, written.state) }
        // The keys to what is there already follow, also when the answer to this does not come.
        session.saved = session.saved.copy(unwrapped = session.saved.unwrapped + setOfNotNull(SavedTeam.WHOLE_TEAM, project))
        session.saveState(store, account)
        val isFiled = file(asked) {
            if (invite == null) {
                api.approve(team, asked.id, written.record, written.sealed(), earlier = emptyList())
            } else {
                unlessBusy {
                    api.confirm(
                        team,
                        invite.id,
                        asked.account,
                        written.record,
                        written.sealed(),
                        granted?.record,
                        granted?.sealed().orEmpty(),
                    )
                }
            }
        }
        if (isFiled) close(asked)
    }

    /** What gives the person of [asked] a place in [project] once they are in the team. Null while it has no records. */
    private suspend fun granted(project: String, asked: Asked, teamState: ChainState): WrittenRecord? {
        try {
            readOn(project)
        } catch (e: TeamCallException.Refused) {
            if (e.code == TeamCallException.NOT_INITIALIZED) return null
            throw if (e.isNotThere) TeamTroubleException(TeamTrouble.NEEDS_LEAD) else e
        }
        val state = session.projects.getValue(project).state!!
        if (!TeamChain.lead(state, teamState, me)) stuck(TeamTrouble.NEEDS_LEAD)
        return writer(state, teamState).addToProject(asked.enrollment.account)
    }

    /** Files a record that lets in the device of [asked]. False when this account did that meanwhile, and there it ends. */
    private suspend fun file(asked: Asked, block: suspend () -> Unit): Boolean {
        try {
            block()
            return true
        } catch (e: TeamCallException.Refused) {
            // The team is full, and not the list of this person's devices.
            if (e.code == TeamCallException.QUOTA_EXCEEDED && asked.person != me) stuck(TeamTrouble.FAILED)
            if (!e.isNotThere && e.code != TeamCallException.CONFLICT) throw e
            val now = pending(asked.id) ?: return false
            // It waits all the same, so it was this phone's part that ran out.
            if (e.code == TeamCallException.CONFLICT) runOut(now)
            throw e.explained(now, TeamTrouble.NEEDS_LEAD)
        }
    }

    // What is shown.

    private fun shown(asked: Asked, invite: InviteRow? = null): WaitingDevice {
        val before = view.waiting.firstOrNull { it.request == asked.id }
        return before ?: waiting.shown(asked.enrollment, name = null, asked.answer.expiresAtMs, invite)
    }

    private fun show(asked: Asked, check: ApprovalCheck?) = put(shown(asked).copy(check = check))

    private fun show(asked: Asked, check: ApprovalCheck?, invite: InviteRow?) {
        val name = shown(asked).name
        put(waiting.shown(asked.enrollment, name, asked.answer.expiresAtMs, invite).copy(check = check))
    }

    private fun put(device: WaitingDevice) {
        val isListed = view.waiting.any { it.request == device.request }
        view = view.copy(
            waiting = if (isListed) view.waiting.map { if (it.request == device.request) device else it } else view.waiting + device,
        )
    }

    private fun close(asked: Asked) {
        digits.remove(asked.id)
        waiting.close(shown(asked), isApproved = true, atMs = nowMs())
    }

    private companion object {
        // How a device is let in, as the records number it.
        const val BY_CODE = 1
        const val BY_DIGITS = 2

        const val MAX_DEVICES = 20
    }
}
