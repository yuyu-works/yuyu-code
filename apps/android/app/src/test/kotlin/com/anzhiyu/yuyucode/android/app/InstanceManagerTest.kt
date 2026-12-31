package com.anzhiyu.yuyucode.android.app

import android.content.Context
import android.content.ContextWrapper
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.share.discard
import com.anzhiyu.yuyucode.android.share.promoteToPersistentShareCopy
import com.anzhiyu.yuyucode.android.share.readPrepared
import com.anzhiyu.yuyucode.android.system.AndroidInstanceSecretStoreFactory
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.AccountService
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.SignInBrowser
import com.anzhiyu.yuyucode.kit.account.SignInCancelledException
import com.anzhiyu.yuyucode.kit.account.SignInFailure
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryClient
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscoveryResult
import com.anzhiyu.yuyucode.kit.instance.InstanceEgress
import com.anzhiyu.yuyucode.kit.instance.InstanceEndpoints
import com.anzhiyu.yuyucode.kit.instance.InstanceIdentityProvider
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyDocument
import com.anzhiyu.yuyucode.kit.instance.InstanceRecoveryPolicy
import com.anzhiyu.yuyucode.kit.instance.InstanceRegistryStore
import com.anzhiyu.yuyucode.kit.instance.InstanceStorageLayout
import com.anzhiyu.yuyucode.kit.instance.ManagedInstancePolicy
import com.anzhiyu.yuyucode.kit.instance.ServerInstance
import com.anzhiyu.yuyucode.kit.model.CachedLists
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.remote.AccountHosts
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.MemorySecretStore
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayPreference
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import com.anzhiyu.yuyucode.kit.remote.SecretStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLEncoder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** Goes through the real [InstanceManager.createScope], where a server's storage and network rules meet. */
class InstanceManagerTest {
    private val scope = CoroutineScope(SupervisorJob())

    @AfterEach
    fun stop() = scope.cancel()

    /** A device whose folders outlive the app process, as they do across a restart. */
    private class DeviceContext(private val root: File) : ContextWrapper(null) {
        var deletePrefs: (String) -> Boolean = { true }
        override fun deleteSharedPreferences(name: String): Boolean = deletePrefs(name)
        override fun getFilesDir(): File = File(root, "files").apply { mkdirs() }
        override fun getCacheDir(): File = File(root, "cache").apply { mkdirs() }
        override fun getNoBackupFilesDir(): File = File(root, "no_backup").apply { mkdirs() }
    }

    /** Stands in for the Keystore: one secret store per vault name, kept across restarts. */
    private class Vaults(context: Context) : AndroidInstanceSecretStoreFactory(context) {
        var unavailable = false
        val byName = HashMap<String, MemorySecretStore>()
        var decorate: ((InstanceStorageLayout, SecretStore) -> SecretStore)? = null

        private fun store(layout: InstanceStorageLayout, name: String): SecretStore {
            val store = byName.getOrPut(name) { MemorySecretStore() }
            return decorate?.invoke(layout, store) ?: store
        }

        override fun secretStoreFor(layout: InstanceStorageLayout): SecretStore = store(layout, layout.secureVaultName)

        override fun checkedStoreFor(layout: InstanceStorageLayout): SecretStore = store(layout, layout.secureVaultName)

        override fun teamStoreFor(layout: InstanceStorageLayout): SecretStore = store(layout, layout.teamVaultName)

        override fun destroyVault(layout: InstanceStorageLayout) {
            if (unavailable) throw IOException("Vault unavailable")
            byName -= setOf(layout.secureVaultName, layout.teamVaultName)
        }
    }

    private class SaveGateSecretStore(
        private val delegate: SecretStore,
        private val saved: CountDownLatch,
        private val release: CountDownLatch,
    ) : SecretStore {
        override fun read(account: String): ByteArray? = delegate.read(account)
        override fun add(secret: ByteArray, account: String): ByteArray = delegate.add(secret, account)
        override fun write(secret: ByteArray, account: String) {
            delegate.write(secret, account)
            if (account == AccountStore.ITEM_KEY) {
                saved.countDown()
                check(release.await(30, TimeUnit.SECONDS)) { "Timed out waiting to release account save" }
            }
        }
        override fun delete(account: String) = delegate.delete(account)
    }

    private fun startApp(
        context: Context,
        vaults: Vaults,
        hasTeams: Boolean = false,
        managedPolicy: () -> ManagedInstancePolicy? = { null },
    ) = InstanceManager(
        context = context,
        scope = scope,
        chosenDeviceNameProvider = { null },
        initialRelayPreferenceProvider = { RelayPreference.Automatic },
        initialOfficialOnlyProvider = { false },
        resetVoiceEngine = {},
        onCertificateChanged = {},
        managedPolicyProvider = managedPolicy,
        clientVersionProvider = { "0.10.0" },
        vaultFactory = vaults,
        hasTeams = hasTeams,
    )

