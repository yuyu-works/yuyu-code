package com.anzhiyu.yuyucode.android.system

import android.Manifest
import android.app.Application
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class NotificationAnswerScopeTest {
    @Test
    fun aConfirmedAnswerClearsOnlyItsOwnFailureNotice() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notices = YuyuNotificationManager(app)
        val manager = androidx.core.app.NotificationManagerCompat.from(app)
        fun failures() = manager.activeNotifications.count { it.tag == "answer:host:session" }
        try {
            notices.showAnswerNotSent("host", "session", "Try again", requestId = "first")
            notices.cancelAnswered("host", "session", "next")
            assertEquals(1, failures())
            notices.showApprovalNotification("host", "Studio", "session", "Work", "Read", null, denyRequestId = "next")
            notices.cancelAnswered("host", "session", "first")
            assertEquals(0, failures())
            assertEquals("next", notices.shownRequestId("host", "session"))
        } finally {
            notices.cancelForSession("host", "session")
        }
    }

    @Test
    fun answeringFromTheShadeWithdrawsOnlyTheMatchingRequest() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notices = YuyuNotificationManager(app)
        val original = NotificationActionReceiver.onQuickAnswer
        var accepted: (() -> Unit)? = null
        try {
            NotificationActionReceiver.onQuickAnswer = { _, _, _, _, _, callback -> accepted = callback }
            fun show(requestId: String) {
                notices.showApprovalNotification("host", "Studio", "session", "Work", "Read", null, denyRequestId = requestId)
            }
            fun tap(requestId: String) {
                val action = Intent(YuyuNotificationManager.ACTION_DENY)
                    .putExtra(YuyuNotificationManager.EXTRA_HOST_ID, "host")
                    .putExtra(YuyuNotificationManager.EXTRA_SESSION_ID, "session")
                    .putExtra(YuyuNotificationManager.EXTRA_REQUEST_ID, requestId)
                NotificationActionReceiver().onReceive(app, action)
            }
            show("first")
            tap("first")
            show("next")
            requireNotNull(accepted).invoke()
            notices.showAnswerNotSent("host", "session", "Open the request")
            assertEquals("next", notices.shownRequestId("host", "session"))
            assertEquals("next", PendingWidgetApprovalCache.get("host", "session")?.requestId)
            tap("next")
            requireNotNull(accepted).invoke()
            assertNull(notices.shownRequestId("host", "session"))
            assertNull(PendingWidgetApprovalCache.get("host", "session"))
        } finally {
            NotificationActionReceiver.onQuickAnswer = original
            notices.cancelForSession("host", "session")
        }
    }
}
