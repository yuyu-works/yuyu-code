package com.anzhiyu.yuyucode.kit.account

import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.obj
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayDialResult
import com.anzhiyu.yuyucode.kit.remote.RelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RelayRegions
import com.anzhiyu.yuyucode.kit.remote.RelayRoutingMode
import com.anzhiyu.yuyucode.kit.remote.RelaySocket
import com.anzhiyu.yuyucode.kit.remote.RelaySocketMessage
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import com.anzhiyu.yuyucode.kit.remote.dial
import com.anzhiyu.yuyucode.kit.remote.loadTestResourceJson
import com.anzhiyu.yuyucode.kit.remote.nodeToken
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.coroutines.CoroutineContext

@OptIn(ExperimentalCoroutinesApi::class)
class RelayVaultRecoveryTest {
    private var wall = 1_800_000_000_000L
    private val hour = 3_600_000L
    private var elapsed = 60_000L
    private val login = MemorySecretStore()
    private val disk = MemorySecretStore()
    private var item = ""
    private var reads = 0
    private var locked = false
    private var readOnly = false
    private var marker: String? = null
    private var afterRead: (() -> Unit)? = null
    private val saved = CompletableDeferred<Unit>()
    private val erased = CompletableDeferred<Unit>()
    private val vault = object : SecretStore by disk, RelayInvalidations {
        override fun readInvalidation() = marker
        override fun writeInvalidation(value: String?) { marker = value }

        override fun read(account: String): ByteArray? {
            reads++
            if (locked) throw IOException()
            return disk.read(account).also { afterRead?.invoke() }
        }

        override fun write(secret: ByteArray, account: String) {
            if (locked || readOnly) throw IOException()
            disk.write(secret, account)
            item = account
            if (secret.decodeToString().contains("kr1.new")) saved.complete(Unit)
        }

        override fun delete(account: String) {
            if (readOnly) throw IOException()
            disk.delete(account)
            erased.complete(Unit)
        }
    }

    private fun account(dispatcher: CoroutineDispatcher, beforeRefresh: suspend () -> Unit = {}): YuyuAccount {
        val service = AccountService(nowMs = { wall }, fetcher = AccountHttpFetcher {
            beforeRefresh()
            val body = """{"access_token":"access","refresh_token":"rotated","expires_in":3600}"""
            AccountHttpResponse(200, body.toByteArray())
        })
        return YuyuAccount(
            service, AccountStore(login, relayVault = vault), AccountClientInfo("Phone", "Android", "arm64", "1"),
            nowMs = { wall }, dispatcher = dispatcher,
        )
    }

    private fun regions(
        dispatcher: CoroutineDispatcher,
        owner: YuyuAccount = account(dispatcher),
        fetcher: AccountHttpFetcher = AccountHttpFetcher { throw IOException() },
        main: String = Relay.MAIN,
        file: File? = null,
        keys: Map<String, String> = RelayRegions.KEYS,
        access: suspend (String?) -> String? = { null },
        exchange: suspend () -> RelayToken = { throw IOException() },
    ) = RelayRegionService(
        main = main,
        keys = keys,
        file = file,
        pinger = { 50 },
        relayAccount = owner,
        accountSession = { owner.sessionGeneration },
        rdAccount = { (owner.status.value as? AccountStatus.SignedIn)?.account?.profile?.id },
        exchangeRelayToken = exchange,
        accessToken = access,
        fetcher = fetcher,
        nowMs = { wall },
        elapsedMs = { elapsed },
        dispatcher = dispatcher,
    )

    private fun grant(value: String) = RelayToken("kr1.$value", wall + 3_600_000L, validUntilMs = wall + 43_200_000L)

    private suspend fun TestScope.seed(initial: RelayToken = grant("old")) {
        AccountStore(login).write(AccountStore.Stored(
            refreshToken = "initial",
            account = SignedInAccount(profile = AccountProfile("reader", "reader@example.com", "Test"), subscription = "active"),
        ))
        val service = regions(StandardTestDispatcher(testScheduler)) { initial }
        service.setActive(true)
        runCurrent()
        assertEquals("kr1.old", service.token())
        runCurrent()
        service.close()
        assertNotNull(disk.read(item))
        reads = 0
    }

    @Test
    fun aLockedReadIsNotADeletionAndDoesNotSpinOnRepeatedActivationsOrDials() = runTest {
        seed()
        val original = checkNotNull(disk.read(item))
        locked = true
        val active = regions(StandardTestDispatcher(testScheduler))
        active.setActive(true)
        assertEquals(0, reads)
        runCurrent()
        assertEquals(1, reads)
        assertTrue(original.contentEquals(disk.read(item)))
        elapsed += 30L
        active.setActive(true)
        runCurrent()
        assertEquals(1, reads, "The relay store must skip the platform's short key retry")
        locked = false
        elapsed += 4_969L
        active.setActive(true)
        assertNull(active.token())
        runCurrent()
        assertEquals(1, reads)
        elapsed++
        active.token()
        runCurrent()
        assertEquals(2, reads)
        assertEquals("kr1.old", active.token())
        active.close()
    }

