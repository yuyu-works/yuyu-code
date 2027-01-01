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

    /** A confirmed departure. Only a local record of the lost devices remains. */
    LEFT,

    /** The account may not use the team until somebody who manages it says so. */
    SUSPENDED,

    /** This phone was taken out, while the account stayed. */
    REVOKED,

    /** The invitation ran out or was taken back before anybody took the account in. */
    INVITE_OVER;

    /** Whether nobody but somebody who manages the team can bring this account in again. */
    val isOfAccount: Boolean get() = this != REVOKED

    /** Whether there is nothing left to wait for, so that the team can go off the list. */
    val isOver: Boolean get() = this == REMOVED || this == LEFT || this == INVITE_OVER
}

@Serializable
enum class TeamDeviceKind { COMPUTER, PHONE }

/** What the records' number for a kind of device stands for. Only computers and phones ask to be let in. */
internal fun deviceKindOf(kind: Int): TeamDeviceKind = if (kind == 1) TeamDeviceKind.COMPUTER else TeamDeviceKind.PHONE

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
    /** Its keys were on this phone and are deleted, so that nobody can use it any more. */
    val isLost: Boolean = false,
    /** The server has shut it out by now, and a device that is still in has yet to sign that. */
    val isLeaving: Boolean = false,
)

/** How far this phone is with being let in. */
@Serializable
enum class RequestStage {
    /** No answer says yet that the server has the request. It is sent again. */
    SENDING,

    /** Another device has to deal with it. */
    WAITING,

    /** One or more devices are there to compare digits with. */
    READY,

    /** One of them was chosen, and the server has not said yet that the digits can be shown. */
    CHOSEN,

    /** Both sides have the digits, and the user has yet to say whether they are the same. */
    COMPARING,

    /** The user said that they are. The other device has yet to let this phone in. */
    MATCHED,

    /** It was let in, and nothing is opened before the user has looked at whose team this is. */
    CONFIRMING,

    /** The time for comparing digits is over, and it takes a new request to do it again. */
    TIMED_OUT,
}

/** A device to compare digits with, as the team's records have it. */
@Serializable
data class DeviceCheck(
    val device: String,
    /** To tell people apart. It is never shown. */
    val account: String,
    val name: String? = null,
    val kind: TeamDeviceKind,
    val fingerprint: String,
    val expiresAtMs: Long,
    val isMine: Boolean = false,
    /** Whether the team belongs to that person, by its records. */
    val isOwner: Boolean = false,
) {
    fun endsAtMs(nowMs: Long): Long = endOfCheck(expiresAtMs, nowMs)
}

/** When a check is over by this phone's clock. It has ten minutes, and the server that says so may be ahead. */
private fun endOfCheck(saidMs: Long, nowMs: Long): Long = minOf(saidMs, nowMs + CHECK_LIFETIME_MS)

private const val CHECK_LIFETIME_MS = 10 * 60_000L

/** Who can read a team apart from its members. */
@Serializable
data class TeamFacts(
    /** Whether the company can get back in without them. */
    val isRecoverable: Boolean,
    /** The fingerprint of the key it would do that with. */
    val fingerprint: String? = null,
)

/** This phone's own request to be let in. */
@Serializable
data class RequestView(
    val id: String,
    val stage: RequestStage,
    val fingerprint: String,
    /** Whether there is a code for another device to scan. */
    val canBeScanned: Boolean = false,
    /** Whether the computer that sent the invitation can let this phone in without comparing digits. */
    val isByLink: Boolean = false,
    /** Until when the server keeps it. Null until it said so. */
    val expiresAtMs: Long? = null,
    /** The devices to compare digits with, or the one that was chosen. */
    val checks: List<DeviceCheck> = emptyList(),
    /** What the user has to look at before the team opens, by its records. */
    val facts: TeamFacts? = null,
    /** The accounts of who the team belongs to and of who let this phone in, next to [facts]. */
    val owner: String? = null,
    val approver: String? = null,
    /** Only a retry of a confirmed decline explains why it has no code. */
    val followsDecline: Boolean = false,
)

/** Why this phone's request came to nothing. */
@Serializable
enum class RequestEnd {
    EXPIRED,
    DECLINED,

    /** The user said that the digits are not the same on both sides. */
    DIFFERENT,

    /** Nothing shows that the device which let this phone in is the one the user meant. */
    UNCONFIRMED,

    /** The team is not the one that was shown before. */
    CHANGED,
}

