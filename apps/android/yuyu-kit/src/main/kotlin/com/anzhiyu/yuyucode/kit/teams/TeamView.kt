package com.anzhiyu.yuyucode.kit.teams

import kotlinx.serialization.Serializable

/** Where a person stands in a team, by the team's checked records. */
@Serializable
enum class TeamRole { OWNER, ADMIN, MEMBER }

/** Whether this phone may read a team. */
@Serializable
enum class TeamStanding {
    /** Nothing has been read yet that says. */
    UNKNOWN,
    NOT_APPROVED,
    APPROVED,
}

/** How a team ended for this phone. Its keys and content are gone by the time this is shown. */
@Serializable
enum class TeamEnding {
    /** The account is no longer in the team. */
    REMOVED,

    /** The account may not use the team until somebody who manages it says so. */
    SUSPENDED,

    /** This phone was taken out, while the account stayed. */
    REVOKED;

    /** Whether nobody but somebody who manages the team can bring this account back in. */
    val isOfAccount: Boolean get() = this != REVOKED
}

@Serializable
enum class TeamDeviceKind { COMPUTER, PHONE }

@Serializable
enum class TeamResourceKind { SKILL, PROMPT }

/** Whether this phone can read what a team or a project has now. */
@Serializable
enum class TeamAccess {
    /** Nobody asked for the current key so far. */
    UNREAD,

    READY,

    /** The current key has not been handed over yet. */
    WAITING,

    /** The current key was handed over, and it is not the one that was signed. */
    BROKEN,
}

/**
 * Something about a team or a project did not match what this phone knows, so nothing new is taken
 * from it until all of it has been checked again.
 */
@Serializable
data class TeamStop(
    /** Why, in the words of the protocol, for whoever looks into it. */
    val reason: String,
    /** The project it is about, or null for the whole team. */
    val project: String? = null,
    val atMs: Long,
    /** The server's record is another one than this phone checked before, or not there any more. */
    val isAnotherRecord: Boolean = false,
    /** It was checked again since, and still did not match. */
    val isConfirmed: Boolean = false,
)

@Serializable
data class TeamMemberView(
    /** To tell people apart. It is never shown. */
    val account: String,
    val name: String? = null,
    val role: TeamRole = TeamRole.MEMBER,
    val deviceCount: Int = 0,
    val isSuspended: Boolean = false,
    val isMe: Boolean = false,
)

@Serializable
data class TeamDeviceView(
    val id: String,
    val kind: TeamDeviceKind,
    val model: String? = null,
    val approvedAtMs: Long,
    /** Who let it in, or null for the first device of a team. */
    val approvedBy: String? = null,
    val fingerprint: String,
    val isThisPhone: Boolean = false,
)

/** A device that waits to be let in. */
@Serializable
data class WaitingDevice(
    val request: String,
    val account: String,
    val name: String? = null,
    val kind: TeamDeviceKind,
    val isMine: Boolean = false,
    /** Whether its person came through a link that was opened in a browser. */
    val isFromWeb: Boolean = false,
    val askedAtMs: Long,
    val expiresAtMs: Long,
)

@Serializable
data class TeamRepositoryView(
    val address: String,
    val branch: String? = null,
    val name: String? = null,
)

@Serializable
data class TeamResourceView(
    val id: String,
    val version: Long,
    val kind: TeamResourceKind,
    val name: String,
    val summary: String? = null,
    /** The project it belongs to, or null when the whole team has it. */
    val project: String? = null,
)

@Serializable
data class TeamProjectMember(
    /** To tell people apart. It is never shown. */
    val account: String,
    val name: String? = null,
    val isLead: Boolean = false,
    val isMe: Boolean = false,
)

@Serializable
data class TeamProjectView(
    val id: String,
    /** Null until this phone has a key that opens it. */
    val name: String? = null,
    val access: TeamAccess = TeamAccess.WAITING,
    val members: List<TeamProjectMember> = emptyList(),
    val repository: TeamRepositoryView? = null,
    /** What is switched on for the project now, as far as it is on this phone. */
    val resources: List<TeamResourceView> = emptyList(),
    /** Whether no [repository] means that there is none. Otherwise nobody could tell so far. */
    val isRepositoryRead: Boolean = false,
    /** The same for [resources]. */
    val areResourcesRead: Boolean = false,
    /** Something is switched on whose text has not come to this phone. */
    val lacksTexts: Boolean = false,
    /** Why nothing new is taken from this project, while the rest of the team goes on. */
    val stop: TeamStop? = null,
) {
    val leads: List<TeamProjectMember> get() = members.filter { it.isLead }
    val isLedByMe: Boolean get() = leads.any { it.isMe }
}

