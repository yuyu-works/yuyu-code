package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** Sign-ins from the browser's page to the answer that the app gets, which may have to start anew for it. */
@OptIn(ExperimentalCoroutinesApi::class)
class SignInBrowserTest {
    /** The app on one phone, signing in to a company server or to the service that came with it. */
    private class Phone(private val test: TestScope, private val isCompany: Boolean) {
        private val own = AccountTest.FakeAccountServer()
        private val company = FakeCompanyServer(renews = false) { 0L }
        private val vault = MemorySecretStore()
        private val dispatcher = StandardTestDispatcher(test.testScheduler)

        /** Where the browser was sent. */
        val addresses = ArrayList<String>()
        var browser = SignInBrowser(test.backgroundScope)
            private set
        var account = account()
            private set

        private fun account() = YuyuAccount(
            service = if (isCompany) {
                AccountService(
                    baseUrl = company.origin,
                    fetcher = company::fetch,
                    instanceMode = InstanceMode.SELF_HOSTED,
                    expectedInstanceId = FakeCompanyServer.ID,
                    oidcStartPath = "/api/auth/oidc/start",
                )
            } else {
                own.service()
            },
            store = AccountStore(vault),
            client = AccountClientInfo("Phone", "Android 16", "arm64", "1.2.0"),
            instanceKey = if (isCompany) "company" else ServerInstance.OFFICIAL_KEY,
            discover = { InstanceDiscoveryClient.fetch(company.origin, company::fetch) },
            dispatcher = dispatcher,
        )

        /** Starts the app anew, which knows nothing but what the store holds. */
        fun restart() {
            browser = SignInBrowser(test.backgroundScope)
            account = account()
        }

        /** Begins a sign-in, which is in the browser after that. */
        fun signIn(): Deferred<AccountStatus> {
            val signIn = test.backgroundScope.async {
                account.signIn { address -> browser.await(address) { addresses += it } }
            }
            pass(0)
            return signIn
        }

        /** The answer to the sign-in in the browser, which says where it is from only when [isNamed]. */
        fun approve(error: String? = null, isNamed: Boolean = isCompany): String {
            val origin = if (isCompany) company.origin else own.baseUrl
            val named = if (isNamed) listOf(origin) else emptyList()
            val address = addresses.last()
            return if (isCompany) company.approve(address, named, error) else own.approve(address, named, error)
        }

        val isSignedIn get() = account.status.value is AccountStatus.SignedIn
        val isKept get() = vault.read(AccountStore.PENDING_KEY) != null

        /** What each request for tokens said. */
        val exchanges: List<Map<String, String>>
            get() = own.tokenRequests + company.calls.filter { it.name == "POST /api/oauth/token" }.map { it.form }

        /** Lets time pass, with all that comes due in it. */
        fun pass(ms: Long) {
            test.advanceTimeBy(ms)
            test.runCurrent()
        }
    }

    private fun onPhone(isCompany: Boolean, test: suspend TestScope.(Phone) -> Unit) =
        runTest { test(Phone(this, isCompany)) }

    @Test
    fun `the answer to another sign-in is passed over, and the wait goes on`() {
        val others = mapOf<String, (Phone) -> String>(
            "another" to { it.approve().replace("&state=", "&state=x") },
            "another, refused" to { it.approve("access_denied").replace("&state=", "&state=x") },
            "of none" to { it.approve().substringBefore("&state=") },
        )
        for (isCompany in listOf(false, true)) for ((kind, answer) in others) for (isRestarted in listOf(false, true)) {
            onPhone(isCompany) { phone ->
                val case = "$kind, company: $isCompany, restarted: $isRestarted"
                val signIn = phone.signIn()
                if (isRestarted) {
                    phone.restart()
                    assertFalse(phone.browser.take(answer(phone)), case)
                    assertNull(phone.account.completeSignIn(answer(phone)), case)
                    assertTrue(phone.isKept, case)
                } else {
                    // It brings the app to the front, which does not mean that the user has left the browser.
                    phone.browser.onReturn()
                    phone.pass(599)
                    assertTrue(phone.browser.take(answer(phone)), case)
                    phone.pass(1)
                    phone.browser.onReturn()
                    phone.pass(60_000)
                    assertFalse(signIn.isCompleted, case)
                }
                assertTrue(phone.exchanges.isEmpty(), case)

                val right = phone.approve()
                assertEquals(!isRestarted, phone.browser.take(right), case)
                if (isRestarted) phone.account.completeSignIn(right) else signIn.await()
                assertTrue(phone.isSignedIn, case)
                assertEquals(1, phone.exchanges.size, case)
            }
        }
        // The user who comes back on their own after that has left it.
        onPhone(isCompany = false) { phone ->
            val signIn = phone.signIn()
            phone.browser.take(others.getValue("another")(phone))
            phone.browser.onReturn()
            phone.browser.onReturn()
            phone.pass(600)
            assertEquals(AccountStatus.PlainSignedOut, signIn.getCompleted())
        }
    }

