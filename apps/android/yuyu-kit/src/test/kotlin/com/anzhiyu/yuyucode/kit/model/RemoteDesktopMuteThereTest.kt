package com.anzhiyu.yuyucode.kit.model

import com.anzhiyu.yuyucode.kit.model.RemoteDesktopHostToViewerControl.AudioMuteState
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMuteThere.Effect
import com.anzhiyu.yuyucode.kit.model.RemoteDesktopMuteThere.Notice
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RemoteDesktopMuteThereTest {
    private val bothCaps = listOf(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY, REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY)

    @Test
    fun `old computer without both capabilities stays hidden and never sends mute`() {
        val capabilityCases = listOf(
            emptyList(),
            listOf(REMOTE_DESKTOP_AUDIO_LISTEN_CAPABILITY),
            listOf(REMOTE_DESKTOP_AUDIO_MUTE_CAPABILITY),
        )
        for (caps in capabilityCases) {
            val mute = RemoteDesktopMuteThere(remembered = true)
            assertEquals(
                Effect.NONE,
                mute.update(viewerId = "v1", capabilities = caps, listening = true, controlling = true, reconnecting = false),
            )
            assertFalse(mute.visible)
            assertFalse(mute.selected)
            assertNull(mute.panelState)
            assertEquals(Effect.NONE, mute.toggle())
            assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
            assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = false)))
            assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.UNSUPPORTED, requested = false)))
            assertTrue(mute.savedPreference)
        }
    }

    @Test
    fun `tap sends once waits for requested reply and deduplicates rapid taps`() {
        val mute = RemoteDesktopMuteThere(remembered = false)
        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = false, controlling = true, reconnecting = false),
        )
        assertFalse(mute.visible)

        // Turning sound on makes the switch appear (unlit) and never auto-sends when not remembered.
        assertEquals(Effect.NONE, mute.setListening(true))
        assertTrue(mute.visible)
        assertFalse(mute.selected)
        assertEquals(false, mute.panelState)

        // First tap sends on=true, stays unlit until host confirms requested=true.
        assertEquals(Effect(send = true), mute.toggle())
        assertTrue(mute.pending)
        assertFalse(mute.selected)
        assertFalse(mute.savedPreference)

        // Rapid taps before reply do not resend.
        assertEquals(Effect.NONE, mute.toggle())
        assertEquals(Effect.NONE, mute.toggle())

        // Stale initial off reply before host processes the tap keeps dedup active.
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.OFF, requested = false)))
        assertTrue(mute.pending)
        assertEquals(Effect.NONE, mute.toggle())

        // Host confirms requested=true -> lights up and remembers choice.
        assertEquals(Effect(save = true), mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertFalse(mute.pending)
        assertTrue(mute.selected)
        assertEquals(true, mute.panelState)
        assertTrue(mute.savedPreference)

        // Second tap sends on=false, clears remembered choice, stays lit until host confirms requested=false.
        assertEquals(Effect(send = false, save = false), mute.toggle())
        assertTrue(mute.pending)
        assertTrue(mute.selected)
        assertFalse(mute.savedPreference)
        assertEquals(Effect.NONE, mute.toggle())

        // Stale on reply does not re-save preference or unlock dedup.
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.pending)
        assertFalse(mute.savedPreference)

        // Host confirms requested=false -> turns off.
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.OFF, requested = false)))
        assertFalse(mute.pending)
        assertFalse(mute.selected)
        assertEquals(false, mute.panelState)
    }

    @Test
    fun `lit state follows requested only and ignores state value`() {
        val mute = RemoteDesktopMuteThere(remembered = false)
        mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false)

        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.OFF, requested = true)))
        assertTrue(mute.selected)

        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = false)))
        assertFalse(mute.selected)
    }

    @Test
    fun `sound off view only and disconnect hide switch and auto send once when eligible again`() {
        val mute = RemoteDesktopMuteThere(remembered = false)
        mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false)
        assertEquals(Effect(send = true), mute.toggle())
        assertEquals(Effect(save = true), mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)

        // 1. Sound off -> hides with selected=false, keeps remembered preference.
        assertEquals(Effect.NONE, mute.setListening(false))
        assertFalse(mute.visible)
        assertFalse(mute.selected)
        assertNull(mute.panelState)
        assertTrue(mute.savedPreference)

        // Sound back on -> auto-sends once, does not light until reply.
        assertEquals(Effect(send = true), mute.setListening(true))
        assertTrue(mute.visible)
        assertFalse(mute.selected)
        assertEquals(Effect.NONE, mute.toggle())
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)

        // 2. View-only (lose control) -> hides with selected=false, keeps remembered preference.
        assertEquals(Effect.NONE, mute.setControlling(false))
        assertFalse(mute.visible)
        assertFalse(mute.selected)
        assertTrue(mute.savedPreference)

        // Regain control -> auto-sends once.
        assertEquals(Effect(send = true), mute.setControlling(true))
        assertFalse(mute.selected)
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)

        // 3. Disconnect + reconnect -> hides during reconnect, auto-sends once on new viewer.
        assertEquals(Effect.NONE, mute.reset())
        assertEquals(Effect.NONE, mute.setListening(false))
        assertFalse(mute.visible)
        assertFalse(mute.selected)
        assertTrue(mute.savedPreference)

        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v2", capabilities = bothCaps, listening = true, controlling = true, reconnecting = true),
        )
        assertFalse(mute.visible)
        assertEquals(Effect(send = true), mute.setReconnecting(false))
        assertTrue(mute.visible)
        assertFalse(mute.selected)
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)
    }

    @Test
    fun `temporary audio interruption hides switch and resumes remembered mute once`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)

        // Phone call / lock screen / voice recording stops audio without changing remembered choice.
        assertEquals(Effect.NONE, mute.setListening(false))
        assertFalse(mute.visible)
        assertFalse(mute.selected)
        assertTrue(mute.savedPreference)

        // Audio resumes -> re-applies mute once.
        assertEquals(Effect(send = true), mute.setListening(true))
        assertEquals(Effect.NONE, mute.setListening(true))
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)
    }

    @Test
    fun `local turns switch off notifies once clears preference and re enabling via local true saves again`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true))
        assertTrue(mute.selected)

        // Host reports someone there changed the sound; consecutive LOCAL,false toasts only once.
        assertEquals(
            Effect(notice = Notice.LOCAL, save = false),
            mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = false)),
        )
        assertTrue(mute.visible)
        assertFalse(mute.selected)
        assertFalse(mute.savedPreference)
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = false)))

        // Sound pause/resume or reconnect stays off while preference is cleared.
        assertEquals(Effect.NONE, mute.setListening(false))
        assertEquals(Effect.NONE, mute.setListening(true))
        assertEquals(Effect.NONE, mute.reset())
        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v2", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        assertFalse(mute.selected)

        // User taps mute on again: host first replies LOCAL,true then ON,true -> lights up, saves, zero extra notices.
        assertEquals(Effect(send = true), mute.toggle())
        assertEquals(Effect(save = true), mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = true)))
        assertTrue(mute.selected)
        assertFalse(mute.pending)
        assertTrue(mute.savedPreference)
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)
        assertTrue(mute.savedPreference)

        // Turning sound off and back on auto-sends once because the re-enabled choice was saved.
        assertEquals(Effect.NONE, mute.setListening(false))
        assertEquals(Effect(send = true), mute.setListening(true))
    }

    @Test
    fun `stale local false before auto mute reply keeps pending and preference intact`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        assertTrue(mute.pending)
        assertFalse(mute.selected)

        // Stale LOCAL,false from earlier host state does not toast, clear pending, or clear preference.
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = false)))
        assertTrue(mute.pending)
        assertTrue(mute.savedPreference)
        assertFalse(mute.selected)

        // Host replies LOCAL,true then ON,true -> settles cleanly without any toast.
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = true)))
        assertFalse(mute.pending)
        assertTrue(mute.selected)
        assertTrue(mute.savedPreference)
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertTrue(mute.selected)
        assertTrue(mute.savedPreference)
    }

    @Test
    fun `local false while view only keeps preference and auto sends on regaining control`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = false, reconnecting = false),
        )
        assertFalse(mute.visible)

        // Receiving LOCAL,false while view-only does not toast, clear preference, or block auto-apply.
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.LOCAL, requested = false)))
        assertTrue(mute.savedPreference)

        // Taking control triggers auto-send once.
        assertEquals(Effect(send = true), mute.setControlling(true))
        assertTrue(mute.visible)
        assertTrue(mute.pending)
    }

    @Test
    fun `unsupported hides switch for rest of connection notifies once and preserves remembered preference`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )

        assertEquals(
            Effect(notice = Notice.UNSUPPORTED),
            mute.onStatus(AudioMuteState(RemoteDesktopMuteState.UNSUPPORTED, requested = false)),
        )
        assertFalse(mute.visible)
        assertFalse(mute.selected)
        assertTrue(mute.savedPreference)
        assertEquals(Effect.NONE, mute.toggle())

        // Duplicate unsupported or sound/control bounce on the same connection stays hidden and silent.
        assertEquals(
            Effect.NONE,
            mute.onStatus(AudioMuteState(RemoteDesktopMuteState.UNSUPPORTED, requested = false)),
        )
        assertEquals(Effect.NONE, mute.setListening(false))
        assertEquals(Effect.NONE, mute.setListening(true))
        assertEquals(Effect.NONE, mute.setControlling(false))
        assertEquals(Effect.NONE, mute.setControlling(true))
        assertFalse(mute.visible)

        // A new connection (new viewerId) clears per-connection unsupported and retries because preference was kept.
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v2", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        assertTrue(mute.visible)
    }

    @Test
    fun `denied notifies once keeps remembered preference and does not auto retry loop`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        assertEquals(
            Effect(notice = Notice.DENIED),
            mute.onStatus(AudioMuteState(RemoteDesktopMuteState.OFF, requested = false, denied = true)),
        )
        assertFalse(mute.selected)
        assertFalse(mute.pending)
        assertTrue(mute.savedPreference)

        // Re-syncing without losing control does not spin in a retry loop.
        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )

        // Explicit manual tap when not remembered also does not save true when denied.
        val fresh = RemoteDesktopMuteThere(remembered = false)
        fresh.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false)
        assertEquals(Effect(send = true), fresh.toggle())
        assertEquals(
            Effect(notice = Notice.DENIED),
            fresh.onStatus(AudioMuteState(RemoteDesktopMuteState.OFF, requested = false, denied = true)),
        )
        assertFalse(fresh.savedPreference)
    }

    @Test
    fun `video only swap does not resend while full reconnect resends once unless host resumed`() {
        val mute = RemoteDesktopMuteThere(remembered = true)
        assertEquals(
            Effect(send = true),
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true))
        assertTrue(mute.selected)

        // Same viewer staying live/listening/controlling (quality change or video-only swap) never resends.
        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
        )
        assertTrue(mute.selected)

        // Full reconnect where host already resumed mute before reconnecting clears -> no redundant resend.
        mute.reset()
        assertEquals(
            Effect.NONE,
            mute.update(viewerId = "v2", capabilities = bothCaps, listening = true, controlling = true, reconnecting = true),
        )
        assertEquals(Effect.NONE, mute.onStatus(AudioMuteState(RemoteDesktopMuteState.ON, requested = true)))
        assertFalse(mute.visible)
        assertEquals(Effect.NONE, mute.setReconnecting(false))
        assertTrue(mute.visible)
        assertTrue(mute.selected)
    }

    @Test
    fun `unsupported hides switch silently when this phone never asked to mute`() {
        for (controlling in listOf(true, false)) {
            for (denied in listOf(false, true)) {
                val mute = RemoteDesktopMuteThere(remembered = false)
                assertEquals(
                    Effect.NONE,
                    mute.update(
                        viewerId = "v1",
                        capabilities = bothCaps,
                        listening = true,
                        controlling = controlling,
                        reconnecting = false,
                    ),
                )
                assertEquals(controlling, mute.visible)

                // Another phone requested mute on the host and triggered unsupported: hide here without toasting.
                assertEquals(
                    Effect.NONE,
                    mute.onStatus(AudioMuteState(RemoteDesktopMuteState.UNSUPPORTED, requested = false, denied = denied)),
                )
                assertFalse(mute.visible)
                assertFalse(mute.selected)
                assertNull(mute.panelState)
                assertFalse(mute.savedPreference)
            }
        }
    }

    @Test
    fun `unsupported notifies once and hides when waiting for manual mute request`() {
        for (denied in listOf(false, true)) {
            val mute = RemoteDesktopMuteThere(remembered = false)
            assertEquals(
                Effect.NONE,
                mute.update(viewerId = "v1", capabilities = bothCaps, listening = true, controlling = true, reconnecting = false),
            )
            assertEquals(Effect(send = true), mute.toggle())
            assertTrue(mute.pending)

            assertEquals(
                Effect(notice = Notice.UNSUPPORTED),
                mute.onStatus(AudioMuteState(RemoteDesktopMuteState.UNSUPPORTED, requested = false, denied = denied)),
            )
            assertFalse(mute.visible)
            assertFalse(mute.selected)
            assertFalse(mute.pending)
            assertFalse(mute.savedPreference)

            // Repeated unsupported in the same connection stays silent.
            assertEquals(
                Effect.NONE,
                mute.onStatus(AudioMuteState(RemoteDesktopMuteState.UNSUPPORTED, requested = false, denied = denied)),
            )
        }
    }
}
