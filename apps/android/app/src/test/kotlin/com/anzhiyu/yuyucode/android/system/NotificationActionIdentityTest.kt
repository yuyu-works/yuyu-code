package com.anzhiyu.yuyucode.android.system

import android.Manifest
import android.app.Application
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import com.anzhiyu.yuyucode.kit.model.YuyuNotificationSoundScenario
import com.anzhiyu.yuyucode.kit.push.HostAttention
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class NotificationActionIdentityTest {
    private val app = RuntimeEnvironment.getApplication()
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val notices = YuyuNotificationManager(app)

    @Before
    fun setup() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertTrue(notices.hasPermission())
    }

    @After
    fun clear() {
        PendingWidgetApprovalCache.clear()
    }

    private fun requestNotification() = manager.activeNotifications.single { it.tag == null }.notification

    private fun actions() = requestNotification().actions.map { requireNotNull(it.actionIntent) }

    @Test
    fun anApprovalWaitingForUnlockStillNamesTheOriginalRequestAndOption() {
        fun post(request: String, option: String): List<PendingIntent> {
            notices.showApprovalNotification(
                "host", "Studio", "chat", "Chat", "pwd", HostAttention.AllowOnce(request, option),
                requestLoaded = true,
            )
            return actions()
        }
        val (deny, allow) = post("first", "read")
        val (_, changed) = post("first", "write")
        val (nextDeny, nextAllow) = post("second", "read")
        assertNotEquals(deny, nextDeny)
        assertNotEquals(allow, changed)
        assertNotEquals(allow, nextAllow)
        assertEquals("first", shadowOf(deny).savedIntent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
        assertEquals("read", shadowOf(allow).savedIntent.getStringExtra(YuyuNotificationManager.EXTRA_OPTION_ID))
    }

    @Test
    fun replacingAQuestionKeepsAnOutstandingChoiceAndTextReplyOnThatQuestion() {
        fun post(request: String, index: Int): List<PendingIntent> {
            val spec = QuestionNotificationSpec(request, listOf(QuestionNotificationOption(index, "Yes")))
            notices.showQuestionNotification("host", "Studio", "chat", "Chat", "Continue?", spec)
            return actions()
        }
        val (choice, reply) = post("first", 0)
        val (changed, sameReply) = post("first", 1)
        val (nextChoice, nextReply) = post("second", 0)
        assertNotEquals(choice, changed)
        assertNotEquals(choice, nextChoice)
        assertEquals(reply, sameReply)
        assertNotEquals(reply, nextReply)
        assertEquals(0, shadowOf(choice).savedIntent.getIntExtra(YuyuNotificationManager.EXTRA_CHOICE_INDEX, -1))
        assertEquals("first", shadowOf(reply).savedIntent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
    }

    @Test
    fun unresolvedQuestionsStayInTheirOwnSessionUntilTheRequestArrives() {
        val attention = HostAttention(HostAttention.Kind.PERMISSION, "chat", "Chat", "Asks: Which color?", denyRequestId = "q")
        val pending = YuyuNotificationManager.PendingQuestionNotice(
            attention, "Studio", "Chat", attention.body, true, null, YuyuNotificationSoundScenario.APPROVAL,
        )
        notices.showApprovalNotification(
            "host", "Studio", "chat", "Chat", attention.body, null,
            denyRequestId = "q", pendingQuestion = pending,
        )
        assertEquals(pending, notices.pendingQuestionNotice("host", "chat"))
        assertEquals(null, notices.pendingQuestionNotice("host", "other"))
        assertEquals(null, notices.pendingQuestionNotice("other", "chat"))
        assertEquals(YuyuNotificationManager.sessionIntent(app, "host", "chat").component, shadowOf(actions().single()).savedIntent.component)
        val spec = QuestionNotificationSpec("q", listOf(QuestionNotificationOption(0, "Red")))
        notices.showApprovalNotification(
            "host", "Studio", "chat", "Chat", attention.body, null,
            denyRequestId = "q", questionSpec = spec, silent = true,
        )
        assertEquals(null, notices.pendingQuestionNotice("host", "chat"))
        assertEquals(2, actions().size)
    }

    @Test
    fun aQuestionReceivedWhileLockedCanBeAnsweredOnlyAfterUnlock() {
        val spec = QuestionNotificationSpec("q", listOf(QuestionNotificationOption(0, "Red")))
        fun post() = notices.showQuestionNotification("host", "Studio", "chat", "Chat", "Which color?", spec)
        post()
        val tap = shadowOf(actions().first()).savedIntent
        val lock = shadowOf(app.getSystemService(KeyguardManager::class.java))
        val saved = NotificationActionReceiver.onQuestionAnswer
        var sent = 0
        try {
            NotificationActionReceiver.onQuestionAnswer = { _, _, _, _, _ -> sent++ }
            lock.setIsDeviceLocked(true)
            NotificationActionReceiver().onReceive(app, tap)
            assertEquals(0, sent)
            assertEquals(2, manager.activeNotifications.size)
            post()
            val lockScreen = requireNotNull(requestNotification().publicVersion)
            assertTrue(lockScreen.actions.isNullOrEmpty())
            assertEquals(
                YuyuNotificationManager.sessionIntent(app, "host", "chat").component,
                shadowOf(requireNotNull(lockScreen.contentIntent)).savedIntent.component,
            )
            lock.setIsDeviceLocked(false)
            val (choice, reply) = actions()
            assertEquals(YuyuNotificationManager.ACTION_QUESTION_REPLY, shadowOf(reply).savedIntent.action)
            NotificationActionReceiver().onReceive(app, shadowOf(choice).savedIntent)
            assertEquals(1, sent)
        } finally {
            lock.setIsDeviceLocked(false)
            NotificationActionReceiver.onQuestionAnswer = saved
        }
    }

    @Test
    fun liveButtonsWithOneRequestCodeKeepTheirComputerSessionAndTarget() {
        fun tap(host: String, session: String, request: String, option: String) =
            YuyuNotificationManager.quickActionPendingIntent(
                app, YuyuNotificationManager.ACTION_ALLOW_ONCE, host, session, request, option,
                notifId = 90001, requestCode = 90013,
            )
        val first = tap("host", "chat", "a/b", "c")
        assertNotEquals(first, tap("host", "chat", "a", "b/c"))
        assertNotEquals(first, tap("other", "chat", "a/b", "c"))
        assertNotEquals(first, tap("host", "other", "a/b", "c"))
        assertNotEquals(first, tap("host", "chat", "a/b", "d"))
        assertEquals(first, tap("host", "chat", "a/b", "c"))
    }
}
