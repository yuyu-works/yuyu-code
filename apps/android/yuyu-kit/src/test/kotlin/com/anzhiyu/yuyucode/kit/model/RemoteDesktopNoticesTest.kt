package com.anzhiyu.yuyucode.kit.model

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect.CLEAR
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect.KEEP
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect.SHOW
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopNoticeEffect.SHOW_BRIEFLY

class RemoteDesktopNoticesTest {
    @Test
    fun `a cleared notice takes away only the one it belongs to`() {
        assertEquals(CLEAR, remoteDesktopNoticeEffect("uipi_blocked", "uipi_cleared", ""))
        assertEquals(CLEAR, remoteDesktopNoticeEffect("screen_saver_protected", "screen_saver_cleared", ""))
        assertEquals(CLEAR, remoteDesktopNoticeEffect("screen_locked", "screen_unlocked", ""))
        assertEquals(CLEAR, remoteDesktopNoticeEffect("display_waiting", "display_ready", ""))
        assertEquals(KEEP, remoteDesktopNoticeEffect("screen_locked", "display_ready", ""))
        assertEquals(KEEP, remoteDesktopNoticeEffect("from_a_newer_host", "display_ready", ""))
        assertEquals(KEEP, remoteDesktopNoticeEffect("permission_lost", "screen_saver_cleared", ""))
        assertEquals(KEEP, remoteDesktopNoticeEffect(null, "uipi_cleared", ""))
    }

    @Test
    fun `a notice is shown when there are words for it`() {
        assertEquals(SHOW, remoteDesktopNoticeEffect(null, "screen_saver_active", ""))
        assertEquals(SHOW, remoteDesktopNoticeEffect(null, "display_waiting", "Capture is set up again."))
        assertEquals(SHOW, remoteDesktopNoticeEffect(null, "display_asleep", ""))
        assertEquals(SHOW, remoteDesktopNoticeEffect(null, "no_active_display", ""))
        assertEquals(SHOW, remoteDesktopNoticeEffect("from_a_newer_host", "display_waiting", ""))
        assertEquals(CLEAR, remoteDesktopNoticeEffect("display_asleep", "display_ready", ""))
    }

    @Test
    fun aSilentCaptureFailureIsKnownButSilentExtensionsAreIgnored() {
        assertEquals(SHOW, remoteDesktopNoticeEffect(null, "capture_failed", "", hasPicture = true))
        assertEquals(KEEP, remoteDesktopNoticeEffect("capture_failed", "display_waiting", ""))
        assertEquals(KEEP, remoteDesktopNoticeEffect("capture_failed", "future_code", ""))
        assertEquals(KEEP, remoteDesktopNoticeEffect(null, "future_code", "", hasPicture = true))
        assertEquals(CLEAR, remoteDesktopNoticeEffect("capture_failed", "display_ready", ""))
        assertEquals(true, remoteDesktopNoticeEndsWithPicture("capture_failed"))
    }

    @Test
    fun `a picture ends only the wait for one`() {
        assertEquals(true, remoteDesktopNoticeEndsWithPicture("display_waiting"))
        assertEquals(true, remoteDesktopNoticeEndsWithPicture("display_asleep"))
        assertEquals(true, remoteDesktopNoticeEndsWithPicture("screen_locked"))
        for (code in listOf("screen_saver_protected", "permission_lost", "from_a_newer_host", null)) {
            assertEquals(false, remoteDesktopNoticeEndsWithPicture(code))
        }
    }

    @Test
    fun `an unknown notice is shown for a while and never over a known one`() {
        assertEquals(SHOW_BRIEFLY, remoteDesktopNoticeEffect(null, "from_a_newer_host", "Something new."))
        assertEquals(SHOW_BRIEFLY, remoteDesktopNoticeEffect("from_a_newer_host", "another_new_one", "More."))
        assertEquals(KEEP, remoteDesktopNoticeEffect("uipi_blocked", "from_a_newer_host", "Something new."))
        assertEquals(KEEP, remoteDesktopNoticeEffect("display_waiting", "from_a_newer_host", "Something new."))
        assertEquals(KEEP, remoteDesktopNoticeEffect(null, "from_a_newer_host", ""))
    }

    @Test
    fun `display_waiting yields to an existing picture and stronger notices`() {
        assertEquals(KEEP, remoteDesktopNoticeEffect(null, "display_waiting", "", hasPicture = true))
        assertEquals(KEEP, remoteDesktopNoticeEffect("encoder_fallback", "display_waiting", "", hasPicture = true))
        assertEquals(SHOW, remoteDesktopNoticeEffect("encoder_fallback", "display_waiting", "", hasPicture = false))
        assertEquals(KEEP, remoteDesktopNoticeEffect("display_waiting", "encoder_fallback", "", hasPicture = false))
        for (shown in listOf(
            "display_asleep",
            "no_active_display",
            "screen_locked",
            "screen_saver_protected",
            "uipi_blocked",
            "permission_lost",
        )) {
            assertEquals(KEEP, remoteDesktopNoticeEffect(shown, "display_waiting", "", hasPicture = false))
        }
    }
}