    @Test
    fun `a departing scope cannot erase or replace a new relay grant`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val layout = startApp(context, vaults).layoutFor(ServerInstance.OFFICIAL_KEY)
        val login = vaults.secretStoreFor(layout)
        val previous = checkNotNull(vaults.relayStoreFor(layout))
        val key = "relay"
        previous.write(byteArrayOf(1), key)
        assertNull(login.read(key))
        val next = checkNotNull(vaults.relayStoreFor(layout))
        assertTrue(byteArrayOf(1).contentEquals(next.read(key)))
        next.write(byteArrayOf(2), key)
        previous.delete(key)
        previous.write(byteArrayOf(3), key)
        assertNull(previous.read(key))
        assertTrue(byteArrayOf(2).contentEquals(next.read(key)))
    }

    @Test
    fun `a damaged server list leaves the official sign-in and computers alone`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val official = vaults.byName.getOrPut(InstanceStorageLayout.OFFICIAL_VAULT_NAME) { MemorySecretStore() }
        val signIn = """
            {"refreshToken":"refresh-1","account":{"profile":{"id":"user-1","email":"me@example.com"},"subscription":"none"}}
        """.trim().toByteArray()
        official.write(signIn, AccountStore.ITEM_KEY)
        val hosts = File(context.filesDir, "known_hosts.json").apply { writeText("""{"hosts":[]}""") }
        assertTrue(
            startApp(context, vaults).createScope(ServerInstance.official()).account.status.value
                is AccountStatus.SignedIn,
        )

        File(context.filesDir, InstanceManager.REGISTRY_FILENAME).writeText("{ damaged")
        val restarted = startApp(context, vaults)
        val placeholder = restarted.registry.activeInstance
        assertTrue(placeholder.isRecoveryBlocked)
        val blocked = restarted.createScope(placeholder)

        assertFalse(blocked.account.status.value is AccountStatus.SignedIn)
        assertNotNull(official.read(AccountStore.ITEM_KEY), "the official sign-in was deleted")
        assertArrayEquals(signIn, official.read(AccountStore.ITEM_KEY))
        assertEquals("""{"hosts":[]}""", hosts.readText())

        // Whatever the blocked state saves stays apart from the official service too.
        blocked.secretStore.write(byteArrayOf(1), "note")
        assertEquals(null, official.read("note"))
        val officialLayout = restarted.layoutFor(ServerInstance.OFFICIAL_KEY)
        assertFalse(blocked.layout.knownHostsFile == officialLayout.knownHostsFile)
        assertFalse(blocked.layout.keystoreAlias == officialLayout.keystoreAlias)
        assertFalse(blocked.layout.prefsName == officialLayout.prefsName)
        assertFalse(blocked.layout.deviceIdDir == officialLayout.deviceIdDir)

        val chosen = checkNotNull(restarted.registry.select(ServerInstance.OFFICIAL_KEY))
        assertTrue(restarted.createScope(chosen).account.status.value is AccountStatus.SignedIn)
    }

    @Test
    fun `a paired computer is dialed only over the relays its server allows`(@TempDir root: File) = runBlocking {
        val connections = AtomicInteger()
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { relay ->
            thread(isDaemon = true) {
                try {
                    while (true) {
                        relay.accept().close()
                        connections.incrementAndGet()
                    }
                } catch (_: IOException) {
                }
            }
            val relayOrigin = "http://127.0.0.1:${relay.localPort}"
            val context = DeviceContext(root)
            val hostKey = NoiseKeyPair.generate()
            val computer = KnownHost(
                name = "Mac",
                publicKey = hostKey.publicKey,
                addresses = emptyList(),
                relay = HostRelay(
                    id = Relay.hostId(hostKey.publicKey),
                    urls = emptyList(),
                    own = OwnRelayEndpoint(url = relayOrigin),
                ),
            )

            suspend fun dialUnder(policy: InstancePolicyDocument): ConnectionState.Failed {
                connections.set(0)
                val server = startApp(context, Vaults(context)).createScope(company(policy))
                val deviceKey = NoiseKeyPair.generate()
                val channel = RemoteChannel(
                    host = computer,
                    client = ClientInfo(version = "0.10.0", platform = "android"),
                    deviceKey = { deviceKey },
                    relay = server.relayAccess(),
                    timing = RemoteChannel.Timing(attemptMs = 1_000L, reconnectingMs = 100L),
                )
                channel.start()
                return try {
                    withTimeout(10_000) { channel.connectionState.first { it is ConnectionState.Failed } as ConnectionState.Failed }
                } finally {
                    channel.stop()
                }
            }

            dialUnder(InstancePolicyDocument(allowedRelayOrigins = listOf(relayOrigin)))
            assertTrue(connections.get() > 0, "the allowed relay was never dialed")
            dialUnder(InstancePolicyDocument(allowedRelayOrigins = listOf("https://relay.corp.example")))
            assertEquals(0, connections.get(), "a relay outside the server's list was dialed")
            val missing = dialUnder(InstancePolicyDocument())
            assertEquals(0, connections.get(), "a saved relay was dialed without a company list")
            assertEquals("company_relay_denied", missing.failure?.rawValue)
        }
    }

    @Test
    fun `a limit set while the app runs holds for the server in use`(@TempDir root: File) {
        val context = DeviceContext(root)
        var managed: ManagedInstancePolicy? = null
        val manager = startApp(context, Vaults(context)) { managed }
        val inUse = manager.createScope(manager.registry.activeInstance)
        assertTrue(inUse.policyProvider().canOperate)
        assertFalse(manager.refreshManagedPolicy())

        managed = ManagedInstancePolicy(isUnreadable = true)
        assertTrue(manager.refreshManagedPolicy())
        assertTrue(inUse.policyProvider().isLockedDown)
    }

    @Test
    fun `each server keeps its own shares that wait for its Bots`(@TempDir root: File) {
        val context = DeviceContext(root)
        val manager = startApp(context, Vaults(context))
        val company = company(InstancePolicyDocument())
        val official = manager.createScope(ServerInstance.official()).pendingBotShares
        val atWork = manager.createScope(company).pendingBotShares
        official.enqueue(share("home"))
        atWork.enqueue(share("work"))

        // A server whose certificate changed gets a new scope, while the old one may still be sending.
        manager.createScope(company).pendingBotShares.enqueue(share("work, later"))
        atWork.enqueue(share("work, last"))

        val restarted = startApp(context, Vaults(context))
        fun waiting(server: ServerInstance) =
            restarted.createScope(server).pendingBotShares.snapshot().map { it.text }
        assertEquals(listOf("home"), waiting(ServerInstance.official()))
        assertEquals(listOf("work", "work, later", "work, last"), waiting(company))
    }

    @Test
    fun `a waiting share's files are out of another server's reach`(@TempDir root: File) {
        val context = DeviceContext(root)
        val manager = startApp(context, Vaults(context))
        val official = manager.createScope(ServerInstance.official()).layout.filesRoot
        val atWork = manager.createScope(company(InstancePolicyDocument())).layout.filesRoot
        val shared = File(context.cacheDir, "shared-in/1/quote.txt")
        shared.parentFile?.mkdirs()
        shared.writeText("42")
        val copy = SharedFile(shared.path, "quote.txt", "text/plain").promoteToPersistentShareCopy(context, atWork)
        assertTrue(File(copy.path).startsWith(atWork), "the copy went to ${copy.path}")

        copy.discard(context, official)
        assertThrows(IllegalArgumentException::class.java) { copy.readPrepared(context, official) }
        assertArrayEquals("42".toByteArray(), copy.readPrepared(context, atWork).first)
        copy.discard(context, atWork)
        assertFalse(File(copy.path).exists())
    }

    @Test
    fun `a send under way brings nothing of a removed server back`(@TempDir root: File) {
        val context = DeviceContext(root)
        val manager = startApp(context, Vaults(context))
        val official = manager.createScope(ServerInstance.official())
        val removed = manager.createScope(company(InstancePolicyDocument()))
        official.pendingBotShares.enqueue(share("home"))
        val sending = removed.pendingBotShares.enqueue(share("work"))
        removed.pendingBotShares.markSending(sending.id)

        manager.destroyCompanyInstanceStorage(removed.instance.key)
        removed.pendingBotShares.markFailed(sending.id, "offline")
        assertFalse(removed.layout.filesRoot.exists())
        assertTrue(File(official.layout.filesRoot, InstanceManager.PENDING_BOT_SHARES_FILENAME).isFile)
    }

    @Test
    fun `what was found for one server is not written to the next`(@TempDir root: File) = runBlocking {
        val manager = DeviceContext(root).let { startApp(it, Vaults(it)) }
        val official = manager.createScope(ServerInstance.official())
        val atWork = manager.createScope(company(InstancePolicyDocument()))
        val computer = computer("Mac")
        listOf(official, atWork).forEach { it.knownHostStore.save(computer) }
        var inUse = official

        val listed = listAccountHosts(serverInUse = { inUse }, channelFor = { null }) { _, _ ->
            inUse = atWork
            AccountHosts.Listed(listOf(found(computer)))
        }

        assertEquals(listOf(computer), atWork.knownHostStore.hosts)
        assertEquals(AccountHosts.Unavailable, listed)
    }

    @Test
    fun `no relay is asked for a server that has been left`(@TempDir root: File) = runBlocking {
        val manager = DeviceContext(root).let { startApp(it, Vaults(it)) }
        val official = manager.createScope(ServerInstance.official())
        val atWork = manager.createScope(company(InstancePolicyDocument()))
        var isLeft = false
        var isAsked = false

        listAccountHosts(
            serverInUse = { if (isLeft) atWork else official.also { isLeft = true } },
            channelFor = { null },
        ) { _, _ ->
            isAsked = true
            AccountHosts.Unavailable
        }

        assertFalse(isAsked)
    }

    @Test
    fun `a switch halfway leaves the next server's connections alone`(@TempDir root: File) = runBlocking {
        val manager = DeviceContext(root).let { startApp(it, Vaults(it)) }
        val official = manager.createScope(ServerInstance.official())
        val atWork = manager.createScope(company(InstancePolicyDocument()))
        val computers = listOf(computer("Mac"), computer("Studio"))
        computers.forEach(official.knownHostStore::save)
        var inUse = official
        val reached = ArrayList<String>()

        listAccountHosts(
            serverInUse = { inUse },
            channelFor = { hostId ->
                reached += hostId
                inUse = atWork
                null
            },
        ) { _, _ -> AccountHosts.Listed(computers.map(::found)) }

        assertEquals(listOf(computers.first().id), reached)
    }

    @Test
    fun `a removed server's data goes before the server is told`(@TempDir root: File) = runBlocking {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
            val context = DeviceContext(root)
            val vaults = Vaults(context)
            val manager = startApp(context, vaults)
            val company = manager.save(company(InstancePolicyDocument(), "http://127.0.0.1:${server.localPort}"))
            val layout = manager.layoutFor(company.key)
            vaults.secretStoreFor(layout).write(signIn(company), AccountStore.ITEM_KEY)
            val removed = manager.createScope(company)
            assertTrue(removed.account.status.value is AccountStatus.SignedIn)
            val leftWhenTold = CompletableDeferred<List<File>>()
            thread(isDaemon = true) {
                server.accept().use { leftWhenTold.complete(foldersOf(layout).filter { it.exists() }) }
            }

            manager.registry.remove(company.key)
            removed.deactivateForSwitch { manager.destroyCompanyInstanceStorage(company.key) }

            assertEquals(emptyList<File>(), withTimeout(10_000) { leftWhenTold.await() })
            assertFalse(layout.secureVaultName in vaults.byName)
        }
    }

    @Test
    fun `a renewal under way writes nothing for a removed server`(@TempDir root: File) = runBlocking {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
            server.soTimeout = 10_000
            val context = DeviceContext(root)
            val vaults = Vaults(context)
            val manager = startApp(context, vaults)
            val company = manager.save(company(InstancePolicyDocument(), "http://127.0.0.1:${server.localPort}"))
            val vault = vaults.secretStoreFor(manager.layoutFor(company.key))
            vault.write(renewedSignIn(company), AccountStore.ITEM_KEY)
            val removed = manager.createScope(company)
            assertTrue(removed.account.status.value is AccountStatus.SignedIn)
            val request = async(Dispatchers.IO) { removed.account.accessToken() }

            withContext(Dispatchers.IO) { server.accept() }.use { renewal ->
                manager.registry.remove(company.key)
                manager.destroyCompanyInstanceStorage(company.key)
                // The real one is empty then, and a late write would bring it back.
                vault.delete(AccountStore.ITEM_KEY)
                renewal.answer(
                    """{"access_token":"yca_2","token_type":"Bearer","expires_in":900,"refresh_token":"ycr_2","session_expires_in":604800}""",
                )
            }

            assertNull(withTimeout(10_000) { request.await() })
            assertNull(vault.read(AccountStore.ITEM_KEY))
        }
    }

    @Test
    fun `only the company server in use stays signed in over a restart`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val servers = listOf("one", "two").map {
            manager.save(company(InstancePolicyDocument(), "https://$it.corp.example"))
        }
        val (inUse, left) = servers.map { vaults.secretStoreFor(manager.layoutFor(it.key)) }
        for ((server, vault) in servers.zip(listOf(inUse, left))) {
            vault.write(renewedSignIn(server), AccountStore.ITEM_KEY)
            vault.write("{}".toByteArray(), AccountStore.PENDING_KEY)
        }
        val teamKeys = vaults.teamStoreFor(manager.layoutFor(servers.last().key))
        teamKeys.write(byteArrayOf(1), "team")
        manager.registry.select(servers.first().key)

        // Which one is in use cannot be told from a list that is damaged there.
        val list = File(context.filesDir, InstanceManager.REGISTRY_FILENAME)
        val saved = list.readText()
        list.writeText(saved.replace(""""activeKey":"${servers.first().key}"""", """"activeKey":"lost""""))
        assertTrue(startApp(context, vaults).registry.currentState.recoveryBlocked)
        assertNotNull(left.read(AccountStore.ITEM_KEY))

        list.writeText(saved)
        val restarted = startApp(context, vaults)
        assertTrue(restarted.createScope(restarted.registry.activeInstance).account.status.value is AccountStatus.SignedIn)
        assertNull(left.read(AccountStore.ITEM_KEY))
        // Its browser may still be open, for a sign-in that makes this server the one in use.
        assertNotNull(left.read(AccountStore.PENDING_KEY))
        // Signing in again does not bring these back.
        assertNotNull(teamKeys.read("team"))
    }

    @Test
    fun `company sign-in records the new relay list before opening the browser`(@TempDir root: File) = runBlocking {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
            val context = DeviceContext(root)
            val manager = startApp(context, Vaults(context))
            val origin = "http://127.0.0.1:${server.localPort}"
            val old = InstancePolicyDocument(allowedRelayOrigins = listOf("https://former.example"))
            val saved = manager.save(company(old, origin))
            val response = discovery(origin, null).dropLast(1) +
                ""","policy":{"policyVersion":2,"allowedRelayOrigins":["https://current.example"]}}"""
            thread(isDaemon = true) { server.accept().use { it.answer(response) } }
            withTimeout(20_000) { leaveInBrowser(manager, saved, origin) }
            val latest = checkNotNull(manager.registry.findByKey(saved.key))
            assertEquals(listOf("https://current.example"), latest.discovery?.policy?.allowedRelayOrigins)
            assertTrue(manager.registry.activeInstance.isOfficial)
            val restored = startApp(context, Vaults(context)).registry.findByKey(saved.key)
            assertEquals(latest.discovery?.policy, restored?.discovery?.policy)
        }
    }

    @Test
    fun `a late answer from either sign-in or monitoring cannot restore an older relay list`(@TempDir root: File) = runBlocking {
        for (loginFirst in listOf(false, true)) withTimeout(20_000) {
            ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
                server.soTimeout = 10_000
                val context = DeviceContext(File(root, "login-first-$loginFirst"))
                val manager = startApp(context, Vaults(context))
                val origin = "http://127.0.0.1:${server.localPort}"
                val saved = manager.save(company(InstancePolicyDocument(), origin))
                val account = manager.createScope(saved).account
                fun response(first: Boolean): String {
                    val relay = if (first) "former" else "current"
                    return discovery(origin, null).dropLast(1) +
                        ""","policy":{"policyVersion":2,"allowedRelayOrigins":["https://$relay.example"]}}"""
                }
                val checking = CompletableDeferred<Unit>()
                val release = CompletableDeferred<Unit>()
                val recorded = CompletableDeferred<Unit>()
                val monitor = CompanyServerMonitor(
                    scope = this,
                    isDeviceOnline = { true },
                    discover = {
                        InstanceDiscoveryClient.fetch(origin) {
                            checking.complete(Unit)
                            if (!loginFirst) release.await()
                            AccountHttpResponse(200, response(!loginFirst).toByteArray())
                        }
                    },
                    probe = { error("Unexpected certificate probe") },
                    record = { target, answer ->
                        manager.registry.recordAnswer(target.key, answer, System.currentTimeMillis())
                        recorded.complete(Unit)
                    },
                    onCertificateChanged = {},
                    renewSignIn = {},
                    onAnswered = { null },
                    teams = TeamReads {},
                )
                monitor.follow(saved)
                try {
                    if (!loginFirst) {
                        monitor.setInFront(true)
                        checking.await()
                    }
                    val opened = async(Dispatchers.IO) {
                        var shown = false
                        account.signIn {
                            shown = true
                            throw SignInCancelledException()
                        }
                        shown
                    }
                    withContext(Dispatchers.IO) { server.accept() }.use { login ->
                        if (loginFirst) {
                            monitor.setInFront(true)
                            recorded.await()
                        }
                        withContext(Dispatchers.IO) { login.answer(response(loginFirst)) }
                    }
                    assertTrue(opened.await())
                    release.complete(Unit)
                    recorded.await()
                    val restored = InstanceRegistryStore(File(context.filesDir, InstanceManager.REGISTRY_FILENAME))
                    val answer = checkNotNull(restored.findByKey(saved.key))
                    assertEquals(listOf("https://current.example"), answer.discovery?.policy?.allowedRelayOrigins)
                } finally {
                    monitor.setInFront(false)
                }
            }
        }
    }

    @Test
    fun `a sign-in goes by what the company server says just then`(@TempDir root: File) = runBlocking {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
            val context = DeviceContext(root)
            val manager = startApp(context, Vaults(context))
            val origin = "http://127.0.0.1:${server.localPort}"
            val account = manager.createScope(manager.save(company(InstancePolicyDocument(), origin))).account
            /** How a sign-in ends when the server gives this answer first, and the address the browser got. */
            suspend fun signInAfter(status: Int, body: String): Pair<AccountStatus, String?> {
                thread(isDaemon = true) { server.accept().use { it.answer(body, status) } }
                var address: String? = null
                val outcome = account.signIn {
                    address = it
                    throw SignInCancelledException()
                }
                return outcome to address
            }

            val (_, renewed) = signInAfter(200, discovery(origin, """{"renewal":"idp"}"""))
            assertTrue("bind_pk_sha256=" in checkNotNull(renewed))
            val (_, plain) = signInAfter(200, discovery(origin, session = null))
            assertFalse("bind_pk_sha256=" in checkNotNull(plain))
            val (outcome, none) = signInAfter(503, """{"error":"server_error"}""")
            assertEquals(AccountStatus.SignedOut(failure = SignInFailure.SERVER_ERROR), outcome)
            assertNull(none)

            val fresh = "/api/auth/oidc/new-start"
            val (changed, stale) = signInAfter(
                200, discovery(origin, session = null).replace("/api/auth/oidc/start", fresh),
            )
            assertNull(stale)
            assertEquals(AccountStatus.SignedOut(failure = SignInFailure.SERVER_ERROR), changed)
            assertEquals(fresh, manager.registry.findByOrigin(origin)?.discovery?.oidcProvider?.start)
        }
    }

    /** The user can choose another server while the browser is open, and Android can end the app. */
    @Test
    fun `a sign-in is finished by the server it began at, whichever is in use`(@TempDir root: File) = runBlocking {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
            val context = DeviceContext(root)
            val vaults = Vaults(context)
            val manager = startApp(context, vaults)
            val origin = "http://127.0.0.1:${server.localPort}"
            val began = manager.save(company(InstancePolicyDocument(), origin))
            val inUse = manager.save(company(InstancePolicyDocument(), "https://other.corp.example"))
            val asked = CopyOnWriteArrayList<String>()
            val answers = listOf(
                discovery(origin, session = null),
                discovery(origin, session = null),
                """{"access_token":"access-1","token_type":"Bearer","expires_in":900}""",
                """{"instanceId":"$COMPANY_ID","account":{"id":"user-1"}}""",
            )
            thread(isDaemon = true) { for (body in answers) server.accept().use { asked += it.answer(body) } }

            /** How a sign-in ends in an app that started anew, when the answer says that it is from [named]. */
            suspend fun signIn(named: String): AccountStatus? {
                val callback = leaveInBrowser(manager, began, named)
                manager.registry.select(inUse.key)
                val restarted = startApp(context, vaults)
                assertEquals(inUse.key, restarted.registry.activeInstance.key)
                val awaiting = restarted.instanceAwaitingCallback(callback)
                assertEquals(began.key, awaiting?.key)
                return restarted.createScope(checkNotNull(awaiting)).account.completeSignIn(callback)
            }

            withTimeout(30_000) {
                assertEquals(AccountStatus.SignedOut(failure = SignInFailure.WRONG_SERVER), signIn(inUse.origin))
                assertTrue(signIn(origin) is AccountStatus.SignedIn)
            }
            assertEquals(
                listOf("GET /api/v1/instance", "GET /api/v1/instance", "POST /api/oauth/token", "GET /api/v1/me"),
                asked.map { it.substringBeforeLast(' ') },
            )
        }
    }

    /** The user is back in the app then, and sees that it goes on. */
    @Test
    fun `a sign-in that goes on after a restart can be cancelled`(@TempDir root: File) =
        runBlocking { resumeSignInAndCancel(root, "saved") }

    @Test
    fun `sign-ins cancelled before saving keep their expected outcomes`(@TempDir root: File) = runBlocking {
        for (cancelled in listOf("exchanging", "to begin again", "never")) {
            resumeSignInAndCancel(root, cancelled)
        }
    }

    private suspend fun resumeSignInAndCancel(root: File, cancelled: String) {
        ServerSocket(0, 50, InetAddress.getLoopbackAddress()).use { server ->
            val context = DeviceContext(File(root, java.util.UUID.randomUUID().toString()))
            val vaults = Vaults(context)
            val manager = startApp(context, vaults)
            val origin = "http://127.0.0.1:${server.localPort}"
            val began = manager.save(company(InstancePolicyDocument(), origin))
            val isExchanging = CompletableDeferred<Unit>()
            val goOn = CompletableDeferred<Unit>()
            val requests = CopyOnWriteArrayList<String>()
            val accountSaved = CountDownLatch(1)
            val releaseSave = CountDownLatch(1)
            if (cancelled == "saved") vaults.decorate = { _, store -> SaveGateSecretStore(store, accountSaved, releaseSave) }
            thread(isDaemon = true) {
                try {
                    while (true) server.accept().use { socket ->
                        socket.answer { request ->
                            requests += request.substringBeforeLast(' ')
                            when (request.substringBeforeLast(' ')) {
                                "GET /api/v1/instance" -> discovery(origin, session = null)
                                "POST /api/oauth/token" -> {
                                    isExchanging.complete(Unit)
                                    runBlocking { goOn.await() }
                                    """{"access_token":"access-1","token_type":"Bearer","expires_in":900}"""
                                }
                                "GET /api/v1/me" -> """{"instanceId":"$COMPANY_ID","account":{"id":"user-1"}}"""
                                else -> "{}"
                            }
                        }
                    }
                } catch (_: IOException) {
                }
            }

            withTimeout(30_000) {
                val callback = leaveInBrowser(manager, began, origin)
                val target = startApp(context, vaults).createScope(began)
                val used = ArrayList<InstanceScope>()
                var shown = 0
                val signIns = CompanySignIns(this, SignInBrowser(this), use = used::add)
                val resuming = launch { signIns.resume(target, callback) { shown++ } }
                isExchanging.await()
                assertEquals(CompanySignIn(began.key), signIns.latest.value)
                // The same callback can come twice.
                signIns.resume(target, callback) { shown++ }
                if (cancelled == "exchanging" || cancelled == "to begin again") signIns.cancel()
                if (cancelled == "to begin again") signIns.start(target) {}
                if (cancelled == "saved") {
                    goOn.complete(Unit)
                    try {
                        val savedInTime = withContext(Dispatchers.IO) {
                            accountSaved.await(5, TimeUnit.SECONDS)
                        }
                        assertTrue(
                            savedInTime,
                            "the sign-in was not stored, status=${target.account.status.value}, " +
                                "stored=${vaults.secretStoreFor(target.layout).read(AccountStore.ITEM_KEY) != null}, " +
                                "requests=$requests",
                        )
                        assertNotNull(vaults.secretStoreFor(target.layout).read(AccountStore.ITEM_KEY))
                        signIns.cancel()
                    } finally {
                        releaseSave.countDown()
                    }
                } else {
                    goOn.complete(Unit)
                }
                resuming.join()
                if (cancelled == "to begin again") {
                    assertEquals(began.key, signIns.latest.value?.instanceKey)
                    signIns.cancel()
                }

                assertEquals(if (cancelled == "never") listOf(target) else emptyList(), used, cancelled)
                assertEquals(cancelled == "never", target.account.status.value is AccountStatus.SignedIn, cancelled)
                val saved = vaults.secretStoreFor(target.layout).read(AccountStore.ITEM_KEY)
                assertEquals(cancelled == "never", saved != null, cancelled)
                assertNull(signIns.latest.value, cancelled)
                assertEquals(1, shown, cancelled)
            }
        }
    }

    @Test
    fun `a removal the app did not live to finish ends at the next start`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val kept = manager.save(company(InstancePolicyDocument(), "https://other.corp.example"))
        val removed = manager.save(company(InstancePolicyDocument()))
        for (server in listOf(kept, removed)) {
            manager.createScope(server).deviceKeyStore.key()
            foldersOf(manager.layoutFor(server.key)).forEach { File(it, "data").writeText("1") }
        }

        manager.registry.remove(removed.key)
        val restarted = startApp(context, vaults)

        val gone = restarted.layoutFor(removed.key)
        assertEquals(emptyList<File>(), foldersOf(gone).filter { it.exists() })
        assertFalse(gone.secureVaultName in vaults.byName)
        val left = restarted.layoutFor(kept.key)
        assertEquals(foldersOf(left), foldersOf(left).filter { File(it, "data").isFile })
        assertTrue(left.secureVaultName in vaults.byName)
    }

    @Test
    fun `an official-only start has no company cleanup`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val deletions = mutableListOf<String>()
        context.deletePrefs = { deletions.add(it) }
        val manager = startApp(context, vaults)
        assertTrue(manager.registry.activeInstance.isOfficial)
        assertTrue(deletions.isEmpty())
        assertFalse(File(context.filesDir, InstanceManager.REGISTRY_FILENAME).exists())
    }

    @Test
    fun `company cleanup must finish before the same storage can be used again`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val server = manager.save(company(InstancePolicyDocument()))
        val layout = manager.layoutFor(server.key)
        vaults.secretStoreFor(layout).write(signIn(server), AccountStore.ITEM_KEY)
        manager.registry.remove(server.key)
        context.deletePrefs = { false }
        assertFalse(manager.destroyCompanyInstanceStorage(server.key))
        assertThrows(IOException::class.java) { manager.save(server) }
        assertNull(manager.registry.findByKey(server.key))
        assertEquals(listOf(server.key), manager.registry.currentState.removedKeys)

        context.deletePrefs = { throw IOException("Unavailable") }
        val restarted = startApp(context, vaults)
        assertThrows(IOException::class.java) { restarted.save(server) }
        assertTrue(server.key in restarted.registry.currentState.removedKeys)
        context.deletePrefs = { true }
        vaults.unavailable = true
        assertThrows(IOException::class.java) { restarted.save(server) }
        assertTrue(server.key in restarted.registry.currentState.removedKeys)
        vaults.unavailable = false
        assertEquals(server.key, restarted.save(server).key)
        assertNull(vaults.secretStoreFor(layout).read(AccountStore.ITEM_KEY))
        assertTrue(startApp(context, vaults).registry.currentState.removedKeys.isEmpty())
    }

    @Test
    fun `an unreadable removal list survives personal selection and a failed add`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val old = manager.save(company(InstancePolicyDocument()))
        val layout = manager.layoutFor(old.key)
        manager.createScope(old).knownHostStore.save(computer("Removed"))
        manager.registry.remove(old.key)
        val file = File(context.filesDir, InstanceManager.REGISTRY_FILENAME)
        val intact = file.readText()
        val truncated = intact.dropLast(2)
        file.writeText(truncated)
        val restarted = startApp(context, vaults)
        assertTrue(restarted.registry.currentState.recoveryBlocked)
        assertTrue(restarted.registry.select(ServerInstance.OFFICIAL_KEY)!!.isOfficial)
        assertThrows(IOException::class.java) { restarted.save(old) }
        assertEquals(truncated, file.readText())
        assertTrue(layout.knownHostsFile.exists())

        file.writeText(intact)
        context.deletePrefs = { false }
        assertThrows(IOException::class.java) { restarted.save(old) }
        assertTrue(old.key in restarted.registry.currentState.removedKeys)
        context.deletePrefs = { true }
        assertTrue(restarted.createScope(restarted.save(old)).knownHostStore.hosts.isEmpty())
        assertTrue(restarted.registry.activeInstance.isOfficial)
    }

    @Test
    fun `recovering the server list honors the personal choice even if adding a server still fails`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val former = manager.save(company(InstancePolicyDocument()))
        val removed = manager.save(company(InstancePolicyDocument(), "https://other.corp.example"))
        manager.registry.select(former.key)
        manager.registry.remove(removed.key)
        val layout = manager.layoutFor(former.key)
        val account = vaults.secretStoreFor(layout)
        val teams = vaults.teamStoreFor(layout)
        val login = renewedSignIn(former)
        val pending = "{}".toByteArray()
        account.write(login, AccountStore.ITEM_KEY)
        account.write(pending, AccountStore.PENDING_KEY)
        teams.write(byteArrayOf(1), "team")

        val file = File(context.filesDir, InstanceManager.REGISTRY_FILENAME)
        val intact = file.readText()
        file.writeText(intact.dropLast(2))
        val restarted = startApp(context, vaults)
        assertTrue(restarted.registry.select(ServerInstance.OFFICIAL_KEY)!!.isOfficial)
        assertThrows(IOException::class.java) { restarted.save(removed) }
        assertArrayEquals(login, account.read(AccountStore.ITEM_KEY))

        file.writeText(intact)
        context.deletePrefs = { false }
        assertThrows(IOException::class.java) { restarted.save(removed) }
        assertNull(account.read(AccountStore.ITEM_KEY))
        assertArrayEquals(pending, account.read(AccountStore.PENDING_KEY))
        assertArrayEquals(byteArrayOf(1), teams.read("team"))
        assertFalse(restarted.createScope(former).account.status.value is AccountStatus.SignedIn)
        assertTrue(restarted.registry.activeInstance.isOfficial)
        val recovered = InstanceRegistryStore(file)
        assertTrue(recovered.activeInstance.isOfficial)
        assertTrue(removed.key in recovered.currentState.removedKeys)
    }

    @Test
    fun `adding a new address retries removed addresses without touching another registration`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val former = manager.save(company(InstancePolicyDocument()))
        val kept = manager.save(company(InstancePolicyDocument(), "https://other.corp.example"))
        val privateFile = File(manager.createScope(kept).layout.filesRoot, "keep")
        privateFile.writeText("retained")
        val old = manager.createScope(former).layout
        manager.registry.remove(former.key)
        context.deletePrefs = { it != old.prefsName }
        assertFalse(manager.destroyCompanyInstanceStorage(former.key))
        old.filesRoot.mkdirs()
        File(old.filesRoot, "late").writeText("removed")
        context.deletePrefs = { true }
        val next = manager.save(company(InstancePolicyDocument(), "https://new.corp.example"))
        assertEquals(former.instanceId, next.instanceId)
        assertFalse(old.filesRoot.exists())
        assertTrue(manager.registry.currentState.removedKeys.isEmpty())
        assertEquals("retained", privateFile.readText())
        assertEquals(kept.key, manager.registry.findByKey(kept.key)?.key)
    }

    @Test
    fun `a server added again starts empty and keeps what it saves`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults)
        val server = company(InstancePolicyDocument())
        manager.createScope(manager.save(server)).knownHostStore.save(computer("Before"))

        manager.registry.remove(server.key)
        val again = manager.createScope(manager.save(server))
        assertEquals(emptyList<KnownHost>(), again.knownHostStore.hosts)

        again.knownHostStore.save(computer("After"))
        val restarted = startApp(context, vaults).createScope(server)
        assertEquals(listOf("After"), restarted.knownHostStore.hosts.map { it.name })
    }

    @Test
    fun `what a removed server had yet to write stays off the disk`(@TempDir root: File) {
        val manager = DeviceContext(root).let { startApp(it, Vaults(it)) }
        val removed = manager.createScope(manager.save(company(InstancePolicyDocument())))
        removed.drafts.save("h1", "s1", SessionDraft(text = "Before"))
        removed.newSessionDrafts.store.edit("d1") { it.copy(text = "Before") }
        removed.deviceCache.save(CachedLists(savedAt = 1L), "h1")

        manager.registry.remove(removed.instance.key)
        manager.destroyCompanyInstanceStorage(removed.instance.key)
        // A page that is still closing saves once more.
        removed.drafts.save("h1", "s2", SessionDraft(text = "After"))
        removed.newSessionDrafts.store.edit("d2") { it.copy(text = "After") }
        removed.deviceCache.save(CachedLists(savedAt = 2L), "h2")
        removed.drafts.flushNow()
        removed.newSessionDrafts.store.flushNow()
        removed.deviceCache.flushNow()

        assertEquals(emptyList<File>(), foldersOf(removed.layout).filter { it.exists() })
    }

    @Test
    fun `each server keeps its own new session drafts`(@TempDir root: File) {
        val context = DeviceContext(root)
        val manager = startApp(context, Vaults(context))
        val company = company(InstancePolicyDocument())
        val official = manager.createScope(ServerInstance.official()).newSessionDrafts
        val atWork = manager.createScope(company).newSessionDrafts
        official.store.edit("draft-1") { it.copy(text = "personal note") }
        atWork.store.edit("draft-1") { it.copy(text = "company note") }
        official.store.flushNow()
        atWork.store.flushNow()

        val restarted = startApp(context, Vaults(context))
        assertEquals("personal note", restarted.createScope(ServerInstance.official()).newSessionDrafts.store.read("draft-1")?.text)
        assertEquals("company note", restarted.createScope(company).newSessionDrafts.store.read("draft-1")?.text)
    }

    @Test
    fun `nothing about teams is asked or kept while the app has none`(@TempDir root: File) {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val servers = listOf(ServerInstance.official(), company(InstancePolicyDocument()))
        val without = startApp(context, vaults)
        for (server in servers) {
            assertNull(without.createScope(server).teams)
            assertNull(without.teamsOf(server))
        }
        val with = startApp(context, vaults, hasTeams = true)
        for (server in servers) {
            val teams = checkNotNull(with.createScope(server).teams)
            // A new connection to a server goes on with the same ones.
            assertSame(teams, with.createScope(server).teams)
            assertSame(teams, with.teamsOf(server))
        }
        assertNull(with.teamsOf(ServerInstance.recoveryBlocked()))
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `a pull reads once without losing another request or the check after a failed probe`() = runTest {
        val server = company(InstancePolicyDocument())
        var answers = 0
        var fails = false
        val reads = mutableListOf<Boolean>()
        val monitor = CompanyServerMonitor(
            scope = backgroundScope,
            isDeviceOnline = { true },
            discover = {
                if (fails) InstanceDiscoveryResult.HttpError(502)
                else InstanceDiscoveryResult.Success(checkNotNull(server.discovery))
            },
            probe = { error("No certificate problem") },
            record = { _, _ -> },
            onCertificateChanged = {},
            renewSignIn = {},
            onAnswered = {
                answers++
                null
            },
            teams = TeamReads { reads.add(it) },
        )
        monitor.follow(server)
        monitor.setInFront(true)
        runCurrent()
        assertEquals(listOf(false), reads)
        monitor.pullTeams()
        advanceTimeBy(601)
        assertEquals(2, answers)
        assertEquals(listOf(false, false), reads)
        monitor.pullTeams()
        advanceTimeBy(601)
        monitor.checkNow()
        runCurrent()
        assertEquals(listOf(false, false, false, false), reads)
        fails = true
        monitor.pullTeams()
        advanceTimeBy(601)
        fails = false
        advanceTimeBy(5_000)
        assertEquals(6, reads.size)
        assertFalse(reads.last())
        advanceTimeBy(60_000)
        assertTrue(reads.last())
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `hosted teams know the phone is offline before the first refresh`() = runTest {
        var online = false
        val reads = mutableListOf<Boolean>()
        val teams = TeamReads { reads.add(it) }
        val monitor = CompanyServerMonitor(
            scope = backgroundScope,
            isDeviceOnline = { online },
            discover = { error("Hosted teams need no company discovery") },
            probe = { error("No company certificate") },
            record = { _, _ -> },
            onCertificateChanged = {},
            renewSignIn = {},
            onAnswered = { null },
            teams = teams,
        )
        backgroundScope.launch { teams.poll(60_000) }
        monitor.follow(null)
        monitor.setInFront(true)
        runCurrent()
        assertEquals(ServerReach.DeviceOffline, monitor.watch.value.reach)
        assertTrue(reads.isEmpty())

        online = true
        monitor.checkNow()
        runCurrent()
        assertEquals(ServerReach.Unknown, monitor.watch.value.reach)
        assertEquals(listOf(false), reads)

        online = false
        monitor.checkNow()
        runCurrent()
        assertEquals(ServerReach.DeviceOffline, monitor.watch.value.reach)
        assertEquals(listOf(false), reads)
    }

    @Test
    @OptIn(ExperimentalCoroutinesApi::class)
    fun `a paused team read cannot continue or retry until the app is back online in front`() = runTest {
        val server = company(InstancePolicyDocument())
        for (official in listOf(false, true)) {
            var online = true
            var started = 0
            var stopped = 0
            var checks = 0
            suspend fun holdRead() {
                started++
                try {
                    awaitCancellation()
                } finally {
                    stopped++
                }
            }
            val reads = TeamReads { holdRead() }
            val monitor = CompanyServerMonitor(
                scope = backgroundScope,
                isDeviceOnline = {
                    checks++
                    online
                },
                discover = { InstanceDiscoveryResult.Success(checkNotNull(server.discovery)) },
                probe = { error("No certificate problem") },
                record = { _, _ -> },
                onCertificateChanged = {},
                renewSignIn = {},
                onAnswered = { null },
                teams = reads,
            )
            if (official) backgroundScope.launch { reads.poll(60_000) }
            monitor.follow(server.takeUnless { official })
            monitor.setInFront(true)
            runCurrent()
            assertEquals(1, started)
            monitor.setInFront(false)
            runCurrent()
            assertEquals(1, stopped)
            advanceTimeBy(120_000)
            monitor.setInFront(true)
            runCurrent()
            assertEquals(2, started)
            val pull = launch { monitor.pullTeams() }
            val changed = launch { reads.whileActive(::holdRead) }
            runCurrent()
            assertEquals(4, started)
            online = false
            monitor.checkNow()
            runCurrent()
            assertEquals(4, stopped)
            assertTrue(pull.isCompleted && !pull.isCancelled)
            assertTrue(changed.isCompleted && !changed.isCancelled)
            val offline = checks
            advanceTimeBy(120_000)
            assertEquals(offline, checks)
            assertEquals(4, started)
            online = true
            monitor.checkNow()
            runCurrent()
            assertEquals(5, started)
            monitor.setInFront(false)
            monitor.setInFront(true)
            runCurrent()
            assertEquals(6, started)
            monitor.setInFront(false)
            runCurrent()
            assertEquals(6, stopped)
        }
    }

    @Test
    fun `teams bring nothing of a removed server back`(@TempDir root: File) = runBlocking {
        val context = DeviceContext(root)
        val vaults = Vaults(context)
        val manager = startApp(context, vaults, hasTeams = true)
        val (kept, removed) = listOf(1, 2).map { port ->
            val server = manager.save(company(InstancePolicyDocument(), "http://127.0.0.1:$port"))
            vaults.secretStoreFor(manager.layoutFor(server.key)).write(signIn(server, MEMBER_ID), AccountStore.ITEM_KEY)
            manager.createScope(server)
        }
        manager.registry.remove(removed.instance.key)
        manager.destroyCompanyInstanceStorage(removed.instance.key)

        for (server in listOf(kept, removed)) {
            val following = scope.launch { server.followTeams() }
            withTimeout(10_000) { server.teams!!.directory.first { it != null } }
            following.cancelAndJoin()
        }

        assertTrue(kept.layout.teamsDir.exists())
        assertEquals(emptyList<File>(), foldersOf(removed.layout).filter { it.exists() })
        assertFalse(removed.layout.teamVaultName in vaults.byName)
    }

    @Test
    fun `only a company sign-in that ran out leaves the account's shares waiting`() {
        val company = company(InstancePolicyDocument())
        val ranOut = setOf(SignedOutReason.EXPIRED, SignedOutReason.INVALID, SignedOutReason.REUSED)
        for (reason in SignedOutReason.entries) {
            val status = AccountStatus.SignedOut(reason)
            assertEquals(reason in ranOut, isCompanySignInExpired(company, status), "$reason")
            assertFalse(isCompanySignInExpired(ServerInstance.official(), status))
        }
        assertFalse(isCompanySignInExpired(company, AccountStatus.SignedOut()))
    }

    private fun share(text: String) = PendingBotShare(
        hostId = "h1",
        hostName = "Studio",
        botId = "bot-me",
        botName = "My Assistant",
        text = text,
        createdAtMs = 1_000L,
    )

    private fun foldersOf(layout: InstanceStorageLayout) =
        listOf(layout.filesRoot, layout.cacheRoot, layout.noBackupRoot)

    /** A computer reached over its server's own relay. */
    private fun computer(name: String): KnownHost {
        val key = NoiseKeyPair.generate().publicKey
        return KnownHost(
            name = name,
            publicKey = key,
            relay = HostRelay(
                id = Relay.hostId(key),
                urls = emptyList(),
                own = OwnRelayEndpoint(url = "https://relay.corp.example"),
            ),
        )
    }

    /** The answer of the official relay about [computer]. */
    private fun found(computer: KnownHost) = AccountHost(
        relayId = Relay.hostId(computer.publicKey),
        publicKey = computer.publicKey,
        name = computer.name,
        platform = "darwin",
        relays = listOf(Relay.MAIN),
    )

    private fun signIn(server: ServerInstance, account: String = "user-1"): ByteArray {
        val expiresAt = System.currentTimeMillis() + 600_000L
        val profile = """{"id":"$account","email":"me@corp.example"}"""
        val saved = """{"profile":$profile,"subscription":"none","instanceId":"${server.instanceId}"}"""
        return """{"account":$saved,"accessToken":"access-1","accessExpiresAtMs":$expiresAt}""".toByteArray()
    }

    /** One that its server renews, without access left. */
    private fun renewedSignIn(server: ServerInstance): ByteArray {
        val account = """{"profile":{"id":"user-1","email":""},"subscription":"none","instanceId":"${server.instanceId}"}"""
        val session = """{"key":"${"A".repeat(43)}=","endsAtMs":${System.currentTimeMillis() + 604_800_000L}}"""
        return """{"refreshToken":"ycr_1","account":$account,"session":$session}""".toByteArray()
    }

    /** What the server at [origin] says of itself. */
    private fun discovery(origin: String, session: String?): String = """
        {
          "schemaVersion": 1,
          "instanceId": "$COMPANY_ID",
          "mode": "self-hosted",
          "name": "Company",
          "identityProviders": [{"type":"oidc","issuer":"https://sso.corp.example","start":"/api/auth/oidc/start"}],
          "endpoints": {"account":"$origin","token":"/api/oauth/token","revoke":"/api/oauth/revoke","me":"/api/v1/me"},
          "minimumClientVersion": "0.1.0",
          "modules": ["account"],
          "egress": "internal",
          "recovery": "members-only"
          ${session?.let { ""","session":$it""" }.orEmpty()}
        }
    """.trimIndent()

    /** Begins a sign-in to [server] that Android ends the app behind. Its callback says that it is from [named]. */
    private suspend fun CoroutineScope.leaveInBrowser(manager: InstanceManager, server: ServerInstance, named: String): String {
        val opened = CompletableDeferred<String>()
        val left = launch(Dispatchers.IO) {
            manager.createScope(server).account.signIn {
                opened.complete(it)
                awaitCancellation()
            }
        }
        val state = opened.await().substringAfter("state=").substringBefore('&')
        left.cancel()
        return "${AccountService.DEFAULT_REDIRECT_URI}?code=1&state=$state&iss=" + URLEncoder.encode(named, "UTF-8")
    }

    private fun Socket.answer(body: String, status: Int = 200): String = answer(status) { body }

    /** Reads the one request that comes in on this connection and answers it. Returns its first line. */
    private fun Socket.answer(status: Int = 200, bodyFor: (request: String) -> String): String {
        val input = getInputStream().bufferedReader()
        val headers = generateSequence { input.readLine()?.takeIf { it.isNotEmpty() } }.toList()
        // Closing a connection with something left unread would take the answer back.
        val length = headers.firstNotNullOfOrNull { it.lowercase().removePrefix("content-length:").trim().toIntOrNull() } ?: 0
        repeat(length) { input.read() }
        val body = bodyFor(headers.first())
        val head = listOf(
            "HTTP/1.1 $status Answer",
            "Content-Type: application/json",
            "Content-Length: ${body.toByteArray().size}",
            "Connection: close",
        )
        getOutputStream().write((head.joinToString("\r\n", postfix = "\r\n\r\n") + body).toByteArray())
        return headers.first()
    }

    private fun company(
        policy: InstancePolicyDocument,
        origin: String = "https://yuyu.corp.example",
    ): ServerInstance {
        return ServerInstance(
            key = ServerInstance.deriveCompanyKey(origin, COMPANY_ID),
            instanceId = COMPANY_ID,
            origin = origin,
            mode = InstanceMode.SELF_HOSTED,
            name = "Company",
            discovery = InstanceDiscovery(
                schemaVersion = 1,
                instanceId = COMPANY_ID,
                mode = InstanceMode.SELF_HOSTED,
                name = "Company",
                identityProviders = listOf(
                    InstanceIdentityProvider("oidc", "https://sso.corp.example", "/api/auth/oidc/start"),
                ),
                endpoints = InstanceEndpoints(account = origin),
                minimumClientVersion = "0.1.0",
                modules = listOf("account"),
                egress = InstanceEgress.INTERNAL,
                recovery = InstanceRecoveryPolicy.MEMBERS_ONLY,
                policy = policy,
            ),
        )
    }

    private companion object {
        const val COMPANY_ID = "00000000-0000-4000-8000-000000000001"
        const val MEMBER_ID = "00000000-0000-4000-8000-000000000002"
    }
}
