package com.anzhiyu.yuyucode.android.app

import android.content.Context
import android.content.ContextWrapper
import com.anzhiyu.yuyucode.android.share.PendingBotShare
import com.anzhiyu.yuyucode.android.share.discard
import com.anzhiyu.yuyucode.android.share.promoteToPersistentShareCopy
import com.anzhiyu.yuyucode.android.share.readPrepared
import com.anzhiyu.yuyucode.android.system.AndroidInstanceSecretStoreFactory
import com.anzhiyu.yuyucode.kit.account.AccountStatus
import com.anzhiyu.yuyucode.kit.account.AccountStore
import com.anzhiyu.yuyucode.kit.account.SignedOutReason
import com.anzhiyu.yuyucode.kit.instance.InstanceDiscovery
import com.anzhiyu.yuyucode.kit.instance.InstanceEgress
import com.anzhiyu.yuyucode.kit.instance.InstanceEndpoints
import com.anzhiyu.yuyucode.kit.instance.InstanceIdentityProvider
import com.anzhiyu.yuyucode.kit.instance.InstanceMode
import com.anzhiyu.yuyucode.kit.instance.InstancePolicyDocument
import com.anzhiyu.yuyucode.kit.instance.InstanceRecoveryPolicy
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
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

/** Goes through the real [InstanceManager.createScope], where a server's storage and network rules meet. */
class InstanceManagerTest {
    private val scope = CoroutineScope(SupervisorJob())

    @AfterEach
    fun stop() = scope.cancel()

    /** A device whose folders outlive the app process, as they do across a restart. */
    private class DeviceContext(private val root: File) : ContextWrapper(null) {
        override fun getFilesDir(): File = File(root, "files").apply { mkdirs() }
        override fun getCacheDir(): File = File(root, "cache").apply { mkdirs() }
        override fun getNoBackupFilesDir(): File = File(root, "no_backup").apply { mkdirs() }
    }

    /** Stands in for the Keystore: one secret store per vault name, kept across restarts. */
    private class Vaults(context: Context) : AndroidInstanceSecretStoreFactory(context) {
        val byName = HashMap<String, MemorySecretStore>()

        override fun secretStoreFor(layout: InstanceStorageLayout): SecretStore =
            byName.getOrPut(layout.secureVaultName) { MemorySecretStore() }

        override fun destroyVault(layout: InstanceStorageLayout) {
            byName.remove(layout.secureVaultName)
        }
    }

    private fun startApp(
        context: Context,
        vaults: Vaults,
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
    )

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

            suspend fun dialUnder(policy: InstancePolicyDocument) {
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
                try {
                    withTimeout(10_000) { channel.connectionState.first { it is ConnectionState.Failed } }
                } finally {
                    channel.stop()
                }
            }

            dialUnder(InstancePolicyDocument(allowedRelayOrigins = listOf(relayOrigin)))
            assertTrue(connections.get() > 0, "the allowed relay was never dialed")
            dialUnder(InstancePolicyDocument(allowedRelayOrigins = listOf("https://relay.corp.example")))
            assertEquals(0, connections.get(), "a relay outside the server's list was dialed")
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
        removed.deviceCache.save(CachedLists(savedAt = 1L), "h1")

        manager.registry.remove(removed.instance.key)
        manager.destroyCompanyInstanceStorage(removed.instance.key)
        // A page that is still closing saves once more.
        removed.drafts.save("h1", "s2", SessionDraft(text = "After"))
        removed.deviceCache.save(CachedLists(savedAt = 2L), "h2")
        removed.drafts.flushNow()
        removed.deviceCache.flushNow()

        assertEquals(emptyList<File>(), foldersOf(removed.layout).filter { it.exists() })
    }

    @Test
    fun `only a company sign-in that ran out leaves the account's shares waiting`() {
        val company = company(InstancePolicyDocument())
        val ranOut = AccountStatus.SignedOut(SignedOutReason.EXPIRED)
        assertTrue(isCompanySignInExpired(company, ranOut))
        assertFalse(isCompanySignInExpired(ServerInstance.official(), ranOut))
        assertFalse(isCompanySignInExpired(company, AccountStatus.SignedOut(SignedOutReason.ADMIN)))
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

    private fun signIn(server: ServerInstance): ByteArray {
        val expiresAt = System.currentTimeMillis() + 600_000L
        val profile = """{"id":"user-1","email":"me@corp.example"}"""
        val account = """{"profile":$profile,"subscription":"none","instanceId":"${server.instanceId}"}"""
        return """{"account":$account,"accessToken":"access-1","accessExpiresAtMs":$expiresAt}""".toByteArray()
    }

    private fun company(
        policy: InstancePolicyDocument,
        origin: String = "https://yuyu.corp.example",
    ): ServerInstance {
        val id = "00000000-0000-4000-8000-000000000001"
        return ServerInstance(
            key = ServerInstance.deriveCompanyKey(origin, id),
            instanceId = id,
            origin = origin,
            mode = InstanceMode.SELF_HOSTED,
            name = "Company",
            discovery = InstanceDiscovery(
                schemaVersion = 1,
                instanceId = id,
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
}
