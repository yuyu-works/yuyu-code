package com.anzhiyu.yuyucode.android.app

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import com.anzhiyu.yuyucode.android.ui.hosts.describePairingError
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.DaemonDelegationMode
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.remote.ACCOUNT_ATTACH_FEATURE
import com.anzhiyu.yuyucode.kit.remote.HostRelayPreference
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.PairingDevice
import com.anzhiyu.yuyucode.kit.remote.PairingException
import com.anzhiyu.yuyucode.kit.remote.PairingRollbackOutcome
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.TcpTransport
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList

/** Run only on a disposable, offline emulator with -e isolatedPairing true. */
class PairingLifecycleTest {
    private val app get() = (InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as YuyuApplication).appModel
    private val links get() = app.externalPairing
    private val store get() = app.knownHostStore
    private val trusted = KnownHost("unrelated", NoiseKeyPair.generate().publicKey, accountId = "unrelated")
    private val issue = CompletableDeferred<Unit>()
    private var secondIssue: CompletableDeferred<Unit>? = null
    private var holdOnlyFirst = false
    private var failFirst = false
    private var tokenLifetime: suspend () -> Int = { 3600 }
    private var loginId = "fixture"
    private var loseIssueReply = false
    private val modes = CopyOnWriteArrayList<String>()
    private val revoked = CopyOnWriteArrayList<Int>()
    private var requestWrites = 0
    private val pendingIds = CopyOnWriteArrayList<String>()
    private val delivered = CopyOnWriteArrayList<Int>()
    private val discarded = CopyOnWriteArrayList<Int>()
    private var discardBarrier: CompletableDeferred<Unit>? = null
    private var deliveryBarrier: CompletableDeferred<Unit>? = null
    private var loseDelivery = false
    private var conflict: String? = null
    private var responseStatus = 409
    private var approvedReplacements = 0
    private var oldPosts = 0
    private fun ticket(n: Int) = n.toString().padStart(43, 'T')
    private fun family(n: Int) = "00000000-0000-4000-8000-" + n.toString().padStart(12, '0')
    private val published = mutableListOf<KnownHost>()
    private lateinit var peer: PairingDaemon
    private val id get() = peer.host.id

    // Replace just the account HTTP boundary. Keep the real account, encrypted RPC, disk,
    // hostsFlow collector and HostModel connection/welcome observers in the application.
    private val service = AccountHttpFetcher { request ->
        fun response(body: String) = AccountHttpResponse(200, body.toByteArray())
        val body = request.body?.decodeToString().orEmpty()
        when (Uri.parse(request.url).path) {
            "/api/oauth/token" -> response("""{"access_token":"local","refresh_token":"local","expires_in":${tokenLifetime()}}""")
            "/api/v1/me" -> response("""{"account":{"id":"$loginId","email":"a@example.invalid"},"subscription":{"status":"none"},"plan":{"id":"free","name":"Free","maxDevices":3,"storageBytes":1},"usage":{"devices":1,"storageBytes":0}}""")
            "/api/v1/me/clients/daemon" -> {
                oldPosts++
                AccountHttpResponse(404, byteArrayOf())
            }
            "/api/v1/me/clients/daemon/prepare" -> {
                val id = Json.parseToJsonElement(body).jsonObject["client_info"]!!.str("device_id")!!
                pendingIds += id
                modes += if ("existing" in body) "existing" else "new"
                if (loseIssueReply) throw IOException("Synthetic delegation reply lost")
                val n = modes.size
                conflict?.let { return@AccountHttpFetcher AccountHttpResponse(responseStatus, it.toByteArray()) }
                // The reservation can arrive after the approval is gone.
                if (!holdOnlyFirst || n == 1) withContext(NonCancellable) { issue.await() }
                if (n == 2) secondIssue?.await()
                if (failFirst && modes.last() == "new" && modes.count { it == "new" } == 1) {
                    return@AccountHttpFetcher AccountHttpResponse(503, byteArrayOf())
                }
                response("""{"familyId":"${family(n)}","ticket":"${ticket(n)}","account":{"id":"fixture","email":"a@example.invalid"},"subscription":{"status":"active"}}""")
            }
            "/api/v1/me/clients/daemon/handoff" -> {
                val json = Json.parseToJsonElement(body).jsonObject
                val n = (1..modes.size).single { json.str("familyId") == family(it) && json.str("ticket") == ticket(it) }
                check(json.size == 3)
                when (json.str("action")) {
                    "deliver" -> {
                        delivered += n
                        deliveryBarrier?.await()
                        if (loseDelivery) throw IOException("Synthetic handoff reply lost")
                        response("""{"refresh_token":"fixture-$n"}""")
                    }
                    "discard" -> {
                        discarded += n
                        discardBarrier?.await()
                        AccountHttpResponse(204, byteArrayOf())
                    }
                    else -> error("Invalid handoff action")
                }
            }
            "/api/oauth/revoke" -> {
                Regex("token=fixture-(\\d+)").find(body)?.let { revoked += it.groupValues[1].toInt() }
                response("{}")
            }
            else -> AccountHttpResponse(404, byteArrayOf())
        }
    }

    private suspend fun login(id: String) {
        loginId = id
        val status = app.account.signIn { url ->
            "yuyu://callback?code=local&state=" + Uri.parse(url).getQueryParameter("state")
        }
        check((status as? AccountStatus.SignedIn)?.account?.profile?.id == id)
    }

