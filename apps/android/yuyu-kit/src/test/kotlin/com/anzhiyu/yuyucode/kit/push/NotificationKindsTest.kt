package com.anzhiyu.yuyucode.kit.push

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.core.jsonObjNullable
import com.anzhiyu.yuyucode.kit.remote.Base64Url
import com.anzhiyu.yuyucode.kit.remote.Relay

class NotificationKindsTest {

    private fun stateJson(choices: JsonObject): JsonObject {
        val keyBytes = ByteArray(PushCrypto.KEY_BYTES) { 7 }
        return jsonObj(
            "choices" to choices,
            "target" to jsonObj(
                "apns" to false,
                "activityStart" to false,
                "activityUpdate" to false,
            ),
            "signedIn" to true,
            "host" to jsonObj(
                "id" to Relay.hostId(keyBytes),
                "key" to Base64Url.encode(keyBytes),
            ),
        )
    }

    @Test
    fun `device choice decodes booleans, treats absent or non-boolean as null, and serializes in updates`() {
        assertNull(NotificationChoices().device)
        assertNull(YuyuJson.decodeFromJsonElement(NotificationChoices.serializer(), jsonObj()).device)
        assertNull(YuyuJson.decodeFromJsonElement(NotificationChoices.serializer(), jsonObjNullable("device" to null)).device)

        for (enabled in listOf(true, false)) {
            val raw = jsonObj("device" to enabled)
            assertEquals(enabled, YuyuJson.decodeFromJsonElement(NotificationChoices.serializer(), raw).device)
            assertEquals(mapOf("device" to enabled), NotificationChoices.parsePartial(raw))
            assertEquals(raw, NotificationsUpdate(device = enabled).toJson()["choices"])
            val parsedState = NotificationsState.fromJson(stateJson(raw))
            assertNotNull(parsedState)
            assertEquals(enabled, parsedState!!.choices.device)
        }

        // Non-boolean values are leniently treated as unreported when decoding NotificationChoices / NotificationsState.
        for (bad in listOf<Any>("true", "false", 1, 0, JsonObject(emptyMap()), JsonArray(emptyList()))) {
            val raw = jsonObj("device" to bad)
            assertNull(YuyuJson.decodeFromJsonElement(NotificationChoices.serializer(), raw).device)
            assertNull(NotificationChoices.parsePartial(raw))
            val parsedState = NotificationsState.fromJson(stateJson(raw))
            assertNotNull(parsedState)
            assertNull(parsedState!!.choices.device)
        }
    }

    @Test
    fun `master switch handles new computer defaults`() {
        val choices = NotificationChoices(
            permission = true,
            turnEnded = true,
            errors = true,
            routines = false,
            device = true,
            subscriptionExpiry = true,
        )

        assertTrue(choices.isMasterAlertOn(subscriptionExpiryVisible = true))
        val remembered = choices.rememberedAlertKindsBeforeMasterOff()
        assertEquals(setOf("permission", "turnEnded", "errors", "subscriptionExpiry", "device"), remembered)

        val offUpdate = choices.masterOffUpdate()
        assertEquals(
            jsonObj(
                "permission" to false,
                "turnEnded" to false,
                "errors" to false,
                "routines" to false,
                "subscriptionExpiry" to false,
                "device" to false,
            ),
            offUpdate.toJson()["choices"],
        )

        val afterOff = choices.applying(offUpdate)
        assertFalse(afterOff.isMasterAlertOn(subscriptionExpiryVisible = true))
        assertEquals(false, afterOff.device)
        assertEquals(false, afterOff.subscriptionExpiry)
        assertNull(afterOff.tasks)
        assertNull(afterOff.planLimits)
        assertNull(afterOff.updates)

        val onUpdate = afterOff.masterOnUpdate(remembered)
        assertEquals(
            jsonObj(
                "permission" to true,
                "turnEnded" to true,
                "errors" to true,
                "subscriptionExpiry" to true,
                "device" to true,
            ),
            onUpdate.toJson()["choices"],
        )
        assertEquals(choices, afterOff.applying(onUpdate))
    }

    @Test
    fun `master switch turns on core defaults when only device and subscriptionExpiry were left on`() {
        val choices = NotificationChoices(
            permission = false,
            turnEnded = false,
            errors = false,
            routines = false,
            device = true,
            subscriptionExpiry = true,
        )

        assertTrue(choices.isMasterAlertOn(subscriptionExpiryVisible = true))
        val remembered = choices.rememberedAlertKindsBeforeMasterOff()
        assertEquals(setOf("subscriptionExpiry", "device"), remembered)

        val offUpdate = choices.masterOffUpdate()
        assertEquals(
            jsonObj(
                "permission" to false,
                "turnEnded" to false,
                "errors" to false,
                "routines" to false,
                "subscriptionExpiry" to false,
                "device" to false,
            ),
            offUpdate.toJson()["choices"],
        )

        val afterOff = choices.applying(offUpdate)
        assertFalse(afterOff.isMasterAlertOn(subscriptionExpiryVisible = true))

        val onUpdate = afterOff.masterOnUpdate(remembered)
        assertEquals(
            jsonObj(
                "permission" to true,
                "turnEnded" to true,
                "errors" to true,
                "subscriptionExpiry" to true,
                "device" to true,
            ),
            onUpdate.toJson()["choices"],
        )
        val afterOn = afterOff.applying(onUpdate)
        assertTrue(afterOn.permission)
        assertTrue(afterOn.turnEnded)
        assertTrue(afterOn.errors)
        assertFalse(afterOn.routines)
        assertEquals(true, afterOn.device)
        assertEquals(true, afterOn.subscriptionExpiry)
    }