    @Test
    fun aRestoredMainGrantLetsTheFirstDialWriteWhileTheExchangeIsStillPending() = runTest {
        firstDialDuringRestore(Restore.VALID)
    }

    @Test
    fun signingOutBeforeRestoreCannotWakeTheFirstDial() = runTest {
        firstDialDuringRestore(Restore.SIGNED_OUT)
    }

    @Test
    fun aRefusedGrantCannotWakeTheFirstDial() = runTest {
        firstDialDuringRestore(Restore.REFUSED)
    }

    @Test
    fun aLockedReadDoesNotEndTheFirstDialBeforeTheExchangeAnswers() = runTest {
        firstDialDuringRestore(Restore.LOCKED)
    }

    @Test
    fun anEmptyVaultDoesNotEndTheFirstDialBeforeTheExchangeAnswers() = runTest {
        firstDialDuringRestore(Restore.EMPTY)
    }

    private enum class Restore { VALID, SIGNED_OUT, REFUSED, LOCKED, EMPTY }

    /** Hold the read scheduled by setActive, leaving subsequent login and exchange work free to run. */
    private class SlowVault(private val io: CoroutineDispatcher) : CoroutineDispatcher() {
        private val pending = ArrayDeque<Runnable>()
        var hold = true

        override fun dispatch(context: CoroutineContext, block: Runnable) {
            if (hold) pending.addLast(block) else io.dispatch(context, block)
        }

        fun release() {
            while (pending.isNotEmpty()) pending.removeFirst().run()
        }
    }

    private fun recordingSocket(sent: MutableList<String>, beforeAnswer: suspend () -> Unit = {}) = object : RelaySocket {
        override suspend fun open() = Unit
        override fun send(message: RelaySocketMessage) { sent.add((message as RelaySocketMessage.Text).text) }
        override suspend fun receive(): RelaySocketMessage {
            beforeAnswer()
            return RelaySocketMessage.Text("""{"type":"joined"}""")
        }
        override suspend fun drained(below: Int) = Unit
        override fun close() = Unit
    }

    private suspend fun TestScope.firstDialDuringRestore(restore: Restore) {
        seed()
        if (restore == Restore.EMPTY) disk.delete(item)
        val io = StandardTestDispatcher(testScheduler)
        val slow = SlowVault(io)
        val owner = account(slow)
        val exchange = CompletableDeferred<RelayToken>()
        var exchanges = 0
        val service = regions(io, owner) { exchanges++; exchange.await() }
        val sent = mutableListOf<String>()
        val socket = recordingSocket(sent)
        try {
            service.setActive(true)
            runCurrent()
            slow.hold = false
            val dial = async {
                RemoteChannel.RelayAccess(regions = service, token = service::token, open = { _, _ -> socket }).dial(
                    id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                    plan = { listOf(RelayEndpoint(service.main)) to RelayRoutingMode.AUTO },
                )
            }
            runCurrent()
            assertEquals(1, exchanges)
            assertEquals(0, reads)
            assertFalse(dial.isCompleted)
            when (restore) {
                Restore.SIGNED_OUT -> owner.signOut()
                Restore.REFUSED -> service.refusedMainToken("kr1.old")
                Restore.LOCKED -> locked = true
                Restore.VALID, Restore.EMPTY -> Unit
            }
            slow.release()
            runCurrent()
            if (restore == Restore.VALID) {
                assertEquals(listOf(Relay.connectMessage("kr1.old")), sent)
                assertTrue(dial.isCompleted)
            } else {
                assertTrue(sent.isEmpty())
                if (restore != Restore.SIGNED_OUT) assertFalse(dial.isCompleted)
            }
            locked = false
            exchange.complete(grant("new"))
            runCurrent()
            assertTrue(dial.isCompleted)
            assertEquals(1, exchanges)
            if (restore == Restore.SIGNED_OUT) {
                assertTrue(sent.isEmpty())
            } else {
                val expected = if (restore == Restore.VALID) "kr1.old" else "kr1.new"
                assertEquals(listOf(Relay.connectMessage(expected)), sent)
                assertEquals("kr1.new", service.token())
            }
        } finally {
            service.close()
        }
    }

    @Test
    fun aLateIndependentNodeCanJoinBeforeEitherAccountRequestAnswers() = runTest {
        firstDialWithNode(nodeFails = false, mode = RelayRoutingMode.AUTO)
    }

