package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.Base64
import java.util.UUID

/** How a phone asks to be let in to a team, and by what it tells who let it in. */
class TeamAskingTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val lin = Person("Lin Xiao")
    private val tang = Person("Tang Tang")
    private val desk = Gear(lin, model = "MacBook Pro")
    private var team = world.team("Payments", desk)

    /** Tang Tang has a computer in the team, and a new phone. */
    private val laptop = Gear(tang, model = "ThinkPad")
    private lateinit var phone: WorldPhone

    private val state get() = phone.app.state.value
    private val view get() = phone.view(team)
    private val request get() = view.request!!
    private val stage get() = view.request?.stage
    private val codes get() = state.codes[team.id]
    private val kept get() = phone.store.request(tang.account, team.id)
    private val asking get() = team.requests.getValue(request.id)
    private var phones = 0

    /** Starts anew: a team with something in it, the laptop let in, and a phone that nobody knows. */
    private suspend fun settle(withLaptop: Boolean = true, recovery: Int = 1) {
        team = world.team("Payments", desk, recovery)
        team.people[tang.account] = tang
        if (withLaptop) {
            team.admit(laptop)
            team.project("Settlement").place(tang)
        }
        world.alarms.clear()
        world.sent.clear()
        phone = WorldPhone(world, tang, File(folder, "phone-${phones++}"))
        phone.app.refresh()
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
    }

    private suspend fun ask(): String {
        assertNull(phone.app.ask(team.id))
        return request.id
    }

    private suspend fun look() = phone.app.look(team.id)

    // What the user does on a page that then looks what comes of it.

    private suspend fun showDigits(by: Gear): TeamTrouble? = phone.app.showDigits(team.id, TeamIds.text(by.id)).also { look() }

    private suspend fun answer(isSame: Boolean) {
        assertNull(phone.app.answer(team.id, isSame))
        look()
    }

    private suspend fun confirm(facts: TeamFacts): TeamTrouble? = phone.app.confirm(team.id, facts).also { look() }

    /** Asks, and has [by] start comparing digits, up to where the phone shows them. */
    private suspend fun compare(by: Gear = laptop): String {
        val id = ask()
        team.check(id, by)
        look()
        assertNull(showDigits(by))
        assertEquals(RequestStage.COMPARING, stage)
        return id
    }

    private fun askedSince(mark: Int, part: String): Int = world.asked.drop(mark).count { part in it }

    private fun assertIn(id: String) {
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertNull(view.request)
        assertNull(view.lastRequest)
        assertNull(codes)
        assertNull(kept)
        assertArrayEquals(team.requests.getValue(id).enrollment.sign, phone.keys(team)!!.device!!.sign)
        assertNotNull(phone.keys(team)!!.team[team.records.state.epoch])
        assertFalse(view.devices.single { it.isThisPhone }.isLost)
        assertTrue(world.alarms.isEmpty())
    }

    /** Not in, with nothing left of the request or of what an approval would have opened. */
    private fun assertOut(reason: RequestEnd?) {
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals(reason, view.lastRequest?.reason)
        assertNull(view.request)
        assertNull(codes)
        assertNull(kept)
        assertNull(phone.keys(team))
        assertTrue(view.projects.isEmpty() && view.resources.isEmpty())
        assertEquals(0, askedSince(0, "/envelopes/") + askedSince(0, "/versions/"))
    }

    private fun alarms() = world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content }

    /** Asking again goes by digits only from here on, also after a restart. */
    private suspend fun assertDigitsOnly() {
        phone.restart()
        phone.app.load()
        assertTrue(view.goesByDigits)
        ask()
        assertFalse(request.canBeScanned)
        assertNull(codes!!.scan)
    }

    // Asking.

    @Test
    fun `a phone asks with keys of its own and shows a code to scan`() = runTest {
        settle()
        val id = ask()

        assertEquals(RequestStage.WAITING, stage)
        assertEquals(world.now + 48 * Asking.HOUR_MS, request.expiresAtMs)
        assertEquals(TeamIdentity.fingerprint(asking.gear.keys.keys()), request.fingerprint)
        assertEquals("Pixel 9", asking.gear.model)
        assertEquals(2, asking.gear.kind)
        assertTrue(view.waiting.isEmpty())
        assertTrue(request.canBeScanned)
        val scanned = TeamIdentity.parseScanCode(codes!!.scan!!)
        assertArrayEquals(asking.record.body, scanned.body)

        // What proves that somebody saw the code, and what the digits come from, is on this phone alone.
        val own = kept!!
        assertEquals(id, own.id)
        val printed = "$own ${phone.app.state.value.codes} ${phone.app.state.value}"
        for (secret in listOf(own.secret!!, own.nonce, own.device.seed, own.device.secret)) {
            for (text in listOf(TeamBytes.encode(secret), Base64.getUrlEncoder().withoutPadding().encodeToString(secret), TeamSuite.hexEncode(secret))) {
                assertTrue(world.sent.none { text in it }, "sent")
                assertFalse(text in printed, "printed")
            }
        }
    }

    @Test
    fun `the keys are on the phone before the server hears of them`() = runTest {
        settle()
        var before: OwnRequest? = null
        world.instead = { path ->
            if (path.endsWith("/devices/requests")) before = kept
            null
        }
        val id = ask()
        assertEquals(id, before?.id)
        assertArrayEquals(asking.enrollment.sign, before!!.device.sign)
    }

    @Test
    fun `a request without an answer is sent again as it was`() = runTest {
        settle()
        // It never got there.
        world.isOffline = true
        assertEquals(TeamTrouble.UNREACHABLE, phone.app.ask(team.id))
        assertEquals(RequestStage.SENDING, stage)
        assertNull(request.expiresAtMs)
        val id = request.id
        phone.restart()
        phone.app.load()
        assertEquals(RequestStage.SENDING, stage)

        // It got there, and the answer did not come.
        world.isOffline = false
        world.losesAnswer = { method, path -> method == "POST" && path.endsWith("/devices/requests") }
        look()
        assertEquals(RequestStage.SENDING, stage)
        assertEquals(setOf(id), team.requests.keys)

        world.losesAnswer = { _, _ -> false }
        look()
        assertEquals(RequestStage.WAITING, stage)
        assertEquals(id, request.id)
        assertEquals(asking.untilMs, request.expiresAtMs)
        assertEquals(setOf(id), team.requests.keys)
    }

    @Test
    fun `asking again takes back the request before`() = runTest {
        settle()
        val first = ask()
        val fingerprint = request.fingerprint
        val second = ask()
        assertNotEquals(first, second)
        assertNotEquals(fingerprint, request.fingerprint)
        assertEquals("withdrawn", team.requests.getValue(first).outcome)
        assertEquals(second, kept!!.id)
    }

    @Test
    fun `a request that ran out makes room for a new one`() = runTest {
        settle()
        val first = ask()
        world.now += 49 * Asking.HOUR_MS
        look()
        assertOut(RequestEnd.EXPIRED)
        assertEquals(first, view.lastRequest?.id)

        // The same without having noticed.
        ask()
        assertNull(view.lastRequest)
        world.now += 49 * Asking.HOUR_MS
        val third = ask()
        assertEquals(RequestStage.WAITING, stage)
        assertEquals("pending", team.requests.getValue(third).status(world.now))
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a request that was let in meanwhile is not replaced`() = runTest {
        settle()
        val id = ask()
        val keys = kept!!.device
        fun approve() {
            team.answerScan(codes!!.scan!!, laptop)
            team.approve(id, by = laptop, method = 1)
        }

        // It is let in the moment before the server hears that the phone takes the request back.
        world.waits = { method, _ ->
            if (method == "DELETE") {
                world.waits = { _, _ -> }
                approve()
            }
        }
        assertNull(phone.app.ask(team.id))
        assertEquals(setOf(id), team.requests.keys)
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertArrayEquals(keys.seed, phone.keys(team)!!.device!!.seed)
        phone.app.refresh()
        assertIn(id)
    }

    @Test
    fun `a request that was let in meanwhile is not taken back`() = runTest {
        settle()
        val id = ask()
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1)
        assertEquals(TeamTrouble.GONE, phone.app.withdraw(team.id, id))
        assertEquals(id, kept?.id)
        look()
        assertIn(id)
    }

    @Test
    fun `asking again starts from the first record when the records did not pass`() = runTest {
        settle()
        val before = team
        // The server has another team in the place of the one this phone read.
        team = WorldTeam(world, before.id, before.name, desk, mode = 2, recovery = 1)
        team.admit(laptop)
        world.teams[team.id] = team
        phone.app.refresh()
        assertNotNull(view.stop)

        val id = ask()
        assertNull(view.stop)
        look()
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1)
        look()
        assertEquals(TeamStanding.APPROVED, view.standing)
        assertArrayEquals(team.requests.getValue(id).enrollment.sign, phone.keys(team)!!.device!!.sign)
    }

    @Test
    fun `it is said which limit a request ran into`() = runTest {
        settle()
        repeat(5) { team.ask(Gear(tang)) }
        assertEquals(TeamTrouble.TOO_MANY_WAITING, phone.app.ask(team.id))
        assertOut(null)

        repeat(5) { team.ask(Gear(tang)) }
        team.requests.values.forEach { it.outcome = "withdrawn" }
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.ask(team.id))
        assertOut(null)

        world.now += Asking.HOUR_MS
        repeat(19) { team.add(Gear(tang), by = laptop, withKeys = false) }
        assertEquals(TeamTrouble.TOO_MANY_DEVICES, phone.app.ask(team.id))
        assertOut(null)

        // The same when it is only sent later, where nobody asked for a reason.
        world.isOffline = true
        assertEquals(TeamTrouble.UNREACHABLE, phone.app.ask(team.id))
        world.isOffline = false
        look()
        assertOut(null)

        team.gear.values.last { it.person === tang }.let { team.revoke(it, by = laptop) }
        ask()
        assertEquals(RequestStage.WAITING, stage)
    }

    @Test
    fun `requests can be taken back, also those of the other devices`() = runTest {
        settle()
        val own = ask()
        val other = team.ask(Gear(tang))
        phone.app.refresh()
        assertEquals(listOf(other), view.waiting.map { it.request })
        assertNull(phone.app.withdraw(team.id, own))
        assertNull(phone.app.withdraw(team.id, other))
        assertEquals(listOf("withdrawn", "withdrawn"), team.requests.values.map { it.outcome })
        assertTrue(view.waiting.isEmpty())
        assertOut(null)

        // One that the server does not have any more is as good as taken back.
        val gone = ask()
        team.requests.remove(gone)
        assertNull(phone.app.withdraw(team.id, gone))
        assertOut(null)

        // Another device can do it for this phone as well.
        team.requests.getValue(ask()).outcome = "withdrawn"
        look()
        assertOut(null)
    }

    @Test
    fun `it is said who turned a request down`() = runTest {
        settle()
        team.decline(ask(), by = lin)
        look()
        assertOut(RequestEnd.DECLINED)
        assertEquals("Lin Xiao", view.lastRequest!!.byName)
        assertFalse(view.lastRequest!!.isByMe)
        phone.restart()
        phone.app.load()
        assertOut(RequestEnd.DECLINED)

        val again = ask()
        assertNull(view.lastRequest)
        team.decline(again, by = tang)
        look()
        assertTrue(view.lastRequest!!.isByMe)
    }

    @Test
    fun `whoever was turned down goes by digits the next time`() = runTest {
        settle()
        assertFalse(view.goesByDigits)
        // One that ran out was not turned down.
        ask()
        world.now += 49 * Asking.HOUR_MS
        look()
        assertOut(RequestEnd.EXPIRED)
        assertFalse(view.goesByDigits)
        val id = ask()
        assertTrue(request.canBeScanned)
        assertFalse(request.followsDecline)
        team.decline(id, by = tang)
        look()
        assertOut(RequestEnd.DECLINED)
        assertDigitsOnly()
        assertTrue(request.followsDecline)
        assertNull(phone.app.withdraw(team.id, request.id))
        ask()
        assertFalse(request.followsDecline)
        assertFalse(request.canBeScanned)
    }

    @Test
    fun aRateLimitedRetryKeepsTheDeclineAcrossRestart() = runTest {
        settle()
        team.decline(ask(), by = lin)
        look()
        val declined = view.lastRequest!!
        assertEquals(RequestEnd.DECLINED, declined.reason)
        world.instead = { path ->
            if (path.endsWith("/devices/requests")) {
                world.instead = { null }
                TeamWorld.tooMany()
            } else null
        }
        assertEquals(TeamTrouble.TOO_OFTEN, phone.app.ask(team.id))
        phone.restart()
        phone.app.load()
        assertEquals(declined, view.lastRequest)
        assertNull(view.request)
        val retry = ask()
        assertNotEquals(declined.id, retry)
        assertTrue(request.followsDecline)
        phone.restart()
        phone.app.load()
        assertTrue(request.followsDecline)
        assertFalse(request.canBeScanned)
        assertNull(codes!!.scan)
        team.check(retry, laptop)
        look()
        assertNull(showDigits(laptop))
        assertEquals(team.digits(retry, laptop), codes!!.digits)
        answer(true)
        team.approve(retry, by = laptop, method = 2)
        look()
        assertIn(retry)
    }

    @Test
    fun aDeclineWhileReplacingTheRequestAlsoRequiresDigits() = runTest {
        settle()
        val first = ask()
        world.waits = { method, path ->
            if (method == "DELETE" && path.endsWith("/$first")) team.decline(first, by = tang)
        }
        assertNotEquals(first, ask())
        assertEquals("declined", team.requests.getValue(first).outcome)
        assertTrue(request.followsDecline)
        assertFalse(request.canBeScanned)
        assertNull(codes!!.scan)
    }

    @Test
    fun `only the service itself ends a request`() = runTest {
        settle()
        val id = ask()
        val keys = kept!!.device
        val answers = listOf(
            TeamWorld.foreign(403),
            TeamWorld.foreign(404),
            TeamWorld.foreign(502),
            TeamWorld.refusal(503, "server_error"),
            TeamWorld.tooMany(),
        )
        for (answer in answers) {
            world.instead = { path -> answer.takeIf { path.endsWith(id) } }
            look()
            assertNotEquals(TeamReach.ANSWERED, state.reach)
            assertEquals(id, request.id)
            assertEquals(RequestStage.WAITING, stage)
            assertArrayEquals(keys.seed, kept!!.device.seed)
        }
        world.instead = { null }
        team.requests.remove(id)
        look()
        assertEquals(id, request.id)
        assertArrayEquals(keys.seed, kept!!.device.seed)
        world.now += 60_000
        look()
        assertOut(RequestEnd.EXPIRED)
    }

    @Test
    fun `a request stays while the service that lost it is being put back`() = runTest {
        settle()
        val id = ask()
        look()
        val keys = kept!!.device
        team.requests.remove(id)
        fun assertKept() {
            assertEquals(id, request.id)
            assertEquals(RequestStage.WAITING, stage)
            assertArrayEquals(keys.seed, kept!!.device.seed)
        }
        world.isRestoring = true
        look()
        assertTrue(view.isRestoring)
        assertKept()
        assertEquals(TeamTrouble.RESTORING, phone.app.ask(team.id))
        assertKept()

        // The team can be back before the rest, and then only the service itself says so.
        world.isRestoring = false
        world.toNoName = TeamWorld.refusal(409, "restore_replay_mode")
        look()
        assertTrue(view.isRestoring)
        assertKept()
        // Any other answer leaves open whether it is over.
        for (answer in listOf(TeamWorld.foreign(404), TeamWorld.foreign(502), TeamWorld.tooMany())) {
            world.toNoName = answer
            look()
            assertNotEquals(TeamReach.ANSWERED, state.reach)
            assertKept()
        }
        world.toNoName = null
        look()
        assertKept()
        world.now += 60_000
        look()
        assertOut(RequestEnd.EXPIRED)
    }

    @Test
    fun `an approval counts that a restore brings back without its request`() = runTest {
        settle()
        val id = compare()
        team.approve(id, by = laptop, method = 2)
        val bringBack = team.records.loseFrom(team.records.rows.size - 1)
        val asked = team.requests.remove(id)!!
        world.isRestoring = true
        answer(isSame = true)
        assertTrue(view.isRestoring)
        assertEquals(RequestStage.MATCHED, stage)
        bringBack()
        world.isRestoring = false
        look()
        team.requests[id] = asked
        assertIn(id)
    }

    @Test
    fun `a page that waits asks one thing at a time until there is news`() = runTest {
        settle()
        val id = ask()
        suspend fun lookOnce() = phone.app.lookAtRequest(team.id)
        suspend fun assertQuiet(asks: Int = 3) {
            val mark = world.asked.size
            repeat(3) { lookOnce() }
            assertEquals(List(asks) { "/teams/${team.id}/devices/requests/$id" }, world.asked.drop(mark))
        }
        lookOnce()
        assertQuiet()
        team.check(id, laptop)
        lookOnce()
        assertEquals(RequestStage.READY, stage)
        assertQuiet()
        assertNull(phone.app.showDigits(team.id, TeamIds.text(laptop.id)))
        lookOnce()
        assertEquals(RequestStage.COMPARING, stage)
        // What it gave away itself is news once more.
        lookOnce()
        assertQuiet()
        team.approve(id, by = laptop, method = 2)
        lookOnce()
        // The records have it by now, and the rest is up to the user.
        assertEquals(RequestStage.COMPARING, stage)
        assertQuiet(asks = 0)
        assertNull(phone.app.answer(team.id, isSame = true))
        lookOnce()
        assertIn(id)

        world.asked.clear()
        settle()
        val next = ask()
        lookOnce()
        team.decline(next, by = tang)
        lookOnce()
        assertOut(RequestEnd.DECLINED)
    }

    @Test
    fun `an older service is asked without saying what the phone is called`() = runTest {
        settle()
        team.isOld = true
        ask()
        assertEquals(RequestStage.WAITING, stage)
        assertNull(asking.gear.model)
    }

    // By a code.

    @Test
    fun `whoever read the code lets the phone in`() = runTest {
        settle()
        val id = ask()
        // Somebody else would have compared digits.
        team.check(id, desk)
        assertEquals(id, team.answerScan(codes!!.scan!!, laptop))
        look()
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)

        team.approve(id, by = laptop, method = 1)
        look()
        assertIn(id)
        assertEquals(listOf("Settlement"), view.projects.map { it.name })
        assertEquals("Tang Tang", view.devices.single { it.isThisPhone }.approvedBy)

        phone.restart()
        phone.app.load()
        assertEquals(TeamStanding.APPROVED, view.standing)
        phone.app.refresh()
        assertIn(id)
    }

    @Test
    fun `the answer to a code does not start a check of digits`() = runTest {
        settle()
        val id = ask()
        team.answerScan(codes!!.scan!!, laptop)
        for (minutes in listOf(0, 11)) {
            world.now += minutes * 60_000L
            look()
            assertEquals(RequestStage.WAITING, stage)
            assertTrue(request.checks.isEmpty())
            assertEquals(TeamTrouble.TIMED_OUT, showDigits(laptop))
            assertNull(codes!!.digits)
            assertNull(asking.revealed)
        }
        assertEquals(0, askedSince(0, "$id/reveal"))
    }

    @Test
    fun `an approval without the right answer to the code does not count`() = runTest {
        val tablet = Gear(tang, kind = 2)
        val cases = mapOf<String, (String) -> Unit>(
            "none" to { },
            "another" to { id -> team.check(id, laptop) },
            "somebody else's" to { _ -> team.answerScan(codes!!.scan!!, tablet) },
        )
        for ((case, put) in cases) {
            settle()
            team.add(tablet, by = laptop)
            val id = ask()
            put(id)
            team.approve(id, by = laptop, method = 1)
            look()
            assertOut(RequestEnd.UNCONFIRMED)
            assertEquals(listOf("invalid_signature"), alarms(), case)
            phone.app.refresh()
            assertOut(RequestEnd.UNCONFIRMED)
            assertEquals(1, alarms().size, case)
            assertDigitsOnly()
        }
    }

    @Test
    fun `the answer counts however old it is and whoever was revoked since`() = runTest {
        settle()
        val id = ask()
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1)
        team.revoke(laptop)
        world.now += 72 * Asking.HOUR_MS
        look()
        assertIn(id)
    }

    @Test
    fun `an approval ahead of the records keeps its request through an unknown answer and restart`() = runTest {
        settle()
        val id = ask()
        val seed = kept!!.device.seed
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1)
        val catchUp = team.records.loseFrom(team.records.rows.size - 1)
        repeat(3) {
            look()
            assertEquals(TeamStanding.NOT_APPROVED, view.standing)
            assertEquals(id, request.id)
            assertArrayEquals(seed, kept!!.device.seed)
        }
        team.requests.getValue(id).outcome = "processing"
        look()
        assertEquals(TeamReach.UNREACHABLE, state.reach)
        assertNull(view.lastRequest)
        phone.restart()
        phone.app.load()
        assertEquals(id, request.id)
        assertArrayEquals(seed, kept!!.device.seed)
        team.requests.getValue(id).outcome = "approved"
        catchUp()
        look()
        assertIn(id)
    }

    @Test
    fun `an approval seen before restart keeps its seed when the request cannot be found`() = runTest {
        for ((status, code) in listOf(403 to "forbidden", 404 to "not_found")) {
            settle()
            val id = ask()
            val seed = kept!!.device.seed.copyOf()
            team.answerScan(codes!!.scan!!, laptop)
            team.approve(id, by = laptop, method = 1)
            val catchUp = team.records.loseFrom(team.records.rows.size - 1)
            look()
            assertEquals(id, view.request?.id)
            phone.restart()
            phone.app.load()

            val mark = world.asked.size
            world.instead = { path -> if (path.endsWith("/$id")) TeamWorld.refusal(status, code) else null }
            look()
            assertTrue(askedSince(mark, "/devices/requests/$id") > 0)
            assertEquals(TeamStanding.NOT_APPROVED, view.standing)
            assertNull(view.lastRequest)
            assertEquals(id, view.request?.id)
            assertArrayEquals(seed, kept!!.device.seed)
            assertNull(phone.keys(team))

            phone.restart()
            phone.app.load()
            assertEquals(id, kept?.id)
            assertArrayEquals(seed, kept!!.device.seed)
            world.instead = { null }
            catchUp()
            look()
            assertIn(id)
            assertArrayEquals(seed, phone.keys(team)!!.device!!.seed)
        }
    }

    @Test
    fun `a missing request with no approval seen still expires after restart`() = runTest {
        for ((status, code) in listOf(403 to "forbidden", 404 to "not_found")) {
            settle()
            val id = ask()
            look()
            phone.restart()
            phone.app.load()
            world.instead = { path -> if (path.endsWith("/$id")) TeamWorld.refusal(status, code) else null }
            look()
            assertOut(RequestEnd.EXPIRED)
            assertEquals(id, view.lastRequest?.id)
            world.instead = { null }
        }
    }

    @Test
    fun `an approval waits while its request cannot be read`() = runTest {
        settle()
        val id = ask()
        val keys = kept!!.device
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1)
        val answers = listOf(
            TeamWorld.foreign(403),
            TeamWorld.foreign(404),
            TeamWorld.foreign(502),
            TeamWorld.refusal(500, "server_error"),
            TeamWorld.tooMany(),
        )
        for (answer in answers) {
            world.instead = { path -> answer.takeIf { path.endsWith(id) } }
            look()
            assertEquals(TeamStanding.NOT_APPROVED, view.standing)
            assertEquals(id, request.id)
            // The keys that were let in are nowhere else, so nothing new is asked either.
            assertNotNull(phone.app.ask(team.id))
            assertEquals(id, request.id)
            assertArrayEquals(keys.seed, kept!!.device.seed)
        }
        assertEquals(setOf(id), team.requests.keys)
        world.instead = { null }
        // The last answer asked this phone to wait a minute before looking again.
        look()
        assertEquals(id, request.id)
        assertArrayEquals(keys.seed, kept!!.device.seed)
        world.now += 60_000
        look()
        assertIn(id)
    }

    @Test
    fun `an approval whose request is gone is over without an alarm`() = runTest {
        settle()
        val id = ask()
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1)
        team.requests.remove(id)
        look()
        assertOut(RequestEnd.EXPIRED)
        assertTrue(world.alarms.isEmpty())
        ask()
        assertTrue(request.canBeScanned)
    }

    @Test
    fun `an approval of another request does not count`() = runTest {
        settle()
        val id = ask()
        team.answerScan(codes!!.scan!!, laptop)
        team.approve(id, by = laptop, method = 1, request = UUID.randomUUID().toString())
        look()
        assertOut(RequestEnd.UNCONFIRMED)
        assertEquals(listOf("invalid_signature"), alarms())
    }

    // By digits.

    @Test
    fun `both sides have the same digits, and both have to say so`() = runTest {
        settle()
        val id = ask()
        team.check(id, laptop)
        look()
        assertEquals(RequestStage.READY, stage)
        val check = request.checks.single()
        assertEquals("Tang Tang", check.name)
        assertTrue(check.isMine)
        assertEquals(TeamDeviceKind.COMPUTER, check.kind)
        assertEquals(TeamIdentity.fingerprint(laptop.keys.keys()), check.fingerprint)
        assertNull(codes!!.digits)
        assertNull(asking.revealed)

        assertNull(showDigits(laptop))
        assertEquals(RequestStage.COMPARING, stage)
        assertEquals(team.digits(id, laptop), codes!!.digits)

        answer(isSame = true)
        assertEquals(RequestStage.MATCHED, stage)
        assertEquals(team.digits(id, laptop), codes!!.digits)
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)

        team.approve(id, by = laptop, method = 2)
        look()
        assertIn(id)
    }

    @Test
    fun `an approval waits for the user to say that the digits match`() = runTest {
        settle()
        val id = compare()
        val before = view
        team.approve(id, by = laptop, method = 2)
        // However long ago, and whatever happens to the app meanwhile.
        for (minutes in listOf(0, 11, 72 * 60)) {
            world.now += minutes * 60_000L
            look()
            phone.app.refresh()
            phone.restart()
            phone.app.load()
            assertNull(phone.app.ask(team.id))
            assertEquals(before.request, view.request)
            assertNull(view.lastRequest)
            assertEquals(TeamStanding.NOT_APPROVED, view.standing)
            assertEquals(team.digits(id, laptop), codes!!.digits)
        }
        assertEquals(0, askedSince(0, "/envelopes/") + askedSince(0, "/versions/"))
        assertEquals(setOf(id), team.requests.keys)
        assertNull(phone.keys(team))

        answer(isSame = true)
        assertIn(id)
    }

    @Test
    fun `digits that do not match end it on this phone first`() = runTest {
        settle()
        val id = compare()
        world.isOffline = true
        answer(isSame = false)
        assertOut(RequestEnd.DIFFERENT)
        phone.restart()
        phone.app.load()
        assertOut(RequestEnd.DIFFERENT)

        // The other device lets it in all the same.
        world.isOffline = false
        team.approve(id, by = laptop, method = 2)
        repeat(2) { phone.app.refresh() }
        assertOut(RequestEnd.DIFFERENT)
        assertEquals(listOf("invalid_signature"), alarms())
        assertDigitsOnly()
    }

    @Test
    fun `a device without keys that was let in after all is told apart, until it is taken out`() = runTest {
        settle()
        val id = compare()
        world.isOffline = true
        answer(isSame = false)
        world.isOffline = false
        team.approve(id, by = laptop, method = 2)
        phone.app.refresh()
        val useless = TeamIds.text(team.requests.getValue(id).gear.id)
        val useful = TeamIds.text(laptop.id)
        fun devices() = view.devices.associate { it.id to it.isLost }
        assertEquals(mapOf(useless to true, useful to false), devices())
        phone.restart()
        phone.app.load()
        assertEquals(mapOf(useless to true, useful to false), devices())

        // The server shuts it out at once, and the records follow when a device signs them.
        assertNull(phone.app.replace(team.id, setOf(useless)))
        assertEquals(mapOf(useful to false), devices())
        phone.app.refresh()
        assertTrue(TeamIds.hex(useless) in team.records.state.devices)
        assertEquals(mapOf(useful to false), devices())
        assertEquals(RequestStage.WAITING, stage)
    }

    @Test
    fun `a request that was taken back and let in all the same leaves a device that is of no use`() = runTest {
        settle()
        val id = ask()
        assertNull(phone.app.withdraw(team.id, id))
        team.approve(id, by = laptop, method = 2)
        phone.app.refresh()
        assertOut(null)
        assertEquals(TeamIds.text(team.requests.getValue(id).gear.id), view.devices.single { it.isLost }.id)
        assertEquals(listOf(TeamIds.text(laptop.id)), view.otherDevices.map { it.id })
    }

    @Test
    fun `the server hears that a request ended here`() = runTest {
        settle()
        val id = compare()
        world.isOffline = true
        answer(isSame = false)
        world.isOffline = false
        phone.app.refresh()
        assertEquals("withdrawn", team.requests.getValue(id).outcome)
        val mark = world.asked.size
        phone.app.refresh()
        assertEquals(0, askedSince(mark, id))
    }

    @Test
    fun `only the device the digits were compared with lets the phone in`() = runTest {
        val tablet = Gear(tang, kind = 2)
        for (isMatched in listOf(false, true)) {
            settle()
            team.add(tablet, by = laptop)
            val id = ask()
            team.check(id, laptop)
            team.check(id, tablet)
            look()
            assertEquals(2, request.checks.size)
            showDigits(laptop)
            assertEquals(listOf(TeamIds.text(laptop.id)), request.checks.map { it.device })
            // There is no going over to the other one with the same request.
            assertEquals(TeamTrouble.TIMED_OUT, showDigits(tablet))
            if (isMatched) answer(isSame = true)

            team.approve(id, by = tablet, method = 2)
            look()
            assertOut(RequestEnd.UNCONFIRMED)
            assertEquals(listOf("invalid_signature"), alarms())
            assertDigitsOnly()
        }
    }

    @Test
    fun `an approval by digits that nobody compared does not count`() = runTest {
        settle()
        val id = ask()
        team.check(id, laptop)
        look()
        team.approve(id, by = laptop, method = 2)
        look()
        assertOut(RequestEnd.UNCONFIRMED)
        assertEquals(listOf("invalid_signature"), alarms())
    }

    @Test
    fun `records that somebody made up do not let the phone in`() = runTest {
        // Everything this phone ever saw of the team was made up, with people of the same accounts.
        val desk = Gear(lin)
        val laptop = Gear(tang)
        for (method in listOf(1L, 2L)) {
            settle()
            val real = team
            val made = WorldTeam(world, real.id, "Payments", desk, 2, 1)
            made.people[tang.account] = tang
            made.admit(laptop)
            world.teams[real.id] = made
            phone = WorldPhone(world, tang, File(folder, "phone-${phones++}"))
            phone.app.refresh()
            team = made

            val id = ask()
            if (method == 1L) {
                team.check(id, laptop)
                team.approve(id, by = laptop, method = 1)
                look()
                assertOut(RequestEnd.UNCONFIRMED)
            } else {
                team.check(id, laptop)
                look()
                showDigits(laptop)
                team.approve(id, by = laptop, method = 2)
                look()
                assertEquals(RequestStage.COMPARING, stage)
                // The device that is really meant shows other digits, or none.
                answer(isSame = false)
                assertOut(RequestEnd.DIFFERENT)
            }
            assertEquals(listOf("invalid_signature"), alarms())
        }
    }

    @Test
    fun `the step and the digits stay as they are after a restart`() = runTest {
        settle()
        val id = ask()
        team.check(id, laptop)
        look()

        world.losesAnswer = { _, path -> path.endsWith("/reveal") }
        assertNull(showDigits(laptop))
        suspend fun restarted() {
            world.isOffline = true
            phone.restart()
            phone.app.load()
            phone.app.refresh()
            assertEquals(id, request.id)
            assertEquals(listOf(TeamIds.text(laptop.id)), request.checks.map { it.device })
            world.isOffline = false
        }
        assertEquals(RequestStage.CHOSEN, stage)
        restarted()
        assertEquals(RequestStage.CHOSEN, stage)
        assertNull(codes!!.digits)

        // The server took it, and only its answer did not come.
        val mark = world.asked.size
        look()
        assertEquals(RequestStage.COMPARING, stage)
        assertEquals(0, askedSince(mark, "/reveal"))
        val digits = codes!!.digits
        assertEquals(team.digits(id, laptop), digits)
        restarted()
        assertEquals(RequestStage.COMPARING, stage)
        assertEquals(digits, codes!!.digits)

        answer(isSame = true)
        restarted()
        assertEquals(RequestStage.MATCHED, stage)
        assertEquals(digits, codes!!.digits)
        team.approve(id, by = laptop, method = 2)
        look()
        assertIn(id)
    }

    @Test
    fun `ten minutes without an approval end the check`() = runTest {
        for (isMatched in listOf(false, true)) {
            settle()
            val first = compare()
            if (isMatched) answer(isSame = true)
            // Without the server nobody knows whether it was in time.
            world.now += 11 * 60_000L
            world.isOffline = true
            look()
            assertEquals(if (isMatched) RequestStage.MATCHED else RequestStage.COMPARING, stage)
            world.isOffline = false
            look()
            assertEquals(RequestStage.TIMED_OUT, stage)
            assertNull(codes!!.digits)
            phone.restart()
            phone.app.load()
            assertEquals(RequestStage.TIMED_OUT, stage)

            val second = ask()
            assertNotEquals(first, second)
            assertEquals(RequestStage.WAITING, stage)
            assertTrue(request.canBeScanned)
            assertEquals("withdrawn", team.requests.getValue(first).outcome)
            assertTrue(world.alarms.isEmpty())
        }
    }

    @Test
    fun `a check that nobody took up in time takes a new request`() = runTest {
        settle()
        val id = ask()
        team.check(id, laptop)
        world.now += 11 * 60_000L
        look()
        assertEquals(RequestStage.TIMED_OUT, stage)

        // Another device can still do it for the same request.
        val tablet = Gear(tang, kind = 2)
        team.add(tablet, by = laptop)
        team.check(id, tablet)
        look()
        assertEquals(RequestStage.READY, stage)
        assertEquals(listOf(TeamIds.text(tablet.id)), request.checks.map { it.device })
    }

    @Test
    fun `what the digits come from cannot change once it was chosen`() = runTest {
        settle()
        val id = ask()
        team.check(id, laptop)
        look()
        asking.checks.clear()
        team.check(id, laptop)
        showDigits(laptop)
        assertOut(RequestEnd.UNCONFIRMED)
        assertNull(team.requests.getValue(id).revealed)
        assertEquals(listOf("invalid_signature"), alarms())
    }

    @Test
    fun `digits are only compared with who may let the phone in`() = runTest {
        settle()
        val he = Person("He Jia")
        val his = Gear(he)
        team.admit(his)
        val old = Gear(tang)
        team.add(old, by = laptop)
        team.revoke(old, by = laptop)
        val id = ask()
        for (gear in listOf(his, old, Gear(tang))) team.check(id, gear)
        for (namesRevoked in listOf(false, true)) {
            team.namesRevoked = namesRevoked
            look()
            assertEquals(RequestStage.WAITING, stage)
            assertTrue(request.checks.isEmpty())
        }

        // Tang Tang has a computer that can do it, so whoever manages the team cannot.
        team.promote(he)
        look()
        assertTrue(request.checks.isEmpty())
        team.revoke(laptop)
        look()
        assertEquals(listOf(TeamIds.text(his.id)), request.checks.map { it.device })
        assertFalse(request.checks.single().isMine || request.checks.single().isOwner)
        team.check(id, team.owner)
        look()
        assertEquals(TeamIds.text(team.owner.id), request.checks.single { it.isOwner }.device)

        // Whose it is stays known.
        assertNull(showDigits(team.owner))
        world.isOffline = true
        phone.restart()
        phone.app.load()
        assertTrue(request.checks.single().isOwner)
        world.isOffline = false

        // Whoever owns the team is not let in by the others who manage it, even without any device in it.
        val hers = WorldPhone(world, lin, File(folder, "phone-${phones++}"))
        hers.app.refresh()
        assertNull(hers.app.ask(team.id))
        team.check(hers.view(team).request!!.id, his)
        for (hasDevice in listOf(true, false)) {
            if (!hasDevice) team.revoke(team.owner)
            hers.app.look(team.id)
            assertTrue(hers.view(team).request!!.checks.isEmpty())
        }
    }

    // Somebody new.

    /** Compares digits with Lin Xiao's computer, which then lets in the first device of Tang Tang. */
    private suspend fun join(recovery: Int = 1): String {
        settle(withLaptop = false, recovery)
        val id = compare(by = desk)
        answer(isSame = true)
        team.approve(id, by = desk, method = 4)
        look()
        return id
    }

    @Test
    fun `whoever is new looks at the team once more before it opens`() = runTest {
        val id = join()
        val facts = TeamFacts(isRecoverable = false)
        for (isAfterRestart in listOf(false, true)) {
            if (isAfterRestart) {
                phone.restart()
                phone.app.load()
            }
            assertEquals(RequestStage.CONFIRMING, stage)
            assertEquals(facts, request.facts)
            assertEquals(lin.account, request.owner)
            assertEquals(lin.account, request.approver)
            assertEquals("Lin Xiao", view.members.first { it.account == request.owner }.name)
            phone.app.refresh()
        }
        assertEquals(TeamStanding.NOT_APPROVED, view.standing)
        assertEquals(0, askedSince(0, "/envelopes/") + askedSince(0, "/versions/"))
        assertNull(phone.keys(team))

        assertNull(confirm(facts))
        assertIn(id)
    }

    @Test
    fun `what the user looked at has to be what the records say`() = runTest {
        val id = join(recovery = 2)
        val facts = request.facts!!
        assertTrue(facts.isRecoverable)
        assertNotNull(facts.fingerprint)
        assertNotNull(confirm(TeamFacts(isRecoverable = false)))
        assertEquals(RequestStage.CONFIRMING, stage)
        assertNull(phone.keys(team))
        assertNull(confirm(facts))
        assertIn(id)
    }

    @Test
    fun `whoever does not want in after all leaves nothing behind`() = runTest {
        val id = join()
        assertNull(phone.app.giveUp(team.id))
        assertOut(null)
        repeat(2) { look() }
        assertOut(null)
        assertEquals(1, askedSince(0, "$id/reveal"))
        assertTrue(world.alarms.isEmpty())
        assertDigitsOnly()
    }

    // In turn.

    @OptIn(ExperimentalCoroutinesApi::class)
    @Test
    fun `what the user does goes ahead of a slow reading`() = runTest {
        settle()
        compare()
        val gate = CompletableDeferred<Unit>()
        world.waits = { _, path -> if ("/members" in path) gate.await() }
        val reading = launch { phone.app.refresh() }
        runCurrent()
        assertTrue(state.isRefreshing)
        assertNull(phone.app.answer(team.id, isSame = false))
        assertOut(RequestEnd.DIFFERENT)

        gate.complete(Unit)
        reading.join()
        assertFalse(state.isRefreshing)
        assertEquals(TeamReach.ANSWERED, state.reach)
        assertOut(RequestEnd.DIFFERENT)
    }
}
