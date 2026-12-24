package com.anzhiyu.yuyucode.kit.teams

import com.anzhiyu.yuyucode.kit.teamcrypto.SignedRecord
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamIdentity
import com.anzhiyu.yuyucode.kit.teamcrypto.TeamSuite
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.UUID

/** How a phone lets other devices in to a team, by the code they show or by digits. */
class TeamApprovingTest {
    @TempDir
    lateinit var folder: File

    private val world = TeamWorld()
    private val lin = Person("Lin Xiao")
    private val tang = Person("Tang Tang")
    private val he = Person("Su He")
    private val desk = Gear(lin, model = "MacBook Pro")
    private var team = world.team("Payments", desk)

    /** Who lets others in, with this phone unless a test is about somebody else. It is Lin Xiao's. */
    private lateinit var phone: WorldPhone
    private var phones = 0

    private val view get() = phone.view(team)

    private fun newPhone(person: Person) = WorldPhone(world, person, File(folder, "phone-${phones++}"))

    /** A phone of [person] that is in already. */
    private suspend fun approved(person: Person, by: Gear): WorldPhone {
        val phone = newPhone(person)
        phone.identify(team)
        if (records.state.devices.values.any { it.account == person.hex && !it.revoked }) team.add(phone.gear, by) else team.admit(phone.gear, by)
        phone.app.refresh()
        assertEquals(TeamStanding.APPROVED, phone.view(team).standing)
        return phone
    }

    private val records get() = team.records

    /** Starts anew, with a team that nothing has happened in. */
    private suspend fun settle() {
        team = world.team("Payments", desk)
        phone = approved(lin, by = desk)
        world.alarms.clear()
        world.sent.clear()
    }

    /** A phone of [person] that asks to be let in. */
    private suspend fun asking(person: Person = lin): WorldPhone {
        team.people[person.account] = person
        val new = newPhone(person)
        new.app.refresh()
        assertNull(new.app.ask(team.id))
        return new
    }

    /** A phone of [person] that came with an invitation and asks to be let in. */
    private suspend fun joining(person: Person, link: String): WorldPhone {
        val new = newPhone(person)
        val invitation = TeamInvitation.of(link)!!
        val seen = (new.app.read(invitation) as InviteAnswer.Shown).preview
        assertNull(new.app.join(invitation, seen))
        return new
    }

    private val WorldPhone.request get() = view(team).request!!
    private val WorldPhone.codes get() = app.state.value.codes.getValue(team.id)
    private val WorldPhone.code get() = ScannedDevice.of(codes.scan!!)!!
    private val WorldPhone.digits get() = codes.digits!!.split(' ')
    private val WorldPhone.isIn get() = view(team).standing == TeamStanding.APPROVED

    private suspend fun WorldPhone.look() = app.look(team.id)

    /** What an app does after letting somebody in. */
    private suspend fun follow() {
        phone.app.tend(team.id)
        phone.look()
    }

    private suspend fun start(request: String): TeamTrouble? = phone.app.startCheck(team.id, request)

    /** Compares digits with a phone that asks, up to where both have them. Gives what the other one shows. */
    private suspend fun compare(new: WorldPhone): List<String> {
        val id = new.request.id
        phone.look()
        assertNull(start(id))
        new.look()
        assertNull(new.app.showDigits(team.id, TeamIds.text(phone.gear.id)))
        new.look()
        assertNull(phone.app.lookAtCheck(team.id, id))
        assertTrue(checkOf(id).isReady)
        return new.digits
    }

    /** The same with a device that has no app here. */
    private suspend fun compare(request: String): List<String> {
        phone.look()
        assertNull(start(request))
        val shown = team.show(request, phone.gear)
        assertNull(phone.app.lookAtCheck(team.id, request))
        assertTrue(checkOf(request).isReady)
        return shown
    }

    /** This phone compares its digits with [other]. */
    private suspend fun WorldPhone.compareWith(other: Gear) {
        team.check(request.id, other)
        look()
        assertNull(app.showDigits(team.id, TeamIds.text(other.id)))
        look()
        assertEquals(3, digits.size)
    }

    private suspend fun approve(request: String, digits: List<String>, project: String? = null): TeamTrouble? =
        phone.app.approve(team.id, request, digits, project)

    private fun waiting(request: String) = view.waiting.single { it.request == request }

    private fun checkOf(request: String) = waiting(request).check!!

    private fun askedSince(mark: Int, part: String): Int = world.asked.drop(mark).count { part in it }

    private fun alarms() = world.alarms.map { it.getValue("reasonCode").jsonPrimitive.content }

    /** Nothing was signed, and the team goes on. */
    private fun assertUntouched(rows: Int) {
        assertEquals(rows, records.rows.size)
        assertNull(view.stop)
        assertTrue(world.alarms.isEmpty())
    }

    /** The server does not give what it gave before, so the team is stopped here and nothing was signed. */
    private suspend fun assertStopped(rows: Int, trouble: TeamTrouble?) {
        assertEquals(TeamTrouble.DIFFERENT, trouble)
        assertEquals("invalid_signature", view.stop?.reason)
        assertEquals(rows, records.rows.size)
        phone.look()
        assertEquals(listOf("invalid_signature"), alarms())
    }

    /** Puts other keys in the place of those that a device asked with, properly signed. */
    private fun replaceKeys(asking: Asking) {
        val other = TeamSuite.generateDevice()
        asking.record = TeamIdentity.signEnrollment(asking.enrollment.copy(sign = other.sign, kem = other.kem), other.seed)
    }

    // By a code.