@Serializable
enum class TeamNoticeKind {
    /** Someone's devices were all replaced. */
    DEVICES_REPLACED,

    /** The company's recovery key made somebody else the owner. */
    OWNER_RECOVERED,
}

/** Something in the team's records that everybody should hear about once. */
@Serializable
data class TeamNotice(
    val id: String,
    val kind: TeamNoticeKind,
    val name: String? = null,
    val otherName: String? = null,
    val atMs: Long,
    val isRead: Boolean = false,
)

/** All that can be shown about a team. It stays on the phone, so it can be read without the server. */
@Serializable
data class TeamView(
    val id: String,
    val name: String,
    val role: TeamRole = TeamRole.MEMBER,
    val standing: TeamStanding = TeamStanding.UNKNOWN,
    val access: TeamAccess = TeamAccess.UNREAD,
    val projectCount: Int = 0,
    val projects: List<TeamProjectView> = emptyList(),
    val members: List<TeamMemberView> = emptyList(),
    /** The skills and prompts of the team and its projects, none of which was taken back. */
    val resources: List<TeamResourceView> = emptyList(),
    /** Whether no [resources] mean that there are none. Otherwise nobody could tell so far. */
    val areResourcesRead: Boolean = false,
    val devices: List<TeamDeviceView> = emptyList(),
    val waiting: List<WaitingDevice> = emptyList(),
    val notices: List<TeamNotice> = emptyList(),
    /** Why nothing new is taken from the whole team. A project that is stopped says so itself. */
    val stop: TeamStop? = null,
    val ending: TeamEnding? = null,
    /** The company is putting its server back from a backup. */
    val isRestoring: Boolean = false,
    /** Keys to older content are still to come. */
    val isFilling: Boolean = false,
    /** How many requests of devices and texts did not pass and were left out. */
    val rejected: Int = 0,
    /** When the server last said that this is how things are. Null while nothing has been read. */
    val savedAtMs: Long? = null,
) {
    val isManagedByMe: Boolean get() = role != TeamRole.MEMBER

    /** Whether this phone may sign anything for the team as things are. */
    val canSign: Boolean
        get() = standing == TeamStanding.APPROVED && ending == null && stop == null && !isRestoring

    /** The devices that this phone can let in at [nowMs]. */
    fun devicesToApprove(nowMs: Long): List<WaitingDevice> =
        if (canSign) waiting.filter { it.expiresAtMs > nowMs } else emptyList()
}

/** Whether the team service of a server answers. */
enum class TeamReach { UNKNOWN, ANSWERED, UNREACHABLE, SIGN_IN }

data class TeamsState(
    val teams: List<TeamView> = emptyList(),
    val reach: TeamReach = TeamReach.UNKNOWN,
    val isRefreshing: Boolean = false,
    /** What was kept has been read, so that an empty list means there is nothing. */
    val isLoaded: Boolean = false,
)

/** The one thing worth saying about a team in a list, the most pressing first. */
enum class TeamRowState { UNREACHABLE, SIGN_IN, ENDED, STOPPED, NOT_APPROVED, WAITING_FOR_ME, ORDINARY }

fun TeamView.rowState(reach: TeamReach): TeamRowState = when {
    reach == TeamReach.UNREACHABLE -> TeamRowState.UNREACHABLE
    reach == TeamReach.SIGN_IN -> TeamRowState.SIGN_IN
    ending?.isOfAccount == true -> TeamRowState.ENDED
    stop != null -> TeamRowState.STOPPED
    // A phone that was taken out can ask to be let in again.
    ending == TeamEnding.REVOKED || standing == TeamStanding.NOT_APPROVED -> TeamRowState.NOT_APPROVED
    waiting.isNotEmpty() -> TeamRowState.WAITING_FOR_ME
    else -> TeamRowState.ORDINARY
}
