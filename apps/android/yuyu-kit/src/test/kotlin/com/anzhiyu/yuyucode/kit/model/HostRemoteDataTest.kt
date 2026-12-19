package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Test

class HostRemoteDataTest {
    @Test
    fun disabledForwarding() {
        val status = ModelJson.decodeFromString<UserForwardsStatus>("""{"enabled":false,"activeTunnels":[]}""")
        assertFalse(status.allowed)
    }

    @Test
    fun activeForwarding() {
        val json = """{"enabled":true,"activeTunnels":[{"id":"t1","deviceId":"d","deviceName":"Phone",
            "host":"::1","port":8080,"via":"direct","openedAt":123}]}"""
        val status = ModelJson.decodeFromString<UserForwardsStatus>(json)
        val tunnel = status.activeTunnels.single()
        assertEquals("t1", tunnel.tunnelId)
        assertEquals("::1", tunnel.targetHost)
        assertEquals(8080, tunnel.targetPort)
        val event = ModelJson.parseToJsonElement("""{"type":"forwards.changed","status":$json}""").jsonObject
        assertEquals(HostAdminEvent.ForwardsChanged(status), HostAdminEvent.fromJson(event))
    }

    @Test
    fun listeningPorts() {
        val ports = ModelJson.decodeFromString<List<DiscoveredLoopbackPort>>("""[{"host":"::1","port":8080}]""")
        assertEquals("::1", ports.single().address)
    }

    @Test
    fun customInbox() {
        val json = """{"resolvedDir":"/custom","defaultDir":"/inbox","isCustomDir":true,"freeBytes":5000000000,
            "requireConfirm":false,"minFreeBytes":0,"activeTransfers":0,"recent":[{"transferId":"x",
            "filename":"notes.txt","savedPath":"/custom/notes.txt","sizeBytes":8,"deviceId":"d",
            "deviceName":"Phone","receivedAt":123,"sha256Verified":true}]}"""
        val status = ModelJson.decodeFromString<HostInboxStatus>(json)
        assertEquals("/custom", status.dir)
        assertFalse(status.isDefaultDir)
        assertEquals(5000000000L, status.availableBytes)
        val item = status.recent.single()
        assertEquals("notes.txt", item.fileName)
        assertEquals("d", item.fromDeviceId)
        assertEquals("Phone", item.fromDeviceName)
        assertEquals(123.0, item.completedAt)
        val event = ModelJson.parseToJsonElement("""{"type":"inbox.changed","status":$json}""").jsonObject
        assertEquals(HostAdminEvent.InboxChanged(status), HostAdminEvent.fromJson(event))
    }

    @Test
    fun defaultInboxWithoutSpaceReading() {
        val json = """{"resolvedDir":"/inbox","defaultDir":"/inbox","isCustomDir":false,"freeBytes":null,
            "requireConfirm":true,"minFreeBytes":0,"activeTransfers":0,"recent":[]}"""
        val status = ModelJson.decodeFromString<HostInboxStatus>(json)
        assertEquals(true, status.isDefaultDir)
        assertEquals(null, status.availableBytes)
    }
}
