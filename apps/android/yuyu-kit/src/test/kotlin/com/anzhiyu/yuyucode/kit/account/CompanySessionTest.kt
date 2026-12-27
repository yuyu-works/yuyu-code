package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.account.FakeCompanyServer.Companion.fault
import com.anzhiyu.yuyucode.kit.account.FakeCompanyServer.Fault
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.instance.EgressBlockReason
import com.anzhiyu.yuyucode.kit.instance.EgressCategory
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceEgressBlockedException
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.net.URLEncoder
import java.util.concurrent.Executor

/** Sign-ins to a company server that renews them, with the real one's rules in [FakeCompanyServer]. */
@OptIn(ExperimentalCoroutinesApi::class)
class CompanySessionTest {
    private enum class Use { READ, WRITE, DELETE }

    /** The secure store, which can refuse some uses. */
    private class Vault : SecretStore {
        val items = HashMap<String, ByteArray>()
        var refused = emptySet<Use>()

        /** Hears of each item right after it is written. */
        var onWrite: (account: String) -> Unit = {}

        private fun <T> use(use: Use, items: (HashMap<String, ByteArray>) -> T): T {
            check(use !in refused) { "The store is locked" }
            return items(this.items)
        }

        override fun read(account: String): ByteArray? = use(Use.READ) { it[account] }

        override fun add(secret: ByteArray, account: String): ByteArray = use(Use.WRITE) { it.getOrPut(account) { secret } }

        override fun write(secret: ByteArray, account: String) {
            use(Use.WRITE) { it[account] = secret }
            onWrite(account)
        }

        override fun delete(account: String) {
            use(Use.DELETE) { it.remove(account) }
        }
    }

    /** The app from one start to the next. Several accounts in it can share the one [session]. */
    private class App(val session: CompanySession, val account: YuyuAccount) {
        val statuses = ArrayList<AccountStatus>()
        val renewals = ArrayList<SignInRenewal>()

        /** What there ever was to show of trouble or the end, in order. */
        val shown get() = renewals.filter { it != SignInRenewal() }
        val signedIn get() = (account.status.value as? AccountStatus.SignedIn)?.account
    }

    private class Phone(private val test: TestScope, renews: Boolean) {
        private var sleptMs = 0L

        /** How far the device's clock is off. */
        var offMs = 0L
        val vault = Vault()
        val company = FakeCompanyServer(renews) { START_MS / 1000 + elapsedMs / 1000 }

        /** One the app has nothing to do with here. */
        val other = FakeCompanyServer(renews, OTHER_ORIGIN) { START_MS / 1000 + elapsedMs / 1000 }
        val log = ArrayList<String>()
        val apps = ArrayList<App>()
        private val time = SessionTime(
            elapsedMs = { elapsedMs },
            wallMs = { START_MS + elapsedMs + offMs },
            random = { 0.0 },
        )
        private val dispatcher = StandardTestDispatcher(test.testScheduler)
        val elapsedMs get() = test.testScheduler.currentTime + sleptMs

        private suspend fun fetch(request: AccountHttpRequest): AccountHttpResponse =
            listOf(company, other).single { request.url.startsWith("${it.origin}/") }.fetch(request)

        /** Starts the app, which knows nothing but what the store holds. */
        fun start(): App = app(CompanySession(vault, time, { log += it }, dispatcher))

        /** The account as one part of the app uses it. */
        fun app(session: CompanySession, dispatcher: CoroutineDispatcher = this.dispatcher): App {
            val service = AccountService(
                baseUrl = FakeCompanyServer.ORIGIN,
                fetcher = ::fetch,
                nowMs = time.wallMs,
                instanceMode = InstanceMode.SELF_HOSTED,
                expectedInstanceId = FakeCompanyServer.ID,
                oidcStartPath = "/api/auth/oidc/start",
            )
            val account = YuyuAccount(
                service = service,
                store = AccountStore(vault),
                client = AccountClientInfo("Phone", "Android 16", "arm64", "1.2.0", deviceId = "dev-1234567890abcdef"),
                nowMs = time.wallMs,
                instanceKey = "company",
                discover = { InstanceDiscoveryClient.fetch(FakeCompanyServer.ORIGIN, ::fetch) },
                company = session,
                log = { log += it },
                dispatcher = dispatcher,
            )
            val app = App(session, account)
            val screen = UnconfinedTestDispatcher(test.testScheduler)
            test.backgroundScope.launch(screen) { account.status.collect { app.statuses += it } }
            test.backgroundScope.launch(screen) { account.renewal.collect { app.renewals += it } }
            apps += app
            return app
        }

        suspend fun signedIn(): App = start().also { app ->
            app.account.signIn { company.approve(it) }
            assertEquals("emp_42", app.signedIn?.profile?.id)
            app.statuses.clear()
        }

        /** Lets time pass, with all that comes due in it. */
        fun pass(seconds: Int) {
            test.testScheduler.advanceTimeBy(seconds * 1000L)
            test.runCurrent()
        }

        /** Lets time pass while the device sleeps, when no timer goes off. */
        fun sleep(seconds: Int) {
            sleptMs += seconds * 1000L
        }

        /** What the store has of the sign-in. Nothing else may be there. */
        val record: AccountStore.Stored?
            get() {
                assertTrue(vault.items.keys.all { it == AccountStore.ITEM_KEY }) { "${vault.items.keys}" }
                return vault.items[AccountStore.ITEM_KEY]?.let(AccountStore::decode)
            }

        /** An app in front has something to do forever, and the test has to end. */
        fun stop() {
            for (app in apps) app.account.setForeground(false)
            test.runCurrent()
        }
    }

    private fun onPhone(renews: Boolean = true, test: suspend TestScope.(Phone) -> Unit) = runTest {
        val phone = Phone(this, renews)
        try {
            test(phone)
        } finally {
            phone.stop()
        }
    }

    @Test
    fun `renews before the access runs out`() = onPhone { phone ->
        val app = phone.signedIn()
        val first = phone.record!!
        assertTrue(first.refreshToken != null && first.accessToken == null && first.accessExpiresAtMs == null)
        assertEquals(START_MS + 604_800_000L, first.session?.endsAtMs)
        assertNull(app.signedIn?.accessExpiresAtMs)
        app.account.setForeground(true)
        phone.pass(714)
        assertTrue(phone.company.renewals.isEmpty())
        phone.pass(1)
        phone.pass(715)
        assertEquals(listOf(715L, 1430L), phone.company.renewals.map { it.at })
        assertEquals(
            mapOf(
                "client_id" to AccountService.DEFAULT_CLIENT_ID,
                "client_version" to "1.2.0",
                "grant_type" to "refresh_token",
                "refresh_token" to first.refreshToken,
            ),
            phone.company.renewals.first().form,
        )
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        assertEquals(first.session, phone.record?.session)
        assertTrue(app.statuses.isEmpty() && app.shown.isEmpty())
    }

