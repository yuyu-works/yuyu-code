package com.anzhiyu.yuyucode.android.app

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import com.anzhiyu.yuyucode.android.system.InternalIntentAuth
import com.anzhiyu.yuyucode.android.system.LiveUpdatesController
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.TaskAttention
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import com.anzhiyu.yuyucode.kit.yuyu.BootGate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
class TypedAnswerNotificationTest {
    private val app = RuntimeEnvironment.getApplication()
    private val system = app.getSystemService(NotificationManager::class.java)
    private val notices = YuyuNotificationManager(app)

    private val original = TypedAnswerOwner("server", "a", "public-key", "signing-id")
    private var current: TypedAnswerOwner? = original
    private fun inbox() = TypedAnswerInbox(app.getSharedPreferences("test", Context.MODE_PRIVATE), notices) { current }

    @Before
    fun setup() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertTrue(notices.hasPermission())
    }

    private val host = KnownHost(name = "Studio", publicKey = ByteArray(32) { 1 })
    private val target = AppRoute.Session(SessionRef(host.id, "session"))

    @OptIn(ExperimentalCoroutinesApi::class)
    private fun coldStart(test: (AppModel, () -> Unit) -> Unit) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        try {
            val model = AppModel(app)
            model.knownHostStore.save(host)
            assertEquals(null, model.hostById(host.id))
            try {
                test(model) { dispatcher.scheduler.runCurrent() }
            } finally {
                model.state.value.hosts.forEach { it.stop() }
            }
        } finally {
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }

    private fun saveAnswer(model: AppModel, text: String = "Monday"): String {
        model.typedAnswers.capture(host.id, "session", "request")!!.invoke(TypedAnswer(text))
        val notice = system.activeNotifications.single().notification
        return requireNotNull(notice.extras.getString(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN))
    }

    private fun AppModel.tap(token: String) = openTypedAnswer(host.id, "session", "request", token)

    @Test
    fun coldTapRestoresAnswerWhenPairedComputersLoad() = coldStart { model, load ->
        val token = saveAnswer(model)
        model.tap(token)
        assertEquals(null, model.pendingExternalNav.value)
        model.updateActiveNavigationSnapshot(AppSection.entries.associateWith { emptyList() })
        load()

        val computer = requireNotNull(model.hostById(host.id))
        assertFalse(computer.isOnline)
        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
        val session = computer.sessionModel("session")
        assertEquals("Monday", session.state.value.draft)
        assertTrue(system.activeNotifications.isEmpty())

        session.updateDraft("")
        model.tap(token)
        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
        assertEquals("", session.state.value.draft)
    }

    @Test
    fun lockedTapsWaitForUnlockAndKeepAnExistingDraft() = coldStart { model, load ->
        model.lock.setLockApp(true)
        model.lock.setLockDelaySeconds(0)
        model.lock.onEnterBackground()
        model.lock.onEnterForeground()
        assertTrue(model.lock.locked.value)
        val token = saveAnswer(model)
        model.tap(token)
        model.tap(token)
        load()
        assertEquals(null, model.pendingExternalNav.value)
        val session = requireNotNull(model.hostById(host.id)).sessionModel("session")
        assertEquals("", session.state.value.draft)
        session.updateDraft("Existing")
        model.lock.setLockApp(false)
        load()
        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
        assertEquals("Existing", session.state.value.draft)
        assertEquals(1, system.activeNotifications.size)
        session.updateDraft("")
        model.tap(token)
        assertEquals("Monday", session.state.value.draft)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun restoredPagesKeepTheColdTapUntilComputersLoad() = coldStart { model, load ->
        model.tap(saveAnswer(model))
        model.updateActiveNavigationSnapshot(mapOf(AppSection.Sessions to listOf(AppRoute.Overview)))
        load()

        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
        assertEquals("Monday", requireNotNull(model.hostById(host.id)).sessionModel("session").state.value.draft)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun splashYieldsAtTheBootLimitWithoutDroppingTheTap() = coldStart { model, load ->
        model.tap(saveAnswer(model))
        assertTrue(model.keepSessionNoticeSplash(BootGate.LIMIT_MS - 1))
        assertFalse(model.keepSessionNoticeSplash(BootGate.LIMIT_MS))
        load()

        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
        assertFalse(model.keepSessionNoticeSplash(BootGate.LIMIT_MS + 1))
    }

    @Test
    fun openingAnotherPageSupersedesTheTap() = coldStart { model, load ->
        model.updateActiveNavigationSnapshot(emptyMap())
        model.tap(saveAnswer(model))
        model.updateActiveNavigationSnapshot(mapOf(AppSection.Sessions to listOf(AppRoute.Overview)))
        load()
        assertEquals(null, model.pendingExternalNav.value)
        assertEquals("", requireNotNull(model.hostById(host.id)).sessionModel("session").state.value.draft)
        assertEquals(1, system.activeNotifications.size)
    }

    @Test
    fun unsentNoticeWaitsForItsComputerBeforeShowingTheSession() = coldStart { model, load ->
        model.tap(saveAnswer(model))
        notices.showAnswerNotSent(host.id, "other", "Open the request")
        val notice = system.activeNotifications.single {
            it.notification.flags and Notification.FLAG_AUTO_CANCEL != 0
        }.notification
        val intent = shadowOf(notice.contentIntent).savedIntent
        assertTrue(InternalIntentAuth.verify(app, intent))
        assertFalse(intent.hasExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN))
        model.cancelIncomingLink()
        model.openSessionNotice(
            requireNotNull(intent.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID)),
            requireNotNull(intent.getStringExtra(YuyuNotificationManager.EXTRA_SESSION_ID)),
        )
        val other = AppRoute.Session(SessionRef(host.id, "other"))
        model.updateActiveNavigationSnapshot(mapOf(AppSection.Sessions to listOf(AppRoute.Overview)))
        assertEquals(null, model.pendingExternalNav.value)
        load()
        assertEquals(other, model.pendingExternalNav.value?.stack?.last())
        assertEquals("", requireNotNull(model.hostById(host.id)).sessionModel("session").state.value.draft)
    }

    @Test
    fun workflowNoticesRequireKnownChoicesWhenTheComputerCannotAnswer() = coldStart { model, load ->
        load()
        val computer = requireNotNull(model.hostById(host.id))
        // Keep the paired computer, but make notifications.get fail before any successful read.
        requireNotNull(computer.remote).stop()
        val waiting = TaskAttention(TaskAttention.Kind.NEEDS_YOU, "t", "Release", "Review")
        val ended = waiting.copy(kind = TaskAttention.Kind.ENDED)
        model.onTaskAttention(computer, waiting)
        load()
        assertTrue(system.activeNotifications.isEmpty())
        model.onTaskAttention(computer, ended)
        load()
        assertTrue(system.activeNotifications.isEmpty())

        computer.rememberNotificationChoices(NotificationChoices(permission = false, details = false))
        model.onTaskAttention(computer, waiting)
        load()
        assertTrue(system.activeNotifications.isEmpty())
        model.onTaskAttention(computer, ended)
        load()
        val shown = system.activeNotifications.single().notification
        assertEquals(computer.state.value.name, shown.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString())
    }

    @Test
    fun aLateAnswersNoticeOpensItsOwnRequest() = coldStart { model, load ->
        load()
        model.onRequestGone(requireNotNull(model.hostById(host.id)), "session", "second")
        val notice = system.activeNotifications.single { it.tag == "answer:${host.id}:session" }.notification
        val intent = shadowOf(notice.contentIntent).savedIntent
        assertTrue(intent.getBooleanExtra(LiveUpdatesController.EXTRA_OPEN_OVERVIEW, false))
        val request = requireNotNull(intent.getStringExtra(YuyuNotificationManager.EXTRA_REQUEST_ID))
        assertEquals("second", request)
        model.openInbox(host.id, "request:$request", "session")
        load()
        assertEquals(
            listOf(AppRoute.OverviewDetail(host.id, "request:second", "session")),
            model.pendingExternalNav.value?.stack,
        )
    }

    @Test
    fun limitTapOpensTheSessionEvenWithAPendingApproval() = coldStart { model, load ->
        model.notifications.showApprovalNotification(
            host.id, "Studio", "session", "Session", "Approve?", null, denyRequestId = "request",
        )
        assertEquals("request", model.notifications.shownRequestId(host.id, "session"))
        model.openLimitSession(host.id, "session")
        assertTrue(model.waitingForSessionNotice)
        load()
        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
    }

    @Test
    fun botDeliveryNoticeWaitsForPairedComputersOnColdStart() = coldStart { model, load ->
        model.openExternalBotDelivery(
            hostId = host.id,
            botId = "bot-ops",
            sessionId = "session",
            requestId = "req-1",
        )
        assertTrue(model.waitingForSessionNotice)
        assertEquals(null, model.pendingRoute.value)
        assertEquals(null, model.pendingExternalNav.value)
        load()

        assertFalse(model.waitingForSessionNotice)
        assertEquals(
            AppRoute.BotChat(hostId = host.id, botId = "bot-ops", chatId = "main", focusRequestId = "req-1"),
            model.pendingRoute.value,
        )
    }

    @Test
    fun lockedBotDeliveryNoticeWaitsForUnlockBeforeNavigating() = coldStart { model, load ->
        model.lock.setLockApp(true)
        model.lock.setLockDelaySeconds(0)
        model.lock.onEnterBackground()
        model.lock.onEnterForeground()
        assertTrue(model.lock.locked.value)

        model.openExternalBotDelivery(
            hostId = host.id,
            botId = null,
            sessionId = "session",
            requestId = "req-2",
        )
        load()
        assertTrue(model.waitingForSessionNotice)
        assertEquals(null, model.pendingRoute.value)
        assertEquals(null, model.pendingExternalNav.value)

        model.lock.setLockApp(false)
        load()
        assertFalse(model.waitingForSessionNotice)
        assertEquals(target, model.pendingExternalNav.value?.stack?.last())
    }

    @Test
    fun removedComputerEndsTheWaitAndWithdrawsItsNotice() = coldStart { model, load ->
        model.tap(saveAnswer(model))
        model.knownHostStore.remove(host.id)
        load()
        assertFalse(model.waitingForSessionNotice)
        assertTrue(model.state.value.toast != null)
        assertEquals(null, model.pendingExternalNav.value)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun clearingTheAnswerWhileLoadingWithdrawsTheNotice() = coldStart { model, load ->
        val token = saveAnswer(model)
        model.tap(token)
        model.typedAnswers.dismiss(token)
        load()
        assertFalse(model.waitingForSessionNotice)
        assertTrue(model.state.value.toast != null)
        assertEquals(null, model.pendingExternalNav.value)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun aClearedAnswerCannotConsumeItsReplacement() = coldStart { model, load ->
        val token = saveAnswer(model)
        model.tap(token)
        model.typedAnswers.dismiss(token)
        val replacement = saveAnswer(model, "Tuesday")
        load()
        assertFalse(model.waitingForSessionNotice)
        assertTrue(model.state.value.toast != null)
        assertEquals(null, model.pendingExternalNav.value)
        val session = requireNotNull(model.hostById(host.id)).sessionModel("session")
        assertEquals("", session.state.value.draft)
        model.tap(replacement)
        assertEquals("Tuesday", session.state.value.draft)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun anotherAccountsComputerCannotReceiveThePendingAnswer() = coldStart { model, load ->
        model.tap(saveAnswer(model))
        model.knownHostStore.save(host.copy(accountId = "other"))
        load()
        assertFalse(model.waitingForSessionNotice)
        assertTrue(model.state.value.toast != null)
        assertEquals(null, model.pendingExternalNav.value)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun unownedAnswerCannotExposeTextOrOpenAComposer() {
        notices.showTypedAnswerUnused(SavedAnswer("id", "host", "session", "request", TypedAnswer("private reply")))
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun startupWithdrawsOnlyTheLegacyReply() {
        notices.ensureChannels()
        val builder = NotificationCompat.Builder(app, YuyuNotificationManager.CHANNEL_ATTENTION)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setStyle(NotificationCompat.BigTextStyle().bigText("private reply"))
        system.notify(1, builder.setAutoCancel(false).build())
        system.notify(2, builder.setAutoCancel(true).build())
        inbox().sync()
        assertEquals(listOf(2), system.activeNotifications.map { it.id })
    }

    @Test
    fun switchWithdrawsTextAndOnlyTheOriginalOwnerCanRecoverIt() {
        val answers = inbox()
        answers.capture("host", "session", "request")!!.invoke(TypedAnswer("private reply"))
        val notification = system.activeNotifications.single().notification
        assertTrue(notification.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString().contains("private reply"))
        val intent = shadowOf(notification.contentIntent).savedIntent
        assertTrue(InternalIntentAuth.verify(app, intent))
        assertFalse(intent.hasExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER))
        val token = requireNotNull(intent.getStringExtra(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN))
        val visits = mutableListOf<String>()
        fun open(id: String, fill: Boolean = true) {
            inbox().open("host", "session", "request", id) { visits.add(it); fill }
        }
        for (next in listOf(
            original.copy(accountId = "b"), original.copy(accountId = null), original.copy(instanceKey = "other"),
            original.copy(publicKey = "new"), original.copy(signingId = "new"), null,
        )) {
            current = next
            open(token)
            answers.sync()
            assertTrue(system.activeNotifications.isEmpty())
            open(token)
        }
        current = original
        inbox().sync()
        open("private reply")
        assertTrue(visits.isEmpty())
        open(token, fill = false)
        assertEquals(1, system.activeNotifications.size)
        open(token)
        open(token)
        inbox().sync()
        assertEquals(listOf("private reply", "private reply"), visits)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun explicitLocalOwnerCanDismissAnAnswerWithoutAHostModel() {
        current = original.copy(accountId = null, signingId = null)
        val answers = inbox()
        answers.capture("host", "session", "request")!!.invoke(TypedAnswer("local reply"))
        val notification = system.activeNotifications.single().notification
        val token = requireNotNull(notification.extras.getString(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN))
        current = original
        answers.sync()
        assertTrue(system.activeNotifications.isEmpty())
        current = original.copy(accountId = null, signingId = null)
        inbox().sync()
        assertEquals(1, system.activeNotifications.size)
        system.cancelAll()
        inbox().dismiss(token)
        inbox().sync()
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun aLateFailureBelongsToTheAccountThatStartedTheReply() {
        val answers = inbox()
        val fail = answers.capture("host", "session", "request")!!
        current = original.copy(accountId = "b")
        fail(TypedAnswer("first reply"))
        answers.sync()
        assertTrue(system.activeNotifications.isEmpty())
        answers.capture("host", "session", "request")!!.invoke(TypedAnswer("second reply"))
        val newer = system.activeNotifications.single().notification
        val token = newer.extras.getString(YuyuNotificationManager.EXTRA_TYPED_ANSWER_TOKEN)!!
        current = original
        answers.sync()
        answers.open("host", "session", "request", token) { error("wrong account") }
        val restored = system.activeNotifications.single().notification
        assertTrue(restored.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString().contains("first reply"))
        assertFalse(restored.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString().contains("second reply"))
    }
}
