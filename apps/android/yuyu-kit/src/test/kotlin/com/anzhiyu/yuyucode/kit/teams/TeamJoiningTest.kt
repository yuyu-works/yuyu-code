package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.ChainHead
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

/** How somebody comes to a team with an invitation, and what stays when nothing comes of it. */
class TeamJoiningTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val lin = Person("Lin Xiao")
    private val tang = Person("Tang Tang")
    private val he = Person("Su He")
    private val desk = Gear(lin, model = "MacBook Pro")
    private var team = world.team("Payments", desk)

    /** Tang Tang's, who was invited. */
    private lateinit var phone: WorldPhone
    private var phones = 0

    private val state get() = phone.app.state.value
    private val view get() = phone.view(team)
    private val request get() = view.request!!
    private val asked get() = team.requests.getValue(request.id).enrollment
    private val records get() = team.records

    /** Starts anew, with a team that Tang Tang's phone knows nothing of. */
    private suspend fun settle(recovery: Int = 1) {
        world.teams.clear()
        world.alarms.clear()
        world.sent.clear()
        team = world.team("Payments", desk, recovery)
        phone = WorldPhone(world, tang, File(folder, "phone-${phones++}"))
        phone.app.refresh()
        assertNothingKept()
    }

    private suspend fun read(link: String): InviteAnswer = phone.app.read(TeamInvitation.of(link)!!)

    private suspend fun preview(link: String): InvitePreview = (read(link) as InviteAnswer.Shown).preview

    private suspend fun join(link: String, seen: InvitePreview? = null): TeamTrouble? =
        phone.app.join(TeamInvitation.of(link)!!, seen ?: preview(link))

    private suspend fun turnDown(link: String, seen: InvitePreview): TeamTrouble? = phone.app.turnDown(TeamInvitation.of(link)!!, seen)

    private suspend fun look() = phone.app.look(team.id)

    /** Compares digits with [by], up to where the user says that they are the same. */
    private suspend fun compare(by: Gear = desk) {
        team.check(request.id, by)
        look()
        assertNull(phone.app.showDigits(team.id, TeamIds.text(by.id)))
        look()
        assertEquals(team.digits(request.id, by), state.codes.getValue(team.id).digits)
        assertNull(phone.app.answer(team.id, isSame = true))
        look()
    }

    /** The user agrees to what the records say about the team. */
    private suspend fun confirm() {
        assertEquals(RequestStage.CONFIRMING, request.stage)
        assertNull(phone.keys(team))
        assertNull(phone.app.confirm(team.id, request.facts!!))
        look()
    }

    private suspend fun assertStuck(trouble: TeamTrouble, link: String) = assertEquals(InviteAnswer.Stuck(trouble), read(link), link)

    private fun assertIn() {
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertNull(view.request)
        assertNull(view.invitedBy)
        assertNull(view.joinedBy)
        assertFalse(view.isGuest)
        assertNotNull(phone.keys(team)!!.team[records.state.epoch])
        assertTrue(world.alarms.isEmpty())
    }

    private fun assertOut(reason: RequestEnd, alarm: String) {
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals(reason, view.lastRequest?.reason)
        assertNull(view.request)
        assertNull(phone.store.request(tang.account, team.id))
        assertNull(phone.keys(team))
        assertEquals(listOf(alarm), world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content })
    }

    /** There is no trace of the team on the phone. */
    private fun assertNothingKept() {
        assertTrue(state.isLoaded && state.teams.isEmpty())
        assertTrue(phone.files(team).isEmpty())
        assertNull(phone.store.request(tang.account, team.id))
        assertNull(phone.keys(team))
    }

    /** Waits to be taken in by somebody who manages the team, with the request [id]. */
    private fun assertWaiting(id: String) {
        assertTrue(view.isGuest)
        assertEquals("Lin Xiao", view.invitedBy)
        assertEquals(id to RequestStage.WAITING, request.id to request.stage)
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertNull(view.ending)
        assertNull(view.stop)
    }

    /** Has the server say something else about [invite] than what is so. */
    private fun misstate(invite: WorldInvite, key: String, value: String) {
        val answer = world.invitation(tang, "preview", buildJsonObject { put("token", invite.token) })
        val said = Json.parseToJsonElement(answer.body.toString(Charsets.UTF_8)).jsonObject + (key to JsonPrimitive(value))
        world.instead = { path ->
            TeamWorld.answer { for ((name, field) in said) put(name, field) }.takeIf { path == "/team-invites/preview" }
        }
    }

    // Reading one.

    @Test
    fun `a required update stops only the affected invitation`() = runTest {
        settle()
        val first = team.appLink(team.send(tang))
        val mark = world.asked.size
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        world.instead = { path -> update.takeIf { path == "/team-invites/preview" } }
        assertStuck(TeamTrouble.UPDATE_REQUIRED, first)
        world.instead = { null }
        assertStuck(TeamTrouble.UPDATE_REQUIRED, first)
        assertEquals(listOf("/team-invites/preview"), world.asked.drop(mark))
        assertNothingKept()
        val next = team.appLink(team.send(tang))
        val seen = preview(next)
        world.instead = { path -> update.takeIf { path == "/team-invites/claim" } }
        assertEquals(TeamTrouble.UPDATE_REQUIRED, join(next, seen))
        assertNothingKept()
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `an update on the invitation chain or decline never invalidates the invitation`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        world.instead = { path -> update.takeIf { path == "/team-invites/chain" } }
        assertStuck(TeamTrouble.UPDATE_REQUIRED, link)
        assertNothingKept()

        phone.restart()
        phone.app.load()
        world.instead = { path -> update.takeIf { path == "/team-invites/decline" } }
        val seen = preview(link)
        assertEquals(TeamTrouble.UPDATE_REQUIRED, turnDown(link, seen))
        val mark = world.asked.size
        assertEquals(TeamTrouble.UPDATE_REQUIRED, turnDown(link, seen))
        assertEquals(TeamTrouble.UPDATE_REQUIRED, join(link, seen))
        assertEquals(mark, world.asked.size)
        assertFalse(invite.isRevoked)
        assertNull(invite.claimedBy)
        assertNothingKept()
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `an update after claiming an invite keeps the request for the new app`() = runTest {
        settle()
        val invite = team.send(tang)
        val update = TeamWorld.refusal(426, "client_upgrade_required")
        world.instead = { path -> update.takeIf { path.endsWith("/devices/requests") } }
        assertEquals(TeamTrouble.UPDATE_REQUIRED, join(team.appLink(invite)))
        assertTrue(view.updateRequired)
        assertNull(view.stop)
        assertSame(tang, invite.claimedBy)
        val pending = request
        assertEquals(RequestStage.SENDING, pending.stage)
        val mark = world.asked.size
        world.instead = { null }
        look()
        phone.app.refresh(timed = true)
        assertEquals(listOf("/teams"), world.asked.drop(mark))

        phone.restart()
        phone.app.load()
        assertFalse(view.updateRequired)
        assertEquals(pending.id, request.id)
        look()
        assertEquals(RequestStage.WAITING, request.stage)
        assertEquals(1, world.asked.count { it.endsWith("/claim") })
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `looking at an invitation leaves it and the phone as they were`() = runTest {
        settle(recovery = 2)
        repeat(3) { team.admit(Gear(Person("Somebody"))) }
        val invite = team.send(tang, project = team.project("Settlement"))
        val company = records.state.devices.values.single { it.kind == 5 }
        val facts = TeamFacts(isRecoverable = true, fingerprint = TeamIdentity.fingerprint(company.keys()))
        val seen = InvitePreview(team.id, "Payments", "Lin Xiao", "PAY", facts, isChecked = true, isOpen = false, invite.untilMs)

        val mark = world.asked.size
        assertEquals(seen, preview(team.appLink(invite)))
        assertEquals(seen.copy(isChecked = false), preview(invite.webLink()))
        assertEquals(setOf("/team-invites/preview", "/team-invites/chain"), world.asked.drop(mark).toSet())
        assertNull(invite.claimedBy)
        assertNothingKept()
    }

    @Test
    fun `only what the team's records bear out is called checked`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        assertTrue(preview(link).isChecked)
        // One without a record to look for, whichever way it came.
        for (short in listOf(link.substringBefore('.'), invite.webLink())) assertFalse(preview(short).isChecked, short)
        val open = preview(team.send().webLink())
        assertTrue(open.isOpen && !open.isChecked)

        // By the records, whoever the server names does not manage the team.
        team.admit(Gear(he))
        for (person in listOf(he, Person("Somebody"))) {
            misstate(invite, "inviterId", person.account)
            assertFalse(preview(link).isChecked)
        }
        team.promote(he)
        misstate(invite, "inviterId", he.account)
        assertTrue(preview(link).isChecked)
    }

    @Test
    fun `an invitation takes nobody to another team than the one it names`() = runTest {
        settle()
        val invite = team.send(tang)
        val head = records.state.head!!
        assertStuck(TeamTrouble.DIFFERENT, team.appLink(invite, ChainHead(head.seq, ByteArray(32))))
        assertStuck(TeamTrouble.DIFFERENT, team.appLink(invite, ChainHead(head.seq + 1, head.hash)))
        // One for anybody names no record.
        assertStuck(TeamTrouble.DIFFERENT, team.appLink(team.send()))
        // Neither does the user get to see what does not pass.
        records.rows.last().receipt[0]++
        assertStuck(TeamTrouble.DIFFERENT, invite.webLink())
        assertNothingKept()
    }

    @Test
    fun `records that do not come and another server's word prove nothing`() = runTest {
        settle()
        val invite = team.send(tang)
        misstate(invite, "instanceId", UUID.randomUUID().toString())
        assertStuck(TeamTrouble.UNREACHABLE, team.appLink(invite))
        world.instead = { path -> TeamWorld.naming(ChainHead(99, ByteArray(32))).takeIf { path == "/team-invites/chain" } }
        assertStuck(TeamTrouble.UNREACHABLE, team.appLink(invite))
        world.instead = { path -> TeamWorld.foreign(404).takeIf { path.startsWith("/team-invites/") } }
        assertStuck(TeamTrouble.UNREACHABLE, team.appLink(invite))
        world.instead = { null }
        assertTrue(preview(team.appLink(invite)).isChecked)
    }

    @Test
    fun `it is said why an invitation cannot be read`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        world.isOffline = true
        assertStuck(TeamTrouble.UNREACHABLE, link)
        world.isOffline = false
        phone.signIn.isSignedIn = false
        assertStuck(TeamTrouble.SIGN_IN, link)
        phone.signIn.isSignedIn = true
        team.isRestoring = true
        assertStuck(TeamTrouble.RESTORING, link)
        team.isRestoring = false

        assertStuck(TeamTrouble.GONE, team.send(he).webLink())
        assertTrue(preview(link).isChecked)
        invite.isRevoked = true
        assertStuck(TeamTrouble.GONE, link)
        val short = team.send(tang, hours = 1)
        world.now = short.untilMs
        assertStuck(TeamTrouble.GONE, short.webLink())
    }

    @Test
    fun `an invitation is shown to no server but its own`() = runTest {
        settle()
        val invite = team.send(tang)
        val seen = preview(team.appLink(invite))
        val mark = world.asked.size
        val others = listOf(
            "yuyu://team/invite/${UUID.randomUUID()}#${team.code(invite)}",
            invite.webLink("https://other.example"),
            invite.webLink("${TeamWorld.ORIGIN}:8443"),
        )
        for (link in others) {
            assertStuck(TeamTrouble.NOT_ALLOWED, link)
            assertEquals(TeamTrouble.NOT_ALLOWED, join(link, seen))
            assertEquals(TeamTrouble.NOT_ALLOWED, turnDown(link, seen))
        }
        assertEquals(mark, world.asked.size)
        assertNothingKept()
        // The user said that the code alone is for this one.
        assertEquals(seen, preview(team.code(invite)))
    }

    // For one person.

    @Test
    fun `a link for the app lets a phone in without comparing anything`() = runTest {
        settle()
        val invite = team.send(tang)
        assertNull(join(team.appLink(invite)))
        assertSame(tang, invite.claimedBy)
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals("Lin Xiao" to JoinedBy.APP_LINK, view.invitedBy to view.joinedBy)
        assertFalse(view.isGuest)
        assertEquals(RequestStage.WAITING, request.stage)
        assertTrue(request.isByLink)

        // The server does not hear what only the link says, and nobody can take it up with what is kept.
        val kept = phone.store.read(tang.account, team.id, TeamSession.STATE)!!.toString(Charsets.UTF_8)
        for (text in listOf(webSafe(invite.secret), TeamBytes.encode(invite.secret), TeamSuite.hexEncode(invite.secret))) {
            assertTrue(world.sent.none { text in it })
            assertFalse(text in kept)
        }
        assertFalse(invite.token in kept)

        team.approveByLink(request.id, invite)
        look()
        assertIn()
    }

    @Test
    fun aDeclinedInviteKeepsItsReferenceButUsesDigits() = runTest {
        settle()
        val invite = team.send(tang, project = team.project("Settlement"))
        assertNull(join(team.appLink(invite)))
        assertTrue(request.isByLink)
        team.decline(request.id, by = lin)
        look()
        assertEquals(RequestEnd.DECLINED, view.lastRequest?.reason)
        phone.restart()
        phone.app.load()
        assertNull(phone.app.ask(team.id))
        assertArrayEquals(TeamIds.bytes(invite.id), asked.invite)
        assertNull(asked.mac)
        assertTrue(request.followsDecline)
        assertFalse(request.canBeScanned)
        assertFalse(request.isByLink)
        assertEquals(1, world.asked.count { it.endsWith("/claim") })
        compare()
        team.approve(request.id, by = desk, method = 4)
        look()
        confirm()
        assertIn()
    }

    @Test
    fun keepingADeclineCanResumeOnEitherSideOfErasingTheRequest() = runTest {
        settle()
        val invite = team.send(tang)
        assertNull(join(team.appLink(invite)))
        val id = request.id
        team.decline(id, by = lin)

        // A failure to replace the state must leave the request to ask about again.
        val temporary = phone.file(team, "${TeamSession.STATE}.tmp")
        assertTrue(temporary.mkdir())
        look()
        assertEquals(id, phone.store.request(tang.account, team.id)?.id)
        assertTrue(temporary.delete())
        phone.restart()
        phone.app.load()
        assertEquals(id, request.id)

        // The state now sticks but the keystore cannot erase the request yet.
        phone.secrets.isStuck = true
        look()
        assertEquals(id, phone.store.request(tang.account, team.id)?.id)
        phone.secrets.isStuck = false
        phone.restart()
        phone.app.load()
        assertNull(phone.store.request(tang.account, team.id))
        assertEquals(RequestEnd.DECLINED, view.lastRequest?.reason)
        assertEquals(id, view.lastRequest?.id)
        assertTrue(view.goesByDigits)
        assertNull(phone.app.ask(team.id))
        assertArrayEquals(TeamIds.bytes(invite.id), asked.invite)
        assertNull(asked.mac)
        assertNull(state.codes.getValue(team.id).scan)
    }

    @Test
    fun anotherTargetedInviteAfterARateLimitedDeclineKeepsItsOwnProof() = runTest {
        for (refreshFirst in listOf(false, true)) {
            settle()
            val old = team.send()
            val seen = preview(old.webLink())
            assertNull(join(old.webLink(), seen))
            team.decline(request.id, by = lin)
            look()
            val declined = view.lastRequest!!
            assertEquals(RequestEnd.DECLINED, declined.reason)
            world.instead = { path -> TeamWorld.tooMany().takeIf { path.endsWith("/devices/requests") } }
            assertEquals(TeamTrouble.TOO_OFTEN, phone.app.ask(team.id))
            world.instead = { null }
            phone.restart()
            phone.app.load()
            assertEquals(declined, view.lastRequest)
            assertNull(view.request)
            assertTrue(view.goesByDigits)

            world.now = old.untilMs
            assertEquals(TeamTrouble.GONE, join(old.webLink(), seen))
            assertEquals(declined, view.lastRequest)
            if (refreshFirst) {
                phone.app.refresh()
                assertEquals(TeamEnding.INVITE_OVER, view.ending)
            }
            val next = team.send(tang)
            assertNull(join(team.appLink(next)))
            val id = request.id
            assertNotEquals(declined.id, id)
            phone.restart()
            phone.app.load()
            assertEquals(id, request.id)
            assertNewInvitation(next)
        }
    }

    @Test
    fun aDeclineFirstReadWhenChangingInvitationsBelongsToTheOldOne() = runTest {
        settle()
        assertNull(join(team.send().webLink()))
        team.decline(request.id, by = lin)
        val next = team.send(tang)
        assertNull(join(team.appLink(next)))
        assertNewInvitation(next)
    }

    private suspend fun assertNewInvitation(invite: WorldInvite) {
        assertFalse(request.followsDecline)
        assertTrue(request.isByLink)
        assertFalse(request.canBeScanned)
        assertNull(state.codes.getValue(team.id).scan)
        assertArrayEquals(TeamIds.bytes(invite.id), asked.invite)
        assertNotNull(asked.mac)
        team.approveByLink(request.id, invite)
        look()
        assertIn()
    }

    @Test
    fun takingTheSameInvitationUpAgainAfterADeclineStillNeedsDigits() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        val seen = preview(link)
        assertNull(join(link, seen))
        team.decline(request.id, by = lin)
        look()
        assertNull(join(link, seen))
        assertTrue(request.followsDecline)
        assertFalse(request.canBeScanned)
        assertFalse(request.isByLink)
        assertArrayEquals(TeamIds.bytes(invite.id), asked.invite)
        assertNull(asked.mac)
    }

    @Test
    fun anExpiredInvitationStillExplainsTheDecline() = runTest {
        settle()
        assertNull(join(team.appLink(team.send(tang))))
        team.decline(request.id, by = lin)
        look()
        world.now += 49 * Asking.HOUR_MS
        assertNull(phone.app.ask(team.id))
        assertTrue(request.followsDecline)
        assertFalse(request.canBeScanned)
        assertFalse(request.isByLink)
        assertNull(asked.invite)
        assertEquals(RequestStage.WAITING, request.stage)
    }

    @Test
    fun aRetryThatComparedDigitsStillNeedsADigitApproval() = runTest {
        settle()
        assertNull(join(team.appLink(team.send(tang))))
        team.decline(request.id, by = lin)
        look()
        assertNull(phone.app.ask(team.id))
        compare()
        team.approve(request.id, by = desk, method = 3)
        look()
        assertOut(RequestEnd.UNCONFIRMED, "invalid_signature")
    }

    @Test
    fun `an approval by a link counts for the request that showed it`() = runTest {
        // Asked anew, the request does not come with the invitation any more.
        settle()
        assertNull(join(team.appLink(team.send(tang))))
        assertNull(phone.app.ask(team.id))
        assertNull(asked.invite)
        assertFalse(request.isByLink)
        team.approve(request.id, by = desk, method = 3)
        look()
        assertOut(RequestEnd.UNCONFIRMED, "invalid_signature")

        // A link for browsers names no record.
        settle()
        val invite = team.send(tang)
        assertNull(join(invite.webLink()))
        assertArrayEquals(TeamIds.bytes(invite.id), asked.invite)
        assertFalse(request.isByLink)
        team.approve(request.id, by = desk, method = 3)
        look()
        assertOut(RequestEnd.UNCONFIRMED, "invalid_signature")
    }

    @Test
    fun `records without the one that the invitation names let no phone in`() = runTest {
        for (method in listOf(3L, 4L)) {
            settle()
            val real = team
            assertNull(join(real.appLink(real.send(tang))))
            // From here on the records are made up, with the same people and devices.
            val made = WorldTeam(world, real.id, "Payments", desk, 2, 1)
            made.people[tang.account] = tang
            made.requests.putAll(real.requests)
            world.teams[real.id] = made
            team = made
            if (method == 4L) compare()
            team.approve(request.id, by = desk, method)
            look()
            assertOut(RequestEnd.UNCONFIRMED, "chain_conflict")
        }
    }

    @Test
    fun `once a device was chosen for the digits no other one counts, by the link neither`() = runTest {
        for (isTheOne in listOf(false, true)) {
            settle()
            val other = Gear(lin)
            team.add(other, by = desk)
            val invite = team.send(tang)
            assertNull(join(team.appLink(invite)))
            team.check(request.id, desk)
            look()
            assertNull(phone.app.showDigits(team.id, TeamIds.text(desk.id)))
            look()
            team.approveByLink(request.id, invite, by = if (isTheOne) desk else other)
            look()
            if (isTheOne) assertIn() else assertOut(RequestEnd.UNCONFIRMED, "invalid_signature")
        }
    }

    @Test
    fun `a link for browsers takes digits and another look at the team`() = runTest {
        settle(recovery = 2)
        val link = team.send(tang).webLink()
        val seen = preview(link)
        assertNull(join(link))
        assertFalse(view.isGuest)
        assertEquals(JoinedBy.WEB_LINK, view.joinedBy)
        compare()
        team.approve(request.id, by = desk, method = 4)
        look()
        assertEquals(seen.facts, request.facts)
        assertTrue(seen.facts.isRecoverable)
        confirm()
        assertIn()
    }

    @Test
    fun `a link for the app that nothing bore out takes another look as well`() = runTest {
        settle()
        val invite = team.send(tang)
        misstate(invite, "inviterId", he.account)
        val seen = preview(team.appLink(invite))
        world.instead = { null }
        assertNull(join(team.appLink(invite), seen))
        team.approveByLink(request.id, invite)
        look()
        confirm()
        assertIn()
    }

    @Test
    fun `a team that is not what the invitation showed is not opened`() = runTest {
        settle()
        val invite = team.send(tang)
        val seen = preview(invite.webLink())
        // The company can read it after all.
        val other = WorldTeam(world, team.id, "Payments", desk, 2, recovery = 2)
        other.invites[invite.id] = invite
        world.teams[team.id] = other
        team = other
        assertNull(join(invite.webLink(), seen))
        compare()
        val first = team.requests.getValue(request.id).gear
        team.approve(request.id, by = desk, method = 4)
        look()
        assertOut(RequestEnd.CHANGED, "chain_conflict")
        val ended = view.lastRequest!!
        assertEquals(seen.facts, ended.before)
        assertTrue(ended.now!!.isRecoverable)

        // Whoever asks again knows that, and is shown the team as it is.
        team.revoke(first)
        world.alarms.clear()
        assertNull(phone.app.ask(team.id))
        compare()
        team.approve(request.id, by = desk, method = 4)
        look()
        assertEquals(ended.now, request.facts)
        confirm()
        assertIn()
    }

    // For anybody.

    @Test
    fun `whoever took up an invitation for anybody waits to be taken in`() = runTest {
        settle(recovery = 2)
        val invite = team.send()
        assertNull(join(invite.webLink()))
        val id = request.id
        assertWaiting(id)
        assertEquals(JoinedBy.OPEN_INVITE, view.joinedBy)
        assertArrayEquals(TeamIds.bytes(invite.id), asked.invite)
        assertNull(asked.mac)

        // The server's list does not have the team, and the phone goes on with it all the same.
        phone.app.refresh()
        assertWaiting(id)
        look()
        assertWaiting(id)
        assertEquals(TeamReach.ANSWERED, state.reach)
        phone.restart()
        phone.app.load()
        assertWaiting(id)
        phone.app.refresh()
        assertWaiting(id)

        compare()
        team.takeIn(id, invite)
        look()
        assertFalse(view.isGuest)
        confirm()
        assertIn()
        phone.app.refresh()
        assertIn()
    }

    @Test
    fun `an invitation that is over before that leaves only a word of it`() = runTest {
        val ends = listOf<(WorldInvite) -> Unit>({ it.isRevoked = true }, { world.now = it.untilMs })
        for (end in ends) {
            settle()
            val invite = team.send()
            assertNull(join(invite.webLink()))
            // Somebody else's word does not end it.
            val id = request.id
            world.instead = { path -> TeamWorld.foreign(404).takeIf { path.startsWith("/teams/") } }
            phone.app.refresh()
            look()
            assertWaiting(id)
            world.instead = { null }

            end(invite)
            phone.app.refresh()
            repeat(2) {
                assertEquals(TeamView(team.id, "Payments", ending = TeamEnding.INVITE_OVER), view)
                assertNull(phone.store.request(tang.account, team.id))
                assertEquals(listOf(TeamSession.STATE), phone.files(team))
                phone.restart()
                phone.app.refresh()
            }
            assertTrue(world.alarms.isEmpty())
            phone.app.forget(team.id)
            assertNothingKept()
        }

        // Another invitation begins anew.
        settle()
        val over = team.send()
        assertNull(join(over.webLink()))
        over.isRevoked = true
        look()
        assertEquals(TeamEnding.INVITE_OVER, view.ending)
        assertNull(join(team.send().webLink()))
        assertWaiting(request.id)
    }

    @Test
    fun `no invitation is over while the server is being put back`() = runTest {
        settle()
        val invite = team.send()
        assertNull(join(invite.webLink()))
        val id = request.id
        suspend fun assertKept() {
            for (read in listOf<suspend () -> Unit>({ phone.app.refresh() }, ::look)) {
                read()
                assertWaiting(id)
                assertTrue(view.isRestoring)
            }
            assertEquals(TeamTrouble.RESTORING, phone.app.ask(team.id))
            assertWaiting(id)
            assertNotNull(phone.store.request(tang.account, team.id))
        }

        // The team itself can say it is being restored, even when the list is empty.
        team.invites.remove(invite.id)
        world.instead = { path ->
            TeamWorld.refusal(409, "restore_replay_mode").takeIf { path.startsWith("/teams/${team.id}/chain/") }
        }
        assertKept()
        world.instead = { null }
        // Older servers only answer the server-wide probe.
        world.isRestoring = true
        assertKept()

        world.isRestoring = false
        team.invites[invite.id] = invite
        look()
        assertWaiting(id)
        assertFalse(view.isRestoring)
        val other = world.team("Membership", desk)
        other.people[tang.account] = tang
        other.isRestoring = true
        team.invites.remove(invite.id)
        look()
        assertEquals(TeamEnding.INVITE_OVER, view.ending)
    }

    @Test
    fun `an invitation for one person takes the place of one for anybody`() = runTest {
        settle()
        assertNull(join(team.send().webLink()))
        val first = request.id
        // One that is over changes nothing.
        val over = team.send(tang)
        val seen = preview(team.appLink(over))
        over.isRevoked = true
        assertEquals(TeamTrouble.GONE, join(team.appLink(over), seen))
        assertWaiting(first)

        val own = team.send(tang)
        assertNull(join(team.appLink(own)))
        assertFalse(view.isGuest)
        assertTrue(request.isByLink)
        assertNotEquals(first, request.id)
        assertEquals("withdrawn", team.requests.getValue(first).outcome)
        team.approveByLink(request.id, own)
        look()
        assertIn()
    }

    @Test
    fun `whoever is not in yet asks for no list of the others`() = runTest {
        settle()
        assertNull(join(team.send().webLink()))
        world.instead = { path -> TeamWorld.tooMany().takeIf { path.endsWith("/devices/requests") } }
        val mark = world.asked.size
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.ask(team.id))
        assertEquals(1, world.asked.drop(mark).count { it.endsWith("/devices/requests") })
    }

    @Test
    fun `a stopped team is checked again before anybody took the phone in`() = runTest {
        settle()
        assertNull(join(team.send().webLink()))
        val id = request.id
        records.rows.last().receipt[0]++
        phone.app.refresh()
        assertEquals("invalid_receipt", view.stop?.reason)
        phone.app.resync(team.id)
        assertTrue(view.stop!!.isConfirmed)
        records.rows.last().receipt[0]--
        phone.app.resync(team.id)
        assertWaiting(id)
    }

    // When something goes wrong on the way.

    @Test
    fun `a team shows up once it is known that the invitation was taken up`() = runTest {
        for (isOpen in listOf(false, true)) {
            for (isRestarted in listOf(false, true)) {
                settle()
                val link = team.send(tang.takeIf { !isOpen }).webLink()
                world.losesAnswer = { _, path -> path.endsWith("/claim") }
                assertEquals(TeamTrouble.UNREACHABLE, join(link))
                world.losesAnswer = { _, _ -> false }
                assertTrue(state.teams.isEmpty())
                if (isRestarted) {
                    phone.restart()
                    phone.app.load()
                    assertTrue(state.isLoaded && state.teams.isEmpty())
                }
                phone.app.refresh()
                assertEquals(isOpen, view.isGuest)
                assertEquals("Lin Xiao", view.invitedBy)
                assertEquals(TeamStanding.NOT_APPROVED, view.standing)
                assertNull(view.request)

                // Which invitation it was got lost with the answer, and the phone is let in without that.
                assertNull(phone.app.ask(team.id))
                assertNull(asked.invite)
                assertEquals(RequestStage.WAITING, request.stage)
            }
        }
    }

    @Test
    fun `an invitation that was taken up without an answer works a second time`() = runTest {
        for (isOpen in listOf(false, true)) {
            settle()
            val invite = team.send(tang.takeIf { !isOpen })
            val link = if (isOpen) invite.webLink() else team.appLink(invite)
            val seen = preview(link)
            world.losesAnswer = { _, path -> path.endsWith("/claim") }
            assertEquals(TeamTrouble.UNREACHABLE, join(link, seen))
            world.losesAnswer = { _, _ -> false }
            assertStuck(TeamTrouble.GONE, link)
            assertNull(join(link, seen))
            assertEquals(isOpen, view.isGuest)
            assertEquals(RequestStage.WAITING, request.stage)
            assertFalse(request.isByLink)
        }
    }

    @Test
    fun `an invitation that never got there is still to be taken up`() = runTest {
        for (isReadBefore in listOf(true, false)) {
            settle()
            val link = team.appLink(team.send(tang))
            val seen = preview(link)
            world.isOffline = true
            assertEquals(TeamTrouble.UNREACHABLE, join(link, seen))
            assertTrue(state.teams.isEmpty())
            world.isOffline = false
            if (isReadBefore) {
                phone.app.refresh()
                assertNothingKept()
            }
            assertNull(join(link, seen))
            assertTrue(request.isByLink)
        }
    }

    @Test
    fun `an invitation that cannot be taken up now leaves everything as it was`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        // The keys have to change first, which others do.
        team.demand("restore")
        assertEquals(TeamTrouble.REKEYING, join(link))
        assertNull(invite.claimedBy)
        assertNothingKept()
        team.tasks.clear()
        assertNull(join(link))
        team.approveByLink(request.id, invite)
        look()
        assertIn()

        team.remove(tang)
        team.people.remove(tang.account)
        phone.app.refresh()
        val before = view
        assertEquals(TeamEnding.REMOVED, before.ending)
        val again = team.appLink(team.send(tang))
        team.demand("restore")
        assertEquals(TeamTrouble.REKEYING, join(again))
        assertEquals(before, view)
        phone.restart()
        phone.app.load()
        assertEquals(before, view)
        team.tasks.clear()
        assertNull(join(again))
        assertNull(view.ending)
        assertTrue(request.isByLink)
    }

    @Test
    fun `an answer that names another team takes nobody anywhere`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        val seen = preview(link)
        world.instead = { path ->
            TeamWorld.answer {
                put("teamId", UUID.randomUUID().toString())
                put("inviteId", invite.id)
                put("status", "active")
            }.takeIf { path.endsWith("/claim") }
        }
        assertEquals(TeamTrouble.DIFFERENT, join(link, seen))
        assertNothingKept()
    }

    @Test
    fun `an answer in other words than the service's own takes nobody in`() = runTest {
        settle()
        val invite = team.send(tang)
        world.instead = { path ->
            TeamWorld.answer {
                put("teamId", team.id)
                put("inviteId", invite.id)
                put("status", "queued")
            }.takeIf { path.endsWith("/claim") }
        }
        assertEquals(TeamTrouble.UNREACHABLE, join(team.appLink(invite)))
        assertTrue(state.teams.isEmpty())
    }

    @Test
    fun `a server that only needs a moment is asked again`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        var left = 1
        world.instead = { path -> TeamWorld.tooMany(0).takeIf { path.endsWith("/claim") && left-- > 0 } }
        assertNull(join(link))
        assertTrue(request.isByLink)

        settle()
        world.instead = { path -> TeamWorld.tooMany(60).takeIf { path.endsWith("/claim") } }
        val mark = world.asked.size
        assertEquals(TeamTrouble.TOO_OFTEN, join(team.appLink(team.send(tang))))
        assertEquals(1, world.asked.drop(mark).count { it.endsWith("/claim") })
        assertNothingKept()
    }

    @Test
    fun `nothing is taken up while the phone cannot keep it`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        // There is a file in the place of the folder.
        val place = File(phone.folder, tang.account)
        place.parentFile.mkdirs()
        place.writeText("")
        assertEquals(TeamTrouble.STORAGE, join(link))
        assertNull(invite.claimedBy)
        assertTrue(state.teams.isEmpty())
        assertTrue(place.delete())
        assertNull(join(link))
        assertTrue(request.isByLink)
    }

    @Test
    fun `a request that did not get through follows with all it has to say`() = runTest {
        settle()
        val invite = team.send(tang)
        world.instead = { path -> TeamWorld.foreign(502).takeIf { path.endsWith("/devices/requests") } }
        assertNull(join(team.appLink(invite)))
        assertEquals(RequestStage.SENDING, request.stage)
        phone.restart()
        phone.app.load()
        assertEquals(RequestStage.SENDING, request.stage)
        world.instead = { null }
        look()
        assertEquals(RequestStage.WAITING, request.stage)
        team.approveByLink(request.id, invite)
        look()
        assertIn()
    }

    @Test
    fun `whoever was taken out comes back as somebody new`() = runTest {
        settle()
        val first = team.send(tang)
        assertNull(join(team.appLink(first)))
        team.approveByLink(request.id, first)
        look()
        assertIn()
        val old = phone.keys(team)!!.device!!

        // The phone has not heard of that when the next invitation comes.
        team.remove(tang)
        team.people.remove(tang.account)
        val second = team.send(tang)
        assertNull(join(team.appLink(second)))
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertNull(phone.keys(team))
        assertFalse(request.canBeScanned)
        team.approveByLink(request.id, second)
        look()
        assertIn()
        assertFalse(old.sign.contentEquals(phone.keys(team)!!.device!!.sign))
    }

    @Test
    fun `an invitation brings back whom a restore left out`() = runTest {
        settle()
        val before = records.rows.size
        val first = team.send(tang)
        assertNull(join(team.appLink(first)))
        team.approveByLink(request.id, first)
        look()
        assertIn()
        val old = phone.keys(team)!!
        fun assertKept() {
            assertEquals(TeamStanding.APPROVED to true, view.standing to view.isRestoring)
            assertArrayEquals(old.device!!.sign, phone.keys(team)!!.device!!.sign)
            assertEquals(old.team.keys, phone.keys(team)!!.team.keys)
        }

        // The server went back to a time before that, and is invited to by somebody who is there.
        records.loseFrom(before)
        team.people.remove(tang.account)
        val second = team.send(tang)
        val link = team.appLink(second)
        val seen = preview(link)
        world.isRestoring = true
        phone.app.refresh()
        assertKept()
        assertEquals(TeamTrouble.RESTORING, join(link, seen))
        assertKept()

        // Until it was taken up the team may still come back by itself.
        world.isRestoring = false
        world.instead = { path -> TeamWorld.foreign(502).takeIf { path.endsWith("/claim") } }
        assertEquals(TeamTrouble.UNREACHABLE, join(link, seen))
        assertKept()
        world.instead = { null }
        second.isRevoked = true
        assertEquals(TeamTrouble.GONE, join(link, seen))
        assertKept()

        second.isRevoked = false
        assertNull(join(link, seen))
        assertEquals(TeamStanding.NOT_APPROVED to false, view.standing to view.isRestoring)
        assertNull(phone.keys(team))
        assertFalse(request.canBeScanned)
        team.approveByLink(request.id, second)
        look()
        assertIn()
        assertFalse(old.device!!.sign.contentEquals(phone.keys(team)!!.device!!.sign))
    }

    @Test
    fun `whoever is in stays so whatever invitation is at hand`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        val seen = preview(link)
        assertNull(join(link, seen))
        team.approveByLink(request.id, invite)
        look()
        assertIn()
        val before = view
        val mark = world.asked.size
        assertEquals(TeamTrouble.ALREADY, join(link, seen))
        assertEquals(0, world.asked.drop(mark).count { it.endsWith("/claim") })
        assertEquals(before, view)
        assertNotNull(phone.keys(team))
    }

    // Saying no.

    @Test
    fun `an invitation can be turned down`() = runTest {
        settle()
        val invite = team.send(tang)
        val link = team.appLink(invite)
        val seen = preview(link)
        world.losesAnswer = { _, path -> path.endsWith("/decline") }
        assertEquals(TeamTrouble.UNREACHABLE, turnDown(link, seen))
        world.losesAnswer = { _, _ -> false }
        // It is over by now, which is all that the user wants.
        assertNull(turnDown(link, seen))
        assertTrue(invite.isRevoked)
        assertNull(invite.claimedBy)
        assertNothingKept()
    }

    @Test
    fun `an invitation that may have been taken up is looked after before it is turned down`() = runTest {
        for (isOpen in listOf(false, true)) {
            settle()
            val invite = team.send(tang.takeIf { !isOpen })
            val link = invite.webLink()
            val seen = preview(link)
            world.losesAnswer = { _, path -> path.endsWith("/claim") }
            assertEquals(TeamTrouble.UNREACHABLE, join(link, seen))
            world.losesAnswer = { _, _ -> false }
            assertEquals(TeamTrouble.ALREADY, turnDown(link, seen))
            assertFalse(invite.isRevoked)
            assertEquals(isOpen, view.isGuest)
        }

        // It never got there.
        settle()
        val invite = team.send(tang)
        val seen = preview(invite.webLink())
        world.isOffline = true
        assertEquals(TeamTrouble.UNREACHABLE, join(invite.webLink(), seen))
        world.isOffline = false
        assertNull(turnDown(invite.webLink(), seen))
        assertTrue(invite.isRevoked)
        assertNothingKept()
    }
}
