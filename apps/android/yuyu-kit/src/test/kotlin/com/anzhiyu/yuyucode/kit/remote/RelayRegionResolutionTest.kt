package com.anzhiyu.yuyucode.kit.remote

import kotlinx.serialization.decodeFromString
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.RelayReport
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus

/**
 * Verifies relay origin normalization, safe subdomain extraction for bare-IP nodes,
 * Snapshot lookup helpers (including host-forwarded known regions), and host RemoteAccessStatus
 * localized region name deserialization.
 */
class RelayRegionResolutionTest {

    @Test
    fun `normalizeOrigin handles http, https, ws, wss, ports, casing, trailing slashes, and bare IP port`() {
        assertEquals("https://relay.kettu.sh", RelayRegions.normalizeOrigin("https://relay.kettu.sh/"))
        assertEquals("https://relay.kettu.sh", RelayRegions.normalizeOrigin("HTTPS://Relay.Kettu.SH:443/v1/ping"))
        assertEquals("https://relay.kettu.sh", RelayRegions.normalizeOrigin("wss://relay.kettu.sh:443/v1/hosts/abc/connect"))
        assertEquals("http://localhost:8798", RelayRegions.normalizeOrigin("ws://LOCALHOST:8798/"))
        assertEquals("http://localhost", RelayRegions.normalizeOrigin("http://localhost:80/"))
        assertEquals("https://203.0.113.80:24443", RelayRegions.normalizeOrigin("https://203.0.113.80:24443/"))
        assertEquals("https://203.0.113.80:24443", RelayRegions.normalizeOrigin("wss://203.0.113.80:24443/v1"))
        assertEquals("https://203.0.113.80:24443", RelayRegions.normalizeOrigin("203.0.113.80:24443"))
        assertEquals("https://hk.relay.kettu.sh", RelayRegions.normalizeOrigin("hk.relay.kettu.sh"))

        // Plain region IDs must never be misclassified as relay origins.
        assertNull(RelayRegions.normalizeOrigin("main"))
        assertNull(RelayRegions.normalizeOrigin("sh-1"))
        assertNull(RelayRegions.normalizeOrigin("node-sample000002"))
        assertNull(RelayRegions.normalizeOrigin(""))
        assertNull(RelayRegions.normalizeOrigin("   "))
    }

    @Test
    fun `Relay region extraction only returns subdomain prefix for trusted non-IP relays`() {
        assertEquals("hk", Relay.region("https://hk.yuyu-code-relay.anzhiyu.com", Relay.MAIN))
        assertEquals("hk", Relay.region("https://yuyu-code-relay-hk.anzhiyu.com", Relay.MAIN))
        assertNull(Relay.region("https://yuyu-code-relay.anzhiyu.com", Relay.MAIN))
        // Bare IP pinned regional nodes must not produce "203" as a fake region code.
        assertNull(Relay.region("https://203.0.113.80:24443", Relay.MAIN))
        assertNull(Relay.region("https://relay.example.com", Relay.MAIN))
    }

    @Test
    fun `Snapshot resolves regions by normalized origin, region ID, and forwarded knownRegions`() {
        val shanghai = ListedRegion(
            id = "sh-1",
            name = "Shanghai",
            names = mapOf("en" to "Shanghai", "zh-CN" to "上海"),
            origin = "https://203.0.113.80:24443",
            pin = "A1l5acSz3nk-OfVkdXoabfGkc-1e1RuvNnxBpGujxxw",
        )
        val sponsor = ListedRegion(
            id = "node-sample000002",
            name = "Sponsored 2",
            names = mapOf("en" to "Sponsored 2", "zh-CN" to "赞助节点 2"),
            origin = "https://198.51.100.34:24443",
            pin = "B1l5acSz3nk-OfVkdXoabfGkc-1e1RuvNnxBpGujxxw",
        )
        val snapshot = RelayRegionService.Snapshot(
            regions = listOf(shanghai),
            roundTrips = mapOf("https://203.0.113.80:24443" to 28),
            names = mapOf(
                shanghai.origin to shanghai.name,
                sponsor.origin to sponsor.name,
            ),
            localizedNames = mapOf(
                shanghai.origin to shanghai.names,
                sponsor.origin to sponsor.names,
            ),
            knownRegions = listOf(shanghai, sponsor),
        )

        assertEquals("上海", snapshot.localizedNameFor("https://203.0.113.80:24443", "zh-CN"))
        assertEquals("上海", snapshot.localizedNameFor("wss://203.0.113.80:24443/", "zh-Hans"))
        assertEquals("上海", snapshot.localizedNameFor("203.0.113.80:24443", "zh-TW"))
        assertEquals("Shanghai", snapshot.localizedNameFor("HTTPS://203.0.113.80:24443/", "en"))
        assertEquals(28, snapshot.roundTripFor("wss://203.0.113.80:24443/"))
        assertTrue(snapshot.isKnownOrigin("wss://198.51.100.34:24443"))
        assertFalse(snapshot.isKnownOrigin("https://relay.example.com"))

        // Forwarded region outside device's local `regions` list is still found via `knownRegions`.
        assertEquals("赞助节点 2", snapshot.localizedNameById("node-sample000002", "zh-CN"))
        assertEquals("Sponsored 2", snapshot.localizedNameById("NODE-SAMPLE000002", "en"))
        assertEquals("赞助节点 2", snapshot.localizedNameFor("https://198.51.100.34:24443", "zh-CN"))
    }

    @Test
    fun `RemoteAccessStatus deserializes optional localized name fields on relay region entries`() {
        val raw = """
            {
              "state": "on",
              "hostName": "Work Mac",
              "systemName": "macOS",
              "relay": {
                "state": "on",
                "relays": [
                  {
                    "id": "main",
                    "url": "https://relay.kettu.sh",
                    "connection": { "state": "connected" }
                  },
                  {
                    "id": "node-sample000002",
                    "url": "https://203.0.113.80:24443",
                    "name": "Sponsored 2",
                    "names": { "en": "Sponsored 2", "zh-CN": "赞助节点 2" },
                    "connection": { "state": "connected" }
                  }
                ]
              }
            }
        """.trimIndent()
        val parsed = ModelJson.decodeFromString<RemoteAccessStatus>(raw)
        val report = parsed.relay as? RelayReport.On
        assertNotNull(report)
        assertEquals(2, report!!.relays.size)
        assertNull(report.relays[0].name)
        assertTrue(report.relays[0].names.isEmpty())
        assertEquals("Sponsored 2", report.relays[1].name)
        assertEquals(mapOf("en" to "Sponsored 2", "zh-CN" to "赞助节点 2"), report.relays[1].names)
    }
}