    @Test
    fun `a phone lets in another one that shows its code`() = runTest {
        settle()
        val project = team.project("Settlement")
        val laptop = Gear(tang)
        team.admit(laptop)
        project.place(tang)
        records.resource(desk, UUID.randomUUID().toString(), "Release checklist", "Check twice.")
        phone.app.refresh()
        val new = asking()
        val device = new.code
        assertEquals(team.id to TeamIds.text(world.instance), device.team to device.instance)

        world.sent.clear()
        val found = phone.app.recognise(device) as ScanResult.Mine
        assertEquals(new.request.fingerprint, found.device.fingerprint)
        assertEquals(new.request.id, found.device.request)
        assertTrue(found.device.isMine)
        // Nothing is said before the user agrees.
        assertTrue(world.sent.isEmpty())

        val (rows, epoch, mark) = Triple(records.rows.size, records.state.epoch, world.asked.size)
        assertNull(phone.app.approve(device))
        // The other phone takes no approval without the answer, so that comes first.
        val written = world.asked.drop(mark).map { it.substringAfterLast('/') }.filter { it == "sas" || it == "approve" }
        assertEquals(listOf("sas", "approve"), written)
        assertEquals(rows + 1, records.rows.size)
        assertEquals(epoch, records.state.epoch)
        assertTrue(view.waiting.isEmpty())
        val done = view.handled.single()
        assertTrue(done.isApproved && done.isByMe && done.isMine)
        assertEquals(world.now, done.atMs)

        new.look()
        assertTrue(new.isIn)
        assertNull(new.view(team).lastRequest)
        follow()
        new.app.refresh()
        val seen = new.view(team)
        assertEquals(listOf(TeamAccess.READY, TeamAccess.READY), listOf(seen.access) + seen.projects.map { it.access })
        assertEquals("Settlement", seen.projects.single().name)
        assertEquals("Release checklist", seen.resources.single().name)
        assertFalse(seen.isFilling)
        assertEquals(done, view.handled.single())
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `the code of somebody else's device lets nothing in`() = runTest {
        settle()
        team.admit(Gear(tang))
        // Tang Tang lets in what is theirs with the device they have.
        val theirs = asking(tang).code
        assertEquals(ScanResult.NotMine(null), phone.app.recognise(theirs))
        // Somebody who is new is let in with digits.
        team.invite(he)
        val newcomer = asking(he)
        val found = phone.app.recognise(newcomer.code) as ScanResult.NotMine
        assertEquals("Su He" to newcomer.request.fingerprint, found.device?.let { it.name to it.fingerprint })

        val rows = records.rows.size
        val mark = world.asked.size
        for (code in listOf(theirs, newcomer.code)) assertEquals(TeamTrouble.NOT_ALLOWED, phone.app.approve(code))
        assertEquals(0, askedSince(mark, "/sas") + askedSince(mark, "/approve"))
        assertUntouched(rows)
    }

    @Test
    fun `what is no code of a device is not taken for one`() = runTest {
        settle()
        val code = asking().codes.scan!!
        assertEquals(team.id, ScannedDevice.of(" $code\n")?.team)
        for (text in listOf("", "https://yuyu.example/i/abc", code.dropLast(1), code + "A", code.replace("team", "teem"))) {
            assertNull(ScannedDevice.of(text), text)
        }
        // One of a team that is not on this phone.
        val other = world.team("Support", Gear(tang))
        val stray = ScannedDevice.of(other.requests.getValue(other.ask(Gear(lin))).code)!!
        assertEquals(ScanResult.Stuck(TeamTrouble.GONE), phone.app.recognise(stray))
        assertEquals(TeamTrouble.GONE, phone.app.approve(stray))
    }

    @Test
    fun `printing what a code says shows nothing of the code`() = runTest {
        settle()
        val new = asking()
        val printed = "${new.code} ${phone.app.recognise(new.code)}"
        val secret = new.store.request(lin.account, team.id)!!.secret!!
        for (text in listOf(new.codes.scan!!.takeLast(20), TeamBytes.encode(secret), TeamSuite.hexEncode(secret), secret.contentToString())) {
            assertFalse(text in printed)
        }
    }

    @Test
    fun `a code whose request is over is nothing out of the ordinary`() = runTest {
        suspend fun assertOver(trouble: TeamTrouble, end: suspend (WorldPhone) -> Unit) {
            settle()
            val new = asking()
            val code = new.code
            end(new)
            val rows = records.rows.size
            assertEquals(ScanResult.Stuck(trouble), phone.app.recognise(code))
            assertEquals(trouble.takeIf { it != TeamTrouble.ALREADY }, phone.app.approve(code))
            assertTrue(view.waiting.isEmpty())
            assertUntouched(rows)
        }
        assertOver(TeamTrouble.GONE) { new -> new.app.withdraw(team.id, new.request.id) }
        assertOver(TeamTrouble.GONE) { world.now += 49 * Asking.HOUR_MS }
        assertOver(TeamTrouble.ALREADY) { new -> team.approve(new.request.id, by = desk, method = 1) }
        assertTrue(view.handled.single().isByMe)
        // The records say so as well when the server has forgotten the request.
        assertOver(TeamTrouble.ALREADY) { new ->
            team.approve(new.request.id, by = desk, method = 1)
            team.requests.remove(new.request.id)
        }
        // Digits were compared with it, and the user has put it aside.
        assertOver(TeamTrouble.GONE) { new ->
            assertNull(start(new.request.id))
            assertNull(phone.app.dismiss(team.id, new.request.id))
        }
    }

    @Test
    fun `a code and a request that do not match stop the team`() = runTest {
        suspend fun assertHeld(change: (Asking) -> Unit) {
            for (isSeenFirst in listOf(true, false)) {
                settle()
                val new = asking()
                val code = new.code
                if (isSeenFirst) assertTrue(phone.app.recognise(code) is ScanResult.Mine)
                change(team.requests.getValue(new.request.id))
                val (rows, mark) = records.rows.size to world.asked.size
                val trouble = if (isSeenFirst) phone.app.approve(code) else (phone.app.recognise(code) as ScanResult.Stuck).trouble
                assertStopped(rows, trouble)
                assertEquals(TeamTrouble.STOPPED, phone.app.approve(code))
                assertEquals(0, askedSince(mark, "/sas") + askedSince(mark, "/approve"))
            }
        }
        assertHeld(::replaceKeys)
        assertHeld { it.record = SignedRecord(it.record.body, ByteArray(64)) }
    }

    @Test
    fun `the answer to a code is given once and counts for good`() = runTest {
        settle()
        val new = asking()
        world.losesAnswer = { _, path -> path.endsWith("/sas") }
        assertEquals(TeamTrouble.UNREACHABLE, phone.app.approve(new.code))
        assertEquals(1, team.requests.getValue(new.request.id).checks.size)

        // It got there, and is not sent again, however long that was ago.
        world.losesAnswer = { _, _ -> false }
        world.now += 25 * 60_000L
        val mark = world.asked.size
        assertNull(phone.app.approve(new.code))
        assertEquals(0, askedSince(mark, "/sas"))
        new.look()
        assertTrue(new.isIn)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a code does not count any more once digits are compared`() = runTest {
        settle()
        val new = asking()
        val rows = records.rows.size
        phone.look()
        assertNull(start(new.request.id))
        assertEquals(TeamTrouble.CHECK_STARTED, phone.app.approve(new.code))

        // The same when the other phone compares its digits with another device.
        val second = asking()
        val code = second.code
        second.compareWith(desk)
        assertEquals(TeamTrouble.CHECK_STARTED, phone.app.approve(code))
        assertUntouched(rows)
    }

    @Test
    fun `digits are not compared any more once a code was answered`() = runTest {
        settle()
        val new = asking()
        val rows = records.rows.size
        world.instead = { path -> TeamWorld.foreign(502).takeIf { path.endsWith("/approve") } }
        assertEquals(TeamTrouble.UNREACHABLE, phone.app.approve(new.code))
        world.instead = { null }
        phone.look()
        assertEquals(TeamTrouble.CODE_ANSWERED, start(new.request.id))
        world.now += Asking.CHECK_MS
        assertEquals(TeamTrouble.CODE_ANSWERED, start(new.request.id))
        assertNull(waiting(new.request.id).check)
        assertUntouched(rows)
        // The code itself still counts.
        assertNull(phone.app.approve(new.code))
        new.look()
        assertTrue(new.isIn)
    }

    @Test
    fun `an approval whose answer got lost is not made twice`() = runTest {
        settle()
        val rows = records.rows.size
        val byCode = asking()
        world.losesAnswer = { _, path -> path.endsWith("/approve") }
        assertEquals(TeamTrouble.UNREACHABLE, phone.app.approve(byCode.code))
        assertEquals(rows + 1, records.rows.size)
        assertNull(phone.app.approve(byCode.code))
        assertEquals(rows + 1, records.rows.size)
        assertTrue(view.handled.first().isByMe)

        world.losesAnswer = { _, _ -> false }
        val byDigits = asking()
        val digits = compare(byDigits)
        world.losesAnswer = { _, path -> path.endsWith("/approve") }
        assertEquals(TeamTrouble.UNREACHABLE, approve(byDigits.request.id, digits))
        // Looking is enough to find out that it is done.
        world.losesAnswer = { _, _ -> false }
        phone.look()
        assertEquals(rows + 2, records.rows.size)
        assertTrue(view.waiting.isEmpty())
        assertEquals(listOf(byDigits.request.id, byCode.request.id), view.handled.map { it.request })
        assertTrue(view.handled.all { it.isApproved && it.isByMe })
    }

    @Test
    fun `it is said who was faster`() = runTest {
        settle()
        val admin = Gear(he)
        team.admit(admin)
        team.promote(he)
        team.invite(tang)
        val theirs = asking(tang)
        val digits = compare(theirs)
        team.check(theirs.request.id, admin)
        team.approve(theirs.request.id, by = admin, method = 4)
        val rows = records.rows.size
        assertEquals(TeamTrouble.ALREADY, approve(theirs.request.id, digits))
        val done = view.handled.single()
        assertEquals("Su He" to "Tang Tang", done.byName to done.name)
        assertFalse(done.isByMe || done.isMine || done.isByOwner)

        // Another device of the same person is as good as this phone.
        val mine = asking()
        team.answerScan(mine.codes.scan!!, desk)
        team.approve(mine.request.id, by = desk, method = 1)
        assertNull(phone.app.approve(mine.code))
        assertTrue(view.handled.first().run { isByMe && !isByOwner })
        assertUntouched(rows + 1)

        // The owner can be known by that alone.
        phone = approved(he, by = admin)
        val another = asking(Person("Zhou Yuan"))
        phone.look()
        team.check(another.request.id, desk)
        team.approve(another.request.id, by = desk, method = 4)
        phone.look()
        assertTrue(view.handled.first().run { request == another.request.id && isByOwner && !isByMe })
    }

    @Test
    fun `an approval follows a record that came in between`() = runTest {
        settle()
        team.admit(Gear(tang))
        val new = asking()
        var changes = 1
        world.waits = { _, path ->
            if (path.endsWith("/approve") && changes-- > 0) {
                if (records.state.members.getValue(tang.hex).role == 1) team.demote(tang) else team.promote(tang)
            }
        }
        assertNull(phone.app.approve(new.code))
        new.look()
        assertTrue(new.isIn)

        // Not for ever, as somebody has to look what is going on.
        val another = asking()
        changes = 2
        val rows = records.rows.size
        assertEquals(TeamTrouble.CHANGED, phone.app.approve(another.code))
        assertUntouched(rows + 2)
        changes = 0
        assertNull(phone.app.approve(another.code))
        another.look()
        assertTrue(another.isIn)
    }

    @Test
    fun `nothing is signed while something is in the way`() = runTest {
        settle()
        val new = asking()
        val code = new.code
        val id = new.request.id
        phone.look()
        // Without a name for a team this only asks whether a backup is being put back.
        fun written() = world.sent.count { it != "{}" }
        suspend fun assertHeld(trouble: TeamTrouble) {
            val (rows, sent) = records.rows.size to written()
            assertEquals(trouble, phone.app.approve(code))
            assertEquals(ScanResult.Stuck(trouble), phone.app.recognise(code))
            assertEquals(trouble, start(id))
            assertEquals(rows to sent, records.rows.size to written())
            assertEquals(listOf(id), view.waiting.map { it.request })
            assertNull(waiting(id).check)
        }

        world.isOffline = true
        assertHeld(TeamTrouble.UNREACHABLE)
        world.isOffline = false
        phone.signIn.isSignedIn = false
        assertHeld(TeamTrouble.SIGN_IN)
        phone.signIn.isSignedIn = true
        team.isRestoring = true
        assertHeld(TeamTrouble.RESTORING)
        team.isRestoring = false
        // It may not be on the list again yet.
        team.people.remove(lin.account)
        world.toNoName = TeamWorld.refusal(409, "restore_replay_mode")
        assertHeld(TeamTrouble.RESTORING)
        assertTrue(view.isRestoring)
        world.toNoName = null
        team.people[lin.account] = lin
        // A server that is behind may lack the very thing that somebody else just did.
        val bringBack = records.loseFrom(records.rows.size - 1)
        assertHeld(TeamTrouble.FAILED)
        bringBack()

        // The keys have to change first, which others do.
        team.demand("restore")
        val rows = records.rows.size
        assertEquals(TeamTrouble.REKEYING, phone.app.approve(code))
        assertUntouched(rows)
        team.tasks.clear()
        assertNull(phone.app.approve(code))
        assertUntouched(rows + 1)
    }

    @Test
    fun `a page that waits for others asks one thing at a time until there is news`() = runTest {
        settle()
        suspend fun lookOnce() = phone.app.lookAtWaiting(team.id)
        suspend fun assertQuiet() {
            val mark = world.asked.size
            repeat(3) { lookOnce() }
            assertEquals(List(3) { "/teams/${team.id}/devices/requests" }, world.asked.drop(mark))
        }
        assertQuiet()
        val new = asking()
        lookOnce()
        assertEquals(listOf(new.request.id), view.waiting.map { it.request })
        assertQuiet()
        assertNull(new.app.withdraw(team.id, new.request.id))
        lookOnce()
        assertTrue(view.waiting.isEmpty())
        assertQuiet()

        // Also for who is not in, about the other devices of the same person.
        val outside = asking()
        val second = team.ask(Gear(lin))
        outside.app.lookAtWaiting(team.id)
        assertEquals(listOf(second), outside.view(team).waiting.map { it.request })
        val mark = world.asked.size
        repeat(3) { outside.app.lookAtWaiting(team.id) }
        assertEquals(List(3) { "/teams/${team.id}/devices/requests" }, world.asked.drop(mark))
    }

    @Test
    fun `a phone that is not in lets nobody in`() = runTest {
        settle()
        val code = asking().code
        val outside = asking()
        assertEquals(TeamTrouble.NOT_ALLOWED, outside.app.approve(code))
        assertEquals(TeamTrouble.NOT_ALLOWED, outside.app.startCheck(team.id, code.request))
        team.revoke(phone.gear)
        assertEquals(TeamTrouble.NOT_ALLOWED, phone.app.approve(code))
        assertEquals(TeamEnding.REVOKED, view.ending)
        assertTrue(world.alarms.isEmpty())
    }

    // The keys to what was there before.

    @Test
    fun `whoever was let in gets every earlier key, once`() = runTest {
        settle()
        val project = team.project("Settlement")
        repeat(3) { team.admit(Gear(Person("Somebody"))) }
        project.place(tang.also { team.admit(Gear(tang)) })
        phone.app.refresh()
        // One that another device let in is looked after by that one.
        val other = Gear(lin)
        team.add(other, by = desk, withKeys = false)
        val new = asking()
        assertNull(phone.app.approve(new.code))
        val device = TeamSuite.hexEncode(new.store.request(lin.account, team.id)!!.deviceId)
        // The keys of projects go after that, and wait while the service does not take them.
        team.demand("restore", project)
        follow()
        assertTrue(team.handedOver.all { it.first == null })
        team.tasks.clear()
        // A server that is behind may not know the device.
        val bringBack = records.loseFrom(records.rows.size - 1)
        val before = world.asked.size
        follow()
        assertEquals(0, askedSince(before, "/envelopes"))
        bringBack()
        phone.restart()
        phone.app.refresh()
        val wanted = (1..records.state.epoch).map { Triple(null, it, device) } +
            (1..project.records.state.epoch).map { Triple(project.id, it, device) }
        assertEquals(wanted.toSet(), team.handedOver.toSet())
        assertEquals(wanted.size, team.handedOver.size)
        // The newest first, as that is what everything now needs.
        assertEquals((1..project.records.state.epoch).reversed().toList(), team.handedOver.filter { it.first == project.id }.map { it.second })

        val mark = world.asked.size
        follow()
        phone.restart()
        phone.app.refresh()
        assertEquals(0, world.asked.drop(mark).count { it.endsWith("/envelopes") })
        new.app.refresh()
        assertFalse(new.view(team).isFilling)
        assertEquals(new.keys(team)!!.team.keys, (1..records.state.epoch).toSet())
    }

    @Test
    fun `a key that is not the signed one is not handed on`() = runTest {
        settle()
        team.admit(Gear(tang))
        phone.app.refresh()
        val keys = phone.keys(team)!!
        phone.store.saveKeys(lin.account, team.id, keys.with(null, mapOf(1L to ByteArray(32))))
        phone.restart()
        phone.app.load()
        val new = asking()
        assertNull(phone.app.approve(new.code))
        phone.app.tend(team.id)
        assertEquals(listOf(2L), team.handedOver.map { it.second })
        // Reading all of the team gets the right one, which goes on from here.
        phone.look()
        assertEquals(listOf(2L, 1L), team.handedOver.map { it.second })
    }

    /** Takes this phone out of the team. */
    private suspend fun leave(): TeamTrouble? = phone.app.revoke(team.id, TeamIds.text(phone.gear.id))

    /** Has another phone ask and lets it in by its code. Gives what tells whether it has keys of a project by now. */
    private suspend fun letInAnother(): Pair<WorldPhone, (WorldProject) -> Boolean> {
        val new = asking()
        val device = TeamSuite.hexEncode(new.store.request(lin.account, team.id)!!.deviceId)
        assertNull(phone.app.approve(new.code))
        return new to { project -> project.records.envelopes.keys.any { it.second == device } }
    }

    @Test
    fun `a phone that takes itself out hands over before that what only it does`() = runTest {
        settle()
        team.admit(Gear(he))
        val project = team.project("Settlement")
        val other = team.project("Migration")
        phone.app.refresh()
        // One key came since this phone read the project.
        other.place(he)
        val (new, hasKeysOf) = letInAnother()
        assertFalse(hasKeysOf(project) || hasKeysOf(other))
        val rows = records.rows.size

        // It stays in while some of that does not get there.
        world.instead = { path -> TeamWorld.foreign(503).takeIf { path.endsWith("${other.id}/envelopes") } }
        assertEquals(TeamTrouble.UNREACHABLE, leave())
        assertTrue(hasKeysOf(project))
        world.instead = { null }
        team.demand("restore", other)
        assertEquals(TeamTrouble.REKEYING, leave())
        assertFalse(hasKeysOf(other))
        assertEquals(rows, records.rows.size)

        team.tasks.clear()
        assertNull(leave())
        assertTrue(hasKeysOf(other))
        assertTrue(team.isRevoked(phone.gear))
        new.app.refresh()
        assertTrue(new.isIn)
        assertFalse(new.view(team).isFilling)
        assertTrue(new.view(team).projects.all { it.access == TeamAccess.READY })
    }

    @Test
    fun `a project that stopped keeps a phone in only while it has keys of it to hand over`() = runTest {
        for (isHandedOver in listOf(false, true)) {
            settle()
            val project = team.project("Settlement")
            phone.app.refresh()
            val (_, hasKeysOf) = letInAnother()
            if (isHandedOver) follow()
            val lost = UUID.randomUUID().toString()
            project.repository("https://git.example.com/pay/settle", id = lost)
            project.records.items.remove("repositories/$lost/versions/1")
            assertEquals(TeamTrouble.STOPPED.takeUnless { isHandedOver }, leave())
            assertTrue(view.projects.single().stop != null)
            assertEquals(isHandedOver, team.isRevoked(phone.gear))
            assertEquals(isHandedOver, hasKeysOf(project))
            if (isHandedOver) continue

            // When the server is to be forgotten the keys go in any case.
            phone.app.leaveAll()
            assertTrue(team.isRevoked(phone.gear))
            assertFalse(hasKeysOf(project))
        }
    }

    @Test
    fun `a phone that is to forget the server hands over what it can`() = runTest {
        settle()
        val project = team.project("Settlement")
        phone.app.refresh()
        val (_, hasKeysOf) = letInAnother()
        phone.app.leaveAll()
        assertTrue(team.isRevoked(phone.gear))
        assertTrue(hasKeysOf(project))
    }

    // By digits.

    @Test
    fun `both phones come to the same digits`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        val rows = records.rows.size
        val digits = compare(new)
        for ((group, typed) in digits.withIndex()) {
            assertTrue(phone.app.isRight(id, group, typed))
            assertFalse(phone.app.isRight(id, group, typed.dropLast(1) + (9 - typed.last().digitToInt())))
            assertFalse(phone.app.isRight(id, group, ""))
        }
        assertFalse(phone.app.isRight(id, 3, digits[0]))
        // This phone only compares. It has nothing to show, and keeps nothing.
        for (text in listOf(new.codes.digits!!, digits.joinToString(""))) {
            assertFalse(text in phone.app.state.value.toString())
            assertFalse(text in String(store(phone).encoded()))
        }

        assertNull(approve(id, digits))
        assertUntouched(rows + 1)
        assertTrue(view.handled.single().isByMe)
        assertFalse(phone.app.isRight(id, 0, digits[0]))
        // The other phone waits for its user to agree as well.
        new.look()
        assertFalse(new.isIn)
        new.app.answer(team.id, isSame = true)
        new.look()
        assertTrue(new.isIn)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `only all three groups in their order let a device in`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        val rows = records.rows.size
        phone.look()
        assertNull(start(id))
        // Nothing came from the other phone yet.
        assertEquals(TeamTrouble.WRONG_DIGITS, approve(id, listOf("00000", "00000", "00000")))
        val digits = compare(new)
        val wrong = listOf(digits.reversed(), digits.take(2), digits + digits[0], listOf(digits.joinToString("")), emptyList())
        for (typed in wrong.filter { it != digits }) assertEquals(TeamTrouble.WRONG_DIGITS, approve(id, typed))
        assertUntouched(rows)
        // It can be typed again.
        assertNull(approve(id, digits))
        assertUntouched(rows + 1)
    }

    @Test
    fun `a check that was begun goes on as it was`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        phone.look()
        var kept: Int? = null
        world.instead = { path ->
            if (path.endsWith("/sas")) kept = store(phone).checks.size
            null
        }
        // It got there, and the answer did not come.
        world.losesAnswer = { _, path -> path.endsWith("/sas") }
        assertEquals(TeamTrouble.UNREACHABLE, start(id))
        assertEquals(1, kept)
        phone.restart()
        phone.app.load()
        world.losesAnswer = { _, _ -> false }
        assertNull(start(id))
        val check = team.requests.getValue(id).checks.single()
        assertEquals(check.untilMs, checkOf(id).expiresAtMs)

        // The digits are gone with the app, and there again after a look.
        val digits = compare(new)
        phone.restart()
        phone.app.load()
        assertFalse(checkOf(id).isReady)
        assertFalse(phone.app.isRight(id, 0, digits[0]))
        assertNull(phone.app.lookAtCheck(team.id, id))
        assertTrue(checkOf(id).isReady)
        assertNull(approve(id, digits))
        assertEquals(1, team.requests.getValue(id).checks.size)
    }

    @Test
    fun `a check has ten minutes at most, also when the server's clock is ahead`() {
        val now = 1_700_000_000_000
        val tenMinutes = 10 * 60_000L
        val own = ApprovalCheck(expiresAtMs = now + tenMinutes)
        val offered = DeviceCheck("d", "a", kind = TeamDeviceKind.PHONE, fingerprint = "", expiresAtMs = now + tenMinutes)
        for (endsAtMs in listOf(own::endsAtMs, offered::endsAtMs)) {
            assertEquals(now - 2_000 + tenMinutes, endsAtMs(now - 2_000))
            assertEquals(now + tenMinutes, endsAtMs(now))
            assertEquals(now + tenMinutes, endsAtMs(now + 60_000))
        }
    }

    @Test
    fun `a check that ran out takes a new request`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        val digits = compare(new)
        val rows = records.rows.size
        world.now += Asking.CHECK_MS
        assertEquals(TeamTrouble.TIMED_OUT, approve(id, digits))
        assertTrue(checkOf(id).isOver)
        assertEquals(TeamTrouble.TIMED_OUT, start(id))
        phone.restart()
        phone.app.refresh()
        assertTrue(checkOf(id).isOver)
        assertUntouched(rows)

        // Once the user has seen that, it is off the list for good.
        assertNull(phone.app.dismiss(team.id, id))
        assertTrue(view.waiting.isEmpty())
        phone.restart()
        phone.app.refresh()
        assertTrue(view.waiting.isEmpty())
        assertNull(new.app.ask(team.id))
        phone.look()
        assertEquals(new.request.id, view.waiting.single().request)
        assertNull(view.waiting.single().check)
        assertNull(approve(new.request.id, compare(new)))
    }

