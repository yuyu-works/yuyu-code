package com.anzhiyu.yuyucode.android.app

import android.net.ConnectivityManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.app.NetworkTransitionFilter.Transition
import com.anzhiyu.yuyucode.kit.account.AccountHttpFetcher
import com.anzhiyu.yuyucode.kit.account.AccountHttpResponse
import com.anzhiyu.yuyucode.kit.account.RelayToken
import com.anzhiyu.yuyucode.kit.core.HostChannel
import com.anzhiyu.yuyucode.kit.core.HostEvent
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.remote.AccountHost
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionFailure
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.CryptoPrimitives
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.HostRelay
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.remote.KnownHostStore
import com.anzhiyu.yuyucode.kit.remote.NoiseKeyPair
import com.anzhiyu.yuyucode.kit.remote.Relay
import com.anzhiyu.yuyucode.kit.remote.RelayGroup
import com.anzhiyu.yuyucode.kit.remote.RelayRegionService
import com.anzhiyu.yuyucode.kit.remote.RelayRegions
import com.anzhiyu.yuyucode.kit.remote.SignedRegionList
import java.io.File
import java.nio.file.Files

class RelayColdStartAndNetworkTransitionAppTest {

    @Test
    fun `read ahead foreground eligibility pauses while app lock or privacy cover is active`() {
        assertTrue(readAheadForegroundEligible(inForeground = true, locked = false, obscured = false))
        assertFalse(readAheadForegroundEligible(inForeground = true, locked = true, obscured = false))
        assertFalse(readAheadForegroundEligible(inForeground = true, locked = false, obscured = true))
        assertFalse(readAheadForegroundEligible(inForeground = true, locked = true, obscured = true))
        assertFalse(readAheadForegroundEligible(inForeground = false, locked = false, obscured = false))
        assertFalse(readAheadForegroundEligible(inForeground = false, locked = true, obscured = true))
    }

    @Test
    fun `read ahead network classification maps raw android capabilities and data saver status`() {
        val wifi = readAheadNetworkState(
            hasNotMetered = true,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            networkHandle = 101L,
        )
        assertFalse(wifi?.isExpensive == true)
        assertFalse(wifi?.isConstrained == true)
        assertEquals("101", wifi?.identity)

        val cellular = readAheadNetworkState(
            hasNotMetered = false,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            networkHandle = 102L,
        )
        assertTrue(cellular?.isExpensive == true)
        assertFalse(cellular?.isConstrained == true)

        val roamingUnmeteredFlag = readAheadNetworkState(
            hasNotMetered = true,
            hasNotRoaming = false,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            networkHandle = 103L,
        )
        assertTrue(roamingUnmeteredFlag?.isExpensive == true)
        assertFalse(roamingUnmeteredFlag?.isConstrained == true)

        val roamingWithDataSaver = readAheadNetworkState(
            hasNotMetered = true,
            hasNotRoaming = false,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            networkHandle = 104L,
        )
        assertTrue(roamingWithDataSaver?.isExpensive == true)
        assertTrue(roamingWithDataSaver?.isConstrained == true)

        // Global Data Saver enabled must not block unmetered Wi-Fi.
        val wifiWithDataSaver = readAheadNetworkState(
            hasNotMetered = true,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            networkHandle = 105L,
        )
        assertFalse(wifiWithDataSaver?.isExpensive == true)
        assertFalse(wifiWithDataSaver?.isConstrained == true)

        val cellularEnabled = readAheadNetworkState(
            hasNotMetered = false,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            networkHandle = 106L,
        )
        assertTrue(cellularEnabled?.isExpensive == true)
        assertTrue(cellularEnabled?.isConstrained == true)

        val cellularWhitelisted = readAheadNetworkState(
            hasNotMetered = false,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED,
            networkHandle = 107L,
        )
        assertTrue(cellularWhitelisted?.isExpensive == true)
        assertFalse(cellularWhitelisted?.isConstrained == true)

        val cellularDisabled = readAheadNetworkState(
            hasNotMetered = false,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            networkHandle = 108L,
        )
        assertTrue(cellularDisabled?.isExpensive == true)
        assertFalse(cellularDisabled?.isConstrained == true)

        assertNull(
            readAheadNetworkState(
                hasNotMetered = null,
                hasNotRoaming = true,
                restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
                networkHandle = 109L,
            ),
        )
    }