@Serializable
data class EndedRequest(
    val id: String,
    val reason: RequestEnd,
    /** Who said no, where somebody did. */
    val byName: String? = null,
    val isByMe: Boolean = false,
    /** What was shown before, and what the records say, where these are not the same. */
    val before: TeamFacts? = null,
    val now: TeamFacts? = null,
)

/** How somebody who asks to be let in came to the team. */
@Serializable
enum class JoinedBy {
    /** A link for one person that was opened in a browser. */
    WEB_LINK,

    /** A link that anybody could take up. */
    OPEN_INVITE,

    /** A link for one person that was opened in the app. */
    APP_LINK,
}

/** A check of digits that this phone began. */
@Serializable
data class ApprovalCheck(
    val expiresAtMs: Long,
    /** The other device shows its digits, and this phone has what they have to be. */
    val isReady: Boolean = false,
    /** It ran out. This phone cannot do it a second time for the same request. */
    val isOver: Boolean = false,
) {
    fun endsAtMs(nowMs: Long): Long = endOfCheck(expiresAtMs, nowMs)
}

/** Somebody comparing digits with a waiting device in place of this phone. */
@Serializable
data class OtherCheck(
    /** Whether it is this account, with another device. Otherwise [byName] is who it is, as far as that is known. */
    val isByMe: Boolean = false,
    val byName: String? = null,
    /** Whether the team belongs to that person, when it is somebody else. */
    val isByOwner: Boolean = false,
)

/** A device that waits to be let in. */
@Serializable
data class WaitingDevice(
    val request: String,
    val account: String,
    val name: String? = null,
    val kind: TeamDeviceKind,
    val fingerprint: String,
    val isMine: Boolean = false,
    /** Null for whoever was in the team before. */
    val joinedBy: JoinedBy? = null,
    /** The project the invitation brings as well, by the server's word. It is not named for who is not in it. */
    val project: String? = null,
    /** Who sent an invitation that anybody could take up. */
    val invitedBy: String? = null,
    /** Whether only somebody who leads [project] can let the device in. */
    val needsLead: Boolean = false,
    /** Whether all devices this person had before were taken out. */
    val isReplacement: Boolean = false,
    val askedAtMs: Long,
    val expiresAtMs: Long,
    val check: ApprovalCheck? = null,
    /** Set once this phone wanted to compare digits as well. */
    val otherCheck: OtherCheck? = null,
)

/** A device that does not wait any more, and what became of it. */
@Serializable
data class HandledDevice(
    val request: String,
    val name: String? = null,
    val kind: TeamDeviceKind,
    val isMine: Boolean = false,
    val isApproved: Boolean,
    /** Whether it was this account, with whichever device. Otherwise [byName] is who it was. */
    val isByMe: Boolean = false,
    val byName: String? = null,
    /** Whether the team belongs to that person, when it was somebody else. */
    val isByOwner: Boolean = false,
    val atMs: Long,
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
    /** Since when its key has to change, which holds up all that would be signed there. */
    val rekeyingSinceMs: Long? = null,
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
    /** Who sent the invitation that this account came with, while this phone is not in. */
    val invitedBy: String? = null,
    /** What kind of invitation that was. */
    val joinedBy: JoinedBy? = null,
    /** The account is not in the team before somebody who manages it lets this phone in. */
    val isGuest: Boolean = false,
    /** This phone's own request, while it waits to be let in. */
    val request: RequestView? = null,
    /** How the one before came to nothing, until there is a new one. */
    val lastRequest: EndedRequest? = null,
    /** Whether this phone is not in and its next request has no code to scan, as after one that was turned down. */
    val goesByDigits: Boolean = false,
    /** The other devices that wait. */
    val waiting: List<WaitingDevice> = emptyList(),
    /** Those that did until lately, the last one first. */
    val handled: List<HandledDevice> = emptyList(),
    val notices: List<TeamNotice> = emptyList(),
    /** Why nothing new is taken from the whole team. A project that is stopped says so itself. */
    val stop: TeamStop? = null,
    val ending: TeamEnding? = null,
    /** The company is putting its server back from a backup. */
    val isRestoring: Boolean = false,
    /** Since when the key of the team has to change. Nobody is let in or taken out before that. */
    val rekeyingSinceMs: Long? = null,
    /** Keys to older content are still to come. */
    val isFilling: Boolean = false,
    /** How many requests of devices and texts did not pass and were left out. */
    val rejected: Int = 0,
    /** When the server last said that this is how things are. Null while nothing has been read. */
    val savedAtMs: Long? = null,
    /** Hidden locally while the outcome or cleanup is still pending. */
    @kotlinx.serialization.Transient val pendingProjectLeaves: Set<String> = emptySet(),
    /** Display only. A new app always checks the service again. */
    @kotlinx.serialization.Transient val updateRequired: Boolean = false,
) {
    val onlyMemberIsMe: Boolean get() = members.singleOrNull()?.isMe == true
    val isManagedByMe: Boolean get() = role != TeamRole.MEMBER

    /** The user's other devices that can let one in. */
    val otherDevices: List<TeamDeviceView> get() = devices.filterNot { it.isThisPhone || it.isLost || it.isLeaving }

    /** Whether a key of the team or of one of its projects has to change. */
    val isRekeying: Boolean get() = rekeyingSinceMs != null || projects.any { it.rekeyingSinceMs != null }

    /** Whether this phone may sign anything for the team as things are. */
    val canSign: Boolean
        get() = standing == TeamStanding.APPROVED && ending == null && stop == null && !isRestoring && !updateRequired

    /** Sync omits withdrawn versions. A team resource opened through a project also needs that active project. */
    fun canCopy(resource: TeamResourceView, fromProject: String? = null): Boolean {
        if (standing != TeamStanding.APPROVED || ending != null || stop != null) return false
        if (resource.project != null && projects.none { it.id == resource.project && it.stop == null }) return false
        if (fromProject != null) {
            return projects.any { it.id == fromProject && it.stop == null && resource in it.resources }
        }
        return resource in resources || projects.any { it.stop == null && resource in it.resources }
    }

    /** The devices that this phone can let in at [nowMs]. */
    fun devicesToApprove(nowMs: Long): List<WaitingDevice> =
        if (canSign) waiting.filter { it.expiresAtMs > nowMs } else emptyList()
}

