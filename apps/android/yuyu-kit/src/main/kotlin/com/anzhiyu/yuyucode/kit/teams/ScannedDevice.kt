package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ScannedRequest
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teams.TeamWaiting.Companion.keys

/**
 * What the code on a device's screen says about it, which is still to be compared with what the server
 * has. It is not kept anywhere, and printing it shows nothing of the code.
 */
class ScannedDevice private constructor(internal val code: ScannedRequest) {
    private val asked = code.enrollment

    /** The server that the team is on. */
    val instance: String get() = TeamIds.text(asked.instance)
    val team: String get() = TeamIds.text(asked.team)
    val request: String get() = TeamIds.text(asked.request)
    val account: String get() = TeamIds.text(asked.account)
    val kind: TeamDeviceKind get() = deviceKindOf(asked.kind)
    val fingerprint: String get() = TeamIdentity.fingerprint(asked.keys())

    override fun toString(): String = "ScannedDevice(kind=$kind)"

    companion object {
        /** Reads the text of a code, or gives null when it is not one of these. */
        fun of(text: String): ScannedDevice? = try {
            ScannedDevice(TeamIdentity.parseScanCode(text.trim()))
        } catch (_: TeamCryptoException) {
            null
        }
    }
}

/** What a scanned code turned out to be. */
sealed interface ScanResult {
    /** Another device of the user, as it asked to be let in. */
    data class Mine(val device: WaitingDevice) : ScanResult

    /** Somebody else's, which takes comparing digits. Null when this account cannot let it in either. */
    data class NotMine(val device: WaitingDevice?) : ScanResult

    data class Stuck(val trouble: TeamTrouble) : ScanResult
}

/** The user asked for something that cannot be done, which says nothing against the team's records. */
internal class TeamTroubleException(val trouble: TeamTrouble) : Exception("Not done: $trouble")
