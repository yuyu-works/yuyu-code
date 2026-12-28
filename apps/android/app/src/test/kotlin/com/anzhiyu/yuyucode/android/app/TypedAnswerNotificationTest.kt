package com.anzhiyu.yuyucode.android.app

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import com.anzhiyu.yuyucode.android.system.InternalIntentAuth
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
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