    @Test
    fun aLateIndependentNodeThatFailsLeavesOneMainAccessAttemptInTheSameDial() = runTest {
        firstDialWithNode(nodeFails = true, mode = RelayRoutingMode.PRIORITY)
    }

    @Test
    fun aMainOnlyPlanIsRebuiltWhenTheVaultRestoresAnIndependentNode() = runTest {
        firstDialWithNode(nodeFails = false, mode = RelayRoutingMode.AUTO, requireNodeGrant = true)
    }

    @Test
    fun aRestoreBetweenSelectingMainAndStartingTheDialAlsoRebuildsThePlan(@TempDir folder: File) = runTest {
        firstDialWithNode(nodeFails = false, mode = RelayRoutingMode.AUTO, requireNodeGrant = true, restoreDuringPlanIn = folder)
    }

    @Test
    fun nodeRecoveryLeavesAnOwnRelayThatIsAlreadyConnectingAlone() = runTest {
        firstDialWithNode(nodeFails = false, mode = RelayRoutingMode.AUTO, withOwn = true)
    }

    private suspend fun TestScope.firstDialWithNode(
        nodeFails: Boolean,
        mode: RelayRoutingMode,
        requireNodeGrant: Boolean = false,
        restoreDuringPlanIn: File? = null,
        withOwn: Boolean = false,
    ) {
        val node = RelayToken.NodeToken(nodeToken("jp-1"), wall + hour, validUntilMs = wall + 2 * hour)
        seed(grant("old").copy(validUntilMs = wall + hour, nodeTokens = mapOf("jp-1" to node)))
        wall += hour
        elapsed += hour
        val vectors = loadTestResourceJson("node-vectors.json")
        val lists = vectors.obj("lists")!!
        val key = vectors.obj("key")!!
        val main = lists.str("main")!!
        val io = StandardTestDispatcher(testScheduler)
        val slow = SlowVault(io)
        val exchange = CompletableDeferred<RelayToken>()
        val access = CompletableDeferred<String>()
        val failNode = CompletableDeferred<Unit>()
        if (nodeFails) access.complete("access")
        // A newer forwarded list starts a background exchange. Keep the list current so
        // this case measures only the exchange started by the dial after planning.
        val duringPlan = restoreDuringPlanIn != null
        val cachedList = restoreDuringPlanIn?.resolve("regions.json")?.apply {
            writeText(jsonObj("signed" to lists.obj("response")!!).toString())
        }
        var exchanges = 0
        val service = regions(
            io, account(slow), main = main, file = cachedList, keys = mapOf(key.str("id")!! to key.str("publicKey")!!),
            access = { access.await() },
        ) { exchanges++; exchange.await() }
        try {
            service.setActive(true)
            runCurrent()
            slow.hold = false
            val host = HostRelay(id = "a".repeat(26), urls = listOf(main))
            service.hostRegions("host", jsonObj(
                "type" to "relay.regions",
                "list" to lists.obj("response")!!,
                "regions" to listOf("main", "jp-1").map { jsonObj("id" to it, "rtt" to 10) },
            ))
            val endpoints = service.rankedEndpoints("host", host, includeOfficial = true, awaitingToken = true)
            val candidate = endpoints.single { it.origin != main }
            assertNotNull(candidate.pin)
            assertNull(candidate.token)
            val sent = mutableListOf<String>()
            val mainUrl = Relay.socketUrl(main, Relay.connectPath(host.id))
            val opened = mutableListOf<String>()
            val plans = mutableListOf<List<String>>()
            val finishPlan = CompletableDeferred<Unit>()
            val own = RelayEndpoint("https://own.example.com", sendsToken = false)
            val ownUrl = Relay.socketUrl(own.origin, Relay.connectPath(host.id))
            val ownMessages = mutableListOf<String>()
            val dial = async {
                RemoteChannel.RelayAccess(main = main, regions = service, token = service::token, open = { url, _ ->
                    if (url != ownUrl) opened.add(url)
                    if (url == ownUrl) recordingSocket(ownMessages) { failNode.await() } else recordingSocket(sent) {
                        if (nodeFails && url != mainUrl) {
                            failNode.await()
                            throw IOException()
                        }
                    }
                }).dial(
                    id = host.id, timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                    autoStaggerMs = 50, tierStaggerMs = 50,
                    plan = {
                        val region = if (requireNodeGrant) service.authorizedForDial(candidate) else candidate
                        val relays = listOfNotNull(own.takeIf { withOwn }, RelayEndpoint(main, tier = 0), region?.copy(tier = 1))
                        plans.add(relays.map { it.origin })
                        if (duringPlan) finishPlan.await()
                        relays to mode
                    },
                )
            }
            // Every candidate in the initial plan has passed its stagger and joined the exchange.
            advanceTimeBy(150)
            runCurrent()
            val initial = if (requireNodeGrant) listOf(main) else listOf(main, candidate.origin)
            assertEquals(listOf(if (withOwn) listOf(own.origin) + initial else initial), plans)
            if (withOwn) assertEquals(listOf(Relay.connectMessage(null)), ownMessages)
            assertEquals(if (duringPlan) 0 else 1, exchanges)
            assertEquals(0, reads)
            assertTrue(opened.isEmpty())
            assertFalse(dial.isCompleted)
            slow.release()
            runCurrent()
            finishPlan.complete(Unit)
            runCurrent()
            if (requireNodeGrant) assertEquals(listOf(main, candidate.origin), plans.last())
            val nodeUrl = Relay.socketUrl(candidate.origin, Relay.connectPath(host.id))
            assertEquals(listOf(nodeUrl), opened)
            assertEquals(listOf(Relay.connectMessage(node.token)), sent)
            if (nodeFails) {
                assertFalse(dial.isCompleted)
                failNode.complete(Unit)
                runCurrent()
                assertEquals(listOf(nodeUrl, mainUrl), opened)
                assertEquals(listOf(Relay.connectMessage(node.token), Relay.connectMessage("access")), sent)
            }
            assertTrue(dial.isCompleted)
            val outcome = dial.await()
            assertFalse(outcome.tokenTimedOut)
            val joined = outcome.result as RelayDialResult.Joined
            assertEquals(if (nodeFails) main else candidate.origin, joined.relay)
            if (withOwn) assertEquals(listOf(Relay.connectMessage(null)), ownMessages)
            joined.socket.close()
            assertEquals(1, exchanges)
            assertFalse(exchange.isCompleted)
        } finally {
            failNode.complete(Unit)
            access.complete("access")
            exchange.complete(grant("new"))
            service.close()
        }
    }

