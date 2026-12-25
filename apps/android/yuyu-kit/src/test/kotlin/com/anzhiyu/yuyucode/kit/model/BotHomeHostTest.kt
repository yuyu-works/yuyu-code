package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.core.YuyuJson
import kotlinx.serialization.decodeFromString
import com.anzhiyu.yuyucode.kit.remote.ClosingReason as RemoteClosingReason
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotHomeHostTest {

    private val hostA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    private val hostB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    private val deviceA = "11111111111111111111111111111111"
    private val deviceUnknown = "99999999999999999999999999999999"
    private val botId = "bot-shared-01"

    @Test
    fun `RemoteAccessStatus decodes confirmed twoWayHostId on PairedDevice and extracts links`() {
        val raw = """
            {
              "state": "on",
              "hostName": "Laptop B",
              "systemName": "Laptop B",
              "devices": [
                {
                  "id": "$deviceA",
                  "name": "Studio A",
                  "kind": "desktop",
                  "platform": "macOS 26",
                  "model": "",
                  "addedAt": 1000,
                  "lastConnectedAt": 2000,
                  "twoWayHostId": "$hostA"
                },
                {
                  "id": "22222222222222222222222222222222",
                  "name": "Phone",
                  "kind": "android",
                  "platform": "Android 15",
                  "model": "Pixel",
                  "addedAt": 1000
                }
              ],
              "online": ["$deviceA"],
              "direct": { "state": "off" },
              "relay": { "state": "off" }
            }
        """.trimIndent()
        val status = YuyuJson.decodeFromString<RemoteAccessStatus>(raw)
        assertEquals(2, status.devices.size)
        assertEquals(hostA, status.devices[0].twoWayHostId)
        assertNull(status.devices[1].twoWayHostId)
        assertEquals(mapOf(deviceA to hostA), extractPairedDeviceHostIds(status.devices))
    }

    @Test
    fun `resolveBotHomeHost resolves via two-way pairing, Bot+request, and sibling sessions without hijacking same-ID Bot`() {
        val workRef = BotSessionRef(
            botId = botId,
            role = BotSessionRef.Role.WORK,
            homeHostId = deviceA,
            requestId = "req-a1",
        )
        val workRefNoReq = BotSessionRef(
            botId = botId,
            role = BotSessionRef.Role.WORK,
            homeHostId = deviceA,
        )

        // 1. Same-host work (null/blank homeHostId) resolves to sessionHostId.
        assertEquals(
            hostB,
            resolveBotHomeHost(
                sessionHostId = hostB,
                bot = BotSessionRef(botId = botId, role = BotSessionRef.Role.WORK, homeHostId = null),
                hosts = listOf(
                    BotHomeHostSnapshot(hostId = hostA, botIds = setOf(botId)),
                    BotHomeHostSnapshot(hostId = hostB, botIds = setOf(botId)),
                ),
            ),
        )

        // 2. Two connected hosts with confirmed twoWayHostId on B -> resolves even without requestId,
        //    and even when both hosts own a synced Bot with the same botId.
        val viaPairing = listOf(
            BotHomeHostSnapshot(hostId = hostA, botIds = setOf(botId)),
            BotHomeHostSnapshot(
                hostId = hostB,
                pairedDeviceHostIds = mapOf(deviceA to hostA),
                botIds = setOf(botId),
            ),
        )
        assertEquals(hostA, resolveBotHomeHost(hostB, workRefNoReq, viaPairing))
        assertEquals(hostA, resolveBotHomeHost(hostB, workRef, viaPairing))

        // 3. No twoWayHostId yet -> resolves from A's own Bot + work request, and learns for sibling sessions.
        val viaRequests = listOf(
            BotHomeHostSnapshot(hostId = hostA, botIds = setOf(botId), botRequestIds = setOf("req-a1")),
            BotHomeHostSnapshot(
                hostId = hostB,
                botIds = setOf(botId),
                botRequestIds = setOf("req-b1"),
                workBotRefs = listOf(workRef),
            ),
        )
        assertEquals(hostA, resolveBotHomeHost(hostB, workRef, viaRequests))
        assertEquals(hostA, resolveBotHomeHost(hostB, workRefNoReq, viaRequests))

        // 4. Bot ID alone without pairing or request is never enough.
        assertEquals(
            deviceA,
            resolveBotHomeHost(
                sessionHostId = hostB,
                bot = workRefNoReq,
                hosts = listOf(
                    BotHomeHostSnapshot(hostId = hostA, botIds = setOf(botId)),
                    BotHomeHostSnapshot(hostId = hostB, botIds = setOf(botId)),
                ),
            ),
        )

        // 5. Pairing pointing to a computer not in hosts is not resolved.
        assertEquals(
            deviceA,
            resolveBotHomeHost(
                sessionHostId = hostB,
                bot = workRefNoReq,
                hosts = listOf(
                    BotHomeHostSnapshot(
                        hostId = hostB,
                        pairedDeviceHostIds = mapOf(deviceA to hostA),
                        botIds = setOf(botId),
                    ),
                ),
            ),
        )

        // 6. Unrecognized deviceId stays as-is (never falls back to hostB despite duplicate botId).
        val unknownRef = BotSessionRef(
            botId = botId,
            role = BotSessionRef.Role.WORK,
            homeHostId = deviceUnknown,
            requestId = "req-other",
        )
        assertEquals(deviceUnknown, resolveBotHomeHost(hostB, unknownRef, viaRequests))

        // 7. Moved bot_main chat does not teach device->host mapping.
        val movedMain = BotSessionRef(
            botId = botId,
            role = BotSessionRef.Role.MAIN,
            homeHostId = deviceA,
            requestId = "req-a1",
        )
        assertEquals(
            deviceA,
            resolveBotHomeHost(
                sessionHostId = hostB,
                bot = movedMain,
                hosts = listOf(
                    BotHomeHostSnapshot(hostId = hostA, botIds = setOf(botId), botRequestIds = setOf("req-a1")),
                    BotHomeHostSnapshot(hostId = hostB, botIds = setOf(botId), workBotRefs = listOf(movedMain)),
                ),
            ),
        )
    }

    @Test
    fun `resolveBotHomeHost skips snapshot provider when homeHostId is null or blank`() {
        val failProvider: () -> List<BotHomeHostSnapshot> = {
            throw AssertionError("host snapshots must not be built when homeHostId is empty")
        }
        assertEquals(hostB, resolveBotHomeHost(hostB, null, failProvider))
        assertEquals(
            hostB,
            resolveBotHomeHost(
                hostB,
                BotSessionRef(botId = botId, role = BotSessionRef.Role.WORK, homeHostId = null),
                failProvider,
            ),
        )
        assertEquals(
            hostB,
            resolveBotHomeHost(
                hostB,
                BotSessionRef(botId = botId, role = BotSessionRef.Role.WORK, homeHostId = ""),
                failProvider,
            ),
        )
        assertEquals(
            hostB,
            resolveBotHomeHost(
                hostB,
                BotSessionRef(botId = botId, role = BotSessionRef.Role.WORK, homeHostId = "   "),
                failProvider,
            ),
        )

        var buildCount = 0
        val resolved = resolveBotHomeHost(
            sessionHostId = hostB,
            bot = BotSessionRef(botId = botId, role = BotSessionRef.Role.WORK, homeHostId = deviceA),
        ) {
            buildCount++
            listOf(
                BotHomeHostSnapshot(hostId = hostA, botIds = setOf(botId)),
                BotHomeHostSnapshot(
                    hostId = hostB,
                    pairedDeviceHostIds = mapOf(deviceA to hostA),
                    botIds = setOf(botId),
                ),
            )
        }
        assertEquals(hostA, resolved)
        assertEquals(1, buildCount)
    }

    @Test
    fun `isPairedBotHomeHost excludes removed, rejected, and other-account hosts while keeping offline hosts`() {
        // Connected and ordinary offline/reconnecting reasons remain paired.
        assertTrue(isPairedBotHomeHost(closingReason = null))
        assertTrue(isPairedBotHomeHost(closingReason = RemoteClosingReason.REMOTE_OFF))
        assertTrue(isPairedBotHomeHost(closingReason = RemoteClosingReason.STOPPING))
        assertTrue(isPairedBotHomeHost(closingReason = RemoteClosingReason.UNAVAILABLE))
        assertTrue(isPairedBotHomeHost(closingReason = RemoteClosingReason.UPDATE_HOST))

        // Unpaired / rejected / other-account / persisted wasRemoved are excluded.
        assertFalse(isPairedBotHomeHost(closingReason = RemoteClosingReason.REMOVED))
        assertFalse(isPairedBotHomeHost(closingReason = RemoteClosingReason.REJECTED))
        assertFalse(isPairedBotHomeHost(closingReason = RemoteClosingReason.OTHER_ACCOUNT))
        assertFalse(isPairedBotHomeHost(closingReason = null, wasRemoved = true))
    }
}