    @Test
    fun `ten refused requests make one renewal`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.company.dropAccess()
        phone.company.latencyMs = 50
        List(10) { async { app.account.clients() } }.awaitAll()
        assertEquals(1, phone.company.renewals.size)
        assertEquals(20, phone.company.calls.count { it.name == "GET /api/v1/me/clients" })
    }

    /** Threads take their turns in any order. */
    @Test
    fun `access refused before a request gets to take it is renewed again`() = onPhone { phone ->
        val app = phone.signedIn()
        val turns = ArrayDeque<Runnable>()
        val slow = phone.app(app.session, Executor { turns += it }.asCoroutineDispatcher())
        fun takeTurns() {
            while (turns.isNotEmpty()) turns.removeFirst().run()
        }
        phone.pass(900)
        val requests = mutableListOf(async { slow.account.clients() })
        runCurrent()
        takeTurns()
        runCurrent()
        assertEquals(1, phone.company.renewals.size)

        phone.company.dropAccess()
        phone.company.hold("POST /api/oauth/token")
        requests += async { app.account.clients() }
        runCurrent()
        takeTurns()
        phone.company.release()
        repeat(9) {
            runCurrent()
            takeTurns()
        }
        assertTrue(requests.all { it.isCompleted })
        assertEquals(2, phone.company.renewals.size)
        assertTrue(app.statuses.isEmpty())
    }

    @Test
    fun `answers that got lost are asked for again`() {
        for (lost in 1..4) onPhone { phone ->
            val app = phone.signedIn()
            app.account.setForeground(true)
            phone.company.faults += List(lost) { Fault.Lost }
            phone.pass(745)
            val renewals = phone.company.renewals
            assertEquals(listOf(715L, 715L, 720L, 730L, 740L).take(lost + 1), renewals.map { it.at })
            assertEquals(1, renewals.map { it.form }.toSet().size)
            assertEquals(lost + 1, renewals.map { it.proof }.toSet().size)
            assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
            app.account.clients()
            assertTrue(app.statuses.isEmpty() && app.shown.isEmpty())
        }
    }

    /** The server took the token at the first fault, the app cannot know, and the user has left it by then. */
    @Test
    fun `a token that may be taken is sent again in time`() {
        val busy = fault(409, "refresh_in_progress", retryAfter = 2)
        val doubts = listOf(
            listOf(Fault.Lost, Fault.Lost, Fault.Lost, Fault.Lost) to listOf(0L, 0L, 5L, 15L, 25L),
            listOf(Fault.Broken) to listOf(0L, 5L),
            listOf(Fault.Broken, fault(503, "server_error"), Fault.Lost) to listOf(0L, 5L, 15L, 25L),
            listOf(Fault.Lost, Fault.Reply(502, "<html>Bad gateway</html>"), Fault.Unreachable) to listOf(0L, 0L, 5L, 15L),
            listOf(Fault.Lost, fault(429, "rate_limited", retryAfter = 12)) to listOf(0L, 0L, 12L),
            listOf(Fault.Lost, busy, busy, busy) to listOf(0L, 0L, 2L, 5L, 15L),
            listOf(Fault.Lost, KEPT, KEPT) to listOf(0L, 0L, 5L, 15L),
            // The server says this only of a token it has not taken, so there is no hurry.
            listOf(Fault.Unreachable, fault(503, "idp_unavailable")) to listOf(0L, 0L),
        )
        for ((faults, asks) in doubts) for (isAfterTrouble in listOf(false, true)) onPhone { phone ->
            val app = phone.signedIn()
            phone.pass(900)
            if (isAfterTrouble) repeat(2) {
                phone.company.faults += fault(503, "idp_unavailable")
                app.account.wake()
                phone.pass(200)
            }
            val earlier = phone.company.renewals.size
            val began = phone.elapsedMs / 1000
            phone.company.faults += faults
            launch { app.account.wake() }
            phone.pass(30)
            assertEquals(asks, phone.company.renewals.drop(earlier).map { it.at - began })
            assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
            app.account.wake()
            app.account.clients()
        }
    }

    @Test
    fun `a server that is away is asked less and less`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.company.outage = Fault.Unreachable
        phone.pass(1010)
        val chains = listOf(715L, 770L, 855L, 1000L).flatMap { listOf(it, it, it + 5, it + 15, it + 25) }
        assertEquals(chains.take(18), phone.company.renewals.map { it.at })
    }

    @Test
    fun `a killed app goes on or says why`() {
        for (later in listOf(10, 60)) onPhone { phone ->
            // Killed after the server took the token and before the new one was in the store.
            val killed = phone.signedIn()
            val before = HashMap(phone.vault.items)
            phone.pass(900)
            killed.account.clients()
            phone.vault.items.putAll(before)
            phone.pass(later)

            val app = phone.start()
            assertEquals("emp_42", app.signedIn?.profile?.id)
            app.account.setForeground(true)
            app.account.check()
            if (later < 30) {
                assertEquals("emp_42", app.signedIn?.profile?.id)
                assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
            } else {
                assertEquals(AccountStatus.SignedOut(SignedOutReason.REUSED, null), app.account.status.value)
                assertTrue(phone.vault.items.isEmpty())
                app.account.signIn { phone.company.approve(it) }
                assertEquals("emp_42", app.signedIn?.profile?.id)
            }
        }
    }

    @Test
    fun `a clock that is off still renews`() {
        for (off in listOf(-600_000L, 600_000L)) for (always in listOf(true, false)) onPhone { phone ->
            if (always) phone.offMs = off
            val app = phone.signedIn()
            phone.offMs = off
            repeat(2) {
                phone.pass(900)
                app.account.clients()
            }
            // Refused once, for the code or the first renewal. After that the app knows the server's time.
            assertEquals(4, phone.company.calls.count { it.proof != null })
            assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        }
    }

    @Test
    fun `waking up renews before anything else`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.pass(1)
        app.account.setForeground(false)
        phone.sleep(1200)
        phone.pass(1)
        assertTrue(phone.company.renewals.isEmpty())

        phone.company.latencyMs = 50
        app.account.setForeground(true)
        List(3) { async { app.account.clients() } }.awaitAll()
        val woken = phone.company.calls.filter { it.at >= 1200 }
        assertEquals(phone.company.renewals, woken.take(1))
        assertTrue(woken.size > 3 && woken.none { it.bearer == "yca_3" })
        assertTrue(app.statuses.isEmpty() && app.shown.isEmpty())
    }

    /** The timers of a device that slept with the app in front go off late. */
    @Test
    fun `a request after a sleep in front renews first`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.pass(1)
        phone.sleep(1200)
        app.account.clients()
        assertEquals(1, phone.company.renewals.size)
        assertTrue(phone.company.calls.none { it.name == "GET /api/v1/me/clients" && it.bearer == "yca_3" })
        assertTrue(app.statuses.isEmpty() && app.shown.isEmpty())
    }

    @Test
    fun `a sign-in service that is down is waited for`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.company.outage = fault(503, "idp_unavailable", retryAfter = 30)
        phone.pass(894)
        app.account.clients()
        assertTrue(app.shown.isEmpty())

        phone.pass(1)
        assertEquals(listOf(SignInRenewal(RenewalTrouble.Unconfirmed)), app.shown)
        assertEquals("idp_unavailable", (runCatching { app.account.clients() }.exceptionOrNull() as? AccountServiceException)?.code)
        phone.pass(5)
        app.account.wake()
        phone.company.outage = null
        phone.pass(300)
        app.account.clients()

        // Each failure waits longer, unless the user asks. Nothing else was shown, and no one was signed out.
        assertEquals(listOf(715L, 745L, 805L, 900L, 1200L), phone.company.renewals.map { it.at }.take(5))
        assertEquals(listOf(null, RenewalTrouble.Unconfirmed, null), app.renewals.map { it.trouble })
        assertTrue(app.statuses.isEmpty())
    }

    @Test
    fun `the server's word ends a sign-in`() {
        val ends = listOf(
            fault(400, "invalid_grant", "expired") to SignedOutReason.EXPIRED,
            fault(400, "invalid_grant", "refresh_token_reused") to SignedOutReason.REUSED,
            fault(400, "invalid_grant", "authorization_code_reused") to SignedOutReason.REUSED,
            fault(400, "invalid_grant", "signed_out_from_account_page") to SignedOutReason.ACCOUNT_PAGE,
            fault(400, "invalid_grant", "signed_out_by_admin") to SignedOutReason.ADMIN,
            fault(403, "group_not_allowed") to SignedOutReason.NO_ACCESS,
            fault(403, "account_disabled", "account_disabled") to SignedOutReason.DISABLED,
            fault(400, "invalid_session_proof", "signature") to SignedOutReason.EXPIRED,
        )
        for ((answer, reason) in ends) onPhone { phone ->
            val app = phone.signedIn()
            app.account.setForeground(true)
            phone.company.faults += answer
            phone.pass(715)
            assertEquals(listOf<AccountStatus>(AccountStatus.SignedOut(reason, null)), app.statuses) { answer.body }
            assertTrue(phone.vault.items.isEmpty()) { answer.body }
            app.account.wake()
            phone.pass(3600)
            assertEquals(1, phone.company.renewals.size) { answer.body }
            assertEquals(AccountStatus.PlainSignedOut, phone.start().account.status.value)
            app.account.signIn { phone.company.approve(it) }
            assertEquals("emp_42", app.signedIn?.profile?.id) { answer.body }
        }
    }

    @Test
    fun `trouble never costs the sign-in`() {
        val troubles = listOf(
            Fault.Unreachable to RenewalTrouble.Unreachable,
            fault(500, "server_error") to RenewalTrouble.ServerError,
            fault(503, "server_error") to RenewalTrouble.ServerError,
            fault(503, "account_disabled") to RenewalTrouble.ServerError,
            Fault.Reply(502, "<html>Bad gateway</html>") to RenewalTrouble.ServerError,
            Fault.Reply(200, "<html>Sign in to the guest network</html>") to RenewalTrouble.ServerError,
            fault(503, "idp_unavailable", retryAfter = 30) to RenewalTrouble.Unconfirmed,
            fault(400, "invalid_session_proof", "replayed") to RenewalTrouble.ServerError,
            fault(403, "forbidden") to RenewalTrouble.ServerError,
            // Nothing below says that the sign-in is over: not in words the app knows, or not the way the server does.
            fault(400, "invalid_request") to RenewalTrouble.ServerError,
            fault(400, "invalid_session_proof", "something_new") to RenewalTrouble.ServerError,
            fault(400, "invalid_session_proof") to RenewalTrouble.ServerError,
            fault(401, "invalid_token") to RenewalTrouble.ServerError,
            fault(401, "unauthorized") to RenewalTrouble.ServerError,
            fault(401, "invalid_client") to RenewalTrouble.ServerError,
            fault(403, "invalid_grant", "expired") to RenewalTrouble.ServerError,
            fault(400, "account_disabled") to RenewalTrouble.ServerError,
            fault(404, "something_new") to RenewalTrouble.ServerError,
            Fault.Reply(426, """{"error":"client_upgrade_required","minimumClientVersion":"2.0.0"}""") to
                RenewalTrouble.UpdateRequired("2.0.0"),
        )
        for ((outage, trouble) in troubles) onPhone { phone ->
            val app = phone.signedIn()
            val kept = phone.record
            app.account.setForeground(true)
            phone.company.outage = outage
            phone.pass(890)
            app.account.clients()
            // Only an app that is too old gets nothing from the server any more.
            val atOnce = listOf(SignInRenewal(trouble)).filter { trouble is RenewalTrouble.UpdateRequired }
            assertEquals(atOnce, app.shown)
            phone.pass(20 * 3600)
            assertEquals(listOf(SignInRenewal(trouble)), app.shown)
            assertEquals(kept, phone.record)
            // Nor does it when the app starts anew.
            app.account.setForeground(false)
            val next = phone.start()
            next.account.setForeground(true)
            next.account.check()
            assertEquals("emp_42", next.signedIn?.profile?.id)
            assertEquals(kept, phone.record)

            phone.company.outage = null
            next.account.wake()
            next.account.clients()
            assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
            assertNull(next.account.renewal.value.trouble)
            assertTrue(app.statuses.isEmpty())
        }
    }

    /** As behind a proxy that is set up wrong, where every request gets the same answer. */
    @Test
    fun `a server that lets nothing through signs nobody out`() {
        val blackouts = listOf(
            fault(403, "forbidden") to listOf(715L, 745L, 805L, 925L, 1225L),
            fault(404, "not_found") to listOf(715L, 745L, 805L, 925L, 1225L),
            // Access that is refused itself is renewed at once.
            fault(401, "invalid_token") to listOf(715L, 745L, 805L, 890L, 1190L),
            fault(401, "unauthorized") to listOf(715L, 745L, 805L, 890L, 1190L),
        )
        for ((blackout, asks) in blackouts) onPhone { phone ->
            val app = phone.signedIn()
            val kept = phone.record
            app.account.setForeground(true)
            phone.company.blackout = blackout
            phone.pass(890)
            app.account.check()
            phone.pass(400)
            app.account.check()
            assertEquals(asks, phone.company.renewals.map { it.at }) { blackout.body }
            val refusal = runCatching { app.account.clients() }.exceptionOrNull() as? AccountServiceException
            assertEquals(blackout.status, refusal?.status) { blackout.body }
            assertEquals(kept, phone.record) { blackout.body }
            phone.company.blackout = null
            app.account.wake()
            app.account.clients()
            assertEquals(listOf(phone.record?.refreshToken), phone.company.good) { blackout.body }
            assertTrue(app.statuses.isEmpty()) { blackout.body }
        }
    }

    /** Those have pages of their own, and nothing went out. */
    @Test
    fun `a request that is not let out is no word of the server`() = onPhone { phone ->
        val app = phone.signedIn()
        val kept = phone.record
        app.account.setForeground(true)
        phone.company.outage = KEPT
        phone.pass(1000)
        assertEquals(KEPT.why, runCatching { app.account.clients() }.exceptionOrNull())
        assertEquals(kept, phone.record)
        assertTrue(app.statuses.isEmpty() && app.shown.isEmpty())
        phone.company.outage = null
        phone.pass(30)
        app.account.clients()
    }

    @Test
    fun `waits as long as the server asks`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.company.faults += fault(429, "rate_limited", retryAfter = 40)
        phone.pass(720)
        // Not even the user gets past this.
        app.account.wake()
        phone.pass(35)
        // Then another renewal of this sign-in is under way at the server, as one whose connection broke.
        phone.company.faults += fault(409, "refresh_in_progress", retryAfter = 2)
        phone.pass(717)
        assertEquals(listOf(715L, 755L, 1470L, 1472L), phone.company.renewals.map { it.at })
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        assertTrue(app.statuses.isEmpty() && app.shown.isEmpty())
    }

    @Test
    fun `odd numbers do no harm`() = onPhone { phone ->
        phone.company.signInLasts = "1e21"
        val app = phone.signedIn()
        app.account.setForeground(true)
        for (time in listOf("9223372036854775807", "32503680000")) {
            phone.company.faults +=
                Fault.Reply(400, """{"error":"invalid_session_proof","reason":"clock_skew","serverTime":$time}""")
        }
        phone.pass(805)
        // Signed for the right time all along, so the first good answer ends it.
        assertEquals(listOf(715L, 745L, 805L), phone.company.renewals.map { it.at })

        // Nobody waits that long for an answer.
        phone.company.outage = fault(409, "refresh_in_progress", retryAfter = 86_400)
        phone.pass(900)
        assertTrue(runCatching { app.account.clients() }.exceptionOrNull() is AccountServiceException)
        phone.company.outage = null
        phone.pass(60)
        app.account.clients()
        assertTrue(app.statuses.isEmpty())
    }

    @Test
    fun `access that lasts no time is not renewed all the time`() = onPhone { phone ->
        phone.company.accessLasts = 1
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.pass(60)
        assertEquals(listOf(15L, 30L, 45L, 60L), phone.company.renewals.map { it.at })
        // What the user does need not wait for that.
        phone.pass(2)
        app.account.clients()
        assertEquals(62L, phone.company.renewals.last().at)
    }

    @Test
    fun `a server that stops renewing leaves the access it gave`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.company.faults += fault(400, "unsupported_grant_type")
        phone.pass(890)
        assertTrue(phone.vault.items.isEmpty() && app.statuses.isEmpty())
        app.account.clients()
        phone.pass(5)
        assertEquals(listOf<AccountStatus>(AccountStatus.SignedOut(SignedOutReason.EXPIRED, null)), app.statuses)
        assertEquals(1, phone.company.renewals.size)
    }

    @Test
    fun `says when the browser is needed again, and stops there`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.sleep(601_500)
        app.account.setForeground(true)
        phone.pass(3300)
        assertEquals(listOf(SignInRenewal(endsSoonAtMs = START_MS + 604_800_000L)), app.shown)
        assertTrue(app.statuses.isEmpty())
        phone.pass(5)
        assertEquals(listOf<AccountStatus>(AccountStatus.SignedOut(SignedOutReason.EXPIRED, null)), app.statuses)
        assertTrue(phone.vault.items.isEmpty())
    }

    /** The server still answers with 200 then, for a sign-in that is over within the second. */
    @Test
    fun `a renewal in the last second counts as over`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.company.faults += Fault.Reply(
            200,
            """{"access_token":"yca_x","token_type":"Bearer","expires_in":0,"refresh_token":"ycr_x","session_expires_in":0}""",
        )
        phone.pass(900)
        assertNull(app.account.accessToken())
        assertEquals(listOf<AccountStatus>(AccountStatus.SignedOut(SignedOutReason.EXPIRED, null)), app.statuses)
        assertTrue(phone.vault.items.isEmpty())
    }

    /** After the question that comes first, all is as it was before servers renewed sign-ins. */
    @Test
    fun `a server that renews nothing is asked nothing new`() = onPhone(renews = false) { phone ->
        val app = phone.start()
        app.account.setForeground(true)
        app.account.signIn { url ->
            // The fake refuses anything it does not know, as such servers do.
            assertEquals(6, url.substringAfter('?').split('&').size)
            phone.company.approve(url)
        }
        val record = phone.record!!
        assertTrue(record.session == null && record.refreshToken == null && record.accessToken != null)
        assertEquals(record.accessExpiresAtMs, app.signedIn?.accessExpiresAtMs)
        app.account.check()
        app.account.syncClientMetadata()
        phone.pass(600)
        app.account.wake()
        app.account.clients()
        phone.pass(285)
        app.account.check()
        assertEquals(AccountStatus.SignedOut(SignedOutReason.EXPIRED, null), app.account.status.value)
        val calls = phone.company.calls
        assertEquals(
            listOf("GET /api/v1/instance", "POST /api/oauth/token", "GET /api/v1/me", "GET /api/v1/me", "GET /api/v1/me/clients"),
            calls.map { it.name },
        )
        assertEquals(listOf("client_id", "code", "code_verifier", "grant_type", "redirect_uri"), calls[1].form.keys.toList())
        assertTrue(calls.all { it.proof == null })
        assertTrue(phone.vault.items.isEmpty())
    }

    /** The company can change this any time. */
    @Test
    fun `each sign-in goes by what the server says then`() = onPhone(renews = false) { phone ->
        val app = phone.signedIn()
        assertNull(phone.record!!.session)
        for (renews in listOf(true, false)) {
            app.account.signOut()
            phone.company.renews = renews
            app.account.signIn { phone.company.approve(it) }
            assertEquals(renews, phone.record!!.session != null)
        }
    }

    /** Taken for a no, that would put access for some minutes in the place of a sign-in for days. */
    @Test
    fun `without an answer from the server no sign-in begins`() {
        val silences = listOf(
            Fault.Unreachable to SignInFailure.NETWORK,
            fault(503, "server_error") to SignInFailure.SERVER_ERROR,
            fault(403, "forbidden") to SignInFailure.SERVER_ERROR,
            Fault.Reply(200, "<html>Sign in to the guest network</html>") to SignInFailure.SERVER_ERROR,
            Fault.Reply(302, "") to SignInFailure.SERVER_ERROR,
            FakeCompanyServer.discovery(renews = true, id = OTHER_ID) to SignInFailure.SERVER_ERROR,
            KEPT to SignInFailure.POLICY_BLOCKED,
        )
        for ((silence, failure) in silences) for (isSignedIn in listOf(false, true)) onPhone { phone ->
            val app = if (isSignedIn) phone.signedIn() else phone.start()
            val kept = phone.record
            phone.company.blackout = silence
            assertEquals(AccountStatus.SignedOut(null, failure), app.account.signIn { error("The browser is not needed") })
            assertEquals(kept, phone.record)
            assertEquals(isSignedIn, app.signedIn != null)
            phone.company.blackout = null
            if (isSignedIn) app.account.clients()
            app.account.signIn { phone.company.approve(it) }
            assertTrue(phone.record!!.session != null)
        }
    }

    /** The server renews sign-ins, but the company's own sign-in service has no way to. */
    @Test
    fun `a sign-in without a refresh token leaves no key`() = onPhone { phone ->
        phone.company.canRenew = false
        val app = phone.signedIn()
        val record = phone.record!!
        assertTrue(record.session == null && record.refreshToken == null && record.accessToken != null)
        phone.pass(885)
        app.account.check()
        assertEquals(AccountStatus.SignedOut(SignedOutReason.EXPIRED, null), app.account.status.value)
        assertTrue(phone.company.renewals.isEmpty() && phone.vault.items.isEmpty())
    }

    @Test
    fun `signing out or leaving the server leaves nothing behind`() {
        for (isAway in listOf(false, true)) for (leaves in listOf(false, true)) onPhone { phone ->
            val app = phone.signedIn()
            val token = phone.record?.refreshToken
            // Another sign-in is open in the browser, whose key is kept until it comes back.
            val browser = launch { app.account.signIn { awaitCancellation() } }
            runCurrent()
            assertEquals(2, phone.vault.items.size)
            phone.company.blackout = Fault.Unreachable.takeIf { isAway }
            if (leaves) {
                // Nothing may be left even when the app is killed right after, before the server hears of it.
                app.account.clearInMemoryForSwitch { assertTrue(phone.vault.items.isEmpty()) }
            } else {
                app.account.signOut()
            }
            assertEquals(listOf(token), phone.company.revoked)
            assertTrue(phone.vault.items.isEmpty())
            assertNull(app.session.view().signIn)
            assertTrue(app.account.status.value is AccountStatus.SignedOut)
            assertEquals(AccountStatus.PlainSignedOut, phone.start().account.status.value)
            browser.cancel()
            // What did not get through is made up for, whichever part of the app is at the server next.
            phone.company.blackout = null
            phone.app(app.session).account.wake()
            runCurrent()
            assertTrue(phone.company.good.isEmpty())
            assertEquals(if (isAway) listOf(token, token) else listOf(token), phone.company.revoked)
        }
    }

    @Test
    fun `a server that failed hears of a sign-out once more`() {
        for (renews in listOf(true, false)) onPhone(renews) { phone ->
            val app = phone.signedIn()
            val token = if (renews) phone.record?.refreshToken else phone.record?.accessToken
            phone.company.blackout = fault(503, "server_error")
            app.account.signOut()
            assertEquals(AccountStatus.PlainSignedOut, app.account.status.value)
            assertTrue(phone.vault.items.isEmpty())
            phone.company.blackout = null
            phone.pass(1)
            assertEquals(listOf(token), phone.company.revoked)
            phone.pass(1)
            assertEquals(listOf(token, token), phone.company.revoked)
            phone.pass(60)
            assertEquals(2, phone.company.revoked.size)
            assertTrue(phone.log.none { token!! in it })
        }
    }

    @Test
    fun `a renewal that comes too late leaves nothing behind`() = onPhone { phone ->
        val app = phone.signedIn()
        val token = phone.record?.refreshToken
        phone.pass(900)
        phone.company.hold("POST /api/oauth/token")
        val request = async { runCatching { app.account.clients() } }
        runCurrent()
        val late = phone.company.good.single()
        app.account.signOut()
        assertTrue(phone.vault.items.isEmpty())
        phone.company.release()
        assertTrue(request.await().exceptionOrNull() is AccountNotSignedInException)
        runCurrent()
        assertEquals(listOf(token, late), phone.company.revoked)
        assertTrue(phone.vault.items.isEmpty())
        assertEquals(AccountStatus.PlainSignedOut, app.account.status.value)
    }

    /** The user does not have to wait for it, as when the page offers to sign in again. */
    @Test
    fun `a renewal that comes after a new sign-in does not touch that`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.pass(900)
        phone.company.hold("POST /api/oauth/token")
        val request = async { runCatching { app.account.clients() } }
        runCurrent()
        phone.company.holdNoMore()
        app.account.signIn { phone.company.approve(it) }
        val after = phone.record!!
        phone.company.release()
        request.await()
        runCurrent()
        assertEquals(after, phone.record)
        assertEquals(listOf(after.refreshToken), phone.company.good)
        app.account.clients()
    }

    /** As when a server is removed while its renewal is under way. */
    @Test
    fun `nothing is written for a server that is gone`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.pass(900)
        phone.company.hold("POST /api/oauth/token")
        val request = async { runCatching { app.account.clients() } }
        runCurrent()
        app.session.close()
        phone.vault.items.clear()
        phone.company.release()
        request.await()
        app.account.signIn { phone.company.approve(it) }
        phone.pass(3600)
        assertTrue(phone.vault.items.isEmpty())
        assertTrue(phone.company.good.isEmpty())
    }

    /** The same store then belongs to the new one, and a token in two hands would look stolen. */
    @Test
    fun `what is left of a removed server does not touch one added again`() = onPhone { phone ->
        val behind = phone.signedIn()
        phone.vault.refused = setOf(Use.WRITE, Use.DELETE)
        phone.pass(900)
        behind.account.clients()
        phone.vault.refused = Use.entries.toSet()
        val unread = phone.start()
        for (app in listOf(behind, unread)) app.session.close()
        phone.vault.refused = emptySet()
        phone.vault.items.clear()

        val app = phone.signedIn()
        for (old in listOf(behind, unread)) {
            old.account.wake()
            runCurrent()
            assertNull(old.signedIn)
        }
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        app.account.clients()
    }

    /** A request is given up, as with the page it was for, while the renewal it waits for is on its way. */
    @Test
    fun `a caller that gives up does not lose the renewal`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.pass(900)
        phone.company.hold("POST /api/oauth/token")
        val request = launch { app.account.clients() }
        runCurrent()
        request.cancel()
        phone.company.release()
        runCurrent()
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        assertEquals(1, phone.company.renewals.size)
    }

    @Test
    fun `signing in again replaces the sign-in`() = onPhone { phone ->
        val app = phone.signedIn()
        val before = phone.record!!
        assertEquals(AccountStatus.PlainSignedOut, app.account.signIn { throw SignInCancelledException() })
        assertEquals(
            AccountStatus.SignedOut(null, SignInFailure.LOCAL),
            app.account.signIn { throw IOException("no browser") },
        )
        assertTrue(app.statuses.isEmpty() && phone.company.revoked.isEmpty())
        assertEquals(before, phone.record)

        phone.company.account = "emp_43"
        app.account.signIn { phone.company.approve(it) }
        assertEquals("emp_43", app.signedIn?.profile?.id)
        val after = phone.record!!
        assertEquals("emp_43", after.account.profile.id)
        assertNotEquals(before.session?.key, after.session?.key)
        runCurrent()
        assertEquals(listOf(before.refreshToken), phone.company.revoked)
        phone.pass(900)
        app.account.clients()
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
    }

    @Test
    fun `a new sign-in takes the old trouble away`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.setForeground(true)
        phone.company.outage = fault(503, "idp_unavailable")
        phone.company.canRenew = false
        phone.pass(900)
        assertEquals(RenewalTrouble.Unconfirmed, app.account.renewal.value.trouble)
        app.account.signIn { phone.company.approve(it) }
        assertEquals(SignInRenewal(), app.account.renewal.value)
        app.account.clients()
        // This one is not renewed, so the one before leaves no key behind either.
        assertTrue(phone.record!!.let { it.session == null && it.refreshToken == null })
    }

    /** Android can end the app while the browser is open. */
    @Test
    fun `a sign-in goes on in an app that started anew`() = onPhone { phone ->
        var callback = ""
        val gone = launch {
            phone.start().account.signIn { url ->
                callback = phone.company.approve(url)
                awaitCancellation()
            }
        }
        runCurrent()
        gone.cancel()
        runCurrent()
        val app = phone.start()
        app.account.completeSignIn(callback)
        assertEquals("emp_42", app.signedIn?.profile?.id)
        phone.pass(900)
        app.account.clients()
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
    }

    /**
     * A sign-in that the browser ends with what [answer] makes of its address, and what became of it. With
     * [isRestarted], Android ends the app while the browser is open.
     */
    private suspend fun TestScope.signIn(
        phone: Phone,
        isRestarted: Boolean,
        isWanted: () -> Boolean = { true },
        answer: (url: String) -> String,
    ): Pair<App, AccountStatus?> {
        if (!isRestarted) return phone.start().let { it to it.account.signIn(isWanted) { url -> answer(url) } }
        var callback = ""
        val gone = launch {
            phone.start().account.signIn { url ->
                callback = answer(url)
                awaitCancellation()
            }
        }
        runCurrent()
        gone.cancel()
        runCurrent()
        return phone.start().let { it to it.account.completeSignIn(callback, isWanted) }
    }

    private fun exchanges(phone: Phone) =
        (phone.company.calls + phone.other.calls).filter { it.name == "POST /api/oauth/token" }

    @Test
    fun `a sign-in counts only when the server it began at answered`() {
        for (named in misnamed) for (error in listOf(null, "group_not_allowed")) for (isRestarted in listOf(false, true)) {
            onPhone { phone ->
                var url = ""
                val case = "$named, $error, restarted: $isRestarted"
                val (app, outcome) = signIn(phone, isRestarted) {
                    url = it
                    phone.company.approve(it, named, error)
                }
                assertEquals(AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER), outcome) { case }
                assertEquals(outcome, app.account.status.value) { case }
                assertTrue(exchanges(phone).isEmpty() && phone.other.calls.isEmpty()) { case }
                assertTrue(phone.vault.items.isEmpty()) { case }
                val said = if (named.isEmpty()) "without its server" else "from another server"
                assertEquals(listOf("A sign-in came back $said"), phone.log) { case }

                // It is over, so the right answer comes too late, and the user has to begin another.
                assertNull(app.account.completeSignIn(phone.company.approve(url))) { case }
                assertTrue(exchanges(phone).isEmpty()) { case }
                app.account.signIn { phone.company.approve(it) }
                assertEquals("emp_42", app.signedIn?.profile?.id) { case }
            }
        }
    }

    @Test
    fun `an answer from the server it began at goes on as ever`() {
        for (isRestarted in listOf(false, true)) onPhone { phone ->
            var url = ""
            val (app, _) = signIn(phone, isRestarted) {
                url = it
                phone.company.approve(it)
            }
            assertEquals("emp_42", app.signedIn?.profile?.id)
            val form = exchanges(phone).single().form
            val asked = YuyuAccount.parseQueryParams(url)
            assertEquals(asked["code_challenge"], PKCE.fromVerifier(form.getValue("code_verifier")).challenge)
            assertEquals(
                mapOf(
                    "client_id" to AccountService.DEFAULT_CLIENT_ID,
                    "code" to "code 1",
                    "grant_type" to "authorization_code",
                    "redirect_uri" to AccountService.DEFAULT_REDIRECT_URI,
                ),
                form - listOf("bind_pk", "code_verifier"),
            )
            assertTrue(phone.log.isEmpty() && phone.other.calls.isEmpty())
        }
    }

    @Test
    fun `the server a sign-in began at says why nobody was signed in`() {
        val reasons = mapOf(
            "access_denied" to null,
            "group_not_allowed" to SignInFailure.NOT_ALLOWED,
            "provider_failed" to SignInFailure.PROVIDER_FAILED,
            "account_disabled" to SignInFailure.DISABLED,
            "client_upgrade_required" to SignInFailure.UPGRADE_REQUIRED,
            "server_error" to SignInFailure.SERVICE,
        )
        for ((error, failure) in reasons) for (isRestarted in listOf(false, true)) onPhone { phone ->
            val (_, outcome) = signIn(phone, isRestarted) { phone.company.approve(it, error = error) }
            assertEquals(AccountStatus.SignedOut(null, failure), outcome) { error }
            assertTrue(exchanges(phone).isEmpty() && phone.vault.items.isEmpty()) { error }
        }
    }

    @Test
    fun `an answer to another sign-in is not taken, wherever it is from`() {
        for (named in misnamed + listOf(listOf(FakeCompanyServer.ORIGIN))) for (isRestarted in listOf(false, true)) {
            onPhone { phone ->
                val case = "$named, restarted: $isRestarted"
                val (_, outcome) = signIn(phone, isRestarted) {
                    phone.company.approve(it, named).replace("&state=", "&state=x")
                }
                // Nothing has ended the one that was left in the browser.
                val refused = AccountStatus.SignedOut(null, SignInFailure.SERVICE)
                assertEquals(if (isRestarted) null else refused, outcome) { case }
                assertEquals(if (isRestarted) setOf(AccountStore.PENDING_KEY) else emptySet(), phone.vault.items.keys) { case }
                assertTrue(exchanges(phone).isEmpty() && phone.log.isEmpty()) { case }
            }
        }
    }

    /** As one that was begun before the app was updated. */
    @Test
    fun `a sign-in that does not say where it began is over`() = onPhone { phone ->
        val (app, outcome) = signIn(phone, isRestarted = true) {
            val store = AccountStore(phone.vault)
            store.writePending(store.readPending()!!.copy(server = null))
            phone.company.approve(it)
        }
        assertEquals(AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER), outcome)
        assertTrue(exchanges(phone).isEmpty() && phone.vault.items.isEmpty())
        app.account.signIn { phone.company.approve(it) }
        assertEquals("emp_42", app.signedIn?.profile?.id)
    }

    @Test
    fun `an answer from another server leaves the sign-in there was`() = onPhone { phone ->
        val app = phone.signedIn()
        val kept = phone.record
        assertEquals(
            AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER),
            app.account.signIn { phone.company.approve(it, listOf(OTHER_ORIGIN)) },
        )
        assertEquals(kept, phone.record)
        assertTrue(app.statuses.isEmpty() && phone.company.revoked.isEmpty())
        app.account.clients()
    }

    /** What the page says goes for the account, whichever of the two was first. */
    @Test
    fun `a sign-in given up while it is saved is signed out again`() {
        val kinds = listOf(true to false, false to false, true to true)
        for ((renews, replaces) in kinds) for (isRestarted in listOf(false, true)) onPhone(renews) { phone ->
            val case = "renews: $renews, replaces: $replaces, restarted: $isRestarted"
            if (replaces) phone.signedIn()
            val before = phone.record?.refreshToken
            var isWanted = true
            phone.vault.onWrite = { item ->
                if (item == AccountStore.ITEM_KEY) {
                    isWanted = false
                    launch { phone.apps.last().account.cancelSignIn() }
                }
            }
            val (app, outcome) = signIn(phone, isRestarted, { isWanted }) { phone.company.approve(it) }
            runCurrent()
            assertFalse(isWanted) { case }
            assertEquals(outcome, app.account.status.value) { case }
            if (replaces) {
                // The one before is gone already, so signing out would leave the user with none.
                assertEquals("emp_42", app.signedIn?.profile?.id) { case }
                assertEquals(listOf(before), phone.company.revoked) { case }
                app.account.clients()
            } else {
                assertEquals(AccountStatus.PlainSignedOut, outcome) { case }
                assertTrue(phone.vault.items.isEmpty() && phone.company.good.isEmpty()) { case }
                assertEquals(1, phone.company.revoked.size) { case }
            }
        }
    }

    /** Before the browser opens there is nothing to end, and while the code is exchanged there is. */
    @Test
    fun `a sign-in that is given up leaves nothing behind`() {
        for ((step, opened) in listOf("GET /api/v1/instance" to 0, "POST /api/oauth/token" to 1)) {
            for (isCancelled in listOf(false, true)) onPhone { phone ->
                val app = phone.start()
                phone.company.hold(step)
                val addresses = ArrayList<String>()
                val signingIn = launch {
                    app.account.signIn {
                        addresses += it
                        phone.company.approve(it)
                    }
                }
                runCurrent()
                assertEquals(AccountStatus.SigningIn, app.account.status.value)
                if (isCancelled) signingIn.cancel() else app.account.cancelSignIn()
                phone.company.release()
                runCurrent()
                assertEquals(opened, addresses.size)
                assertEquals(opened, phone.company.revoked.size)
                assertTrue(phone.company.good.isEmpty() && phone.vault.items.isEmpty())
                assertEquals(AccountStatus.PlainSignedOut, app.account.status.value)
            }
        }
    }

    @Test
    fun `a renewal the store refuses goes on in memory`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.vault.refused = setOf(Use.WRITE)
        repeat(2) {
            phone.pass(900)
            app.account.clients()
            // Sent again after a restart, the old one would look stolen.
            assertTrue(phone.vault.items.isEmpty())
        }
        phone.vault.refused = emptySet()
        app.account.check()
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        assertTrue(app.statuses.isEmpty())
    }

    @Test
    fun `what the store refused is made up for`() = onPhone { phone ->
        val app = phone.signedIn()
        val before = phone.record
        phone.vault.refused = setOf(Use.WRITE, Use.DELETE)
        phone.pass(900)
        app.account.clients()
        assertEquals(before, phone.record)
        phone.vault.refused = emptySet()
        app.account.wake()
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)

        phone.vault.refused = setOf(Use.DELETE)
        app.account.signOut()
        assertTrue(phone.record != null)
        // Another part of the app that opens now does not take it for a sign-in.
        assertEquals(AccountStatus.PlainSignedOut, phone.app(app.session).account.status.value)
        phone.vault.refused = emptySet()
        app.account.wake()
        assertTrue(phone.vault.items.isEmpty())
    }

    /** As right after the device started. That says nothing of whether there is a sign-in. */
    @Test
    fun `a store that cannot be read yet is read again`() {
        for (isSigningIn in listOf(false, true)) onPhone { phone ->
            phone.signedIn()
            phone.vault.refused = Use.entries.toSet()
            val app = phone.start()
            app.account.wake()
            assertEquals(AccountStatus.PlainSignedOut, app.account.status.value)
            phone.vault.refused = emptySet()
            if (isSigningIn) app.account.signIn { error("The browser is not needed") } else app.account.setForeground(true)
            runCurrent()
            assertEquals("emp_42", app.signedIn?.profile?.id)
            app.account.clients()
            assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
        }
    }

    @Test
    fun `without a store that works there is no key`() = onPhone { phone ->
        phone.vault.refused = setOf(Use.WRITE)
        var address = ""
        phone.start().account.signIn {
            address = it
            throw SignInCancelledException()
        }
        assertTrue("state=" in address && "bind_pk_sha256" !in address) { address }
    }

    @Test
    fun `access refused right after a renewal is the end`() = onPhone { phone ->
        val app = phone.signedIn()
        phone.company.dropAccess()
        phone.company.hold("POST /api/oauth/token")
        val request = async { runCatching { app.account.clients() } }
        runCurrent()
        phone.company.dropAccess()
        phone.company.release()
        assertEquals("invalid_token", (request.await().exceptionOrNull() as? AccountServiceException)?.code)
        runCurrent()
        assertEquals(listOf<AccountStatus>(AccountStatus.SignedOut(SignedOutReason.EXPIRED, null)), app.statuses)
        assertTrue(phone.company.good.isEmpty() && phone.vault.items.isEmpty())
    }

    @Test
    fun `the parts of the app share one sign-in`() = onPhone { phone ->
        val before = phone.signedIn()
        // As when the certificate changed: the same server gets new parts over the same store.
        before.account.clearInMemoryForSwitch(keepSignIn = true)
        val app = phone.app(before.session)
        assertEquals("emp_42", app.signedIn?.profile?.id)
        assertNull(before.account.accessToken())
        phone.pass(900)
        app.account.clients()
        assertEquals(1, phone.company.renewals.size)
        assertTrue(phone.company.revoked.isEmpty())
        assertEquals(listOf(phone.record?.refreshToken), phone.company.good)
    }

    @Test
    fun `the server hears once which device this is, but not its id`() = onPhone { phone ->
        val app = phone.signedIn()
        app.account.check()
        app.account.check()
        val heard = phone.company.calls.filter { it.name == "PATCH /api/v1/me/clients/current" }.map { it.json }
        assertEquals(1, heard.size)
        assertEquals(listOf("Phone", "Android 16", "arm64", "1.2.0"), listOf("name", "os", "arch", "version").map { heard[0].str(it) })
        assertNull(heard[0].str("deviceId"))
    }

    @Test
    fun `the record of another server is of no use here`() = onPhone { phone ->
        phone.signedIn()
        val record = phone.record!!
        val other = record.copy(account = record.account.copy(instanceId = OTHER_ID))
        phone.vault.items[AccountStore.ITEM_KEY] = AccountStore.encode(other)
        assertEquals(AccountStatus.PlainSignedOut, phone.start().account.status.value)
        assertTrue(phone.vault.items.isEmpty())
    }

    @Test
    fun `logs never hold what a server or a store does`() = onPhone { phone ->
        val app = phone.signedIn()
        val record = phone.record!!
        app.account.setForeground(true)
        phone.company.faults += Fault.Reply(
            500,
            """{"error":"server_error","reason":"${record.refreshToken}","error_description":"${record.refreshToken}"}""",
        )
        phone.company.faults += fault(503, "idp_unavailable")
        phone.pass(745)
        assertEquals(
            listOf(
                "Company sign-in renewal: 500 server_error (?), request 0190f3a4-0000-7000-8000-000000000001",
                "Company sign-in renewal: 503 idp_unavailable, request 0190f3a4-0000-7000-8000-000000000001",
            ),
            phone.log,
        )
        // What gets into a log or a crash some other way is taken out before it leaves the app.
        val proof = phone.company.calls.firstNotNullOf { it.proof }
        val stored = AccountStore.encode(record).decodeToString()
        val escaped = URLEncoder.encode("ycr_5+6", "UTF-8") + "&proof=" + URLEncoder.encode(proof, "UTF-8")
        val nested = "\"" + stored.replace("\"", "\\\"") + "\""
        val masked = SignInSecrets.masked("Bearer yca_1a-B_2\nycr_3~4 $proof\nrefresh_token%3D$escaped\n$stored\n$nested")
        val secrets = listOf("1a-B_2", "3~4", "2B6", record.refreshToken!!, record.session!!.key) +
            proof.split('.').flatMap { part -> listOf(part.take(40), part.takeLast(40)).map { it.trimEnd('=') } }
        for (secret in secrets) assertFalse(secret in masked) { masked }
        assertTrue("emp_42" in masked && "yca_***" in masked)
    }

    @Test
    fun `what is stored does not print its secrets`() {
        for (renews in listOf(true, false)) onPhone(renews) { phone ->
            val store = AccountStore(phone.vault)
            val printed = ArrayList<String>()
            val secrets = ArrayList<String?>()
            phone.start().account.signIn {
                val pending = store.readPending()!!
                printed += "$pending"
                secrets += listOf(pending.verifier, pending.state, pending.key)
                phone.company.approve(it)
            }
            val record = phone.record!!
            printed += "$record"
            secrets += listOf(record.refreshToken, record.accessToken, record.session?.key, record.account.profile.id)
            assertEquals(2, printed.size)
            assertEquals(if (renews) 6 else 4, secrets.filterNotNull().size)
            for (secret in secrets.filterNotNull()) assertTrue(printed.none { secret in it }) { "$printed" }
        }
    }

    private companion object {
        const val START_MS = 1_797_897_600_000L
        const val OTHER_ID = "0190f3a4-5b6c-7d8e-9fa0-b1c2d3e4f506"
        const val OTHER_ORIGIN = "https://yuyu.other.example"

        /** What an answer can say of where it is from that is not the one address its sign-in began at. */
        val misnamed = listOf(
            emptyList(),
            listOf(OTHER_ORIGIN),
            listOf(AccountService.PRODUCTION_URL),
            listOf("${FakeCompanyServer.ORIGIN}/"),
            listOf(FakeCompanyServer.ORIGIN.replace("yuyu", "Yuyu")),
            listOf("${FakeCompanyServer.ORIGIN}:443"),
            listOf(""),
            listOf(FakeCompanyServer.ORIGIN, FakeCompanyServer.ORIGIN),
            listOf(FakeCompanyServer.ORIGIN, OTHER_ORIGIN),
            listOf(OTHER_ORIGIN, FakeCompanyServer.ORIGIN),
        )

        /** A request that the app does not let out. */
        val KEPT = Fault.Kept(
            InstanceEgressBlockedException("/api/oauth/token", EgressCategory.ACCOUNT, EgressBlockReason.POLICY_DISABLED),
        )
    }
}