    @Test
    fun aRestoredGrantWinsDuringFallbackWithoutCancellingTheSharedOAuthRefresh() = runTest {
        seed()
        val io = StandardTestDispatcher(testScheduler)
        val slow = SlowVault(io)
        val resumeRefresh = CompletableDeferred<Unit>()
        var refreshes = 0
        val owner = account(slow) {
            if (++refreshes == 1) throw IOException()
            resumeRefresh.await()
        }
        val service = regions(io, owner, access = { owner.accessToken(it) }) { owner.relayToken() }
        try {
            service.setActive(true)
            runCurrent()
            slow.hold = false
            val sent = mutableListOf<String>()
            val dial = async {
                RemoteChannel.RelayAccess(regions = service, token = service::token, open = { _, _ -> recordingSocket(sent) }).dial(
                    id = "a".repeat(26), timeoutMs = 2_000, tokenTimeoutMs = 2_000,
                    plan = { listOf(RelayEndpoint(service.main)) to RelayRoutingMode.AUTO },
                )
            }
            runCurrent()
            assertEquals(2, refreshes)
            assertEquals(0, reads)
            assertFalse(dial.isCompleted)
            assertTrue(sent.isEmpty())
            val other = async { owner.accessToken() }
            runCurrent()
            assertFalse(other.isCompleted)
            slow.release()
            runCurrent()
            assertEquals(listOf(Relay.connectMessage("kr1.old")), sent)
            assertTrue(dial.isCompleted)
            val outcome = dial.await()
            assertFalse(outcome.tokenTimedOut)
            (outcome.result as RelayDialResult.Joined).socket.close()
            assertFalse(other.isCompleted)
            resumeRefresh.complete(Unit)
            runCurrent()
            assertEquals("access", other.await())
            assertEquals("rotated", AccountStore(login).read()?.refreshToken)
            assertEquals(2, refreshes)
            assertEquals(listOf(Relay.connectMessage("kr1.old")), sent)
        } finally {
            resumeRefresh.complete(Unit)
            service.close()
        }
    }

    @Test
    fun aSlowReadDoesNotHoldTheLoginOrRelayLockOrOverwriteAFreshExchange() = runBlocking {
        runTest { seed() }
        val started = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        afterRead = {
            started.complete(Unit)
            check(release.await(10, TimeUnit.SECONDS))
        }
        val owner = account(Dispatchers.IO)
        val active = regions(Dispatchers.IO, owner) { grant("new") }
        try {
            val activation = async(Dispatchers.IO) { active.setActive(true) }
            withTimeout(5_000L) {
                started.await()
                activation.await()
                assertTrue(owner.commitIfCurrent(owner.sessionGeneration) { true } == true)
                active.snapshot()
                assertEquals("kr1.new", active.token())
            }
            release.countDown()
            withTimeout(5_000L) { saved.await() }
            assertEquals("kr1.new", active.token())
            assertTrue(checkNotNull(disk.read(item)).decodeToString().contains("kr1.new"))
        } finally {
            release.countDown()
            active.close()
        }
    }

