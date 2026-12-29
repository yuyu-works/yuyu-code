package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.theme.YuyuIcon
import com.anzhiyu.yuyucode.android.ui.hosts.describeAccountPairFailure
import com.anzhiyu.yuyucode.android.ui.hosts.describePairingCodeRoute
import com.anzhiyu.yuyucode.android.ui.hosts.pairedDeviceIcon
import com.anzhiyu.yuyucode.android.ui.hosts.pairedDeviceKindLabel
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.remote.AccountPairingFailure
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.ClientInfo
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.HostRelayPreference
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.remote.ListedRegion
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.OwnRelayEndpoint
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RemoteChannel
import java.io.File
import java.nio.file.Files

class ConnectionRelayP0AppTest {

    private val previousLocale = YuyuStrings.currentLocale

    @AfterEach
    fun restoreLocale() {
        YuyuStrings.currentLocale = previousLocale
    }

    private class FakeHostChannel : HostChannel {
        private val _events = MutableSharedFlow<HostEvent>(replay = 0, extraBufferCapacity = 16)
        override val events: Flow<HostEvent> = _events

        override suspend fun request(method: String, params: JsonObject): JsonElement? = when (method) {
            "sessions.list" -> YuyuJson.encodeToJsonElement(emptyList<SessionSummary>())
            "projects.list" -> YuyuJson.encodeToJsonElement(emptyList<Project>())
            "agents.list" -> YuyuJson.encodeToJsonElement(emptyList<AgentStatus>())
            "agents.options" -> YuyuJson.encodeToJsonElement(emptyList<AgentOptions>())
            "tasks.list" -> YuyuJson.encodeToJsonElement(emptyList<TaskSummary>())
            else -> null
        }
    }

    @Test
    fun `HostModel classifies direct-only, own-only, and dual-relay hosts accurately`() = runBlocking {
        val relayId = Relay.hostId(ByteArray(32) { 0x12 })
        val own = OwnRelayEndpoint(url = "https://own.example.com:7443")

        // 1. Direct-only host (relay == null) MUST have usesKettuRelay == false.
        val directHost = KnownHost(
            name = "LanBox",
            publicKey = ByteArray(32) { 1 },
            addresses = listOf(DirectAddress("192.168.1.50", 47821)),
            relay = null,
        )
        val directModel = HostModel(
            knownHost = directHost,
            channel = FakeHostChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertFalse(directModel.state.value.usesKettuRelay)
            assertFalse(directModel.state.value.officialRelayActive)
            assertNull(directModel.state.value.ownRelay)
            assertEquals(HostRelayPreference.FOLLOW, directModel.state.value.relayRoutePreference)
        } finally {
            directModel.stop()
        }

        // 2. Own-only v4 host (urls empty, own present) MUST have usesKettuRelay == false.
        val ownOnlyHost = KnownHost(
            name = "OwnBox",
            publicKey = ByteArray(32) { 2 },
            relay = HostRelay(id = relayId, urls = emptyList(), own = own),
        )
        val ownOnlyModel = HostModel(
            knownHost = ownOnlyHost,
            channel = FakeHostChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertFalse(ownOnlyModel.state.value.usesKettuRelay)
            assertFalse(ownOnlyModel.state.value.officialRelayActive)
            assertEquals(own.url, ownOnlyModel.state.value.ownRelay)
            assertTrue(ownOnlyModel.isOwnRelay)
        } finally {
            ownOnlyModel.stop()
        }

        // 3. Dual-relay host MUST have usesKettuRelay == true and ownRelay set.
        val dualHost = KnownHost(
            name = "DualBox",
            publicKey = ByteArray(32) { 3 },
            relay = HostRelay(id = relayId, urls = listOf(Relay.MAIN), own = own),
            relayRoutePreference = HostRelayPreference.OWN,
        )
        val dualModel = HostModel(
            knownHost = dualHost,
            channel = FakeHostChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            assertTrue(dualModel.state.value.usesKettuRelay)
            assertEquals(own.url, dualModel.state.value.ownRelay)
            assertFalse(dualModel.isOwnRelay)
            assertEquals(HostRelayPreference.OWN, dualModel.state.value.relayRoutePreference)
        } finally {
            dualModel.stop()
        }
    }