    @Test
    fun `master switch hides dormant 0_2_17 subscriptionExpiry from on-state while still turning it off and remembering it`() {
        val onlyDormantExpiry = NotificationChoices(
            permission = false,
            turnEnded = false,
            errors = false,
            routines = false,
            subscriptionExpiry = true,
            device = false,
        )
        assertFalse(onlyDormantExpiry.isMasterAlertOn(subscriptionExpiryVisible = false))
        assertTrue(onlyDormantExpiry.isMasterAlertOn(subscriptionExpiryVisible = true))

        val withVisibleKind = onlyDormantExpiry.copy(permission = true)
        assertTrue(withVisibleKind.isMasterAlertOn(subscriptionExpiryVisible = false))
        val remembered = withVisibleKind.rememberedAlertKindsBeforeMasterOff()
        assertEquals(setOf("permission", "subscriptionExpiry"), remembered)

        val offUpdate = withVisibleKind.masterOffUpdate()
        assertEquals(
            jsonObj(
                "permission" to false,
                "turnEnded" to false,
                "errors" to false,
                "routines" to false,
                "subscriptionExpiry" to false,
                "device" to false,
            ),
            offUpdate.toJson()["choices"],
        )

        val afterOff = withVisibleKind.applying(offUpdate)
        assertEquals(false, afterOff.subscriptionExpiry)
        assertFalse(afterOff.isMasterAlertOn(subscriptionExpiryVisible = false))

        val onUpdate = afterOff.masterOnUpdate(remembered)
        assertEquals(
            jsonObj(
                "permission" to true,
                "subscriptionExpiry" to true,
            ),
            onUpdate.toJson()["choices"],
        )
        assertEquals(withVisibleKind, afterOff.applying(onUpdate))
    }

    @Test
    fun `master switch on older host with only four core kinds sends only core fields`() {
        val choices = NotificationChoices(
            permission = true,
            turnEnded = true,
            errors = true,
            routines = false,
        )

        assertTrue(choices.isMasterAlertOn(subscriptionExpiryVisible = false))
        val remembered = choices.rememberedAlertKindsBeforeMasterOff()
        assertEquals(setOf("permission", "turnEnded", "errors"), remembered)

        val offUpdate = choices.masterOffUpdate()
        assertEquals(
            jsonObj(
                "permission" to false,
                "turnEnded" to false,
                "errors" to false,
                "routines" to false,
            ),
            offUpdate.toJson()["choices"],
        )

        val afterOff = choices.applying(offUpdate)
        assertFalse(afterOff.isMasterAlertOn(subscriptionExpiryVisible = false))

        val onUpdate = afterOff.masterOnUpdate(remembered)
        assertEquals(
            jsonObj(
                "permission" to true,
                "turnEnded" to true,
                "errors" to true,
            ),
            onUpdate.toJson()["choices"],
        )
        assertEquals(choices, afterOff.applying(onUpdate))

        // Turning on with no remembered kinds falls back to permission, turnEnded, and errors only.
        assertEquals(
            jsonObj(
                "permission" to true,
                "turnEnded" to true,
                "errors" to true,
            ),
            afterOff.masterOnUpdate(emptySet()).toJson()["choices"],
        )
    }

    @Test
    fun `master switch turns off and restores planLimits along with other reported kinds`() {
        val choices = NotificationChoices(
            permission = true,
            turnEnded = false,
            errors = true,
            routines = true,
            tasks = true,
            planLimits = true,
            subscriptionExpiry = true,
            updates = false,
            device = true,
        )

        assertTrue(choices.isMasterAlertOn(subscriptionExpiryVisible = true))
        val remembered = choices.rememberedAlertKindsBeforeMasterOff()
        assertEquals(
            setOf("permission", "errors", "routines", "tasks", "planLimits", "subscriptionExpiry", "device"),
            remembered,
        )

        val offUpdate = choices.masterOffUpdate()
        assertEquals(
            jsonObj(
                "permission" to false,
                "turnEnded" to false,
                "errors" to false,
                "routines" to false,
                "tasks" to false,
                "planLimits" to false,
                "subscriptionExpiry" to false,
                "updates" to false,
                "device" to false,
            ),
            offUpdate.toJson()["choices"],
        )

        val afterOff = choices.applying(offUpdate)
        assertFalse(afterOff.isMasterAlertOn(subscriptionExpiryVisible = true))
        assertEquals(false, afterOff.planLimits)
        assertEquals(false, afterOff.tasks)
        assertEquals(false, afterOff.updates)

        val onUpdate = afterOff.masterOnUpdate(remembered)
        assertEquals(
            jsonObj(
                "permission" to true,
                "errors" to true,
                "routines" to true,
                "tasks" to true,
                "planLimits" to true,
                "subscriptionExpiry" to true,
                "device" to true,
            ),
            onUpdate.toJson()["choices"],
        )
        assertEquals(choices, afterOff.applying(onUpdate))

        // If the host stops reporting planLimits later, turning on omits planLimits.
        val downgraded = afterOff.copy(planLimits = null)
        assertEquals(
            jsonObj(
                "permission" to true,
                "errors" to true,
                "routines" to true,
                "tasks" to true,
                "subscriptionExpiry" to true,
                "device" to true,
            ),
            downgraded.masterOnUpdate(remembered).toJson()["choices"],
        )
    }
}
