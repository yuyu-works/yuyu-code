package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.content.SharedPreferences
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.DIRECT
import com.anzhiyu.yuyucode.android.ui.remotedesktop.RemoteDesktopTouchMode.TRACKPAD
import java.lang.reflect.Proxy
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopPrefsTest {
    @Test
    fun soundIsOptInAndLocalToEachComputer() {
        val saved = hashMapOf<String, Any?>()
        val first = RemoteDesktopPrefs(settings(saved), tablet = false)
        assertFalse(first.sound("office"))
        first.setSound("office", true)
        val reopened = RemoteDesktopPrefs(settings(saved), tablet = true)
        assertTrue(reopened.sound("office"))
        assertFalse(reopened.sound("home"))
        reopened.setSound("home", true)
        reopened.setSound("office", false)
        assertFalse(first.sound("office"))
        assertTrue(first.sound("home"))
        assertFalse(RemoteDesktopPrefs(settings(hashMapOf()), tablet = false).sound("home"))
    }

    /** Settings that are kept nowhere but in [saved]. */
    private fun settings(saved: MutableMap<String, Any?>): SharedPreferences {
        val loader = javaClass.classLoader
        val editor = Proxy.newProxyInstance(loader, arrayOf(SharedPreferences.Editor::class.java)) { self, method, args ->
            if (method.name == "apply") null else self.also { saved[args[0] as String] = args[1] }
        }
        return Proxy.newProxyInstance(loader, arrayOf(SharedPreferences::class.java)) { _, method, args ->
            if (method.name == "edit") editor else saved[args[0]] ?: args[1]
        } as SharedPreferences
    }

    private fun RemoteDesktopPrefs.drawsPointer(mode: RemoteDesktopTouchMode) = drawsPointer(
        hasPicture = true,
        mode = mode,
        canControl = true,
        mouseKeysShown = mouseKeysShown(mode),
        hostShowsPointer = true,
        pointerInPicture = false,
    )

    @Test
    fun `latency is on until hidden and stays hidden on the next start`() {
        val saved = HashMap<String, Any?>()
        val prefs = RemoteDesktopPrefs(settings(saved), tablet = false)
        assertTrue(prefs.showsLatency)
        prefs.showsLatency = false
        assertFalse(RemoteDesktopPrefs(settings(saved), tablet = true).showsLatency)
    }

    @Test
    fun `touch mode has no mouse until one asks for its keys, and pointer mode always has one`() {
        for (tablet in listOf(false, true)) {
            val saved = HashMap<String, Any?>()
            val prefs = RemoteDesktopPrefs(settings(saved), tablet)
            assertFalse(prefs.mouseKeysShown(DIRECT))
            assertFalse(prefs.drawsPointer(DIRECT))
            assertTrue(prefs.mouseKeysShown(TRACKPAD))
            assertTrue(prefs.drawsPointer(TRACKPAD))

            // Each mode goes by its own choice, also after the next start.
            prefs.setMouseKeysShown(DIRECT, true)
            prefs.setMouseKeysShown(TRACKPAD, false)
            for (now in listOf(prefs, RemoteDesktopPrefs(settings(saved), tablet))) {
                assertTrue(now.mouseKeysShown(DIRECT))
                assertTrue(now.drawsPointer(DIRECT))
                assertFalse(now.mouseKeysShown(TRACKPAD))
                assertTrue(now.drawsPointer(TRACKPAD))
            }
        }
    }

    @Test
    fun `a choice made when both modes shared one stays with pointer mode`() {
        for (shown in listOf(true, false)) {
            val prefs = RemoteDesktopPrefs(settings(hashMapOf("mouse-keys" to shown)), tablet = true)
            assertEquals(shown, prefs.mouseKeysShown(TRACKPAD))
            assertFalse(prefs.mouseKeysShown(DIRECT))
        }
    }
}
