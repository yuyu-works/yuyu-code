package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainState
import com.anzhiyu.yuyucode.kit.teamcrypto.ProtocolReason
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamChain
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity

/** What an invitation is to, for the user to look at before taking it up. */
data class InvitePreview(
    val team: String,
    val name: String,
    /** Who sent it, where the server says. */
    val inviter: String? = null,
    /** The short name of the project that it brings as well. */
    val project: String? = null,
    val facts: TeamFacts,
    /**
     * Whether the team's records have what the invitation names, and whoever sent it among those who manage the
     * team. Otherwise the user has to look at [facts] once more after this phone was let in.
     */
    val isChecked: Boolean,
    /** Whether anybody could take it up, so that somebody who manages the team has to agree after that. */
    val isOpen: Boolean,
    val expiresAtMs: Long,
)

/** What came of reading an invitation. */
sealed interface InviteAnswer {
    data class Shown(val preview: InvitePreview) : InviteAnswer

    data class Stuck(val trouble: TeamTrouble) : InviteAnswer
}

/** Reads invitations and takes them up, on the server that they are for. */
internal class TeamJoining(private val api: TeamApi, private val server: TeamServerSource) {
    /** Whoever has this can take the invitation up, so no other server gets it. */
    private suspend fun tokenOf(invitation: TeamInvitation): String {
        val isForThis = invitation.to == InvitedTo.Unsaid || invitation.isFrom(api.origin, TeamIds.text(server.get().instance))
        if (!isForThis) throw TeamTroubleException(TeamTrouble.NOT_ALLOWED)
        return invitation.token
    }

    /**
     * Finds out what [invitation] is to. The team's records are read and checked for that, and none of them is
     * kept: nothing says yet that they are the ones of the team that the user means.
     */
    suspend fun read(invitation: TeamInvitation): InvitePreview {
        val token = tokenOf(invitation)
        val said = api.invitation(token)
        val known = server.get()
        if (said.instance != TeamIds.text(known.instance)) throw TeamCallException.Unreachable()
        val ledger = TeamLedger(TeamSession.scope(known, said.team), known.mode)
        try {
            RecordReader(server).pull(ledger) { api.invitedChain(token, it, said.team) }
        } catch (e: TeamCryptoException) {
            // Something that it names and does not give proves nothing.
            if (e.reason == ProtocolReason.SYNC_REQUIRED) throw TeamCallException.Unreachable()
            throw TeamTroubleException(TeamTrouble.DIFFERENT)
        }
        val anchor = invitation.anchor
        // Only one for a single person names a record.
        if (anchor != null && (said.isOpen || !ledger.holds(anchor))) throw TeamTroubleException(TeamTrouble.DIFFERENT)
        val state = ledger.state!!
        return InvitePreview(
            team = said.team,
            name = said.name,
            inviter = said.inviterName,
            project = said.project,
            facts = factsOf(state),
            isChecked = anchor != null && TeamChain.manager(state, TeamIds.hex(said.inviter)),
            isOpen = said.isOpen,
            expiresAtMs = said.expiresAtMs,
        )
    }

    /**
     * Takes up [invitation] to [team], where the account waits already if it is a [isGuest]. The server refuses
     * that a second time, also when its first answer got lost. The account is there by then.
     */
    suspend fun claim(invitation: TeamInvitation, team: String, isGuest: Boolean): Taken {
        val token = tokenOf(invitation)
        val answer = try {
            unlessBusy { api.claim(token, team) }
        } catch (e: TeamCallException.Refused) {
            val isIn = if (e.isNotThere) isIn(team) else null
            if (isIn == null || (!isIn && isGuest)) throw e
            return Taken(isIn, proof = null)
        }
        if (answer.team != team) throw TeamTroubleException(TeamTrouble.DIFFERENT)
        return Taken(answer.isIn, InviteProof(TeamIds.bytes(answer.invite), invitation.secret))
    }

    /** What became of an account that took an invitation up. */
    class Taken(
        /** Whether it is in the team, and not only waits for somebody who manages it. */
        val isIn: Boolean,
        /** What its request can say about the invitation. */
        val proof: InviteProof?,
    )

    /** Turns [invitation] down. One that is over needs no more of that. */
    suspend fun decline(invitation: TeamInvitation, team: String) {
        val token = tokenOf(invitation)
        try {
            api.declineInvite(token, team)
        } catch (e: TeamCallException.Refused) {
            if (!e.isNotThere) throw e
        }
    }

    /** Whether the account is in [team], or false when it waits to be. Null when the server knows of neither. */
    suspend fun isIn(team: String): Boolean? {
        if (api.teams().any { it.id == team }) return true
        return try {
            api.chain(TeamPlace(team), 0)
            false
        } catch (e: TeamCallException.Refused) {
            if (!e.isNotThere) throw e
            null
        }
    }

    companion object {
        private const val COMPANY_RECOVERY = 5
        private const val RECOVERY_BY_COMPANY = 2

        /** Who can read a team apart from its members, by its records. */
        fun factsOf(state: ChainState): TeamFacts {
            val company = state.devices.values.firstOrNull { it.kind == COMPANY_RECOVERY && !it.revoked }
            return TeamFacts(
                isRecoverable = state.recovery == RECOVERY_BY_COMPANY,
                fingerprint = company?.let { TeamIdentity.fingerprint(it.keys()) },
            )
        }

        /** What is kept of [invitation] before it is taken up. */
        fun kept(invitation: TeamInvitation, preview: InvitePreview) = SavedInvite(
            inviter = preview.inviter,
            isOpen = preview.isOpen,
            facts = preview.facts.takeIf { !preview.isChecked },
            anchor = invitation.anchor?.let(::SavedHead),
        )
    }
}