    @Test
    fun rotatingTheLoginWhileLockedNeedsNoReadAndDoesNotLoseTheBinding() = runTest {
        seed()
        val dispatcher = StandardTestDispatcher(testScheduler)
        locked = true
        assertEquals("access", account(dispatcher).accessToken())
        assertEquals(0, reads)
        locked = false
        val reopened = regions(dispatcher)
        reopened.setActive(true)
        runCurrent()
        assertEquals("kr1.old", reopened.token())
        reopened.close()
        val accounts = AccountStore(login)
        accounts.write(checkNotNull(accounts.read()).copy(refreshToken = "unrelated"))
        val other = regions(dispatcher)
        other.setActive(true)
        runCurrent()
        assertNull(other.token())
        assertNull(disk.read(item))
        other.close()
    }

    @Test
    fun aFailedReplacementLeavesThePreviousCopyUntilTheNewOneCanBeSaved() = runTest {
        seed()
        val original = checkNotNull(disk.read(item))
        locked = true
        val active = regions(StandardTestDispatcher(testScheduler)) { grant("new") }
        active.setActive(true)
        runCurrent()
        assertEquals("kr1.new", active.token())
        runCurrent()
        assertTrue(original.contentEquals(disk.read(item)))
        locked = false
        elapsed += 5_000L
        assertEquals("kr1.new", active.token())
        runCurrent()
        assertTrue(checkNotNull(disk.read(item)).decodeToString().contains("kr1.new"))
        active.close()
    }

    @Test
    fun aRefusalThatCouldNotBeErasedIsFilteredAfterRestartAndErasedWhenWritable() = runTest {
        seed()
        val dispatcher = StandardTestDispatcher(testScheduler)
        val active = regions(dispatcher)
        active.setActive(true)
        runCurrent()
        readOnly = true
        active.refusedMainToken("kr1.old")
        runCurrent()
        active.close()
        assertNotNull(disk.read(item))
        val invalid = checkNotNull(marker)
        assertFalse(listOf("kr1.old", "initial", "reader").any { it in invalid })
        val reopened = regions(dispatcher)
        reopened.setActive(true)
        runCurrent()
        assertNull(reopened.token())
        assertNotNull(marker)
        readOnly = false
        elapsed += 5_000L
        reopened.setActive(true)
        runCurrent()
        assertNull(disk.read(item))
        assertNull(marker)
        reopened.close()
    }

    @Test
    fun disablingRelayWhileTheVaultIsReadOnlyInvalidatesTheKeptGrant() = runTest {
        seed()
        val dispatcher = StandardTestDispatcher(testScheduler)
        val active = regions(dispatcher)
        active.setActive(true)
        runCurrent()
        readOnly = true
        active.setActive(false)
        runCurrent()
        active.close()
        assertNotNull(marker)
        readOnly = false
        val reopened = regions(dispatcher)
        reopened.setActive(true)
        runCurrent()
        assertNull(reopened.token())
        assertNull(disk.read(item))
        reopened.close()
    }

    @Test
    fun refusingAnUnsavedReplacementDoesNotEraseADifferentCredentialOnDisk() = runTest {
        seed()
        locked = true
        val dispatcher = StandardTestDispatcher(testScheduler)
        val active = regions(dispatcher) { grant("new") }
        active.setActive(true)
        runCurrent()
        assertEquals("kr1.new", active.token())
        active.refusedMainToken("kr1.new")
        runCurrent()
        active.close()
        locked = false
        assertNotNull(disk.read(item))
        val reopened = regions(dispatcher)
        reopened.setActive(true)
        runCurrent()
        assertEquals("kr1.old", reopened.token())
        reopened.close()
    }

    @Test
    fun aFailedNodeRemovalKeepsTheOtherNodeAndAppliesOnlyToItsOwnLogin() = runTest {
        seed()
        val dispatcher = StandardTestDispatcher(testScheduler)
        val owner = account(dispatcher)
        val tokens = listOf("gz-1", "jp-1").associateWith { RelayToken.NodeToken(nodeToken(it), wall + 3_600_000L) }
        val original = RelayGrant(grant("old").copy(nodeTokens = tokens), wall, elapsed)
        owner.keepRelay(owner.reportOwners.value, "reader", original, wall, elapsed)
        val refused = nodeToken("gz-1")
        val fingerprint = Base64Url.encode(CryptoPrimitives.sha256(refused.encodeToByteArray()))
        readOnly = true
        owner.keepRelay(
            owner.reportOwners.value, "reader", original.withTokens(original.credentials.copy(nodeTokens = tokens - "gz-1")),
            wall, elapsed, refused = setOf(fingerprint),
        )
        val previous = checkNotNull(marker)
        assertFalse(previous.contains(refused))
        assertTrue(previous.contains(fingerprint))
        readOnly = false
        val resumed = account(dispatcher)
        val restored = resumed.restoreRelay(resumed.reportOwners.value, "reader", wall, elapsed)
        assertEquals(setOf("jp-1"), restored?.grant?.credentials?.nodeTokens?.keys)
        assertFalse(checkNotNull(disk.read(item)).decodeToString().contains(refused))
        assertNull(marker)

        val accounts = AccountStore(login)
        accounts.write(checkNotNull(accounts.read()).copy(refreshToken = "unrelated"))
        val next = account(dispatcher)
        next.keepRelay(next.reportOwners.value, "reader", original, wall, elapsed)
        marker = previous
        val reopened = account(dispatcher)
        val other = reopened.restoreRelay(reopened.reportOwners.value, "reader", wall, elapsed)
        assertEquals(tokens.keys, other?.grant?.credentials?.nodeTokens?.keys)
    }

