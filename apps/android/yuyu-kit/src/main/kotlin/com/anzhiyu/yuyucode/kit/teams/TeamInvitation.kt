package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.instance.InstanceOrigin
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.ParsedInvite
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamCryptoException
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import java.net.URI
import java.net.URISyntaxException

/** Where the team of an invitation is, as far as the invitation says. */
sealed interface InvitedTo {
    /** A server by the id it gives itself. How to reach it is not said. */
    data class Server(val id: String) : InvitedTo

    data class Address(val origin: String) : InvitedTo

    /** Nothing is said, so the user has to choose the server. */
    data object Unsaid : InvitedTo
}

/**
 * An invitation to a team, as it was pasted or opened. Whoever has it can take it up, so only the server
 * it is for may get it, and printing it shows nothing of it.
 */
class TeamInvitation private constructor(val to: InvitedTo, internal val token: String, invite: ParsedInvite) {
    /** What only this phone and whoever sent the invitation have. No server is to get it. */
    internal val secret: ByteArray? = invite.secret

    /** A record that the team has to have. */
    internal val anchor: ChainHead? = invite.anchor

    /** Whether it says that the team is on [server], which gives itself the id [instance]. */
    fun isFrom(server: ServerInstance, instance: String = server.discovery?.instanceId ?: server.instanceId): Boolean =
        isFrom(server.origin, instance)

    internal fun isFrom(origin: String, instance: String): Boolean = when (to) {
        is InvitedTo.Server -> to.id == instance
        is InvitedTo.Address -> to.origin == origin || (isOfficial(to.origin) && isOfficial(origin))
        InvitedTo.Unsaid -> false
    }

    override fun toString(): String = "TeamInvitation(to=${to.javaClass.simpleName}, namesRecord=${anchor != null})"

    companion object {
        private const val MAX_LENGTH = 2048
        private const val PARTS = 4
        private val APP_LINK =
            Regex("yuyu://team/invite/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})#(.+)")
        private val WEB_PATHS = setOf("/team/invite", "/join")

        /** Whether [text] is a link, or the last part of one alone. */
        fun isOfLink(text: String): Boolean = "://" in text || try {
            TeamIdentity.parseInviteCode(text.trim().removePrefix("#"), directed = false)
            true
        } catch (_: TeamCryptoException) {
            false
        }

        /** Reads what the user pasted, or gives null when it is not all of an invitation. */
        fun of(text: String): TeamInvitation? {
            val whole = text.trim()
            if (whole.length > MAX_LENGTH || whole.any(Char::isWhitespace)) return null
            APP_LINK.matchEntire(whole)?.let { link -> return of(InvitedTo.Server(link.groupValues[1]), link.groupValues[2]) }
            if (':' in whole) return ofWeb(whole)
            // The first part alone is all of a link for browsers, and here only a code that was cut short.
            return if (whole.split('.').size == PARTS) of(InvitedTo.Unsaid, whole) else null
        }

        private fun of(to: InvitedTo, code: String): TeamInvitation? = try {
            TeamInvitation(to, code.substringBefore('.'), TeamIdentity.parseInviteCode(code, directed = true))
        } catch (_: TeamCryptoException) {
            null
        }

        /** A link for browsers brings nothing to check the team with. One that does is not to be used. */
        private fun ofWeb(link: String): TeamInvitation? {
            val uri = try {
                URI(link)
            } catch (_: URISyntaxException) {
                return null
            }
            val origin = InstanceOrigin.extractOrigin(uri)
            val code = uri.rawFragment
            val isInvite = uri.rawQuery == null && uri.rawPath.orEmpty().trimEnd('/') in WEB_PATHS
            if (origin == null || code == null || '.' in code || !isInvite) return null
            return of(InvitedTo.Address(origin), code)
        }

        private fun isOfficial(origin: String): Boolean =
            InstanceOrigin.hostAndPort(origin)?.let { (host, _) -> InstanceOrigin.isOfficialHost(host) } == true
    }
}