    @Test
    fun `a check that nobody took up in time is over`() = runTest {
        settle()
        val new = asking()
        phone.look()
        assertNull(start(new.request.id))
        val mark = world.asked.size
        assertNull(phone.app.lookAtCheck(team.id, new.request.id))
        assertEquals(1, world.asked.size - mark)
        world.now += Asking.CHECK_MS
        assertEquals(TeamTrouble.TIMED_OUT, phone.app.lookAtCheck(team.id, new.request.id))
        assertTrue(checkOf(new.request.id).isOver)
        assertNull(phone.app.lookAtCheck(team.id, new.request.id))
    }

    @Test
    fun `a request that settled on another device has no digits here`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        phone.look()
        assertNull(start(id))
        new.compareWith(desk)
        // The digits of the other device are not the ones that this phone comes to.
        assertNull(phone.app.lookAtCheck(team.id, id))
        assertEquals(TeamTrouble.WRONG_DIGITS, approve(id, new.digits))
    }

    @Test
    fun `it is said who compares digits with a device already`() = runTest {
        settle()
        val admin = Gear(he)
        team.admit(admin)
        team.promote(he)
        phone.app.refresh()

        suspend fun assertElsewhere(new: WorldPhone, other: OtherCheck) {
            val id = new.request.id
            val mark = world.asked.size
            assertEquals(TeamTrouble.ELSEWHERE, start(id))
            // Nothing is put in any more once a device has shown its digits.
            assertEquals(0, askedSince(mark, "/sas"))
            phone.look()
            assertEquals(other to null, waiting(id).run { otherCheck to check })
        }
        val lins = phone
        val own = asking()
        own.compareWith(desk)
        assertElsewhere(own, OtherCheck(isByMe = true))
        val theirs = asking(tang)
        theirs.compareWith(admin)
        assertElsewhere(theirs, OtherCheck(byName = "Su He"))

        // Two others began, and the server does not say which of them the device chose.
        val chosen = asking(Person("Zhou Yuan"))
        team.check(chosen.request.id, desk)
        chosen.compareWith(admin)
        assertElsewhere(chosen, OtherCheck())
        // The owner can be known by that alone.
        phone = approved(he, by = admin)
        val another = asking(Person("Xu Qin"))
        another.compareWith(desk)
        assertElsewhere(another, OtherCheck(byName = "Lin Xiao", isByOwner = true))
        phone = lins

        // Once their time is over as well, it takes a new request.
        world.now += Asking.CHECK_MS
        assertEquals(TeamTrouble.TIMED_OUT, start(own.request.id))
        assertTrue(checkOf(own.request.id).isOver)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a device can settle on another one just before a check begins`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        phone.look()
        var isSettled = false
        world.waits = { _, path ->
            if (path.endsWith("/sas") && !isSettled) {
                isSettled = true
                new.compareWith(desk)
            }
        }
        assertEquals(TeamTrouble.ELSEWHERE, start(id))
        assertEquals(OtherCheck(isByMe = true) to null, waiting(id).run { otherCheck to check })
        assertEquals(TeamTrouble.ELSEWHERE, start(id))
        assertEquals(1, team.requests.getValue(id).checks.size)
        assertUntouched(records.rows.size)
    }

    @Test
    fun `everything a check began with stays as it was, or the team is stopped`() = runTest {
        suspend fun assertHeld(change: (Asking) -> Unit) {
            for (isReady in listOf(false, true)) {
                settle()
                val new = asking()
                val id = new.request.id
                phone.look()
                assertNull(start(id))
                val digits = if (isReady) compare(new) else listOf("00000", "00000", "00000")
                val asked = team.requests.getValue(id)
                if (!isReady) asked.revealed = new.store.request(lin.account, team.id)!!.nonce
                change(asked)
                val rows = records.rows.size
                val trouble = if (isReady) approve(id, digits) else phone.app.lookAtCheck(team.id, id)
                assertStopped(rows, trouble)
                assertEquals(TeamTrouble.STOPPED, approve(id, digits))
                assertEquals(TeamTrouble.STOPPED, start(id))
                assertEquals(rows, records.rows.size)
            }
        }
        // What the other phone gave away has to be what it promised when it asked.
        assertHeld { it.revealed = TeamSuite.randomBytes(16) }
        // Other keys can keep that promise as well.
        assertHeld(::replaceKeys)
        assertHeld { it.checks[0] = Asking.Check(phone.gear, TeamSuite.randomBytes(16), it.checks[0].untilMs) }
    }

    @Test
    fun `a check that the server has otherwise is not begun again`() = runTest {
        settle()
        val new = asking()
        val id = new.request.id
        phone.look()
        assertNull(start(id))
        val asked = team.requests.getValue(id)
        asked.checks[0] = Asking.Check(phone.gear, TeamSuite.randomBytes(16), asked.checks[0].untilMs)
        assertStopped(records.rows.size, start(id))
    }

    // Somebody else's first device.

    @Test
    fun `somebody new is let in with digits, with what they may read`() = runTest {
        settle()
        val shared = UUID.randomUUID().toString()
        records.resource(desk, shared, "Release checklist", "Check twice.")
        records.resource(desk, shared, "Release checklist", "Check three times.")
        records.withdraw(desk, Triple(UUID.randomUUID().toString(), true, 1))
        val project = team.project("Settlement")
        phone.app.refresh()
        val epoch = records.state.epoch
        team.invite(tang)
        val new = asking(tang)
        phone.look()
        val seen = waiting(new.request.id)
        assertEquals("Tang Tang", seen.name)
        assertFalse(seen.isMine || seen.isReplacement || seen.needsLead)

        assertNull(approve(new.request.id, compare(new)))
        assertEquals(epoch + 1, records.state.epoch)
        assertTrue(tang.hex in records.state.members)
        assertFalse(tang.hex in project.records.state.members)
        val done = view.handled.single()
        assertTrue(done.isApproved && done.isByMe && !done.isMine)
        assertEquals("Tang Tang", done.name)

        // Earlier keys are not for them. What the records name is wrapped with the new one, and texts are not.
        follow()
        assertTrue(team.handedOver.isEmpty())
        val wrapped = records.items.values.filter { it.wraps.isNotEmpty() }.map { it.context.type to it.context.version }
        assertEquals(setOf(5 to 1L), wrapped.toSet())
        new.app.answer(team.id, isSame = true)
        new.look()
        new.app.confirm(team.id, new.request.facts!!)
        new.app.refresh()
        val theirs = new.view(team)
        assertEquals(TeamStanding.APPROVED to TeamAccess.READY, theirs.standing to theirs.access)
        assertTrue(theirs.resources.isEmpty())
        assertFalse(theirs.areResourcesRead)
        assertEquals(setOf(epoch + 1), new.keys(team)!!.team.keys)

        // Once is enough.
        val mark = world.asked.size
        follow()
        assertEquals(0, askedSince(mark, "/wraps") + askedSince(mark, "/versions/"))

        // A text that is put up from then on is for them as well.
        records.resource(desk, shared, "Release checklist", "Check four times.")
        new.app.refresh()
        assertTrue(new.view(team).areResourcesRead)
        assertEquals("Check four times.", new.text(team, new.view(team).resources.single()))
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `what somebody new may read is wrapped later when it does not work at once`() = runTest {
        settle()
        records.withdraw(desk, Triple(UUID.randomUUID().toString(), true, 1))
        phone.app.refresh()
        team.invite(tang)
        val new = asking(tang)
        val digits = compare(new)
        // The answer gets lost, so this phone does not know yet that they are in.
        world.losesAnswer = { _, path -> path.endsWith("/approve") }
        assertEquals(TeamTrouble.UNREACHABLE, approve(new.request.id, digits))
        world.losesAnswer = { _, _ -> false }
        world.instead = { path -> TeamWorld.foreign(502).takeIf { path.endsWith("/wraps") } }
        phone.restart()
        phone.app.refresh()
        assertTrue(records.items.values.all { it.wraps.isEmpty() })
        world.instead = { null }
        phone.restart()
        phone.app.refresh()
        assertEquals(1, records.items.values.single().wraps.size)
        assertTrue(store(phone).unwrapped.isEmpty())
    }

    @Test
    fun `what another device has wrapped already is not wrapped again`() = runTest {
        settle()
        records.withdraw(desk, Triple(UUID.randomUUID().toString(), true, 1))
        phone.app.refresh()
        team.invite(tang)
        val id = team.ask(Gear(tang))
        assertNull(approve(id, compare(id)))
        records.rewrap(desk)
        val mark = world.asked.size
        follow()
        assertEquals(0, askedSince(mark, "/wraps"))
        assertTrue(store(phone).unwrapped.isEmpty())
    }

    @Test
    fun `it is told how somebody came to the team`() = runTest {
        settle()
        val (first, second, third) = List(3) { Person("Somebody") }
        val byApp = joining(first, team.appLink(team.send(first)))
        val byWeb = joining(second, team.send(second).webLink())
        val byOpen = joining(third, team.send().webLink())
        fun ways() = listOf(byApp, byWeb, byOpen).map { waiting(it.request.id).joinedBy }
        phone.look()
        assertEquals(listOf(JoinedBy.APP_LINK, JoinedBy.WEB_LINK, JoinedBy.OPEN_INVITE), ways())
        // A request that follows later names no invitation. One that is still open is found all the same.
        for (new in listOf(byApp, byWeb, byOpen)) assertNull(new.app.ask(team.id))
        phone.look()
        assertEquals(listOf(null, null, JoinedBy.OPEN_INVITE), ways())
    }

    @Test
    fun `whoever does not name their open invitation is taken in with it all the same`() = runTest {
        settle()
        val invite = team.send()
        val new = joining(tang, invite.webLink())
        assertNull(new.app.ask(team.id))
        assertNull(team.requests.getValue(new.request.id).enrollment.invite)
        assertNull(approve(new.request.id, compare(new)))
        assertTrue(invite.isConfirmed)
        new.app.answer(team.id, isSame = true)
        new.look()
        new.app.confirm(team.id, new.request.facts!!)
        new.look()
        assertTrue(new.isIn)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `an open invitation is confirmed together with its project`() = runTest {
        settle()
        val project = team.project("Settlement")
        project.repository("https://git.example.com/pay/settlement")
        phone.app.refresh()
        val invite = team.invite(tang, isOpen = true, project = project, hours = 20)
        val id = team.ask(Gear(tang), invite.id)
        phone.look()
        val seen = waiting(id)
        assertEquals(JoinedBy.OPEN_INVITE to "Lin Xiao", seen.joinedBy to seen.invitedBy)
        assertEquals(project.id, seen.project)
        // It is over as soon as the invitation is.
        assertEquals(invite.untilMs, seen.expiresAtMs)
        assertEquals(world.now, seen.askedAtMs)

        val digits = compare(id)
        val rows = records.rows.size
        // The user has to be told about the project before.
        assertEquals(TeamTrouble.OTHER_PROJECT, approve(id, digits))
        assertUntouched(rows)
        assertNull(approve(id, digits, project.id))
        assertTrue(invite.isConfirmed)
        assertEquals(2, project.records.state.members.getValue(tang.hex).role)
        assertUntouched(rows + 1)

        follow()
        assertTrue(team.handedOver.isEmpty())
        // The name, and the repository.
        assertEquals(setOf(1, 2), project.records.items.values.filter { it.wraps.size == 1 }.map { it.context.type }.toSet())
        assertTrue(view.waiting.isEmpty())
        assertTrue(view.handled.single().isApproved)
    }

    @Test
    fun `an open invitation without a project is confirmed as well`() = runTest {
        settle()
        val id = team.ask(Gear(tang), team.invite(tang, isOpen = true).id)
        val digits = compare(id)
        assertNull(waiting(id).project)
        // The service asks to try again in a moment.
        var isBusy = true
        world.instead = { path -> TeamWorld.tooMany(0).takeIf { path.endsWith("/confirm") && isBusy }?.also { isBusy = false } }
        assertNull(approve(id, digits))
        assertTrue(tang.hex in records.state.members)
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `a project of an open invitation takes who leads it`() = runTest {
        settle()
        val lead = Gear(he)
        team.admit(lead)
        team.promote(he)
        val hidden = team.project("Migration", lead)
        val visible = team.project("Settlement", lead).also { it.place(lin) }
        phone.app.refresh()
        for (project in listOf(hidden, visible)) {
            val newcomer = Person("Zhou Yuan")
            val invite = team.invite(newcomer, isOpen = true, project = project, by = he)
            val id = team.ask(Gear(newcomer), invite.id)
            val digits = compare(id)
            assertEquals(project == visible, waiting(id).needsLead)
            // Who is not in it does not hear which one it is.
            assertEquals(project.id.takeIf { project == visible }, waiting(id).project)
            val rows = records.rows.size
            assertEquals(TeamTrouble.NEEDS_LEAD, approve(id, digits, waiting(id).project))
            assertEquals(TeamTrouble.NEEDS_LEAD, phone.app.decline(team.id, id))
            assertUntouched(rows)
            assertEquals("pending", team.requests.getValue(id).status(world.now))
        }
    }

    @Test
    fun `whoever lost all devices gets back what they had`() = runTest {
        settle()
        val lost = Gear(tang)
        team.admit(Gear(he))
        team.admit(lost)
        val project = team.project("Settlement")
        project.place(tang)
        project.place(he)
        val others = team.project("Migration")
        team.revoke(lost)
        phone.app.refresh()
        val since = records.state.members.getValue(tang.hex).epoch
        val new = asking(tang)
        phone.look()
        assertTrue(waiting(new.request.id).isReplacement)
        assertNull(waiting(new.request.id).joinedBy)

        assertNull(approve(new.request.id, compare(new)))
        val epoch = records.state.epoch
        follow()
        val device = TeamSuite.hexEncode(new.store.request(tang.account, team.id)!!.deviceId)
        val inProject = project.records.state.members.getValue(tang.hex).epoch..project.records.state.epoch
        assertEquals(
            (since until epoch).map { Triple(null, it, device) }.toSet() + inProject.map { Triple(project.id, it, device) },
            team.handedOver.toSet(),
        )
        assertTrue(others.records.envelopes.keys.none { it.second == device })
        assertTrue(world.alarms.isEmpty())
    }

    @Test
    fun `only who manages the team lets in others`() = runTest {
        settle()
        val member = Gear(tang)
        team.admit(member)
        team.promote(tang)
        phone = approved(tang, by = member)
        team.invite(he)
        val request = team.ask(Gear(he))
        phone.look()
        assertEquals(listOf(request), view.waiting.map { it.request })

        // The server knows it before the records say so.
        world.waits = { _, path -> if (path.endsWith("/sas")) team.demoted.add(tang) }
        assertEquals(TeamTrouble.NOT_ALLOWED, start(request))
        world.waits = { _, _ -> }
        team.demoted.clear()
        assertNull(start(request))
        val digits = team.show(request, phone.gear)
        assertNull(phone.app.lookAtCheck(team.id, request))
        team.demote(tang)
        val rows = records.rows.size
        assertEquals(TeamTrouble.NOT_ALLOWED, approve(request, digits))
        assertEquals(TeamTrouble.NOT_ALLOWED, start(request))
        assertUntouched(rows)
        phone.look()
        assertTrue(view.waiting.isEmpty())
    }

    @Test
    fun `a member does nothing about somebody else's device, whatever the server shows`() = runTest {
        settle()
        val member = Gear(tang)
        team.admit(member)
        phone = approved(tang, by = member)
        team.invite(he)
        val request = team.ask(Gear(he))
        team.isOpenToAll = true
        phone.look()
        assertTrue(view.waiting.isEmpty())
        val (rows, mark) = records.rows.size to world.asked.size
        assertEquals(TeamTrouble.NOT_ALLOWED, start(request))
        assertEquals(TeamTrouble.NOT_ALLOWED, approve(request, List(3) { "00000" }))
        assertEquals(0, askedSince(mark, "/sas") + askedSince(mark, "/approve"))
        assertUntouched(rows)
    }

    @Test
    fun `a request that nobody may let in any more is gone`() = runTest {
        settle()
        val rows = records.rows.size
        // The invitation was taken back.
        val invite = team.invite(tang, isOpen = true)
        val first = team.ask(Gear(tang), invite.id)
        phone.look()
        assertEquals(listOf(first), view.waiting.map { it.request })
        invite.isRevoked = true
        assertEquals(TeamTrouble.GONE, start(first))
        assertTrue(view.waiting.isEmpty())
        phone.look()
        assertTrue(view.waiting.isEmpty())

        // They are in with another device by now, and let this one in themselves.
        team.invite(he)
        val second = team.ask(Gear(he))
        phone.look()
        team.admit(Gear(he))
        assertEquals(TeamTrouble.GONE, start(second))
        assertTrue(view.waiting.isEmpty())
        assertUntouched(rows + 1)
    }

    @Test
    fun `a full list of devices is told apart from a full team`() = runTest {
        settle()
        val mine = asking()
        repeat(18) { team.add(Gear(lin), by = desk, withKeys = false) }
        assertEquals(ScanResult.Stuck(TeamTrouble.TOO_MANY_DEVICES), phone.app.recognise(mine.code))
        assertEquals(TeamTrouble.TOO_MANY_DEVICES, phone.app.approve(mine.code))

        team.invite(tang)
        val theirs = asking(tang)
        val digits = compare(theirs)
        world.instead = { path -> TeamWorld.refusal(409, "quota_exceeded").takeIf { path.endsWith("/approve") } }
        assertEquals(TeamTrouble.FAILED, approve(theirs.request.id, digits))
        assertTrue(world.alarms.isEmpty())
    }

    // Saying no.

    @Test
    fun `a request can be turned down`() = runTest {
        settle()
        team.invite(tang)
        val theirs = asking(tang)
        phone.look()
        world.losesAnswer = { _, path -> path.endsWith("/decline") }
        assertEquals(TeamTrouble.UNREACHABLE, phone.app.decline(team.id, theirs.request.id))
        world.losesAnswer = { _, _ -> false }
        assertNull(phone.app.decline(team.id, theirs.request.id))
        assertTrue(view.waiting.isEmpty())
        val done = view.handled.single()
        assertTrue(!done.isApproved && done.isByMe && !done.isMine)
        assertEquals("Tang Tang", done.name)
        theirs.look()
        assertEquals(RequestEnd.DECLINED to "Lin Xiao", theirs.view(team).lastRequest?.let { it.reason to it.byName })

        val mine = asking()
        phone.look()
        assertNull(phone.app.decline(team.id, mine.request.id))
        mine.look()
        assertEquals(RequestEnd.DECLINED to true, mine.view(team).lastRequest?.let { it.reason to it.isByMe })

        // Too late for that.
        val late = asking()
        phone.look()
        team.answerScan(late.codes.scan!!, desk)
        team.approve(late.request.id, by = desk, method = 1)
        assertEquals(TeamTrouble.ALREADY, phone.app.decline(team.id, late.request.id))
        val gone = asking()
        phone.look()
        val id = gone.request.id
        gone.app.withdraw(team.id, id)
        assertEquals(TeamTrouble.GONE, phone.app.decline(team.id, id))
        assertTrue(view.waiting.isEmpty())
    }

    /** What a phone keeps of the team next to its records. */
    private fun store(phone: WorldPhone): SavedTeam = SavedTeam.decode(phone.store.read(phone.person.account, team.id, TeamSession.STATE)!!)
}