    private fun scenario(timeoutMs: Long = 15_000, block: suspend () -> Unit) = runBlocking {
        assumeTrue(InstrumentationRegistry.getArguments().getString("isolatedPairing") == "true")
        check(Build.HARDWARE == "ranchu" && store.hosts.isEmpty() && app.account.status.value is AccountStatus.SignedOut)
        withContext(Dispatchers.Main) {
            peer = PairingDaemon()
            val field = AccountService::class.java.getDeclaredField("fetcher").apply { isAccessible = true }
            val previous = field.get(app.accountService)
            field.set(app.accountService, service)
            // Count encrypted request-record changes independently of observed HTTP calls.
            val vault = app.context.getSharedPreferences("kettu_secure_vault", Context.MODE_PRIVATE)
            val writes = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
                if (key?.startsWith("yuyu-daemon-retry-") == true) requestWrites++
            }
            vault.registerOnSharedPreferenceChangeListener(writes)
            val observer = launch {
                store.hostsFlow.collect { hosts -> hosts.find { it.id == id }?.let(published::add) }
            }
            try {
                app.onActivityResumed()
                app.setRelayEnabled(false)
                store.save(trusted)
                login("fixture")
                snapshot("start")
                withTimeout(timeoutMs) { block() }
                assertEquals(trusted, KnownHostStore(store.file).hosts.first { it.id == trusted.id })
                assertEquals(0, peer.removed.get())
                assertEquals(0, peer.invalidRollbacks.get())
                assertEquals(0, oldPosts)
                assertTrue(revoked.isEmpty())
                assertTrue(delivered.intersect(discarded.toSet()).isEmpty())
                assertTrue(pendingIds.all { it.matches(Regex("d1_[A-Za-z0-9_-]{43}")) })
                assertTrue(pendingIds.distinct().size <= 1 + approvedReplacements)
            } finally {
                snapshot("end")
                vault.unregisterOnSharedPreferenceChangeListener(writes)
                observer.cancel()
                links.clear()
                links.reminder.value?.let(links::dismiss)
                issue.complete(Unit)
                secondIssue?.complete(Unit)
                discardBarrier?.complete(Unit)
                deliveryBarrier?.complete(Unit)
                peer.reply.complete(Unit)
                peer.rollbackBarrier?.complete(Unit)
                app.lock.setLockApp(false)
                app.account.signOut()
                store.remove(id)
                store.remove(trusted.id)
                peer.close()
                field.set(app.accountService, previous)
            }
        }
    }

    private fun snapshot(stage: String) {
        val disk = KnownHostStore(store.file).hosts
        Log.i("PairingRace", "$stage writes=$requestWrites connections=${peer.connections} modes=$modes attached=${peer.attached} " +
            "delivered=$delivered discarded=$discarded revoked=$revoked old=$oldPosts closed=${peer.closed} removed=${peer.removed} published=${published.size} " +
            "offered=${peer.offered} rollback=${peer.rollbacks} undone=${peer.rolledBack} " +
            "preserved=${peer.preserved} trusted=${peer.trusted} disk=${disk.map { it.name }} model=${app.hostById(id) != null}")
    }

    private suspend fun until(ready: () -> Boolean) {
        while (!ready()) delay(10)
    }

    private fun start() {
        app.handleIncomingUri(Uri.parse(peer.code.toLink()))
        val prompt = links.state.value as ExternalPairing.Prompt
        links.confirm(prompt)
        links.confirm(prompt)
    }

    private suspend fun reviewedManual(
        input: String,
        confirming: (String) -> Unit = {},
        onRollback: (PairingRollbackOutcome) -> Unit = {},
    ): Result<KnownHost> = coroutineScope {
        val operation = async { app.pairWithCode(input, confirming, onRollback) }
        until { links.state.value is ExternalPairing.Prompt }
        val prompt = links.state.value as ExternalPairing.Prompt
        links.confirm(prompt)
        val work = links.state.value as ExternalPairing.Working
        val result = operation.await()
        if (result.isFailure) until { work.rollback.value != null }
        (links.state.value as? ExternalPairing.Failed)?.let(links::dismiss)
        result
    }

    private fun untouched() {
        assertEquals(listOf(trusted), KnownHostStore(store.file).hosts)
        assertEquals(listOf(trusted), store.hosts)
        assertNull(app.hostById(id))
        assertEquals(emptyList<KnownHost>(), published)
    }

    @Test
    fun manualLegacyFailureReportsUnconfirmedWithoutExposingTheTarget() = scenario {
        peer.supportsRollback = false
        peer.trustBeforePairing()
        failFirst = true
        issue.complete(Unit)
        val outcomes = mutableListOf<PairingRollbackOutcome>()
        val result = reviewedManual(peer.code.toLink(), {}, onRollback = { outcomes += it })
        assertTrue(result.exceptionOrNull() is PairingException.Unreachable)
        assertEquals(listOf(PairingRollbackOutcome.UNCONFIRMED), outcomes)
        assertTrue(peer.trusted)
        assertTrue(peer.rollbacks.isEmpty())
        untouched()
        // A low-level error can contain an address, token or file path.
        val raw = IOException(peer.code.toLink())
        val generic = describePairingError(null)
        val warning = describePairingError(raw, outcomes.single())
        assertTrue(!warning.contains(peer.code.toLink()))
        assertTrue(warning != generic)
        assertEquals(generic, describePairingError(raw, PairingRollbackOutcome.PRESERVED))
        assertEquals(generic, describePairingError(raw, PairingRollbackOutcome.REVOKED))
    }

    @Test
    fun legacyHostNeverReceivesRemovalEvenWhenLocalRecordIsMissing() = scenario {
        peer.supportsRollback = false
        peer.trustBeforePairing()
        failFirst = true
        issue.complete(Unit)
        start()
        until { links.state.value is ExternalPairing.Failed && 1 in peer.closed }
        assertEquals(PairingRollbackOutcome.UNCONFIRMED, (links.state.value as ExternalPairing.Failed).rollback)
        untouched()
        assertEquals(0, peer.removed.get())
        assertEquals(listOf(1), peer.offered)
        assertTrue(peer.rollbacks.isEmpty())
        assertTrue(peer.trusted)
    }

    @Test
    fun existingGrantIsPreservedEvenWhenPhoneLostItsRecord() = scenario {
        peer.trustBeforePairing()
        peer.attachStatus = "unsupported"
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { links.state.value is ExternalPairing.Failed && 1 in peer.closed }
        assertEquals(PairingRollbackOutcome.PRESERVED, (links.state.value as ExternalPairing.Failed).rollback)
        untouched()
        assertEquals(listOf(1), delivered)
        assertEquals(listOf(1), peer.rollbacks)
        assertEquals(listOf(1), peer.preserved)
        assertTrue(peer.trusted)
    }

    @Test
    fun cancellationRollsBackBeforeDelayedIssuanceReturns() = scenario {
        start()
        until { modes.isNotEmpty() }
        val request = links.state.value as ExternalPairing.Working
        links.clear()
        links.clear()
        until { 1 in peer.closed }
        snapshot("cancel-before-token")
        assertEquals(listOf(1), peer.rolledBack)
        assertTrue(!peer.trusted)
        issue.complete(Unit)
        until { discarded.isNotEmpty() }
        until { request.rollback.value != null }
        assertEquals(PairingRollbackOutcome.REVOKED, request.rollback.value)
        untouched()
        assertEquals(listOf(1), discarded)
        assertEquals(listOf(1), peer.rollbacks)
        assertTrue(peer.attached.isEmpty())
    }

    @Test
    fun delayedRollbackCannotRevokeANewerSuccessfulGrant() = scenario {
        holdOnlyFirst = true
        val release = CompletableDeferred<Unit>()
        peer.rollbackBarrier = release
        peer.reply.complete(Unit)
        start()
        until { modes.isNotEmpty() }
        val request = links.state.value as ExternalPairing.Working
        try {
            start()
            until { links.state.value == null && app.hostById(id)?.isOnline == true }
            assertEquals(listOf(1), peer.rollbacks)
            snapshot("replacement-before-rollback")
        } finally {
            release.complete(Unit)
            issue.complete(Unit)
        }
        until { 1 in peer.closed && discarded.isNotEmpty() }
        until { request.rollback.value != null }
        assertEquals(PairingRollbackOutcome.PRESERVED, request.rollback.value)
        probe(2)
        assertTrue(peer.trusted)
        assertEquals(listOf(1), peer.preserved)
        assertTrue(peer.rolledBack.isEmpty())
        assertEquals(listOf(1), peer.rollbacks)
        assertEquals(listOf(1), discarded)
        assertEquals("attempt-2", KnownHostStore(store.file).hosts.single { it.id == id }.name)
    }

    @Test
    fun disconnectDuringRollbackDoesNotRedialOrFallBackToRemoval() = scenario {
        peer.disconnectOnRollback = true
        failFirst = true
        issue.complete(Unit)
        start()
        until { links.state.value is ExternalPairing.Failed && 1 in peer.closed }
        assertEquals(PairingRollbackOutcome.UNCONFIRMED, (links.state.value as ExternalPairing.Failed).rollback)
        untouched()
        assertEquals(listOf(1), peer.rollbacks)
        assertEquals(1, peer.connections.get())
        assertTrue(peer.trusted)
    }

    @Test
    fun disconnectDuringRefreshPreventsDelegation() = scenario {
        disconnectDuringRefresh(loseReply = false)
    }

    @Test
    fun disconnectDuringRefreshCannotLeakASlotWhenTheReplyIsLost() = scenario {
        disconnectDuringRefresh(loseReply = true)
    }

    private suspend fun disconnectDuringRefresh(loseReply: Boolean) {
        // A token inside the expiry margin forces the real account flow to refresh before issuing.
        tokenLifetime = { 1 }
        assertEquals("local", app.account.accessToken(refused = "local"))
        val phone = NoiseKeyPair.generate()
        val transport = CompletableDeferred<TcpTransport>()
        val channel = RemoteChannel(
            pairingCode = peer.code,
            device = PairingDevice("Phone", "Test"),
            client = app.clientInfo,
            deviceKey = { phone },
            connect = { address -> TcpTransport.connect(address).also { transport.complete(it) } },
        )
        try {
            channel.pair()
            val welcome = checkNotNull(channel.welcomeState.value)
            assertTrue(channel.hasFeature(ACCOUNT_ATTACH_FEATURE))
            tokenLifetime = {
                transport.await().close()
                withTimeout(3_000) { until { !channel.hasFeature(ACCOUNT_ATTACH_FEATURE) } }
                3600
            }
            loseIssueReply = loseReply
            issue.complete(Unit)
            val outcome = app.attachDaemonAccount(
                channel, welcome, DaemonDelegationMode.NEW, approval = app.account.reviewDaemon(id),
            )
            assertSame(welcome, channel.welcomeState.value)
            assertTrue(!channel.hasFeature(ACCOUNT_ATTACH_FEATURE))
            snapshot("disconnect-refresh-lost-$loseReply")
            assertEquals(emptyList<String>(), modes)
            assertTrue(revoked.isEmpty())
            assertTrue(peer.attached.isEmpty())
            assertEquals(1, peer.connections.get())
            assertTrue((outcome as AppModel.DaemonAttachOutcome.Failed).cause is PairingException.Dropped)
            untouched()
        } finally {
            channel.stop()
        }
    }

    @Test
    fun disconnectedPairingCannotPublishOrTransferCleanupToAnotherSession() = scenario {
        peer.attachStatus = "disconnect"
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { links.state.value is ExternalPairing.Failed && 1 in peer.closed }
        assertEquals(PairingRollbackOutcome.UNCONFIRMED, (links.state.value as ExternalPairing.Failed).rollback)
        untouched()
        assertEquals(listOf(1), delivered)
        assertTrue(peer.rollbacks.isEmpty())
        assertEquals(1, peer.connections.get())
        assertTrue(peer.trusted)
    }

    @Test
    fun closingAdoptedChannelCannotUndoCommittedGrant() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { links.state.value == null && app.hostById(id)?.isOnline == true }
        val saved = store.hosts.single { it.id == id }
        links.clear()
        app.hostById(id)!!.stop()
        until { 1 in peer.closed }
        assertEquals(listOf(1), peer.offered)
        assertTrue(peer.rollbacks.isEmpty())
        assertTrue(peer.trusted)
        assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
    }

    @Test
    fun welcomeCannotTriggerBackfillBeforeAdoption() = scenario {
        start()
        until { "new" in modes }
        delay(250)
        snapshot("welcome")
        untouched()
        issue.complete(Unit)
        until { peer.attached.isNotEmpty() }
        delay(250)
        snapshot("awaiting-attach")
        untouched()
        peer.reply.complete(Unit)
        until { links.state.value == null && app.hostById(id)?.isOnline == true }
        delay(200)
        assertEquals(listOf("new"), modes)
        assertEquals(listOf(1), peer.attached)
        assertEquals(1, peer.connections.get())
        assertEquals("fixture", published.single().accountId)
        assertEquals(published.single(), KnownHostStore(store.file).hosts.last())
        snapshot("committed")
        app.hostById(id)!!.remote!!.requestValue("test.rename")
        until { KnownHostStore(store.file).hosts.last().name == "updated" }
    }

    @Test
    fun cancelWhileIssuingCannotLeaveAHostOrUseLateCredentials() = scenario {
        start()
        until { "new" in modes }
        snapshot("cancel")
        // For the manual process-death check, force-stop the app during the ten-second pause
        // after the "cancel" log entry, before dismissal and the delayed replies.
        if (InstrumentationRegistry.getArguments().getString("pauseAtWelcome") == "true") delay(10_000)
        links.dismiss(links.state.value!!)
        issue.complete(Unit)
        peer.reply.complete(Unit)
        delay(500)
        untouched()
        assertEquals(listOf(1), discarded)
        assertEquals(emptyList<Int>(), peer.attached)
    }

    @Test
    fun cancelDuringAttachDoesNotPublishOrAdopt() = scenario {
        issue.complete(Unit)
        start()
        until { peer.attached.isNotEmpty() }
        snapshot("cancel-attach")
        links.clear()
        peer.reply.complete(Unit)
        until { 1 in peer.closed && links.reminder.value != null }
        assertTrue(peer.rollbacks.isEmpty())
        assertTrue(peer.trusted)
        assertEquals(PairingRollbackOutcome.UNCONFIRMED, links.reminder.value?.rollback)
        links.dismiss(links.reminder.value!!)
        untouched()
        assertEquals(listOf(1), delivered)
        assertEquals(listOf(1), peer.attached)
    }

    private enum class Stage { REFRESH, ISSUE, DELIVER, ATTACH, COMMIT }
    private enum class Change { SIGN_OUT, SWITCH, RETURN }

    @Test fun manualRefresh() = changeLogin(Stage.REFRESH, external = false)
    @Test fun manualIssue() = changeLogin(Stage.ISSUE, external = false)
    @Test fun manualDeliver() = changeLogin(Stage.DELIVER, external = false)
    @Test fun manualAttach() = changeLogin(Stage.ATTACH, external = false)
    @Test fun manualCommit() = changeLogin(Stage.COMMIT, external = false)
    @Test fun externalRefresh() = changeLogin(Stage.REFRESH, external = true)
    @Test fun externalIssue() = changeLogin(Stage.ISSUE, external = true)
    @Test fun externalDeliver() = changeLogin(Stage.DELIVER, external = true)
    @Test fun externalAttach() = changeLogin(Stage.ATTACH, external = true)
    @Test fun externalCommit() = changeLogin(Stage.COMMIT, external = true)

    private fun changeLogin(stage: Stage, external: Boolean) {
        // Each transition needs a fresh peer, grant and set of response barriers.
        for (change in Change.entries) PairingLifecycleTest().runChange(stage, external, change)
    }

    private fun runChange(stage: Stage, external: Boolean, change: Change) = scenario {
        val release = CompletableDeferred<Unit>()
        val refreshing = CompletableDeferred<Unit>()
        val prior = when (stage) {
            Stage.REFRESH -> {
                tokenLifetime = { 1 }
                assertEquals("local", app.account.accessToken(refused = "local"))
                tokenLifetime = {
                    refreshing.complete(Unit)
                    release.await()
                    3600
                }
                null
            }
            Stage.COMMIT -> {
                // Wait for an earlier approval's ACK after the candidate learned it lost the race.
                peer.onAttach = { credential ->
                    if (credential == 1) {
                        release.await()
                        "attached"
                    } else "already_signed_in"
                }
                startApprovedAttach()
            }
            else -> null
        }
        if (stage == Stage.DELIVER) deliveryBarrier = release
        if (stage != Stage.ISSUE) issue.complete(Unit)
        if (stage != Stage.ATTACH) peer.reply.complete(Unit)
        coroutineScope {
            val manual = if (external) null else async { reviewedManual(peer.code.toLink()) }
            if (external) start()
            val work = if (external) links.state.value as ExternalPairing.Working else null
            try {
                when (stage) {
                    Stage.REFRESH -> refreshing.await()
                    Stage.ISSUE -> until { modes.isNotEmpty() }
                    Stage.DELIVER -> until { delivered.isNotEmpty() }
                    Stage.ATTACH -> until { peer.attached.isNotEmpty() }
                    Stage.COMMIT -> until { 2 in peer.attached }
                }
                tokenLifetime = { 3600 }
                // Hold the main collector so a rapid switch back can conflate to the original ID.
                runBlocking(Dispatchers.IO) {
                    withTimeout(3_000) {
                        app.account.signOut()
                        if (change != Change.SIGN_OUT) login("other")
                        if (change == Change.RETURN) {
                            app.account.signOut()
                            login("fixture")
                        }
                    }
                }
            } finally {
                release.complete(Unit)
                issue.complete(Unit)
                peer.reply.complete(Unit)
            }
            val success = manual?.await()?.isSuccess
            if (work != null) until {
                work.rollback.value != null || store.hosts.any { it.id == id && it.name != prior?.name }
            }
            snapshot("session-$stage-$external-$change")
            if (external) assertNull(links.state.value) else assertEquals(false, success)
            if (prior == null) untouched() else {
                assertEquals(prior, KnownHostStore(store.file).hosts.single { it.id == id })
                assertTrue(peer.trusted)
            }
            if (stage == Stage.REFRESH) assertTrue(modes.isEmpty())
            if (stage == Stage.ISSUE) assertTrue(delivered.isEmpty())
            if (stage == Stage.ISSUE || stage == Stage.DELIVER) {
                assertTrue(peer.attached.isEmpty() && discarded.isEmpty())
            }
            if (stage == Stage.DELIVER || stage == Stage.ATTACH) assertEquals(listOf(1), delivered)
            if (stage == Stage.ATTACH || stage == Stage.COMMIT) {
                assertTrue(peer.rollbacks.isEmpty())
                assertTrue(peer.trusted)
            } else {
                assertEquals(listOf(1), peer.rollbacks)
            }
        }
    }

    @Test
    fun signOutWhileIssuingCannotAttachTheOldAccount() = scenario {
        start()
        until { "new" in modes }
        val work = links.state.value as ExternalPairing.Working
        app.account.signOut()
        issue.complete(Unit)
        peer.reply.complete(Unit)
        until { work.rollback.value != null }
        untouched()
        assertNull(links.state.value)
        assertTrue(discarded.isEmpty() && delivered.isEmpty())
        assertEquals(emptyList<Int>(), peer.attached)
    }

    @Test
    fun oldResponseCannotRemoveOrReplaceNewRequestToSameComputer() = scenario {
        holdOnlyFirst = true
        peer.reply.complete(Unit)
        start()
        until { "new" in modes }
        val old = links.state.value!!
        start()
        links.dismiss(old)
        until { links.state.value == null && app.hostById(id) != null }
        val replacement = app.hostById(id)
        snapshot("replaced")
        issue.complete(Unit)
        delay(500)
        assertEquals(listOf("new", "new"), modes)
        assertEquals(listOf(2), peer.attached)
        assertEquals(listOf(1), discarded)
        assertEquals(0, peer.removed.get())
        assertSame(replacement, app.hostById(id))
        assertEquals("attempt-2", KnownHostStore(store.file).hosts.last().name)
        assertEquals(1, published.size)
    }

    @Test
    fun delayedFailureCleanupCannotRemoveTheNextPairingOfTheSameDevice() = scenario {
        val resume = CompletableDeferred<Unit>()
        discardBarrier = resume
        peer.reply.complete(Unit)
        start()
        until { modes.isNotEmpty() }
        links.clear()
        issue.complete(Unit)
        until { discarded.isNotEmpty() }
        snapshot("stalled-discard")
        start()
        until { links.state.value == null && app.hostById(id)?.isOnline == true }
        val replacement = app.hostById(id)
        resume.complete(Unit)
        delay(250)
        assertSame(replacement, app.hostById(id))
        assertEquals(listOf("new", "new"), modes)
        assertEquals(listOf(2), peer.attached)
        assertEquals(listOf(1), discarded)
        assertEquals(0, peer.removed.get())
        assertEquals("attempt-2", KnownHostStore(store.file).hosts.last().name)
        assertEquals(1, published.size)
    }

    @Test
    fun lockThenResumeDoesNotReauthorizeAnIssueInFlight() = scenario {
        app.lock.setLockApp(true)
        app.lock.setLockDelaySeconds(0)
        start()
        until { "new" in modes }
        val request = links.state.value as ExternalPairing.Working
        app.onEnterBackground()
        app.onEnterForeground()
        check(app.lock.locked.value)
        app.lock.setLockApp(false)
        issue.complete(Unit)
        peer.reply.complete(Unit)
        until { request.rollback.value != null }
        assertEquals(PairingRollbackOutcome.REVOKED, request.rollback.value)
        untouched()
        assertNull(links.state.value)
        assertEquals(listOf(1), discarded)
        assertEquals(emptyList<Int>(), peer.attached)
    }

    @Test
    fun cancellingRepairPreservesTheTrustedRecordAndLiveModel() = scenario {
        val prior = connectKnownHost(signedIn = true)
        val model = app.hostById(id)
        val before = published.toList()
        start()
        until { modes.isNotEmpty() }
        snapshot("repair")
        links.clear()
        issue.complete(Unit)
        peer.reply.complete(Unit)
        delay(500)
        assertSame(model, app.hostById(id))
        assertEquals(listOf(trusted, prior), KnownHostStore(store.file).hosts)
        assertEquals(listOf(2), peer.preserved)
        assertTrue(peer.trusted)
        assertEquals(before, published)
        check(model?.isOnline == true)
        assertEquals(listOf("existing"), modes)
        assertEquals(listOf(1), discarded)
        assertEquals(emptyList<Int>(), peer.attached)
        assertEquals(0, peer.removed.get())
    }

    @Test
    fun failedNewDelegationCanBeRetriedWithoutAnExistingHost() = scenario {
        failFirst = true
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { links.state.value is ExternalPairing.Failed }
        snapshot("failed")
        assertEquals(PairingRollbackOutcome.REVOKED, (links.state.value as ExternalPairing.Failed).rollback)
        untouched()
        assertEquals(0, peer.removed.get())
        assertEquals(listOf(1), peer.rolledBack)
        assertTrue(!peer.trusted)
        start()
        until { links.state.value == null && published.isNotEmpty() }
        assertEquals(listOf("new", "new"), modes)
        assertEquals(listOf(2), peer.attached)
        assertEquals(1, published.size)
        assertEquals("attempt-2", KnownHostStore(store.file).hosts.last().name)
    }

    @Test
    fun successfulRepairKeepsLocalTrustSettingsAndReplacesOnlyTheTarget() = scenario {
        val prior = connectKnownHost(signedIn = true)
        start()
        until { modes.isNotEmpty() }
        issue.complete(Unit)
        peer.reply.complete(Unit)
        until { links.state.value == null }
        val saved = KnownHostStore(store.file).hosts.single { it.id == id }
        assertEquals("attempt-2", saved.name)
        assertEquals(prior.relayRoutePreference, saved.relayRoutePreference)
        assertEquals(prior.signingKey?.toList(), saved.signingKey?.toList())
        assertEquals(listOf("existing"), modes)
        assertEquals(listOf(1), peer.attached)
        assertEquals(saved, app.hostById(id)?.remote?.host)
    }

    @Test

    fun claimedSupportCannotDowngradeToUnsupported() = scenario {
        peer.attachStatus = "unsupported"
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { links.state.value !is ExternalPairing.Working }
        untouched()
        assertTrue(links.state.value is ExternalPairing.Failed)
        assertEquals(listOf(1), peer.attached)
    }

    @Test
    fun alreadySignedInElsewhereCannotPublish() = scenario {
        peer.attachedAccount = "other"
        peer.attachStatus = "already_signed_in"
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { links.state.value !is ExternalPairing.Working }
        untouched()
        val error = (links.state.value as ExternalPairing.Failed).error
        assertTrue(error is PairingException.Closing)
    }

    @Test
    fun attachDeadlineIsIndependentOfHeartbeats() = scenario(timeoutMs = 26_000) {
        peer.attachStatus = "silent"
        issue.complete(Unit)
        peer.reply.complete(Unit)
        start()
        until { peer.attached.isNotEmpty() }
        assertTrue(withTimeoutOrNull(20_000) {
            until { links.state.value is ExternalPairing.Failed }
            true
        } == true)
        untouched()
        assertEquals(listOf(1), peer.attached)
        assertTrue(peer.rollbacks.isEmpty())
        assertEquals(PairingRollbackOutcome.UNCONFIRMED, (links.state.value as ExternalPairing.Failed).rollback)
    }

    @Test
    fun leavingEvenWithoutAppLockAbortsApproval() = scenario {
        start()
        until { modes.isNotEmpty() }
        app.onActivityLeavingForeground()
        app.onActivityResumed()
        issue.complete(Unit)
        peer.reply.complete(Unit)
        until { 1 in discarded || published.isNotEmpty() }
        untouched()
        assertTrue(delivered.isEmpty())
        assertNull(links.state.value)
    }

    @Test
    fun manualSubmissionWaitsForTheDisplayedTarget() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        coroutineScope {
            val operation = async { app.pairWithCode(peer.code.toLink()) }
            until { links.state.value != null || peer.connections.get() != 0 }
            assertEquals(0, peer.connections.get())
            val prompt = links.state.value as ExternalPairing.Prompt
            links.confirm(prompt)
            links.confirm(prompt)
            val paired = operation.await().getOrThrow()
            assertEquals(paired, KnownHostStore(store.file).hosts.last())
            assertEquals(paired, app.hostById(id)?.remote?.host)
            assertNull(links.state.value)
            assertEquals(listOf("new"), modes)
            assertEquals(listOf(1), peer.attached)
        }
    }

    @Test
    fun prepareFailuresHaveDistinctRecoveryActions() = scenario {
        val messages = mutableSetOf<String>()
        for ((status, body) in listOf(
            404 to "{}", 401 to """{"error":"invalid_token"}""",
            409 to """{"error":"device_conflict"}""",
            409 to """{"error":"device_conflict","reason":"request_revoked"}""",
        )) {
            responseStatus = status
            conflict = body
            start()
            until {
                links.state.value is ExternalPairing.Failed ||
                    (links.state.value as? ExternalPairing.Working)?.challenge?.value != null
            }
            val work = links.state.value as? ExternalPairing.Working
            work?.challenge?.value?.answer?.complete(false)
            until { links.state.value is ExternalPairing.Failed }
            val failed = links.state.value as ExternalPairing.Failed
            assertTrue(messages.add(describePairingError(failed.error)))
            untouched()
        }
        assertTrue(delivered.isEmpty())
    }

    private suspend fun probe(number: Int) {
        val model = checkNotNull(app.hostById(id))
        assertTrue(model.isOnline)
        assertEquals(number, model.remote!!.requestValue("test.probe").int("connection"))
        snapshot("probe-$number")
    }

    @Test
    fun failedFinalWriteDoesNotAdoptFirstPairingAndAllowsRetry() = scenario {
        failureAndRetry(existing = false, failWrite = true)
    }

    @Test
    fun failedFinalWriteDoesNotReplaceLiveComputerAndAllowsRetry() = scenario {
        failureAndRetry(existing = true, failWrite = true)
    }

    @Test
    fun manualRepairReportsAttachFailureAndKeepsLiveComputerUntilRetry() = scenario {
        failureAndRetry(existing = true, failWrite = false)
    }

    private suspend fun failureAndRetry(existing: Boolean, failWrite: Boolean) = coroutineScope {
        val prior = if (existing) connectKnownHost(signedIn = true) else null
        val old = app.hostById(id)
        val before = store.file.readBytes()
        val records = store.hosts.toList()
        val updates = published.toList()
        val candidate = if (existing) 2 else 1
        val mode = if (existing) "existing" else "new"
        var confirmations = 0
        issue.complete(Unit)
        val outcomes = mutableListOf<PairingRollbackOutcome>()
        val attempt = async {
            reviewedManual(peer.code.toLink(), { confirmations++ }, onRollback = { outcomes += it })
        }
        until { peer.attached == listOf(1) }
        // Only the disposable app's next atomic save fails. Never alter the live file.
        val tmp = File(store.file.parentFile, "${store.file.name}.tmp")
        if (failWrite) check(tmp.mkdir()) else peer.attachStatus = "error"
        val error = try {
            peer.reply.complete(Unit)
            checkNotNull(attempt.await().exceptionOrNull())
        } finally {
            if (failWrite) check(tmp.isDirectory && tmp.delete())
        }
        if (failWrite) {
            assertTrue(error is IOException && error.message.orEmpty().contains(tmp.name))
        } else {
            assertEquals(PairingException.Handoff.Problem.ATTACH_UNKNOWN, (error as PairingException.Handoff).problem)
        }
        until { candidate in peer.closed }
        val expected = PairingRollbackOutcome.UNCONFIRMED
        assertEquals(listOf(expected), outcomes)
        snapshot("failed-${error.javaClass.simpleName}-$expected")
        assertEquals(listOf(candidate), peer.offered)
        assertTrue(peer.rollbacks.isEmpty())
        assertTrue(peer.trusted)
        assertTrue(peer.rolledBack.isEmpty())
        assertEquals(listOf(candidate), peer.closed)
        assertEquals(listOf(1), delivered)
        assertEquals(0, peer.removed.get())
        assertArrayEquals(before, store.file.readBytes())
        assertEquals(records, KnownHostStore(store.file).hosts)
        assertEquals(records, store.hosts)
        assertEquals(updates, published)
        assertSame(old, app.hostById(id))
        if (existing) probe(1) else untouched()
        assertNull(links.state.value)

        peer.attachStatus = "attached"
        val saved = reviewedManual(peer.code.toLink(), { confirmations++ }, onRollback = { outcomes += it }).getOrThrow()
        assertEquals(listOf(expected), outcomes)
        until { published.size > updates.size && app.hostById(id)?.isOnline == true }
        assertEquals(2, confirmations)
        assertEquals(listOf(mode, mode), modes)
        assertEquals(listOf(1, 2), peer.attached)
        assertEquals(listOf(1, 2), delivered)
        assertEquals(0, peer.removed.get())
        assertEquals(updates + saved, published)
        assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
        assertNotSame(old, app.hostById(id))
        if (prior != null) {
            assertEquals(prior.relayRoutePreference, saved.relayRoutePreference)
            assertArrayEquals(prior.signingKey, saved.signingKey)
            until { 1 in peer.closed }
        }
        probe(candidate + 1)
        assertTrue(peer.trusted)
        assertTrue(peer.rollbacks.isEmpty())
    }

    @Test
    fun pendingApprovedIssuanceDoesNotBlockRepairOrReuseItsChannel() = scenario {
        holdOnlyFirst = true
        peer.reply.complete(Unit)
        val prior = startApprovedAttach()
        probe(1)
        val saved = reviewedManual(peer.code.toLink()).getOrThrow()
        until { 1 in peer.closed }
        issue.complete(Unit)
        until { discarded.isNotEmpty() }
        probe(2)
        assertEquals(listOf("existing", "existing"), modes)
        assertEquals(listOf(2), peer.attached)
        assertEquals(listOf(1), discarded)
        assertEquals(0, peer.removed.get())
        assertArrayEquals(prior.signingKey, saved.signingKey)
        assertEquals(prior.relayRoutePreference, saved.relayRoutePreference)
        assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
    }

    @Test
    fun approvedAttachFinishingBeforeRepairKeepsItsAcceptedCredential() = scenario {
        firstApprovalWins(delayedReply = false)
    }

    @Test
    fun approvedReplyOvertakenByRepairKeepsItsAcceptedCredential() = scenario {
        firstApprovalWins(delayedReply = true)
    }

    @Test
    fun stalledApprovedReplyFailsRepairWithoutRetiringTheOldChannel() = scenario {
        firstApprovalWins(delayedReply = true, stall = true)
    }

    private suspend fun firstApprovalWins(delayedReply: Boolean, stall: Boolean = false) = coroutineScope {
        val releaseRepair = CompletableDeferred<Unit>()
        secondIssue = releaseRepair
        val acknowledge = CompletableDeferred<Unit>()
        peer.reply.complete(Unit)
        // Both welcomes predate sign-in. The daemon keeps the first credential, even when
        // the second connection receives its already_signed_in response before the first ACK.
        peer.onAttach = { credential ->
            if (credential == 1) {
                if (delayedReply) acknowledge.await()
                "attached"
            } else {
                "already_signed_in"
            }
        }
        val prior = startApprovedAttach()
        val old = app.hostById(id)
        val repair = async { reviewedManual(peer.code.toLink()) }
        try {
            until { modes.size == 2 }
            probe(1)
            issue.complete(Unit)
            until { peer.attached == listOf(1) }
            if (!delayedReply) until { store.hosts.last().accountId == "fixture" }
            assertSame(old, app.hostById(id))
            releaseRepair.complete(Unit)
            until { 2 in peer.attached }
            if (delayedReply) {
                if (stall) repair.join() else withTimeoutOrNull(500) { repair.join() }
                snapshot("before-first-ack")
                assertSame(old, app.hostById(id))
                assertEquals(prior, KnownHostStore(store.file).hosts.single { it.id == id })
                assertEquals(listOf(1, 2), delivered)
            }
        } finally {
            acknowledge.complete(Unit)
            releaseRepair.complete(Unit)
            issue.complete(Unit)
        }
        val saved = if (stall) {
            assertTrue(repair.await().exceptionOrNull() is PairingException.Unreachable)
            until { 2 in peer.closed && store.hosts.last().accountId == "fixture" }
            assertSame(old, app.hostById(id))
            probe(1)
            prior.copy(accountId = "fixture")
        } else {
            val paired = repair.await().getOrThrow()
            until { 1 in peer.closed && app.hostById(id)?.isOnline == true }
            probe(2)
            paired
        }
        assertEquals(listOf("existing", "existing"), modes)
        assertEquals(listOf(1, 2), peer.attached)
        assertEquals(listOf(1, 2), delivered)
        assertEquals(0, peer.removed.get())
        assertEquals("fixture", saved.accountId)
        assertArrayEquals(prior.signingKey, saved.signingKey)
        assertEquals(prior.relayRoutePreference, saved.relayRoutePreference)
        assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
    }

    // Model an already approved operation on the old channel, independently of the
    // passive welcome observer. Keep the reply/commit races under test.
    private suspend fun startApprovedAttach(): KnownHost {
        val prior = connectKnownHost(signedIn = false)
        val channel = checkNotNull(app.hostById(id)?.remote)
        val welcome = checkNotNull(channel.welcomeState.value)
        val approval = checkNotNull(app.account.reviewDaemon(id))
        CoroutineScope(currentCoroutineContext()).launch {
            app.attachDaemonAccount(
                channel, welcome, DaemonDelegationMode.EXISTING, backfill = true, approval = approval,
            )
        }
        until { modes.isNotEmpty() }
        return prior
    }

    private suspend fun assertNoDelegation(connection: Int) {
        val model = checkNotNull(app.hostById(id))
        model.maybeBackfillDaemonAccount()
        probe(connection)
        // Drain the actual observer job, including any outstanding storage or HTTP work.
        val job = HostModel::class.java.getDeclaredField("daemonBackfillJob").apply { isAccessible = true }
        (job.get(model) as? Job)?.join()
        snapshot("no-background-grant")
        assertEquals(listOf(0, 0, 0, 0), listOf(requestWrites, modes.size, delivered.size, peer.attached.size))
        val welcome = checkNotNull(model.remote!!.welcomeState.value)
        assertNull(welcome.account)
        assertTrue(app.needsDaemonAccountAttach(welcome))
    }

    private suspend fun reconnectWithoutAccount() {
        peer.knownAccount = null
        peer.reconnect = true
        val model = checkNotNull(app.hostById(id))
        val channel = checkNotNull(model.remote)
        peer.disconnect()
        // Let automatic reconnect finish. A manual retry can interrupt the dial in progress.
        until {
            val name = channel.welcomeState.value?.name
            1 in peer.closed && model.isOnline && name != null && name != "attempt-1"
        }
        val connection = checkNotNull(channel.welcomeState.value).name.removePrefix("attempt-").toInt()
        assertTrue(connection > 1)
        assertNoDelegation(connection)
    }

    @Test
    fun removedSelfSignedInComputerCannotSignBackInOnReconnect() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        connectKnownHost(signedIn = true)
        assertEquals(0, requestWrites)
        // The computer signed in independently. After removal it welcomes us without an account.
        reconnectWithoutAccount()
    }

    @Test
    fun phoneLoginDoesNotSignInAComputerPairedWhileSignedOut() = scenario {
        app.account.signOut()
        issue.complete(Unit)
        peer.reply.complete(Unit)
        val saved = reviewedManual(peer.code.toLink()).getOrThrow()
        assertNull(saved.accountId)
        probe(1)
        login("fixture")
        assertNoDelegation(1)
        assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
    }

    @Test
    fun onlyReviewedRepairCanSignInAPreviouslyPairedComputer() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        val prior = connectKnownHost(signedIn = false)
        assertNoDelegation(1)
        val saved = reviewedManual(peer.code.toLink()).getOrThrow()
        until { 1 in peer.closed }
        probe(2)
        assertEquals(listOf("existing"), modes)
        assertEquals(1, requestWrites)
        assertEquals(listOf(1), delivered)
        assertEquals(listOf(1), peer.attached)
        assertEquals("fixture", saved.accountId)
        assertArrayEquals(prior.signingKey, saved.signingKey)
        assertEquals(prior.relayRoutePreference, saved.relayRoutePreference)
        assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
    }

    private suspend fun connectKnownHost(signedIn: Boolean): KnownHost {
        peer.reconnect = true
        peer.knownAccount = if (signedIn) "fixture" else null
        // Main.immediate must not start the loopback connection inline under the store lock.
        withContext(Dispatchers.IO) {
            store.save(peer.host.copy(
                accountId = peer.knownAccount,
                relayRoutePreference = HostRelayPreference.PREFER_OFFICIAL,
                signingKey = ByteArray(32) { 7 },
            ))
        }
        until { app.hostById(id) != null }
        // Allow loopback on a cellular-only emulator without interrupting a dial already in flight.
        app.hostById(id)!!.remote!!.setCellularOnly(false)
        until { app.hostById(id)?.isOnline == true }
        if (signedIn) until { store.hosts.last().accountId == "fixture" }
        until { published.lastOrNull() == store.hosts.last() }
        peer.reconnect = false
        snapshot("known-online")
        return store.hosts.last()
    }

    @Test
    fun lostDeliveryCannotAttachDiscardOrRevoke() = scenario {
        loseDelivery = true
        issue.complete(Unit)
        assertTrue(reviewedManual(peer.code.toLink()).isFailure)
        untouched()
        assertEquals(listOf("new"), modes)
        assertEquals(listOf(1), delivered)
        assertTrue(discarded.isEmpty() && peer.attached.isEmpty())
        assertEquals(listOf(1), peer.rolledBack)
    }

    @Test
    fun aManualResubmissionCannotReapproveARevokedRequest() = scenario {
        issue.complete(Unit)
        conflict = """{"error":"device_conflict","reason":"request_revoked"}"""
        repeat(2) {
            coroutineScope {
                val operation = async { reviewedManual(peer.code.toLink()) }
                until { (links.state.value as? ExternalPairing.Working)?.challenge?.value != null }
                val work = links.state.value as ExternalPairing.Working
                links.dismiss(work)
                assertTrue(operation.await().isFailure)
                untouched()
            }
        }
        assertEquals(listOf("new", "new"), modes)
        assertEquals(1, pendingIds.distinct().size)
        assertTrue(delivered.isEmpty() && discarded.isEmpty() && peer.attached.isEmpty())
    }

    @Test
    fun existingRequestCannotAuthorizeAnotherLoginOnReconnect() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        reviewedManual(peer.code.toLink()).getOrThrow()
        assertEquals(1, requestWrites)
        assertEquals(listOf(1), peer.attached)
        requestWrites = 0
        modes.clear()
        delivered.clear()
        peer.attached.clear()
        reconnectWithoutAccount()
    }

    @Test
    fun accountSwitchAndForegroundNeverDelegateToKnownComputer() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        connectKnownHost(signedIn = false)
        app.account.signOut()
        login("other")
        app.onEnterBackground()
        app.onEnterForeground()
        assertNoDelegation(1)
        app.account.signOut()
        login("fixture")
        assertNoDelegation(1)
    }

    @Test
    fun ordinaryKnownHostRemainsOnlineWithoutAutomaticLogin() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        val prior = connectKnownHost(signedIn = false)
        assertNoDelegation(1)
        assertEquals(prior, KnownHostStore(store.file).hosts.single { it.id == id })
    }

    // ProcessLifecycleOwner posts ON_STOP after the final Activity has gone away. Drain
    // that event before another isolated model test establishes its foreground fixture.
    private suspend fun finishActivity(activity: android.app.Activity) {
        activity.finish()
        until {
            activity.isDestroyed && !androidx.lifecycle.ProcessLifecycleOwner.get().lifecycle.currentState
                .isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)
        }
    }

    @Test
    fun powerOffAndWakeNeverPersistAPartialPairing() = scenario(timeoutMs = 40_000) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val power = context.getSystemService(android.os.PowerManager::class.java)!!
        val intent = android.content.Intent(context, MainActivity::class.java)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = withContext(Dispatchers.IO) { instrumentation.startActivitySync(intent) }
        suspend fun key(code: Int) {
            withContext(Dispatchers.IO) {
                val fd = instrumentation.uiAutomation.executeShellCommand("input keyevent $code")
                android.os.ParcelFileDescriptor.AutoCloseInputStream(fd).use { it.readBytes() }
            }
        }
        try {
            until { activity.hasWindowFocus() }
            assertTrue(!app.lock.lockApp.value)
            start()
            until { modes.isNotEmpty() }
            val work = links.state.value as ExternalPairing.Working
            key(android.view.KeyEvent.KEYCODE_SLEEP)
            until { !power.isInteractive }
            delay(800)
            snapshot("screen-off")
            untouched()
            key(android.view.KeyEvent.KEYCODE_WAKEUP)
            until { power.isInteractive }
            delay(500)
            snapshot("wake")
            // Pause may or may not have been delivered. No partial pairing can be visible.
            untouched()
            issue.complete(Unit)
            until { work.rollback.value != null || peer.attached.isNotEmpty() || published.isNotEmpty() }
            untouched()
            peer.reply.complete(Unit)
            until { work.rollback.value != null || published.isNotEmpty() }
            if (published.isEmpty()) {
                untouched()
            } else {
                val saved = published.single()
                assertEquals("fixture", saved.accountId)
                assertEquals(listOf(1), delivered)
                assertEquals(listOf(1), peer.attached)
                assertTrue(discarded.isEmpty())
                assertEquals(saved, KnownHostStore(store.file).hosts.single { it.id == id })
                until { app.hostById(id)?.isOnline == true }
                probe(1)
            }
        } finally {
            if (!power.isInteractive) key(android.view.KeyEvent.KEYCODE_WAKEUP)
            finishActivity(activity)
        }
    }


    @Test
    fun onlyAnExplicitSecondApprovalReplacesALiveRevocation() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        conflict = """{"error":"device_conflict","reason":"request_revoked"}"""
        start()
        val work = links.state.value as ExternalPairing.Working
        until { work.challenge.value != null }
        val challenge = work.challenge.value!!
        assertSame(work.prompt, challenge.prompt)
        assertEquals(1, pendingIds.size)
        assertTrue(delivered.isEmpty())
        conflict = null
        approvedReplacements++
        repeat(2) { links.accept(work, challenge) }
        until { app.hostById(id) != null }
        assertEquals(2, pendingIds.distinct().size)
        assertEquals(listOf(2), delivered)
        assertEquals(listOf(2), peer.attached)
        assertEquals(1, peer.connections.get())
    }

    @Test
    fun quotaRecoveryDoesNotRotateOrRequireARevocation() = scenario {
        issue.complete(Unit)
        peer.reply.complete(Unit)
        conflict = """{"error":"device_limit"}"""
        assertTrue(reviewedManual(peer.code.toLink()).exceptionOrNull() is PairingException.DeviceLimit)
        untouched()
        conflict = null
        reviewedManual(peer.code.toLink()).getOrThrow()
        assertEquals(2, pendingIds.size)
        assertEquals(pendingIds.first(), pendingIds.last())
        assertEquals(listOf(2), peer.attached)
    }

    @Test
    fun cancellingManualPairingNeverPersistsTheDraftName() = scenario {
        val before = app.state.value.chosenDeviceName
        coroutineScope {
            val form = launch { app.pairWithCode(peer.code.toLink(), deviceName = "Fixture") }
            until { links.state.value is ExternalPairing.Prompt }
            assertEquals(before, app.state.value.chosenDeviceName)
            links.confirm(links.state.value as ExternalPairing.Prompt)
            until { modes.isNotEmpty() }
            form.cancel()
            form.join()
            issue.complete(Unit)
            until { 1 in discarded && 1 in peer.closed }
            assertNull(links.state.value)
            assertEquals(before, app.state.value.chosenDeviceName)
            assertEquals(listOf(1), peer.rolledBack)
            untouched()
        }
    }


    @Test
    fun activityReplacementAndRecreationInvalidateTheOldTap() = scenario(timeoutMs = 45_000) {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        fun intent(link: String) = android.content.Intent(context, MainActivity::class.java)
            .setAction(android.content.Intent.ACTION_VIEW).setData(Uri.parse(link))
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
        val activity = withContext(Dispatchers.IO) {
            instrumentation.startActivitySync(intent(peer.code.toLink()))
        }
        try {
            until { links.state.value is ExternalPairing.Prompt }
            val first = links.state.value as ExternalPairing.Prompt
            assertEquals(0, peer.connections.get())
            context.startActivity(intent("yuyu://pairing#k7m9p4x2"))
            until { links.state.value is ExternalPairing.Lookup }
            val lookup = links.state.value as ExternalPairing.Lookup
            links.confirm(first)
            context.startActivity(intent(peer.code.toLink()))
            until { links.state.value is ExternalPairing.Prompt }
            val second = links.state.value as ExternalPairing.Prompt
            assertNotSame(first, second)
            links.resolve(lookup)
            links.confirm(first)
            assertSame(second, links.state.value)
            activity.recreate()
            until { activity.isDestroyed }
            withContext(Dispatchers.IO) { instrumentation.waitForIdleSync() }
            links.confirm(second)
            assertNull(links.state.value)
            assertEquals(0, peer.connections.get())
            untouched()
        } finally {
            val registry = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
            registry.getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).toList()
                .filterIsInstance<MainActivity>().forEach { finishActivity(it) }
        }
    }
}
