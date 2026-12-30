package com.anzhiyu.yuyucode.android.ui.bots

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BotAvatarPickerCoordinatorTest {

    @Test
    fun `stale slow pick finishing after a newer pick is rejected without overwriting`() {
        val coordinator = BotAvatarPickerCoordinator()

        val slowFirst = coordinator.beginPick()
        assertNotNull(slowFirst)
        assertTrue(coordinator.decoding)
        assertTrue(coordinator.busy)

        val fastSecond = coordinator.beginPick()
        assertNotNull(fastSecond)
        assertTrue(fastSecond!! > slowFirst!!)

        // Newer fast decode finishes first and is accepted.
        assertTrue(coordinator.acceptPick(fastSecond))
        assertFalse(coordinator.decoding)

        // Earlier slow decode finishes later and must be discarded.
        assertFalse(coordinator.acceptPick(slowFirst))
        assertFalse(coordinator.decoding)
    }

    @Test
    fun `double-tapping upload only allows one in-flight request and blocks new picks`() {
        val coordinator = BotAvatarPickerCoordinator()
        var sentCount = 0

        val firstUpload = coordinator.beginUpload()
        assertNotNull(firstUpload)
        sentCount++
        assertTrue(coordinator.uploading)
        assertTrue(coordinator.busy)

        // Second tap while uploading is rejected.
        assertNull(coordinator.beginUpload())
        // Picking a new photo while uploading is also rejected.
        assertNull(coordinator.beginPick())
        assertEquals(1, sentCount)
        assertTrue(coordinator.isUploadCurrent(firstUpload!!))

        // After failure finishes, retry is allowed again.
        coordinator.finishUpload(firstUpload)
        assertFalse(coordinator.uploading)
        assertFalse(coordinator.isUploadCurrent(firstUpload))

        val retryUpload = coordinator.beginUpload()
        assertNotNull(retryUpload)
        assertTrue(coordinator.isUploadCurrent(retryUpload!!))
    }

    @Test
    fun `upload is blocked while decoding and dispose invalidates in-flight work`() {
        val coordinator = BotAvatarPickerCoordinator()
        val pickToken = coordinator.beginPick()!!
        assertNull(coordinator.beginUpload())

        // Disposing while decoding rejects the late decode result and prevents new starts.
        coordinator.dispose()
        assertFalse(coordinator.acceptPick(pickToken))
        assertNull(coordinator.beginPick())
        assertNull(coordinator.beginUpload())

        // Disposing while uploading invalidates the in-flight upload token.
        val second = BotAvatarPickerCoordinator()
        val uploadToken = second.beginUpload()!!
        second.dispose()
        assertFalse(second.isUploadCurrent(uploadToken))
        assertFalse(second.uploading)
    }
}