/** Whether the team service of a server answers. */
enum class TeamReach { UNKNOWN, ANSWERED, UNREACHABLE, SIGN_IN }

/** What this phone shows to be let in. It is for the user's eyes only, so printing it shows none of it. */
data class RequestCodes(
    /** For another device of the same person to scan. */
    val scan: String? = null,
    /** The digits to compare, once there are any. */
    val digits: String? = null,
) {
    override fun toString(): String = "RequestCodes(scan=${scan != null}, digits=${digits != null})"
}

/** Why something the user asked for was not done. */
enum class TeamTrouble {
    TEAM_OWNER,
    LAST_MEMBER,
    LAST_LEAD,
    UNREACHABLE,
    SIGN_IN,
    UPDATE_REQUIRED,

    /** The phone does not give or take what is kept on it. */
    STORAGE,

    /** The company is putting its server back from a backup. */
    RESTORING,

    /** Nothing is taken from the team until all of it has been checked again. */
    STOPPED,

    /** What it was about is not there any more. */
    GONE,

    /** The time for comparing digits was over. */
    TIMED_OUT,

    /** Somebody else did it first. */
    ALREADY,

    /** Something about it is not what this phone knows, so it was not done. A team that is on this phone is stopped. */
    DIFFERENT,

    /** The digits are not the ones that this phone has. */
    WRONG_DIGITS,

    /** This phone, or this account, may not do that, or not any more. */
    NOT_ALLOWED,

    /** The user has to sign in once more to show that it is them, though they are signed in. */
    SIGN_IN_AGAIN,

    /** The invitation brings a project, and only somebody who leads it can let the device in. */
    NEEDS_LEAD,

    /** The digits are being compared already, so the code does not count for this phone any more. */
    CHECK_STARTED,

    /** This phone answered the code already, so it cannot compare digits with the same request. */
    CODE_ANSWERED,

    /** The device compares digits with another one, and does that with one only. */
    ELSEWHERE,

    /** The invitation brings another project than the one the user was told of. */
    OTHER_PROJECT,

    /** Somebody else changed the team at the same time, twice in a row. */
    CHANGED,

    /** The keys of the team have to be changed first. */
    REKEYING,

    /** As many devices of this person are waiting as may. */
    TOO_MANY_WAITING,

    /** As many devices of this person are in as may. */
    TOO_MANY_DEVICES,
    TOO_OFTEN,

    /** The server had a reason of its own that nobody can do anything about here. */
    FAILED,
}

data class TeamsState(
    val teams: List<TeamView> = emptyList(),
    /** What to show for the requests of this phone, by team. It is kept with the keys, and not with [teams]. */
    val codes: Map<String, RequestCodes> = emptyMap(),
    val reach: TeamReach = TeamReach.UNKNOWN,
    val isRefreshing: Boolean = false,
    /** What was kept has been read, so that an empty list means there is nothing. */
    val isLoaded: Boolean = false,
    /** The list itself needs an update, even if there is no team on this phone yet. */
    val updateRequired: Boolean = false,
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