    @Test
    fun `OfflineRelayAutoHeal updates offline paired hosts while preserving own relay and skipping online or removed hosts`() = runBlocking {
        val dir = Files.createTempDirectory("kettu-auto-heal-app").toFile()
        val storeFile = File(dir, "known_hosts.json")
        try {
            val store = KnownHostStore(storeFile)
            val offlineKey = NoiseKeyPair.generate().publicKey
            val onlineKey = NoiseKeyPair.generate().publicKey
            val removedKey = NoiseKeyPair.generate().publicKey

            val oldRelayId = Relay.hostId(ByteArray(32) { 1 })
            val newRelayId = Relay.hostId(ByteArray(32) { 2 })
            val own = OwnRelayEndpoint(url = "https://203.0.113.7:7443", pin = Base64Url.encode(ByteArray(32) { 9 }))

            val offlineHost = KnownHost(
                name = "OfflineDual",
                publicKey = offlineKey,
                relay = HostRelay(id = oldRelayId, urls = listOf(Relay.MAIN), own = own),
            )
            val onlineHost = KnownHost(
                name = "OnlineMac",
                publicKey = onlineKey,
                relay = HostRelay(id = oldRelayId, urls = listOf(Relay.MAIN)),
            )
            val removedHost = KnownHost(
                name = "RemovedMac",
                publicKey = removedKey,
                wasRemoved = true,
                relay = HostRelay(id = oldRelayId, urls = listOf(Relay.MAIN)),
            )
            store.save(offlineHost)
            store.save(onlineHost)
            store.save(removedHost)

            val healedCalls = ArrayList<Triple<String, HostRelay, String?>>()
            fun makeHandle(hostId: String, online: Boolean) = object : OfflineRelayAutoHeal.ChannelHandle {
                override val isOnline: Boolean = online
                override fun healOfflineRelay(relay: HostRelay, lastRelay: String?): Boolean {
                    if (online) return false
                    healedCalls.add(Triple(hostId, relay, lastRelay))
                    return true
                }
            }

            val discovered = listOf(
                AccountHost(
                    relayId = newRelayId,
                    publicKey = offlineKey,
                    name = "OfflineDual",
                    platform = "darwin",
                    relays = listOf("https://hk-1.yuyu-code-relay.anzhiyu.com", Relay.MAIN),
                ),
                AccountHost(
                    relayId = newRelayId,
                    publicKey = onlineKey,
                    name = "OnlineMac",
                    platform = "darwin",
                    relays = listOf("https://hk-1.yuyu-code-relay.anzhiyu.com"),
                ),
                AccountHost(
                    relayId = newRelayId,
                    publicKey = removedKey,
                    name = "RemovedMac",
                    platform = "darwin",
                    relays = listOf("https://hk-1.yuyu-code-relay.anzhiyu.com"),
                ),
            )

            val healedIds = OfflineRelayAutoHeal.heal(
                discovered = discovered,
                knownHostStore = store,
                regions = null,
                main = Relay.MAIN,
                channelFor = { id ->
                    when (id) {
                        offlineHost.id -> makeHandle(id, online = false)
                        onlineHost.id -> makeHandle(id, online = true)
                        removedHost.id -> makeHandle(id, online = false)
                        else -> null
                    }
                },
            )

            assertEquals(listOf(offlineHost.id), healedIds)
            assertEquals(1, healedCalls.size)
            val (_, healedRelay, healedLast) = healedCalls.single()
            assertEquals(newRelayId, healedRelay.id)
            assertEquals(listOf("https://hk-1.yuyu-code-relay.anzhiyu.com", Relay.MAIN), healedRelay.urls)
            assertEquals(own, healedRelay.own, "Auto-heal must preserve configured own relay endpoint")
            assertEquals("https://hk-1.yuyu-code-relay.anzhiyu.com", healedLast)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `a rename reply belongs only to the current pairing`() {
        val dir = Files.createTempDirectory("pairing-rename").toFile()
        try {
            val file = File(dir, "hosts.json")
            val store = KnownHostStore(file)
            val host = KnownHost("Computer", ByteArray(32) { 1 })
            store.save(host)
            val channel = RemoteChannel(
                host = host, client = ClientInfo(version = "test"), store = store,
                deviceKey = { error("No connection expected") },
            )
            try {
                channel.computerRenamed("Studio")
                assertEquals("Studio", store.find(host.id)?.name)
            } finally {
                channel.stop()
            }
            store.remove(host.id)
            channel.computerRenamed("Later")
            assertNull(KnownHostStore(file).find(host.id))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `offline discovery updates only computers still paired when it finishes`() = runBlocking {
        val dir = Files.createTempDirectory("pairing-discovery").toFile()
        try {
            val file = File(dir, "hosts.json")
            val store = KnownHostStore(file)
            val host = KnownHost("Computer", ByteArray(32) { 1 })
            store.save(host)
            val discovery = AccountHost(
                relayId = Relay.hostId(host.publicKey), publicKey = host.publicKey,
                name = host.name, platform = "darwin", relays = listOf(Relay.MAIN),
            )
            val healed = OfflineRelayAutoHeal.heal(listOf(discovery), store, regions = null) { id ->
                store.remove(id)
                null
            }
            assertTrue(healed.isEmpty())
            assertNull(KnownHostStore(file).find(host.id))

            store.save(host)
            val current = OfflineRelayAutoHeal.heal(listOf(discovery), store, regions = null) { null }
            assertEquals(listOf(host.id), current)
            assertEquals(discovery.relayId, KnownHostStore(file).find(host.id)?.relay?.id)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `HarmonyOS paired device kind uses phone icon and HarmonyOS label`() {
        YuyuStrings.currentLocale = "en"
        assertEquals(YuyuIcon.Phone, pairedDeviceIcon("harmonyos"))
        assertEquals(YuyuIcon.Phone, pairedDeviceIcon("HarmonyOS"))
        assertEquals(YuyuIcon.Phone, pairedDeviceIcon("ios"))
        assertEquals(YuyuIcon.Phone, pairedDeviceIcon("android"))
        assertEquals(YuyuIcon.Web, pairedDeviceIcon("web"))
        assertEquals(YuyuIcon.Computer, pairedDeviceIcon("desktop"))

        assertEquals("HarmonyOS", pairedDeviceKindLabel("harmonyos"))
        assertEquals("iOS", pairedDeviceKindLabel("ios"))
        assertEquals("Android", pairedDeviceKindLabel("android"))
        assertEquals("Web", pairedDeviceKindLabel("web"))
        assertEquals("Desktop", pairedDeviceKindLabel("desktop"))
    }

    @Test
    fun `describePairingCodeRoute handles v4 dual relay and wrong account message`() {
        YuyuStrings.currentLocale = "en"
        val hostKey = ByteArray(32) { 1 }
        val secret = ByteArray(32) { 2 }
        val relayId = Relay.hostId(ByteArray(32) { 3 })
        val dualRelay = HostRelay(
            id = relayId,
            urls = listOf(Relay.MAIN),
            own = OwnRelayEndpoint(url = "https://relay.example.com:7443"),
        )
        val noLan = PairingCode.create(hostKey, secret, emptyList(), dualRelay)
        val withLan = PairingCode.create(hostKey, secret, listOf(DirectAddress("192.168.1.10", 43210)), dualRelay)

        assertEquals("Yuyu Code relay and relay.example.com:7443", describePairingCodeRoute(noLan))
        assertTrue(describePairingCodeRoute(withLan).contains("relay.example.com:7443"))
        assertEquals(
            "This computer belongs to a different Yuyu Code account.",
            describeAccountPairFailure("Mac Studio", AccountPairingFailure.WRONG_ACCOUNT),
        )
    }

    @Test
    fun `buildAccountDiscoveryEndpoints includes active pinned knownRegions without duplicates and excludes probe or unpinned bare IPs`() {
        val shPin = Base64Url.encode(ByteArray(32) { 0x11 })
        val bjPin = Base64Url.encode(ByteArray(32) { 0x22 })
        val probePin = Base64Url.encode(ByteArray(32) { 0x33 })
        val shRegion = ListedRegion(
            id = "sh-1",
            name = "Shanghai",
            origin = "https://203.0.113.80:24443",
            pin = shPin,
            state = ListedRegion.State.ACTIVE,
        )
        val bjForwarded = ListedRegion(
            id = "bj-1",
            name = "Beijing",
            origin = "https://198.51.100.88:24443",
            pin = bjPin,
            state = ListedRegion.State.ACTIVE,
        )
        val probeRegion = ListedRegion(
            id = "probe-1",
            name = "Probe",
            origin = "https://198.51.100.99:24443",
            pin = probePin,
            state = ListedRegion.State.PROBE,
        )
        val unpinnedBareIp = ListedRegion(
            id = "bad-ip",
            name = "Unpinned",
            origin = "https://198.51.100.55:24443",
            pin = null,
            state = ListedRegion.State.ACTIVE,
        )
        val snapshot = RelayRegionService.Snapshot(
            regions = listOf(shRegion),
            knownRegions = listOf(shRegion, bjForwarded, probeRegion, unpinnedBareIp),
        )

        val endpoints = buildAccountDiscoveryEndpoints(snapshot, Relay.MAIN)
        assertEquals(
            listOf(Relay.MAIN, shRegion.origin, bjForwarded.origin),
            endpoints.map { it.origin },
        )
        assertEquals(shPin, endpoints[1].pin)
        assertEquals(bjPin, endpoints[2].pin)
    }

    @Test
    fun `OfflineRelayAutoHeal mergeRelay does not misclassify known official bare IP as preserved own relay`() {
        val bareIpOfficial = "https://203.0.113.80:24443"
        val hostKey = NoiseKeyPair.generate().publicKey
        val relayId = Relay.hostId(hostKey)
        val legacyBareIpHostRelay = HostRelay(id = relayId, urls = listOf(bareIpOfficial))
        val discovered = AccountHost(
            relayId = relayId,
            publicKey = hostKey,
            name = "BareIpMac",
            platform = "darwin",
            relays = listOf(bareIpOfficial, Relay.MAIN),
        )

        val (merged, last) = OfflineRelayAutoHeal.mergeRelay(
            existing = legacyBareIpHostRelay,
            discovered = discovered,
            main = Relay.MAIN,
            isOfficialOrigin = { it == bareIpOfficial || Relay.isTrusted(it, Relay.MAIN) },
        )
        assertNull(merged.own, "Known official bare-IP URL must never be preserved as an own relay")
        assertEquals(listOf(Relay.MAIN), merged.urls)
        assertEquals(bareIpOfficial, last)
    }
}
