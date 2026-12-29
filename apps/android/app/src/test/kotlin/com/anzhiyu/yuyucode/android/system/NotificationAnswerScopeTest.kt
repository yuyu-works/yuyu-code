package com.anzhiyu.yuyucode.android.system

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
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
    fun replacingAQuestionCannotRetargetItsOpenChoiceOrReply() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notices = YuyuNotificationManager(app)
        val manager = requireNotNull(app.getSystemService(NotificationManager::class.java))
        val notificationId = YuyuNotificationManager.sessionNotificationId("host", "session")
        fun show(id: String): android.app.Notification {
            notices.showQuestionNotification(
                "host", "Studio", "session", "Work", "Choose",
                QuestionNotificationSpec(id, listOf(QuestionNotificationOption(0, "Yes"))),
            )
            return manager.activeNotifications.single { it.id == notificationId }.notification
        }
        try {
            val first = show("first")
            val next = show("next")
            assertNotEquals(first.contentIntent, next.contentIntent)
            assertEquals(2, first.actions.size)
            for ((before, after) in first.actions.zip(next.actions)) {
                assertNotEquals(before.actionIntent, after.actionIntent)
                assertEquals("first", shadowOf(before.actionIntent).savedIntent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
            }
        } finally {
            notices.cancelForSession("host", "session")
        }
    }

    @Test
    fun liveApprovalButtonsCannotMoveToAnotherRequestOrComputer() {
        val app = RuntimeEnvironment.getApplication()
        fun button(host: String, request: String, option: String) = YuyuNotificationManager.quickActionPendingIntent(
            app, YuyuNotificationManager.ACTION_ALLOW_ONCE, host, "session", request, option, 123, 456,
        )
        val first = button("host", "first", "once")
        assertNotEquals(first, button("other", "first", "once"))
        assertNotEquals(first, button("host", "next", "once"))
        assertNotEquals(first, button("host", "first", "different"))
        assertEquals("first", shadowOf(first).savedIntent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
    }

    @Test
    fun legacyOngoingNoticeOpensTheSameRequestAsItsButtons() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notices = YuyuNotificationManager(app)
        try {
            notices.showApprovalNotification("host", "Studio", "session", "Work", "Read", null, denyRequestId = "first")
            notices.updateLiveWaiting(1, latestHostId = "host", latestSessionId = "session")
            val manager = requireNotNull(app.getSystemService(NotificationManager::class.java))
            val live = manager.activeNotifications.single { it.isOngoing }
            val open = shadowOf(live.notification.contentIntent).savedIntent
            assertEquals(true, open.getBooleanExtra(LiveUpdatesController.EXTRA_OPEN_OVERVIEW, false))
            assertEquals("first", open.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
        } finally {
            notices.cancelLegacyLiveWaiting()
            notices.cancelForSession("host", "session")
        }
    }

    @Test
    fun failedAnswerNoticeKeepsTheOriginalQuestionAfterAnotherOneArrives() {
        val app = RuntimeEnvironment.getApplication()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val notices = YuyuNotificationManager(app)
        try {
            notices.showAnswerNotSent("host", "session", "Open the question", requestId = "first")
            notices.showApprovalNotification("host", "Studio", "session", "Work", "Read", null, denyRequestId = "next")
            val manager = requireNotNull(app.getSystemService(NotificationManager::class.java))
            val failed = manager.activeNotifications.single { it.tag == "answer:host:session" }
            val open = shadowOf(failed.notification.contentIntent).savedIntent
            assertEquals("first", open.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
        } finally {
            notices.cancelForSession("host", "session")
        }
    }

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
