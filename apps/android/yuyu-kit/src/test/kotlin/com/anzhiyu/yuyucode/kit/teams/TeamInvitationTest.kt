package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.UUID

/** What counts as an invitation, and which server it is for. */
class TeamInvitationTest {
    private val token = webSafe(TeamSuite.randomBytes(32))
    private val secret = TeamSuite.randomBytes(16)
    private val head = ChainHead(7, TeamSuite.randomBytes(32))
    private val parts = listOf(token, webSafe(secret), "7", webSafe(head.hash))
    private val code = parts.joinToString(".")
    private val server = UUID.randomUUID().toString()
    private val appLink = "yuyu://team/invite/$server"

    @Test
    fun signedOutLinksReachOfficialSignInWithoutOfferingPasteOrCompanySetup() {
        val official = ServerInstance.official()
        assertTrue(HostedTeamGate.acceptsInvite(signedIn = false, isLink = true))
        assertFalse(HostedTeamGate.acceptsInvite(signedIn = false, isLink = false))
        for (text in listOf("$appLink#$code", "https://${YuyuBrand.HOST}/team/invite#$token")) {
            assertEquals(official, HostedTeamGate.inviteServer(TeamInvitation.of(text)!!, official))
        }
        assertNull(HostedTeamGate.inviteServer(TeamInvitation.of("https://example.test/team/invite#$token")!!, official))
    }

    @Test
    fun `links and codes are read as they are pasted`() {
        val here = InvitedTo.Address("https://yuyu.example")
        val whole = mapOf("$appLink#$code" to InvitedTo.Server(server), code to InvitedTo.Unsaid)
        val short = mapOf(
            "$appLink#$token" to InvitedTo.Server(server),
            "https://yuyu.example/team/invite#$token" to here,
            "https://yuyu.example/join#$token" to here,
            "https://YUYU.example:443/join/#$token" to here,
            "https://yuyu.example:8443/team/invite#$token" to InvitedTo.Address("https://yuyu.example:8443"),
        )
        for ((text, to) in whole + short) {
            for (pasted in listOf(text, " $text\n")) {
                val invitation = TeamInvitation.of(pasted)!!
                assertEquals(to, invitation.to, text)
                assertEquals(token, invitation.token, text)
                assertEquals(head.takeIf { text in whole }, invitation.anchor, text)
                if (text in whole) assertArrayEquals(secret, invitation.secret) else assertNull(invitation.secret, text)
            }
        }
    }

    @Test
    fun `what is not all of an invitation is none`() {
        fun with(part: Int, value: String) = parts.toMutableList().also { it[part] = value }.joinToString(".")
        val cut = listOf(token, parts.take(2).joinToString("."), parts.take(3).joinToString("."))
        val codes = listOf(
            with(0, webSafe(TeamSuite.randomBytes(31))),
            with(0, "$token="),
            with(1, webSafe(TeamSuite.randomBytes(32))),
            with(2, "07"),
            with(2, "-1"),
            with(2, ""),
            with(3, webSafe(TeamSuite.randomBytes(16))),
            "$code.$token",
            "$code $code",
        )
        val ids = listOf(server.uppercase(), server.replace("-", ""), "../me", "", "$server/", "$server?x=1", UUID(0, 0).toString())
        val sites = listOf(
            "http://yuyu.example/join",
            "https://lin@yuyu.example/join",
            "https://yuyu.example/join?x=1",
            "https://yuyu.example/teams",
            "https://yuyu.example",
            "https://",
            "ftp://yuyu.example/join",
            "yuyu://pair",
        )
        val wrong = cut + codes + (cut.drop(1) + codes).map { "$appLink#$it" } + ids.map { "yuyu://team/invite/$it#$token" } +
            sites.map { "$it#$token" } +
            // A link for browsers is not to bring what no server may get.
            "https://yuyu.example/join#$code" +
            listOf("", appLink, "$appLink#", "https://yuyu.example/join", "https://yuyu.example/join# $token", "Join us: $appLink#$code")
        for (text in wrong) assertNull(TeamInvitation.of(text), text)
    }

    @Test
    fun `a link that was cut short is told from a code`() {
        val links = listOf(token, " $token\n", appLink, "https://yuyu.example/join")
        for (text in links) assertTrue(TeamInvitation.isOfLink(text), text)
        val codes = listOf("", "$token.", parts.take(2).joinToString("."), "$token=", token.dropLast(1), webSafe(secret), "join us")
        for (text in codes) assertFalse(TeamInvitation.isOfLink(text), text)
    }

    @Test
    fun pastedFragmentsAreIncompleteLinks() {
        for (fragment in listOf(token, parts.last(), "  #$token\n", "#${parts.last()}")) {
            assertNull(TeamInvitation.of(fragment))
            assertTrue(TeamInvitation.isOfLink(fragment))
        }
        for (text in listOf(code, "##$token", "#${token.dropLast(1)}", "#not a code")) {
            assertFalse(TeamInvitation.isOfLink(text))
        }
    }

    @Test
    fun `printing an invitation shows nothing of its code`() {
        val printed = "${TeamInvitation.of("$appLink#$code")} ${TeamInvitation.of(code)}"
        for (part in listOf(parts[0], parts[1], parts[3])) assertFalse(part in printed)
    }

    @Test
    fun `an invitation is for the server that it names`() {
        val official = ServerInstance.official()
        val company = company("https://yuyu.example", server)
        val other = company("https://other.example", UUID.randomUUID().toString())
        fun whose(text: String) = listOf(official, company, other).filter { TeamInvitation.of(text)!!.isFrom(it) }

        for (link in listOf("$appLink#$code", "$appLink#$token", "https://yuyu.example/join#$token")) {
            assertEquals(listOf(company), whose(link), link)
        }
        for (host in listOf(YuyuBrand.HOST, YuyuBrand.APP_HOST)) {
            assertEquals(listOf(official), whose("https://$host/team/invite#$token"), host)
        }
        val elsewhere = listOf("yuyu://team/invite/${UUID.randomUUID()}#$code", "https://yuyu.example:8443/join#$token")
        // The user has to say which one a code alone is for.
        for (text in elsewhere + code) assertEquals(emptyList<ServerInstance>(), whose(text), text)

        // The official one only says its id when it is asked.
        assertTrue(TeamInvitation.of("$appLink#$code")!!.isFrom(official, instance = server))
    }

    private fun company(origin: String, id: String) =
        ServerInstance(ServerInstance.deriveCompanyKey(origin, id), id, origin, InstanceMode.SELF_HOSTED, name = "Company")
}
