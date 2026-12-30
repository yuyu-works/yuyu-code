package com.anzhiyu.yuyucode.android.app

import com.anzhiyu.yuyucode.kit.account.AccountClientInfo
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.YuyuAccount
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.account.DaemonReapproval
import kotlinx.coroutines.async
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.PairingRollbackOutcome
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.ShortPairingCode
import com.anzhiyu.yuyucode.kit.yuyu.YuyuBrand
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotSame
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class ExternalPairingTest {
    private val key = ByteArray(32) { it.toByte() }
    private val secret = ByteArray(32) { (it + 32).toByte() }
    private val address = DirectAddress("127.0.0.1", 43210)
    private val target = PairingCode.create(key, secret, listOf(address))
    private val longCode = target.encode()
    private val shortCode = "K7M9-P4X2"
    private val redemptions = mutableListOf<String>()
    private val starts = mutableListOf<PairingCode>()
    private val reviews = mutableListOf<Pair<String, Long>>()
    private var issued = 0
    private var attached = 0
    private var saved = 0
    private var unlocked = true
    private var session = 0L
    private var companyProfile: String? = null
        set(value) {
            if (field != value) identity = Any()
            field = value
        }
    private var identity = Any()

    private fun CoroutineScope.links(
        redeem: suspend (String) -> Result<PairingCode> = {
            val result = ShortPairingCode.redeem(it, "https://example.invalid", AccountHttpFetcher { request ->
                redemptions.add(it)
                check(request.body!!.toString(Charsets.UTF_8).contains(shortCode))
                AccountHttpResponse(200, """{"link":"${target.toLink()}","name":"Fake"}""".toByteArray())
            })
            Result.success((result as ShortPairingCode.RedeemResult.Ok).code)
        },
        // Simulate a new daemon that needs delegation, with the entire pipeline behind pair().
        pair: suspend (PairingCode, (String) -> Unit, ExternalPairing.Working) -> Result<KnownHost> = { code, _, _ ->
            starts.add(code)
            issued++
            attached++
            Result.success(KnownHost("test", code.hostKey))
        },
    ) = ExternalPairing(
        this, { unlocked }, { session }, redeem, pair, { saved++ },
        companyOwner = { companyProfile?.let { ExternalPairing.CompanyOwner("office", it, identity) } },
    ) { host, generation ->
        reviews.add(host to generation)
        null
    }

    private fun assertCalls(redeem: Int, connect: Int) {
        assertEquals(List(redeem) { shortCode }, redemptions)
        assertEquals(List(connect) { target }, starts)
        assertEquals(connect, issued)
        assertEquals(connect, attached)
        assertEquals(connect, saved)
    }

    private fun ExternalPairing.openCode(code: String): ExternalPairing.Prompt {
        assertEquals(ExternalPairing.Route.Handled, open("yuyu", "pairing", "", code))
        return state.value as ExternalPairing.Prompt
    }

    private fun ExternalPairing.openShortCode(): ExternalPairing.Lookup {
        assertEquals(ExternalPairing.Route.Handled, open("yuyu", "pairing", "", "k7m9p4x2"))
        return state.value as ExternalPairing.Lookup
    }

    @Test
    fun eachReviewedLinkPassesItsOwnAccountApprovalToPairing() = runTest {
        val secrets = MemorySecretStore()
        val stored = """{"refreshToken":"local","account":{"profile":{"id":"owner","email":"a@example.invalid"},"subscription":"none"}}"""
        secrets.write(stored.toByteArray(), AccountStore.ITEM_KEY)
        val account = YuyuAccount(
            AccountService(baseUrl = "https://account.invalid", fetcher = { error("Unexpected HTTP") }),
            AccountStore(secrets), AccountClientInfo("Phone", "Android", "arm64", "1"),
        )
        val paired = mutableListOf<ExternalPairing.Working>()
        val links = ExternalPairing(
            this, { true }, { account.sessionGeneration }, { Result.success(target) },
            { _, _, work -> paired += work; Result.failure(PairingException.Unreachable()) },
            {}, reviewDaemon = account::reviewDaemon,
        )
        links.open("https", YuyuBrand.HOST, "/pair", longCode)
        links.confirm(links.state.value as ExternalPairing.Prompt)
        val first = checkNotNull((links.state.value as ExternalPairing.Working).approval)
        testScheduler.advanceUntilIdle()
        links.resolve(links.openShortCode())
        testScheduler.advanceUntilIdle()
        links.confirm(links.state.value as ExternalPairing.Prompt)
        val second = checkNotNull((links.state.value as ExternalPairing.Working).approval)
        testScheduler.advanceUntilIdle()
        assertNotSame(first, second)
        assertEquals(listOf(first, second), paired.map { it.approval })
    }

    @Test
    fun onlyTheConcreteTargetButtonStampsApprovalBeforeWorkIsQueued() = runTest {
        val links = links()
        val stale = links.openCode(longCode)
        links.confirm(ExternalPairing.Prompt(target, session, null))
        val lookup = links.openShortCode()
        links.confirm(stale)
        links.resolve(lookup)
        assertNull((links.state.value as ExternalPairing.Working).approval)
        testScheduler.advanceUntilIdle()
        val resolved = links.state.value as ExternalPairing.Prompt
        assertTrue(reviews.isEmpty())
        links.confirm(resolved)
        links.confirm(resolved)
        assertEquals(listOf(KnownHost.deviceId(key) to 0L), reviews)
        assertCalls(1, 0)
        links.clear()
        session++
        val otherKey = ByteArray(32) { 7 }
        val second = links.openCode(PairingCode.create(otherKey, secret, listOf(address)).encode())
        links.confirm(second)
        assertEquals(listOf(KnownHost.deviceId(key) to 0L, KnownHost.deviceId(otherKey) to 1L), reviews)
        links.clear()
        testScheduler.advanceUntilIdle()
        assertCalls(1, 0)
    }

    @Test
    fun `both HTTPS hosts and app scheme wait before redeeming even a valid short code`() = runTest {
        val links = links()
        for ((scheme, host, path) in listOf(
            Triple("https", YuyuBrand.HOST, "/pair"),
            Triple("https", YuyuBrand.APP_HOST, "/pair/"),
            Triple("yuyu", "pairing", ""),
        )) {
            links.open(scheme, host, path, "k7m9p4x2")
            testScheduler.advanceUntilIdle()
            val prompt = links.state.value as ExternalPairing.Lookup
            assertEquals("K7M9-P4X2", prompt.shortCode)
            assertCalls(0, 0)
            links.dismiss(prompt)
            links.resolve(prompt)
        }
        testScheduler.advanceUntilIdle()
        assertNull(links.state.value)
        assertCalls(0, 0)
    }

    @Test
    fun `the only pairing call consumes the exact displayed request before suspension`() = runTest {
        val links = links()
        val prompt = links.openCode(longCode)
        assertEquals(listOf("127.0.0.1:43210"), prompt.addresses)
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
        links.confirm(prompt)
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        assertCalls(0, 1)
        assertNull(links.state.value)
    }

    @Test
    fun `replacement and reopening issue fresh confirmations even for identical codes`() = runTest {
        val links = links()
        val first = links.openCode(longCode)
        val second = links.openShortCode()
        val third = links.openShortCode()
        assertNotSame(second, third)
        links.confirm(first)
        links.resolve(second)
        links.dismiss(second)
        testScheduler.advanceUntilIdle()
        assertSame(third, links.state.value)
        assertCalls(0, 0)

        links.resolve(third)
        links.resolve(third)
        testScheduler.advanceUntilIdle()
        val actual = links.state.value as ExternalPairing.Prompt
        assertEquals(listOf("127.0.0.1:43210"), actual.addresses)
        links.resolve(third)
        links.confirm(first)
        testScheduler.advanceUntilIdle()
        assertCalls(1, 0)
        links.confirm(actual)
        links.confirm(actual)
        testScheduler.advanceUntilIdle()
        assertCalls(1, 1)
    }

    @Test
    fun `declining the resolved address never pairs or redeems again`() = runTest {
        val links = links()
        val lookup = links.openShortCode()
        links.resolve(lookup)
        testScheduler.advanceUntilIdle()
        val actual = links.state.value as ExternalPairing.Prompt
        links.dismiss(actual)
        links.resolve(lookup)
        links.confirm(actual)
        testScheduler.advanceUntilIdle()
        assertCalls(1, 0)
    }

    @Test
    fun `unlock and a later login callback cannot authorize or retry a link`() = runTest {
        val links = links()
        unlocked = false
        val lookup = links.openShortCode()
        links.resolve(lookup)
        unlocked = true
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
        val prompt = links.openCode(longCode)
        unlocked = false
        links.confirm(prompt)
        unlocked = true
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
        assertEquals(ExternalPairing.Route.Other, links.open("yuyu", "callback", "", null))
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
    }

    @Test
    fun `signing in after a signed-out result needs a fresh request and confirmation`() = runTest {
        var signedIn = false
        val links = links(pair = { code, _, _ ->
            if (!signedIn) {
                Result.failure(PairingException.SignedOut())
            } else {
                starts.add(code)
                Result.success(KnownHost("test", code.hostKey))
            }
        })
        val old = links.openCode(longCode)
        links.confirm(old)
        testScheduler.advanceUntilIdle()
        assertTrue((links.state.value as ExternalPairing.Failed).error is PairingException.SignedOut)
        signedIn = true
        links.open(YuyuBrand.APPLICATION_ID, "callback", "", null)
        links.confirm(old)
        val fresh = links.openCode(longCode)
        links.confirm(old)
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
        links.confirm(fresh)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(target), starts)
        assertEquals(1, saved)
    }

    @Test
    fun `a late redemption cannot replace a fresh request even if cancellation was ignored`() = runTest {
        val response = CompletableDeferred<PairingCode>()
        val links = links(redeem = {
            redemptions.add(it)
            Result.success(withContext(NonCancellable) { response.await() })
        })
        val lookup = links.openShortCode()
        links.resolve(lookup)
        testScheduler.runCurrent()
        val current = links.openShortCode()
        response.complete(target)
        testScheduler.advanceUntilIdle()
        assertSame(current, links.state.value)
        assertCalls(1, 0)
    }

    @Test
    fun `a different secret for the same address cannot inherit approval`() = runTest {
        val links = links()
        val first = links.openCode(longCode)
        val second = links.openCode(PairingCode.create(key, key, listOf(address)).encode())
        assertEquals(first.addresses, second.addresses)
        links.confirm(first)
        links.dismiss(second)
        links.confirm(second)
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
    }

    @Test
    fun `malformed fragments and unrelated or opaque links revoke previous consent`() = runTest {
        val links = links()
        for (code in listOf("bad", "https://user:pass@example.invalid/#token", "k7m9p4x2&name=Fake", "%00")) {
            val previous = links.openCode(longCode)
            assertEquals(ExternalPairing.Route.Handled, links.open("https", YuyuBrand.HOST, "/pair", code))
            assertTrue(links.state.value is ExternalPairing.Invalid)
            links.confirm(previous)
        }
        for ((scheme, host, path) in listOf(
            Triple("https", "example.invalid", "/pair"),
            Triple("https", YuyuBrand.HOST, "/pairing"),
            Triple("yuyu", null, null),
            Triple("kettu", "pairing", ""),
        )) {
            val previous = links.openCode(longCode)
            assertEquals(ExternalPairing.Route.Other, links.open(scheme, host, path, longCode))
            links.confirm(previous)
            assertNull(links.state.value)
        }
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
    }

    @Test
    fun `absent and empty codes open the scanner without a pending request`() = runTest {
        val links = links()
        for (fragment in listOf(null, "")) {
            val previous = links.openCode(longCode)
            assertEquals(ExternalPairing.Route.Scan, links.open("https", YuyuBrand.HOST, "/pair", fragment))
            assertEquals(ExternalPairing.Route.Scan, links.open("yuyu", "pairing", "", fragment))
            links.confirm(previous)
            assertNull(links.state.value)
        }
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
    }

    @Test
    fun `a process restored from recents cannot open a previously handled intent`() = runTest {
        val before = links()
        val prompt = before.openCode(longCode)
        before.dismiss(prompt)
        val restored = links()
        for (code in listOf(longCode, shortCode)) {
            restored.open("https", YuyuBrand.HOST, "/pair", code, fromHistory = true)
            assertNull(restored.state.value)
            restored.open("yuyu", "pairing", "", code, fromHistory = true)
            assertNull(restored.state.value)
        }
        restored.confirm(prompt)
        assertEquals(
            ExternalPairing.Route.Other,
            restored.open("yuyu", "callback", "", null, fromHistory = true),
        )
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
    }

    @Test
    fun `a pinned relay and IPv6 preview exposes only validated endpoints`() = runTest {
        val relay = HostRelay(
            id = Relay.base32(ByteArray(16)),
            urls = listOf("https://relay.example.invalid:7443"),
            pin = Base64Url.encode(secret),
        )
        val code = PairingCode.create(key, secret, listOf(DirectAddress("::1", 443)), relay).encode()
        val links = links()
        val prompt = links.openCode(code)
        assertEquals(listOf("[::1]:443"), prompt.addresses)
        assertEquals(listOf("relay.example.invalid:7443"), prompt.relays)
        assertCalls(0, 0)
    }

    @Test
    fun `a cancelled queued confirmation cannot dispatch after a new intent`() = runTest {
        val links = links()
        links.confirm(links.openCode(longCode))
        links.clear()
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
        assertNull(links.state.value)
    }

    @Test
    fun `a queued lookup or pairing loses authorization if covered before dispatch`() = runTest {
        val links = links()
        links.resolve(links.openShortCode())
        unlocked = false
        testScheduler.advanceUntilIdle()
        assertNull(links.state.value)
        unlocked = true
        links.confirm(links.openCode(longCode))
        unlocked = false
        testScheduler.advanceUntilIdle()
        assertNull(links.state.value)
        unlocked = true
        testScheduler.advanceUntilIdle()
        assertCalls(0, 0)
    }

    @Test
    fun `a failed request cannot silently try again or expose a transport error`() = runTest {
        val links = links(pair = { code, _, _ ->
            starts.add(code)
            Result.failure(IllegalArgumentException("secret"))
        })
        val prompt = links.openCode(longCode)
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        assertNull((links.state.value as ExternalPairing.Failed).error)
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(target), starts)
    }

    @Test
    fun `a previous login cannot resume a lookup or start an approved request`() = runTest {
        val late = CompletableDeferred<Unit>()
        val links = links(redeem = {
            late.await()
            Result.success(target)
        })
        links.resolve(links.openShortCode())
        testScheduler.runCurrent()
        session++
        late.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertNull(links.state.value)
        links.confirm(links.openCode(longCode))
        session++
        testScheduler.advanceUntilIdle()
        assertNull(links.state.value)
        assertCalls(0, 0)
    }

    @Test
    fun `a failed link reports the grant outcome separately from the pairing failure`() = runTest {
        for (outcome in PairingRollbackOutcome.entries) {
            val links = links(pair = { _, _, work ->
                work.rollback.value = outcome
                Result.failure(PairingException.Unreachable())
            })
            links.confirm(links.openCode(longCode))
            testScheduler.advanceUntilIdle()
            val failed = links.state.value as ExternalPairing.Failed
            assertTrue(failed.error is PairingException.Unreachable)
            assertEquals(outcome, failed.rollback)
        }
        assertEquals(0, saved)
    }

    @Test
    fun `late cleanup after locking belongs only to the cancelled attempt`() = runTest {
        val late = CompletableDeferred<Unit>()
        val links = links(pair = { _, _, work ->
            try {
                awaitCancellation()
            } finally {
                withContext(NonCancellable) {
                    late.await()
                    work.rollback.value = PairingRollbackOutcome.PRESERVED
                }
            }
        })
        links.confirm(links.openCode(longCode))
        testScheduler.runCurrent()
        val old = links.state.value as ExternalPairing.Working
        unlocked = false
        links.clear()
        testScheduler.runCurrent()
        assertNull(links.state.value)
        unlocked = true
        val next = links.openCode(longCode)
        late.complete(Unit)
        testScheduler.advanceUntilIdle()
        assertEquals(PairingRollbackOutcome.PRESERVED, old.rollback.value)
        assertSame(next, links.state.value)
        assertEquals(0, saved)
    }

    @Test
    fun `cancellation and late verification callbacks cannot revive a superseded attempt`() = runTest {
        var verify: ((String) -> Unit)? = null
        var cancelled = false
        val links = links(pair = { code, callback, _ ->
            starts.add(code)
            verify = callback
            try {
                awaitCancellation()
            } finally {
                cancelled = true
            }
        })
        val prompt = links.openCode(longCode)
        links.confirm(prompt)
        testScheduler.runCurrent()
        val next = links.openShortCode()
        testScheduler.advanceUntilIdle()
        assertTrue(cancelled)
        checkNotNull(verify)("123456")
        links.confirm(prompt)
        assertSame(next, links.state.value)
        assertEquals(listOf(target), starts)
        assertEquals(0, saved)
    }

    @Test
    fun aNewSessionCannotSpendTheOldPreviewOrLookup() = runTest {
        val links = links()
        val prompt = links.openCode(longCode)
        session++
        links.confirm(prompt)
        testScheduler.runCurrent()
        assertCalls(0, 0)
        assertTrue(reviews.isEmpty())
        val lookup = links.openShortCode()
        session++
        links.resolve(lookup)
        testScheduler.runCurrent()
        assertCalls(0, 0)
        assertNull(links.state.value)
    }

    @Test
    fun aCompanyProfileChangeInvalidatesAPromptAndTheNumbersAlreadyOnScreen() = runTest {
        companyProfile = "alice"
        val links = links()
        val prompt = links.openCode(longCode)
        companyProfile = "bob"
        links.confirm(prompt)
        testScheduler.runCurrent()
        assertTrue(reviews.isEmpty())
        assertCalls(0, 0)

        val host = AccountHost("relay", key, "Work", "linux", listOf(Relay.MAIN))
        val request = links.discoveryRequest(listOf(host))
        links.discover(request)
        links.confirm(request)
        assertTrue(links.isCurrent(request))
        var cancelled = 0
        request.cancellations += { cancelled++ }
        companyProfile = "carol"
        companyProfile = "bob"
        // The tap can precede the UI's status collector, with no new sign-in generation.
        assertTrue(!links.isCurrent(request))
        links.invalidateSession()
        assertEquals(1, cancelled)
        assertEquals(false, request.accepted.value)
    }

    @Test
    fun cancelledUnconfirmedCleanupIsStillReported() = runTest {
        val started = CompletableDeferred<Unit>()
        val links = links(pair = { _, _, work ->
            started.complete(Unit)
            try {
                awaitCancellation()
            } finally {
                work.rollback.value = PairingRollbackOutcome.UNCONFIRMED
            }
        })
        links.confirm(links.openCode(longCode))
        started.await()
        links.clear()
        testScheduler.runCurrent()
        assertNull(links.state.value)
        assertEquals(PairingRollbackOutcome.UNCONFIRMED, links.reminder.value?.rollback)
    }


    @Test
    fun scanPasteAndManualShortCodeDoNothingUntilTheirOwnButtonsArePressed() = runTest {
        val links = links()
        for (raw in listOf(longCode, target.toLink(), shortCode)) {
            val result = async { links.submit(raw, "Phone") }
            testScheduler.runCurrent()
            assertCalls(0, 0)
            val state = links.state.value!!
            links.dismiss(state)
            assertTrue(result.await().isFailure)
            if (state is ExternalPairing.Prompt) links.confirm(state)
            if (state is ExternalPairing.Lookup) links.resolve(state)
        }
        val result = async { links.submit(shortCode) }
        testScheduler.runCurrent()
        val lookup = links.state.value as ExternalPairing.Lookup
        links.resolve(lookup)
        links.resolve(lookup)
        testScheduler.runCurrent()
        assertCalls(1, 0)
        val prompt = links.state.value as ExternalPairing.Prompt
        links.confirm(prompt)
        links.confirm(prompt)
        assertTrue(result.await().isSuccess)
        assertEquals(listOf(shortCode), redemptions)
        assertEquals(listOf(target), starts)
        assertEquals(1, issued)
        assertEquals(1, attached)
        // The form handles its own success. Do not also navigate as an incoming link.
        assertEquals(0, saved)
    }

    @Test
    fun editingAndLoggingInCannotTransferAnOldCodeToTheNewInput() = runTest {
        val b = PairingCode.create(ByteArray(32) { 5 }, secret, listOf(address))
        val links = links(pair = { code, _, _ ->
            starts += code
            if (code == target) Result.failure(PairingException.SignedOut()) else Result.success(KnownHost("B", code.hostKey))
        })
        val first = async { links.submit(longCode) }
        testScheduler.runCurrent()
        val a = links.state.value as ExternalPairing.Prompt
        links.confirm(a)
        assertTrue(first.await().exceptionOrNull() is PairingException.SignedOut)
        session++
        links.open("yuyu", "callback", "", null)
        val second = async { links.submit(b.toLink()) }
        testScheduler.runCurrent()
        links.confirm(a)
        testScheduler.runCurrent()
        assertEquals(listOf(target), starts)
        links.confirm(links.state.value as ExternalPairing.Prompt)
        assertTrue(second.await().isSuccess)
        assertEquals(listOf(target, b), starts)
    }

    @Test
    fun disposingThePanelInvalidatesBothTheQueuedTapAndItsApproval() = runTest {
        val links = links()
        val form = async { links.submit(longCode) }
        testScheduler.runCurrent()
        val prompt = links.state.value as ExternalPairing.Prompt
        form.cancel()
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        assertNull(links.state.value)
        assertTrue(reviews.isEmpty())
        assertCalls(0, 0)
    }

    @Test
    fun aDismissedCleanupDoesNotReplaceOrConsumeTheNewPrompt() = runTest {
        val links = links(pair = { _, _, work ->
            try {
                awaitCancellation()
            } finally {
                work.rollback.value = PairingRollbackOutcome.UNCONFIRMED
            }
        })
        links.confirm(links.openCode(longCode))
        testScheduler.runCurrent()
        val newer = links.openShortCode()
        testScheduler.runCurrent()
        assertSame(newer, links.state.value)
        val reminder = links.reminder.value!!
        links.dismiss(newer)
        assertSame(reminder, links.reminder.value)
        links.dismiss(reminder)
        assertNull(links.reminder.value)
    }

    @Test
    fun aGroupRechecksTheActualDiscoveryRelayOfEachComputerAtSave() = runTest {
        val a = "https://a.example.com"
        val b = "https://b.example.com"
        val otherKey = ByteArray(32) { 0x72 }
        val first = AccountHost("first", key, "First", "linux", emptyList(), ownRelay = OwnRelayEndpoint(a))
        val second = AccountHost("second", otherKey, "Second", "linux", emptyList(), ownRelay = OwnRelayEndpoint(b))
        val request = links().discoveryRequest(listOf(first, second))
        val allowed = setOf(a)
        assertTrue(request.includes(KnownHost("First", key, lastRelay = a), allowed::contains))
        assertTrue(!request.includes(KnownHost("Second", otherKey, lastRelay = b), allowed::contains))
        assertTrue(!request.includes(KnownHost("Second", otherKey, lastRelay = a), allowed::contains))
    }

    @Test
    fun discoveryUsesTheVerifiedKeyAndNeverReopensAfterInterruption() = runTest {
        val links = links()
        val host = AccountHost("relay", key, "Spoof", "linux", listOf(Relay.MAIN))
        val request = links.discoveryRequest(listOf(host))
        links.discover(request)
        assertEquals(listOf(ExternalPairing.Prompt(target, session, null).fingerprint), request.fingerprints)
        assertTrue(!links.isCurrent(request))
        links.confirm(request)
        assertTrue(links.isCurrent(request))
        var cancelled = 0
        request.cancellations += { cancelled++ }
        session++
        links.invalidateSession()
        links.confirm(request)
        assertTrue(!links.isCurrent(request))
        assertEquals(1, cancelled)
        assertCalls(0, 0)
    }

    @Test
    fun reapprovalIsShortLivedAndCannotFollowAnotherOperation() = runTest {
        lateinit var links: ExternalPairing
        val answers = mutableListOf<Boolean>()
        links = links(pair = { _, _, work ->
            answers += links.askAgain(work, DaemonReapproval.EXPIRED)
            Result.failure(PairingException.Dropped())
        })
        fun ask(): ExternalPairing.Working {
            links.confirm(links.openCode(longCode))
            testScheduler.runCurrent()
            return links.state.value as ExternalPairing.Working
        }
        val old = ask()
        val first = old.challenge.value!!
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(false), answers)
        val current = ask()
        links.accept(old, first)
        links.accept(current, first)
        testScheduler.runCurrent()
        assertEquals(listOf(false), answers)
        val live = current.challenge.value!!
        repeat(2) { links.accept(current, live) }
        testScheduler.advanceUntilIdle()
        assertEquals(listOf(false, true), answers)
    }


    @Test
    fun `the preview writes the key as the desktop and iOS do`() = runTest {
        assertEquals("630d cd29 66c4 3366", links().openCode(longCode).fingerprint)
    }

    @Test
    fun `trying again asks again and starts nothing`() = runTest {
        val dialed = mutableListOf<ExternalPairing.Working>()
        val links = links(pair = { _, _, work ->
            dialed += work
            Result.failure(PairingException.Unreachable())
        })
        val form = async { links.submit(longCode, "Phone") }
        testScheduler.runCurrent()
        links.confirm(links.state.value as ExternalPairing.Prompt)
        assertTrue(form.await().isFailure)
        val failed = links.state.value as ExternalPairing.Failed
        assertTrue(failed.canRetry)
        links.retry(failed)
        links.retry(failed)
        testScheduler.advanceUntilIdle()
        assertEquals(1, dialed.size)
        val prompt = links.state.value as ExternalPairing.Prompt
        assertNotSame(failed.prompt, prompt)
        links.confirm(prompt)
        testScheduler.advanceUntilIdle()
        assertEquals(listOf("Phone", "Phone"), dialed.map { it.deviceName })
        // The old page's button reaches nothing once another request has taken its place.
        links.dismiss(links.state.value!!)
        links.retry(failed)
        assertNull(links.state.value)
    }

    @Test
    fun `a failed lookup asks before it looks up again`() = runTest {
        val links = links(redeem = {
            redemptions += it
            Result.failure(PairingException.Unreachable())
        })
        links.resolve(links.openShortCode())
        testScheduler.advanceUntilIdle()
        links.retry(links.state.value as ExternalPairing.Failed)
        testScheduler.advanceUntilIdle()
        assertEquals(shortCode, (links.state.value as ExternalPairing.Lookup).shortCode)
        assertEquals(listOf(shortCode), redemptions)
    }

    @Test
    fun `a used code or another sign-in is not tried again`() = runTest {
        val used = links(pair = { _, _, work ->
            work.rollback.value = PairingRollbackOutcome.REVOKED
            Result.failure(PairingException.Dropped())
        })
        used.confirm(used.openCode(longCode))
        testScheduler.advanceUntilIdle()
        val spent = used.state.value as ExternalPairing.Failed
        used.retry(spent)
        assertSame(spent, used.state.value)

        val other = links(pair = { _, _, _ -> Result.failure(PairingException.Unreachable()) })
        other.confirm(other.openCode(longCode))
        testScheduler.advanceUntilIdle()
        session++
        other.retry(other.state.value as ExternalPairing.Failed)
        assertNull(other.state.value)
    }
}
