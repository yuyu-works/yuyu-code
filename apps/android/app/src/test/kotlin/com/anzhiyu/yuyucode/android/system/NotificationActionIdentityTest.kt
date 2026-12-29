package com.anzhiyu.yuyucode.android.system

import android.Manifest
import android.app.Application
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import com.anzhiyu.yuyucode.kit.model.QuestionAnswer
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

    private fun actions() = manager.activeNotifications.single().notification.actions.map { requireNotNull(it.actionIntent) }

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

    private fun postPending(body: String, id: String? = null): YuyuNotificationManager.PendingQuestionNotice {
        val attention = HostAttention(HostAttention.Kind.PERMISSION, "chat", "Chat", body, denyRequestId = id)
        val pending = YuyuNotificationManager.PendingQuestionNotice(
            attention, "Studio", "Chat", attention.body, true, null, YuyuNotificationSoundScenario.APPROVAL,
        )
        notices.showApprovalNotification(
            "host", "Studio", "chat", "Chat", attention.body, null,
            denyRequestId = id, pendingQuestion = pending,
        )
        return pending
    }

    @Test
    fun numberedQuestionWithAnIdOffersChoicesAndReplyBeforeLoadingTheRequest() {
        val pending = postPending("Asks: Which color?\n1. Red  2. Blue", "q")
        val buttons = manager.activeNotifications.single().notification.actions
        assertEquals(listOf("Red", "Blue"), buttons.take(2).map { it.title.toString() })
        val intents = actions().map { shadowOf(it).savedIntent }
        assertEquals(
            listOf(
                YuyuNotificationManager.ACTION_QUESTION_CHOICE,
                YuyuNotificationManager.ACTION_QUESTION_CHOICE,
                YuyuNotificationManager.ACTION_QUESTION_REPLY,
            ),
            intents.map { it.action },
        )
        assertTrue(intents.all { it.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID) == "q" })
        assertTrue(requireNotNull(buttons.last().remoteInputs).single().allowFreeFormInput)
        assertEquals(pending, notices.pendingQuestionNotice("host", "chat"))
    }

    @Test
    fun pendingPermissionWithAnIdKeepsDenyAndOpen() {
        postPending("Permission requested", "perm")
        val intents = actions().map { shadowOf(it).savedIntent }
        assertEquals(2, intents.size)
        val (deny, open) = intents
        assertEquals(YuyuNotificationManager.ACTION_DENY, deny.action)
        assertEquals("perm", deny.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
        assertEquals(YuyuNotificationManager.sessionIntent(app, "host", "chat").component, open.component)
    }

    @Test
    fun unresolvedQuestionsStayInTheirOwnSessionUntilTheRequestArrives() {
        val pending = postPending("Which color?")
        assertEquals(pending, notices.pendingQuestionNotice("host", "chat"))
        assertEquals(null, notices.pendingQuestionNotice("host", "other"))
        assertEquals(null, notices.pendingQuestionNotice("other", "chat"))
        assertEquals(YuyuNotificationManager.sessionIntent(app, "host", "chat").component, shadowOf(actions().single()).savedIntent.component)
        val spec = QuestionNotificationSpec("q", listOf(QuestionNotificationOption(0, "Red")))
        notices.showApprovalNotification(
            "host", "Studio", "chat", "Chat", pending.summary, null,
            denyRequestId = "q", questionSpec = spec, silent = true,
        )
        assertEquals(null, notices.pendingQuestionNotice("host", "chat"))
        assertEquals(2, actions().size)
    }

    @Test
    fun aLockedPhoneCanSendBothAChoiceAndTypedReplyWhenDetailsAreEnabled() {
        val spec = QuestionNotificationSpec("q", listOf(QuestionNotificationOption(0, "Red")))
        fun post(appLock: Boolean = false) = notices.showQuestionNotification(
            "host", "Studio", "chat", "Chat", "Which color?", spec, appLockEnabled = appLock,
        )
        val lock = shadowOf(app.getSystemService(KeyguardManager::class.java))
        val saved = NotificationActionReceiver.onQuestionAnswer
        val sent = mutableListOf<QuestionAnswer>()
        try {
            NotificationActionReceiver.onQuestionAnswer = { _, _, _, answer, _ -> sent.add(answer) }
            lock.setIsDeviceLocked(true)
            post()
            val notification = manager.activeNotifications.single().notification
            val lockScreen = requireNotNull(notification.publicVersion)
            assertTrue(lockScreen.actions.isNullOrEmpty())
            assertEquals(
                YuyuNotificationManager.sessionIntent(app, "host", "chat").component,
                shadowOf(requireNotNull(lockScreen.contentIntent)).savedIntent.component,
            )
            assertTrue(notification.actions.none { it.isAuthenticationRequired })
            val (choice, reply) = actions()
            val receiver = NotificationActionReceiver()
            receiver.onReceive(app, shadowOf(choice).savedIntent)
            val typed = Intent(shadowOf(reply).savedIntent)
            val inputs = requireNotNull(notification.actions.last().remoteInputs)
            RemoteInput.addResultsToIntent(inputs, typed, Bundle().apply {
                putCharSequence(YuyuNotificationManager.KEY_QUESTION_REPLY_TEXT, "Green")
            })
            receiver.onReceive(app, typed)
            assertEquals(listOf(QuestionAnswer(0, listOf(0)), QuestionAnswer(0, emptyList(), "Green")), sent)

            post(appLock = true)
            assertEquals(
                YuyuNotificationManager.sessionIntent(app, "host", "chat").component,
                shadowOf(actions().single()).savedIntent.component,
            )
            notices.showLockScreenDetails = false
            post()
            assertTrue(manager.activeNotifications.single().notification.actions.isNullOrEmpty())
        } finally {
            notices.showLockScreenDetails = true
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