    @Test
    fun signingOutWhileAReadIsUnderwayPreventsItsResultFromComingBack() = runBlocking {
        runTest { seed() }
        val started = CompletableDeferred<Unit>()
        val release = CountDownLatch(1)
        afterRead = {
            started.complete(Unit)
            check(release.await(10, TimeUnit.SECONDS))
        }
        val owner = account(Dispatchers.IO)
        val active = regions(Dispatchers.IO, owner)
        try {
            active.setActive(true)
            withTimeout(5_000L) {
                started.await()
                owner.signOut()
                assertNotNull(marker)
                release.countDown()
                erased.await()
            }
            assertNull(disk.read(item))
            assertNull(active.token())
        } finally {
            release.countDown()
            active.close()
        }
    }

    @Test
    fun refusingMainPreservesOnlyTheIndependentNodesEvenWhenAWriteFailed() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val nodes = listOf("gz-1", "jp-1", "legacy").associateWith { id ->
            RelayToken.NodeToken(nodeToken(id), wall + 3_600_000L, if (id == "legacy") null else wall + 7_200_000L)
        }
        for (cannotWrite in listOf(false, true)) {
            seed(grant("old").copy(nodeTokens = nodes))
            val active = regions(dispatcher)
            active.setActive(true)
            runCurrent()
            readOnly = cannotWrite
            active.refusedMainToken("kr1.old")
            assertNull(active.mainRelayFallback())
            assertTrue(active.hasIndependentNodeToken())
            runCurrent()
            active.close()
            if (cannotWrite) assertNotNull(marker)
            readOnly = false
            val reopened = regions(dispatcher)
            reopened.setActive(true)
            runCurrent()
            assertNull(reopened.mainRelayFallback())
            assertTrue(reopened.hasIndependentNodeToken())
            val kept = checkNotNull(disk.read(item)).decodeToString()
            assertFalse(kept.contains("kr1.old"))
            assertFalse(kept.contains(nodeToken("legacy")))
            assertTrue(kept.contains(nodeToken("gz-1")))
            assertTrue(kept.contains(nodeToken("jp-1")))
            reopened.refusedNodeToken("https://gz.example", nodeToken("gz-1"), reopened.dialGeneration())
            runCurrent()
            assertTrue(reopened.hasIndependentNodeToken())
            reopened.refusedNodeToken("https://jp.example", nodeToken("jp-1"), reopened.dialGeneration())
            runCurrent()
            assertFalse(reopened.hasIndependentNodeToken())
            assertNull(disk.read(item))
            reopened.close()
        }
    }

    @Test
    fun legacyNodeCredentialsStillEndWithTheRefusedMainToken() = runTest {
        seed(RelayToken("kr1.old", wall + 3_600_000L, nodeTokens = mapOf(
            "gz-1" to RelayToken.NodeToken(nodeToken("gz-1"), wall + 3_600_000L),
        )))
        val service = regions(StandardTestDispatcher(testScheduler))
        service.setActive(true)
        runCurrent()
        service.refusedMainToken("kr1.old")
        assertFalse(service.hasIndependentNodeToken())
        assertNull(disk.read(item))
        service.close()
    }

    @Test
    fun aMissingFeatureSuppressesTheGrantWithoutInvalidatingItsSavedCopy() = runTest {
        seed()
        val original = checkNotNull(disk.read(item))
        val dispatcher = StandardTestDispatcher(testScheduler)
        val service = regions(dispatcher, fetcher = AccountHttpFetcher {
            AccountHttpResponse(200, """{"relay":"yuyu","features":[]}""".toByteArray())
        })
        service.setActive(true)
        runCurrent()
        assertEquals("kr1.old", service.mainRelayFallback())
        service.setForeground(true)
        runCurrent()
        assertNull(service.mainRelayFallback())
        assertTrue(original.contentEquals(disk.read(item)))
        service.close()
        val reopened = regions(dispatcher)
        reopened.setActive(true)
        runCurrent()
        assertEquals("kr1.old", reopened.token())
        reopened.close()
    }

    @Test
    fun switchingTheServerErasesTheGrantButRebuildingTheSameScopeDoesNot() = runTest {
        seed()
        val dispatcher = StandardTestDispatcher(testScheduler)
        for (rebuild in listOf(true, false)) {
            val owner = account(dispatcher)
            val service = regions(dispatcher, owner)
            service.setActive(true)
            runCurrent()
            assertEquals("kr1.old", service.token())
            service.setActive(false, keepRelay = true)
            owner.clearInMemoryForSwitch(keepSignIn = rebuild)
            assertEquals(rebuild, disk.read(item) != null)
            service.close()
        }
    }

    private suspend fun response(nodes: String?): RelayToken {
        val table = nodes?.let { ""","nodeTokens":$it""" }.orEmpty()
        val body = """{"token":"kr1.new","expiresAt":${wall + hour},"validUntil":${wall + 12 * hour}$table}"""
        return AccountService(nowMs = { wall }, fetcher = AccountHttpFetcher {
            AccountHttpResponse(200, body.toByteArray())
        }).relayToken("test")
    }

    private fun claimedNode(json: String): String = "kr2." + Base64Url.encode(json.encodeToByteArray()) + ".sig"

    @Test
    fun anEmptyTableKeepsTheExactRemainingTimeAcrossAChangeOfServerClock() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        for (offset in listOf(-2 * hour, 2 * hour)) {
            for (table in listOf(null, "{}")) {
                val issued = wall + offset
                val node = RelayToken.NodeToken(nodeToken("gz-1"), issued + hour, issued + 2 * hour)
                val other = node.copy(token = claimedNode("""{"n":"jp-1","a":"another"}"""))
                val sponsor = node.copy(token = claimedNode("""{"n":"s-01234567","a":"per-node-pseudonym"}"""))
                seed(RelayToken(
                    "kr1.old", issued + hour, validUntilMs = issued + 6 * hour, serverTimeMs = issued,
                    nodeTokens = mapOf("gz-1" to node, "jp-1" to other, "s-01234567" to sponsor),
                ))
                wall += hour
                elapsed += hour
                val active = regions(dispatcher) { response(table) }
                active.setActive(true)
                runCurrent()
                assertEquals("kr1.old", active.token())
                runCurrent()
                assertEquals("kr1.new", active.token())
                active.close()
                val reader = account(dispatcher)
                val kept = checkNotNull(reader.restoreRelay(reader.reportOwners.value, "reader", wall, elapsed)?.grant)
                assertEquals(setOf("gz-1", "s-01234567"), kept.credentials.nodeTokens.keys)
                val remaining = kept.credentials.nodeTokens.getValue("gz-1").deadlineMs - kept.checkedTime(wall, elapsed)
                assertEquals(hour, remaining)
                elapsed += hour
                val later = account(dispatcher)
                val expired = checkNotNull(later.restoreRelay(later.reportOwners.value, "reader", wall, elapsed)?.grant)
                assertTrue(expired.credentials.nodeTokens.isEmpty())
                disk.delete(item)
            }
        }
    }

    @Test
    fun aNonemptyTableNeverRestoresAnOmittedNodeEvenWhenEveryEntryIsFiltered() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val old = RelayToken.NodeToken(nodeToken("gz-1"), wall + hour, wall + 2 * hour)
        val desktop = claimedNode("""{"n":"jp-1","rd":true}""")
        val other = claimedNode("""{"n":"jp-1","a":"another"}""")
        for ((token, expiry) in listOf(
            nodeToken("jp-1") to wall + 2 * hour,
            desktop to wall + 2 * hour,
            other to wall + 2 * hour,
            nodeToken("wrong") to wall + 2 * hour,
            nodeToken("jp-1") to wall - 1L,
        )) {
            seed(grant("old").copy(nodeTokens = mapOf("gz-1" to old)))
            elapsed += hour
            val active = regions(dispatcher) {
                response("""{"jp-1":{"token":"$token","expiresAt":$expiry,"validUntil":$expiry}}""")
            }
            active.setActive(true)
            runCurrent()
            active.token()
            runCurrent()
            assertEquals("kr1.new", active.token())
            active.close()
            val reader = account(dispatcher)
            val kept = checkNotNull(reader.restoreRelay(reader.reportOwners.value, "reader", wall, elapsed)?.grant)
            val expected = if (token == nodeToken("jp-1") && expiry > wall) setOf("jp-1") else emptySet()
            assertEquals(expected, kept.credentials.nodeTokens.keys)
            disk.delete(item)
        }
    }

    @Test
    fun aRefusedNodeCannotReturnFromAnEmptyTable() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        val node = RelayToken.NodeToken(nodeToken("gz-1"), wall + hour, wall + 2 * hour)
        seed(grant("old").copy(nodeTokens = mapOf("gz-1" to node, "jp-1" to node.copy(token = nodeToken("jp-1")))))
        val active = regions(dispatcher) { response("{}") }
        active.setActive(true)
        runCurrent()
        active.refusedNodeToken("https://gz.example", node.token, active.dialGeneration())
        runCurrent()
        assertEquals("kr1.new", active.token())
        active.close()
        val reader = account(dispatcher)
        val kept = checkNotNull(reader.restoreRelay(reader.reportOwners.value, "reader", wall, elapsed)?.grant)
        assertEquals(setOf("jp-1"), kept.credentials.nodeTokens.keys)
    }

    @Test
    fun aReissuedCredentialIsRejectedEvenBeforeTheKeystoreUnlocks() = runTest {
        seed()
        val dispatcher = StandardTestDispatcher(testScheduler)
        val active = regions(dispatcher)
        active.setActive(true)
        runCurrent()
        readOnly = true
        active.refusedMainToken("kr1.old")
        active.close()
        assertNotNull(marker)
        readOnly = false
        locked = true
        val reopened = regions(dispatcher) { grant("old") }
        reopened.setActive(true)
        runCurrent()
        assertNull(reopened.token())
        assertNotNull(marker)
        locked = false
        elapsed += 5_000L
        reopened.setActive(true)
        runCurrent()
        assertNull(disk.read(item))
        assertNull(reopened.token())
        reopened.close()
    }

    @Test
    fun restoredFeatureSupportReusesAnUnwrittenRenewalEvenWithoutTheAccountService() = runTest {
        seed()
        var supported = false
        var calls = 0
        val active = regions(StandardTestDispatcher(testScheduler), fetcher = AccountHttpFetcher {
            val features = if (supported) """"relay-tokens"""" else ""
            AccountHttpResponse(200, """{"relay":"yuyu","features":[$features]}""".toByteArray())
        }) { if (++calls == 1) grant("new") else throw IOException() }
        try {
            active.setActive(true)
            runCurrent()
            readOnly = true
            wall += hour
            elapsed += hour
            assertEquals("kr1.old", active.token())
            runCurrent()
            assertEquals("kr1.new", active.mainRelayFallback())
            active.setForeground(true)
            runCurrent()
            assertNull(active.mainRelayFallback())
            active.setForeground(false)
            readOnly = false
            supported = true
            wall += 601_000L
            elapsed += 601_000L
            active.setForeground(true)
            runCurrent()
            assertEquals("kr1.new", active.mainRelayFallback())
            assertEquals(1, calls)
        } finally {
            active.close()
        }
    }

    private suspend fun TestScope.refusedCopy(dispatcher: CoroutineDispatcher) {
        seed()
        val active = regions(dispatcher)
        active.setActive(true)
        runCurrent()
        readOnly = true
        active.refusedMainToken("kr1.old")
        active.close()
        readOnly = false
        assertNotNull(marker)
    }

    @Test
    fun aBrokenCopyCannotEraseTheCurrentLoginsRefusal() = runTest {
        val dispatcher = StandardTestDispatcher(testScheduler)
        refusedCopy(dispatcher)
        disk.write("broken".encodeToByteArray(), item)
        readOnly = true
        val owner = account(dispatcher)
        val read = checkNotNull(owner.restoreRelay(owner.reportOwners.value, "reader", wall, elapsed))
        assertTrue(read.refused.isNotEmpty())
        readOnly = false
        val active = regions(dispatcher) { grant("old") }
        active.setActive(true)
        runCurrent()
        assertNull(marker)
        assertNull(disk.read(item))
        assertNull(active.token())
        active.close()
    }

    @Test
    fun aRenewalBetweenRemovingTheMarkerAndFinishingRestoreCannotReissueTheSameToken() = runTest {
        val io = StandardTestDispatcher(testScheduler)
        refusedCopy(io)
        val ready = ArrayDeque<Runnable>()
        val dispatcher = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) { ready.addLast(block) }
        }
        var exchanges = 0
        val active = regions(dispatcher, account(io)) { exchanges++; grant("old") }
        active.setActive(true)
        while (marker != null && ready.isNotEmpty()) {
            ready.removeFirst().run()
            runCurrent()
        }
        assertNull(marker)
        assertNull(disk.read(item))
        assertTrue(ready.isNotEmpty())
        // Let the exchange settle first. The region service has not resumed the old read yet.
        val renewal = async { active.token() }
        runCurrent()
        while (ready.isNotEmpty()) {
            ready.removeLast().run()
            runCurrent()
        }
        assertEquals(1, exchanges)
        assertNull(renewal.await())
        assertNull(active.mainRelayFallback())
        assertNull(disk.read(item))
        active.close()
    }
}