    @Test
    fun `the app's own sign-in goes as ever`() = onPhone(isCompany = false) { phone ->
        for ((error, failure) in mapOf("access_denied" to null, "device_limit" to SignInFailure.DEVICE_LIMIT)) {
            val refused = phone.signIn()
            assertTrue(phone.browser.take(phone.approve(error)))
            assertEquals(AccountStatus.SignedOut(null, failure), refused.await())
        }

        // Coming back without an answer ends it without a word, but one may be right behind.
        val left = phone.signIn()
        phone.browser.onReturn()
        phone.pass(599)
        assertFalse(left.isCompleted)
        phone.pass(1)
        assertEquals(AccountStatus.PlainSignedOut, left.getCompleted())
        assertFalse(phone.isKept)
        val signIn = phone.signIn()
        phone.browser.onReturn()
        phone.pass(599)
        assertTrue(phone.browser.take(phone.approve()))
        phone.pass(1)
        assertTrue(signIn.await() is AccountStatus.SignedIn)

        assertEquals(
            listOf("client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "client_info"),
            YuyuAccount.parseQueryParams(phone.addresses.last()).keys.toList(),
        )
        assertEquals(
            listOf("client_id", "code", "code_verifier", "grant_type", "redirect_uri"),
            phone.exchanges.single().keys.toList(),
        )
    }

    @Test
    fun `an answer of a company server without its name still ends the sign-in`() {
        for (error in listOf(null, "access_denied")) for (isRestarted in listOf(false, true)) {
            onPhone(isCompany = true) { phone ->
                val case = "$error, restarted: $isRestarted"
                val signIn = phone.signIn()
                val unnamed = phone.approve(error, isNamed = false)
                if (isRestarted) phone.restart()
                assertEquals(!isRestarted, phone.browser.take(unnamed), case)
                val outcome = if (isRestarted) phone.account.completeSignIn(unnamed) else signIn.await()
                assertEquals(AccountStatus.SignedOut(null, SignInFailure.WRONG_SERVER), outcome, case)
                assertFalse(phone.isKept, case)

                // It is over, so the right one comes too late.
                assertFalse(phone.browser.take(phone.approve()), case)
                assertNull(phone.account.completeSignIn(phone.approve()), case)
                assertTrue(phone.exchanges.isEmpty(), case)
            }
        }
    }

    @Test
    fun `cancelling a waiting sign-in drops a late callback and allows signing in again`() =
        onPhone(isCompany = false) { phone ->
            val first = phone.signIn()
            val lateFirst = phone.approve()
            // Another sign-in's callback leaves the page waiting until the user cancels.
            val other = lateFirst.replace("&state=", "&state=other-")
            assertTrue(phone.browser.take(other))
            phone.browser.onReturn()
            phone.pass(60_000)
            assertFalse(first.isCompleted)
            assertEquals(AccountStatus.SigningIn, phone.account.status.value)

            // Same cancel sequence as Settings and Welcome.
            phone.browser.cancel()
            phone.account.cancelSignIn()
            phone.pass(0)
            assertEquals(AccountStatus.PlainSignedOut, first.await())
            assertEquals(AccountStatus.PlainSignedOut, phone.account.status.value)
            assertFalse(phone.isKept)

            // A late callback for the cancelled attempt must not sign the user in.
            assertFalse(phone.browser.take(lateFirst))
            assertNull(phone.account.completeSignIn(lateFirst))
            assertFalse(phone.isSignedIn)
            assertEquals(AccountStatus.PlainSignedOut, phone.account.status.value)
            assertTrue(phone.exchanges.isEmpty())

            // Even if a late callback enters completeSignIn while cancelSignIn is still running,
            // it must not complete the cancelled attempt.
            val raced = phone.signIn()
            val lateRaced = phone.approve()
            val lateResume = backgroundScope.async { phone.account.completeSignIn(lateRaced) }
            phone.browser.cancel()
            val cancelling = backgroundScope.async { phone.account.cancelSignIn() }
            phone.pass(0)
            cancelling.await()
            assertNull(lateResume.await())
            assertEquals(AccountStatus.PlainSignedOut, raced.await())
            assertFalse(phone.isSignedIn)
            assertFalse(phone.isKept)
            assertTrue(phone.exchanges.isEmpty())

            // Starting a fresh sign-in after cancelling succeeds normally.
            val fresh = phone.signIn()
            val freshCallback = phone.approve()
            assertTrue(phone.browser.take(freshCallback))
            assertTrue(fresh.await() is AccountStatus.SignedIn)
            assertTrue(phone.isSignedIn)
            assertEquals(1, phone.exchanges.size)
        }
}