    @Test
    fun `read ahead network tracker deduplicates identical capabilities and notifies on metering change`() {
        val wifi = readAheadNetworkState(
            hasNotMetered = true,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            networkHandle = 201L,
        )
        val meteredSameHandle = readAheadNetworkState(
            hasNotMetered = false,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED,
            networkHandle = 201L,
        )
        val meteredDataSaver = readAheadNetworkState(
            hasNotMetered = false,
            hasNotRoaming = true,
            restrictBackgroundStatus = ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED,
            networkHandle = 201L,
        )

        // Starting from unknown, 10 identical capability callbacks notify only once.
        val tracker = ReadAheadNetworkTracker()
        val initialActions = List(10) { tracker.onNetworkTransition(wifi, Transition.NONE) }
        assertEquals(1, initialActions.count { it == ReadAheadNetworkTracker.Action.UPDATE_ELIGIBILITY })
        assertEquals(9, initialActions.count { it == ReadAheadNetworkTracker.Action.NONE })
        assertEquals(wifi, tracker.current)

        // Switching from unmetered to metered on the same handle notifies once, then deduplicates.
        assertEquals(
            ReadAheadNetworkTracker.Action.UPDATE_ELIGIBILITY,
            tracker.onNetworkTransition(meteredSameHandle, Transition.NONE),
        )
        repeat(5) {
            assertEquals(
                ReadAheadNetworkTracker.Action.NONE,
                tracker.onNetworkTransition(meteredSameHandle, Transition.NONE),
            )
        }
        assertEquals(meteredSameHandle, tracker.current)

        // Data Saver broadcast notifies only when effective policy changes.
        assertEquals(
            ReadAheadNetworkTracker.Action.UPDATE_ELIGIBILITY,
            tracker.onDataSaverChanged(meteredDataSaver),
        )
        assertEquals(
            ReadAheadNetworkTracker.Action.NONE,
            tracker.onDataSaverChanged(meteredDataSaver),
        )

        // Real network transition always notifies networkChanged even if cost matches.
        assertEquals(
            ReadAheadNetworkTracker.Action.NETWORK_CHANGED,
            tracker.onNetworkTransition(null, Transition.LOST),
        )
        assertNull(tracker.current)
        assertEquals(
            ReadAheadNetworkTracker.Action.NETWORK_CHANGED,
            tracker.onNetworkTransition(wifi, Transition.RECOVERED),
        )
        assertEquals(wifi, tracker.current)

        // Pre-seeded startup state avoids unknown stall and emits zero notifications for noisy Wi-Fi callbacks.
        val seeded = ReadAheadNetworkTracker(wifi)
        assertEquals(wifi, seeded.current)
        repeat(10) {
            assertEquals(
                ReadAheadNetworkTracker.Action.NONE,
                seeded.onNetworkTransition(wifi, Transition.NONE),
            )
        }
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
    fun `NetworkTransitionFilter ignores cold-start registration burst, duplicates, unchanged renewals, and stale onLost`() {
        // Case A: Cold start already online on Wi-Fi (net1 = 101L).
        val filter = NetworkTransitionFilter(
            initialNetworkHandle = 101L,
            initialCellularOnly = false,
            debounceMs = 1_500L,
        )
        // Initial Android registration callbacks must NOT trigger pool eviction / reconnect interruption.
        assertEquals(Transition.NONE, filter.onAvailable(101L, cellularOnly = false, nowMs = 100L).transition)
        assertEquals(Transition.NONE, filter.onCapabilitiesChanged(101L, cellularOnly = false, nowMs = 105L).transition)
        assertEquals(
            Transition.NONE,
            filter.onLinkPropertiesChanged(101L, "wlan0|192.168.1.5|8.8.8.8", cellularOnly = false, nowMs = 110L).transition,
        )
        // Duplicate onAvailable and identical DHCP lease renewal on same network stay silent.
        assertEquals(Transition.NONE, filter.onAvailable(101L, cellularOnly = false, nowMs = 5_000L).transition)
        assertEquals(
            Transition.NONE,
            filter.onLinkPropertiesChanged(101L, "wlan0|192.168.1.5|8.8.8.8", cellularOnly = false, nowMs = 6_000L).transition,
        )

        // Material link change (e.g., VPN / new IP) after debounce fires CHANGED.
        assertEquals(
            Transition.CHANGED,
            filter.onLinkPropertiesChanged(101L, "tun0|10.8.0.2|1.1.1.1", cellularOnly = false, nowMs = 8_000L).transition,
        )

        // Seamless handoff Wi-Fi (101L) -> 5G (202L): onAvailable(202L) fires RECOVERED; stale onLost(101L) is ignored.
        val handoff = filter.onAvailable(202L, cellularOnly = true, nowMs = 12_000L)
        assertEquals(Transition.RECOVERED, handoff.transition)
        assertEquals(true, handoff.cellularOnly)
        assertEquals(Transition.NONE, filter.onLost(101L, nowMs = 12_050L).transition)
        // Baseline LinkProperties for new network 202L does not double-trigger.
        assertEquals(
            Transition.NONE,
            filter.onLinkPropertiesChanged(202L, "rmnet0|10.0.0.2|8.8.8.8", cellularOnly = true, nowMs = 12_100L).transition,
        )

        // True loss of active network 202L -> LOST, then recovery on 303L -> RECOVERED.
        assertEquals(Transition.LOST, filter.onLost(202L, nowMs = 20_000L).transition)
        val recovered = filter.onAvailable(303L, cellularOnly = false, nowMs = 22_000L)
        assertEquals(Transition.RECOVERED, recovered.transition)
        assertEquals(false, recovered.cellularOnly)

        // Case B: Cold start offline (initialNetworkHandle == null) -> first onAvailable MUST fire RECOVERED.
        val offlineStart = NetworkTransitionFilter(
            initialNetworkHandle = null,
            initialCellularOnly = false,
        )
        assertEquals(Transition.RECOVERED, offlineStart.onAvailable(404L, cellularOnly = true, nowMs = 500L).transition)
    }

    @Test
    fun `only the current network can fill in missing capabilities`() {
        val filter = NetworkTransitionFilter(initialNetworkHandle = 1L, initialCellularOnly = true)
        val handoff = filter.onAvailable(2L, cellularOnly = null, nowMs = 100L)
        assertEquals(Transition.RECOVERED, handoff.transition)
        assertNull(handoff.cellularOnly)
        assertTrue(filter.onCapabilitiesChanged(1L, false, 110L).stale)
        assertTrue(filter.onLinkPropertiesChanged(1L, "old", false, 120L).stale)
        assertTrue(filter.onLost(1L, 130L).stale)
        assertNull(filter.onAvailable(2L, null, 140L).cellularOnly)

        val wifi = filter.onCapabilitiesChanged(2L, false, 150L)
        assertFalse(wifi.stale)
        assertEquals(Transition.NONE, wifi.transition)
        assertEquals(false, wifi.cellularOnly)
        assertEquals(wifi, filter.onCapabilitiesChanged(2L, false, 160L))
        assertEquals(wifi, filter.onLinkPropertiesChanged(2L, "new", false, 2_000L))
        assertEquals(Transition.CHANGED, filter.onCapabilitiesChanged(2L, true, 2_010L).transition)
        assertEquals(Transition.LOST, filter.onLost(2L, 2_020L).transition)
        assertTrue(filter.onCapabilitiesChanged(2L, false, 2_030L).stale)
        assertTrue(filter.onLinkPropertiesChanged(2L, "new", false, 2_040L).stale)
    }

    @Test
    fun `learning the initial transport does not signal another handoff`() {
        val filter = NetworkTransitionFilter(initialNetworkHandle = 1L, initialCellularOnly = null)
        assertNull(filter.onAvailable(1L, null, 100L).cellularOnly)
        val cellular = filter.onCapabilitiesChanged(1L, true, 110L)
        assertEquals(Transition.NONE, cellular.transition)
        assertEquals(true, cellular.cellularOnly)
        assertEquals(Transition.RECOVERED, filter.onAvailable(2L, null, 120L).transition)
        val wifi = filter.onLinkPropertiesChanged(2L, "wifi", false, 130L)
        assertEquals(Transition.NONE, wifi.transition)
        assertEquals(false, wifi.cellularOnly)
        assertEquals(wifi, filter.onAvailable(2L, false, 140L))
        assertEquals(wifi, filter.onLinkPropertiesChanged(2L, "wifi", null, 150L))
        assertNull(filter.onCapabilitiesChanged(2L, null, 160L).cellularOnly)
        assertEquals(wifi, filter.onLinkPropertiesChanged(2L, "wifi", false, 2_000L))
    }

    @Test
    fun `queued cellular capabilities cannot resume a trial on another network or on a quick return`() {
        val filter = NetworkTransitionFilter(initialNetworkHandle = 1L, initialCellularOnly = null)
        val cellular = filter.onCapabilitiesChanged(1L, true, 100L)
        val wifi = filter.onAvailable(2L, false, 110L)

        // Only networkChanged should reach the host if the main queue drains now.
        assertEquals(listOf(wifi), listOf(cellular, wifi).mapNotNull(filter::forDelivery))

        // Even the handle and type match again, but the old update is still obsolete.
        val back = filter.onAvailable(1L, true, 120L)
        assertEquals(Transition.RECOVERED, back.transition)
        assertEquals(listOf(back), listOf(cellular, wifi, back).mapNotNull(filter::forDelivery))
    }

    @Test
    fun `loss invalidates queued Wi-Fi without swallowing a later recovery`() {
        val filter = NetworkTransitionFilter(initialNetworkHandle = 1L, initialCellularOnly = null)
        val wifi = filter.onCapabilitiesChanged(1L, false, 100L)
        val lost = filter.onLost(1L, 110L)
        assertEquals(Transition.LOST, lost.transition)
        assertEquals(listOf(lost), listOf(wifi, lost).mapNotNull(filter::forDelivery))
        assertNull(filter.forDelivery(filter.onCapabilitiesChanged(1L, false, 120L)))

        val recovery = filter.onAvailable(1L, false, 130L)
        assertEquals(listOf(recovery), listOf(wifi, lost, recovery).mapNotNull(filter::forDelivery))
    }

    @Test
    fun `same network Wi-Fi fills in a pending handoff and survives duplicate callbacks`() {
        val filter = NetworkTransitionFilter(initialNetworkHandle = 1L, initialCellularOnly = true)
        val handoff = filter.onAvailable(2L, null, 100L)
        val wifi = filter.onCapabilitiesChanged(2L, false, 110L)
        filter.onAvailable(2L, false, 120L)
        filter.onLost(1L, 130L)
        assertEquals(handoff.copy(cellularOnly = false), filter.forDelivery(handoff))
        assertEquals(wifi, filter.forDelivery(wifi))

        val cellular = filter.onCapabilitiesChanged(2L, true, 140L)
        assertEquals(Transition.CHANGED, cellular.transition)
        assertEquals(listOf(cellular), listOf(handoff, wifi, cellular).mapNotNull(filter::forDelivery))

        val unknown = filter.onCapabilitiesChanged(2L, null, 150L)
        val restored = filter.onCapabilitiesChanged(2L, false, 160L)
        assertNull(filter.forDelivery(unknown))
        assertEquals(restored, filter.forDelivery(restored))
    }

    @Test
    fun `OfflineRelayAutoHeal mergeRelay omits main for OFFICIAL-only hosts and heal forwards hasNewRegional`() = runBlocking {
        val dir = Files.createTempDirectory("kettu-heal-groups").toFile()
        try {
            val seed = ByteArray(32) { (0x50 + it).toByte() }
            val pub = CryptoPrimitives.ed25519PublicKey(seed)
            val keys = mapOf("k1" to Base64Url.encode(pub))
            val bareIpOfficial = "https://203.0.113.44:24443"
            val bareIpPin = Base64Url.encode(ByteArray(32) { 0x44 })
            val payloadJson = """{"v":1,"serial":2,"issuedAt":1763200000,"regions":[{"id":"off-1","name":"Official 1","url":"$bareIpOfficial","pin":"$bareIpPin","group":"official","state":"active"},{"id":"main","name":"Main","url":"${Relay.MAIN}","state":"active"}]}"""
            val payload = Base64Url.encode(payloadJson.toByteArray(Charsets.UTF_8))
            val sig = Base64Url.encode(CryptoPrimitives.ed25519Sign(seed, (RelayRegions.CONTEXT + payload).toByteArray(Charsets.UTF_8)))
            val signed = SignedRegionList(key = "k1", payload = payload, signature = sig)

            val hostKey = NoiseKeyPair.generate().publicKey
            val relayId = Relay.hostId(hostKey)
            val officialOnlyExisting = HostRelay(
                id = relayId,
                urls = listOf("https://sg-pro.relay.kettu.sh"),
                groups = listOf(RelayGroup.OFFICIAL),
            )
            val discovered = AccountHost(
                relayId = relayId,
                publicKey = hostKey,
                name = "ProMac",
                platform = "darwin",
                relays = listOf(bareIpOfficial, Relay.MAIN),
            )

            // 1. mergeRelay for OFFICIAL-only host must NOT append Relay.MAIN.
            val (merged, last) = OfflineRelayAutoHeal.mergeRelay(
                existing = officialOnlyExisting,
                discovered = discovered,
                main = Relay.MAIN,
                isOfficialOrigin = { it == bareIpOfficial || Relay.isTrusted(it, Relay.MAIN) },
            )
            assertFalse(Relay.MAIN in merged.urls, "OFFICIAL-only host must not get Relay.MAIN appended: ${merged.urls}")
            assertEquals(bareIpOfficial, last)

            // If discovery only saw Relay.MAIN on an OFFICIAL-only host, neither urls nor lastRelay uses main.
            val (mergedMainOnly, lastMainOnly) = OfflineRelayAutoHeal.mergeRelay(
                existing = officialOnlyExisting,
                discovered = discovered.copy(relays = listOf(Relay.MAIN)),
                main = Relay.MAIN,
            )
            assertTrue(mergedMainOnly.urls.isEmpty())
            assertNull(lastMainOnly)

            // 2. heal() passes hasNewRegional = true on first seed and false on repeated identical seed.
            val store = KnownHostStore(File(dir, "known_hosts.json"))
            val known = KnownHost(name = "ProMac", publicKey = hostKey, relay = officialOnlyExisting)
            store.save(known)
            val service = RelayRegionService(
                main = Relay.MAIN,
                keys = keys,
                file = File(dir, "regions.json"),
                accessToken = { "oauth" },
                exchangeRelayToken = { RelayToken("kr1.tok", System.currentTimeMillis() + 3_600_000L) },
                fetcher = AccountHttpFetcher { req ->
                    when {
                        req.url.endsWith(Relay.INFO_PATH) ->
                            AccountHttpResponse(200, """{"relay":"kettu","features":["relay-tokens","regions"]}""".toByteArray())
                        req.url.endsWith(Relay.REGIONS_PATH) ->
                            AccountHttpResponse(200, Json.encodeToString(JsonObject.serializer(), signed.toJson()).toByteArray())
                        else -> AccountHttpResponse(404, ByteArray(0))
                    }
                },
            )
            try {
                service.setForeground(true)
                service.setActive(true)
                service.measureAll()
                val seenFlags = ArrayList<Boolean>()
                val handle = object : OfflineRelayAutoHeal.ChannelHandle {
                    override val isOnline: Boolean = false
                    override fun healOfflineRelay(relay: HostRelay, lastRelay: String?): Boolean = true
                    override fun healOfflineRelay(relay: HostRelay, lastRelay: String?, hasNewRegional: Boolean): Boolean {
                        seenFlags.add(hasNewRegional)
                        return hasNewRegional
                    }
                }
                OfflineRelayAutoHeal.heal(
                    discovered = listOf(discovered),
                    knownHostStore = store,
                    regions = service,
                    channelFor = { if (it == known.id) handle else null },
                )
                OfflineRelayAutoHeal.heal(
                    discovered = listOf(discovered),
                    knownHostStore = store,
                    regions = service,
                    channelFor = { if (it == known.id) handle else null },
                )
                assertEquals(listOf(true, false), seenFlags)
            } finally {
                service.close()
            }
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `HostModel needsOfflineAutoHeal skips Connecting and Reconnecting and clears retry counters on Online`() = runBlocking {
        val relayId = Relay.hostId(ByteArray(32) { 0x33 })
        val cloudHost = KnownHost(
            name = "CloudMac",
            publicKey = ByteArray(32) { 0x11 },
            relay = HostRelay(id = relayId, urls = listOf(Relay.MAIN)),
        )
        val directOnlyHost = KnownHost(
            name = "LanMac",
            publicKey = ByteArray(32) { 0x22 },
            addresses = listOf(DirectAddress("192.168.1.9", 47821)),
            relay = null,
        )
        val cloudModel = HostModel(
            knownHost = cloudHost,
            channel = FakeHostChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val directModel = HostModel(
            knownHost = directOnlyHost,
            channel = FakeHostChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            // Connecting / Reconnecting / Online must NOT trigger offline auto-heal.
            cloudModel.handleChannelMessage(ChannelMessage.State(ConnectionState.Connecting))
            assertFalse(cloudModel.needsOfflineAutoHeal())
            cloudModel.handleChannelMessage(ChannelMessage.State(ConnectionState.Reconnecting))
            assertFalse(cloudModel.needsOfflineAutoHeal())

            // Recoverable Failed & Offline on a Kettu-relay host DO qualify for auto-heal.
            cloudModel.handleChannelMessage(ChannelMessage.Waiting(attempt = 3, untilEpochMs = 999_000L))
            assertEquals(3, cloudModel.state.value.retryAttempt)
            assertEquals(999_000L, cloudModel.state.value.retryUntilMs)

            cloudModel.handleChannelMessage(
                ChannelMessage.State(
                    ConnectionState.Failed(
                        problem = com.anzhiyu.yuyucode.kit.remote.RelayProblem.UNREACHABLE,
                        failure = ConnectionFailure.RELAY_UNREACHABLE,
                    ),
                ),
            )
            assertTrue(cloudModel.needsOfflineAutoHeal())

            cloudModel.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline(sinceMs = 1_000L)))
            assertTrue(cloudModel.needsOfflineAutoHeal())

            // Non-recoverable / auth / disabled failures do NOT trigger official auto-heal.
            cloudModel.handleChannelMessage(
                ChannelMessage.State(
                    ConnectionState.Failed(problem = com.anzhiyu.yuyucode.kit.remote.RelayProblem.SIGNED_OUT),
                ),
            )
            assertFalse(cloudModel.needsOfflineAutoHeal())

            cloudModel.handleChannelMessage(
                ChannelMessage.State(
                    ConnectionState.Failed(reason = ClosingReason.REMOVED),
                ),
            )
            assertFalse(cloudModel.needsOfflineAutoHeal())

            // Coming back Online clears stale retryAttempt / retryUntilMs.
            cloudModel.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            assertFalse(cloudModel.needsOfflineAutoHeal())
            assertEquals(0, cloudModel.state.value.retryAttempt)
            assertEquals(0L, cloudModel.state.value.retryUntilMs)

            // Direct-only host never triggers official Kettu relay auto-heal even when Offline.
            directModel.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline()))
            assertFalse(directModel.needsOfflineAutoHeal())
        } finally {
            cloudModel.stop()
            directModel.stop()
        }
    }
}
