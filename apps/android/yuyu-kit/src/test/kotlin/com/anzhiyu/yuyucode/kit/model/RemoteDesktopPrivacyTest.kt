package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl.PrivacyChanged
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopPrivacy.State
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopPrivacyTest {
    private val supported = listOf("privacy.screen")
    private val off = RemoteDesktopPrivacy().ready(supported)
    private val covered = off.changed(State.ON, true)
    private val failed = off.changed(State.FAILED, false)

    @Test
    fun firstReady() {
        assertTrue(off.visible && off.enabled && !off.selected && !off.removable)
        assertFalse(off.removalRestricted)
    }

    @Test
    fun nextReadyKeepsReportButCancelsRequest() {
        val restored = covered.press()!!.ready(supported)
        assertEquals(covered, restored)
        assertFalse(restored.removalRestricted)
    }

    @Test
    fun unsupportedReady() {
        val gone = failed.press()!!.ready(emptyList())
        assertEquals(RemoteDesktopPrivacy(), gone)
        assertFalse(gone.removalRestricted)
    }

    @Test
    fun ignoresUnadvertisedChanges() {
        val hidden = RemoteDesktopPrivacy().changed(State.ON, true)
        assertEquals(RemoteDesktopPrivacy(), hidden)
        assertNull(hidden.press())
        assertFalse(hidden.removalRestricted)
    }

    @Test
    fun replySettlesRequestAndPermissionCanChangeAlone() {
        val locked = off.press()!!.changed(State.ON, false)
        assertTrue(locked.selected && !locked.enabled)
        assertEquals(covered, locked.changed(State.ON, true))
        assertTrue(locked.removalRestricted)
        assertFalse(locked.changed(State.ON, true).removalRestricted)
    }

    @Test
    fun coverAndRetryKeepWarningUntilReply() {
        val covering = off.press()!!
        assertTrue(covering.selected && !covering.enabled)
        assertEquals(failed, covering.changed(State.FAILED, false))
        assertTrue(failed.warns && !failed.selected)
        val retry = failed.press()!!
        assertTrue(retry.warns && retry.selected)
        assertFalse(retry.changed(State.ON, true).warns)
        assertFalse(retry.removalRestricted)
        assertFalse(failed.removalRestricted)
    }

    @Test
    fun remove() {
        val removing = covered.press()!!
        assertFalse(removing.selected || removing.enabled)
        assertFalse(removing.removalRestricted)
    }

    @Test
    fun cannotRemove() {
        val locked = off.changed(State.ON, false)
        assertNull(locked.press())
        assertTrue(locked.removalRestricted)
        assertFalse(locked.reconnecting().removalRestricted)
        assertTrue(locked.reconnecting().ready(supported).removalRestricted)
    }

    @Test
    fun noSecondPress() {
        val waiting = off.press()!!
        assertNull(waiting.press())
        assertFalse(waiting.removalRestricted)
    }

    @Test
    fun timeoutThenLateReply() {
        val expired = covered.press()!!.timeout()
        assertEquals(covered, expired)
        assertEquals(off, expired.changed(State.OFF, false))
        assertFalse(expired.removalRestricted)
    }

    @Test
    fun reconnectingKeepsReport() {
        val waiting = failed.press()!!.reconnecting()
        assertTrue(waiting.visible && !waiting.warns && !waiting.selected)
        assertNull(waiting.press())
        assertEquals(failed, waiting.ready(supported))
        assertFalse(waiting.removalRestricted)
    }

    @Test
    fun endForgetsReport() {
        val ended = covered.end()
        assertEquals(RemoteDesktopPrivacy(), ended)
        assertFalse(ended.removalRestricted)
    }

    private fun decode(json: String) = RemoteDesktopHostToViewerControl.fromJson(Json.parseToJsonElement(json).jsonObject)

    @Test
    fun wireAndNoReplayOnAnotherRoute() {
        for (on in listOf(false, true)) {
            val request = RemoteDesktopViewerToHostControl.SessionSetPrivacy(on)
            assertEquals(JsonPrimitive("session.setPrivacy"), request.toJson()["type"])
            assertEquals(JsonPrimitive(on), request.toJson()["on"])
            assertFalse(request.isSetting)
        }
        for (state in State.entries) {
            assertEquals(
                PrivacyChanged(state, true),
                decode("""{"type":"privacy.changed","state":"${state.name.lowercase()}","removable":true}"""),
            )
        }
        assertEquals(PrivacyChanged(State.ON, false), decode("""{"type":"privacy.changed","state":"on"}"""))
        assertEquals(
            PrivacyChanged(State.OFF, false),
            decode("""{"type":"privacy.changed","state":"other","removable":"true"}"""),
        )
        assertEquals(PrivacyChanged(State.OFF, false), decode("""{"type":"privacy.changed","state":true,"removable":1}"""))
        assertNull(decode("""{"type":true}"""))
        val ready = decode("""{"type":"session.ready","viewerId":"v","capabilities":["privacy.screen",1]}""")
        assertEquals(supported, (ready as RemoteDesktopHostToViewerControl.SessionReady).capabilities)
        val invalid = decode("""{"type":"session.ready","viewerId":"v","capabilities":"privacy.screen"}""")
        assertTrue((invalid as RemoteDesktopHostToViewerControl.SessionReady).capabilities.isEmpty())
    }

    @Test
    fun legacyNoticesLeaveOtherWarningsAlone() {
        for (code in listOf("privacy_covered", "privacy_uncovered")) {
            assertEquals(RemoteDesktopNoticeEffect.KEEP, remoteDesktopNoticeEffect(null, code, "warning"))
            assertEquals(RemoteDesktopNoticeEffect.KEEP, remoteDesktopNoticeEffect("permission_lost", code, "warning"))
        }
    }
}
