package com.anzhiyu.yuyucode.android.system

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.TaskStatus
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.push.HostAttention
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.TaskAttention
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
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
class TaskNotificationsTest {
    private val app = RuntimeEnvironment.getApplication()
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val notices = YuyuNotificationManager(app)
    private val task = TaskSummary("a", "/project", "Release", "build", "Build")
    private val waiting = TaskAttention(TaskAttention.Kind.NEEDS_YOU, "a", "Release", "Approve Build?")
    private val ended = TaskAttention(TaskAttention.Kind.ENDED, "a", "Release ended", "Build")
    private val posted get() = manager.activeNotifications

    @Before
    fun setup() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun post(
        attention: TaskAttention = waiting,
        host: String = "h",
        choices: NotificationChoices = NotificationChoices(),
        foreground: Boolean = false,
        viewing: Boolean = false,
        current: TaskSummary? = null,
    ) = runBlocking {
        notices.tasks.receive(host, "Studio", attention, { current }, { foreground }, { viewing }) { choices }
    }

    @Test
    fun appliesOnlyTheCorrespondingChoiceAndSuppressesOnlyTheVisibleTask() {
        val answers = NotificationChoices(turnEnded = false, tasks = false)
        val finishes = NotificationChoices(permission = false, tasks = false)
        post(waiting, choices = finishes)
        post(ended, choices = answers)
        post(foreground = true, viewing = true)
        assertTrue(posted.isEmpty())
        post(waiting, choices = answers, foreground = true)
        assertEquals(YuyuNotificationManager.CHANNEL_ATTENTION, posted.single().notification.channelId)
        post(ended, choices = finishes, viewing = true)
        assertEquals(YuyuNotificationManager.CHANNEL_UPDATES, posted.single().notification.channelId)
    }

    @Test
    fun disabledNotificationsAndStaleComputerDoNotPost() = runBlocking {
        notices.tasks.receive("h", "Studio", waiting, { task }, { false }, { false }) { null }
        notices.enabled = false
        notices.tasks.receive("h", "Studio", waiting, { task }, { false }, { false }) {
            error("Disabled notifications must not read preferences")
        }
        assertTrue(posted.isEmpty())
    }

    @Test
    fun aNoticeWaitsForItsOwnTaskThenLeavesWhenAnsweredOrRead() {
        post()
        notices.tasks.onTaskChanged("h", task)
        notices.tasks.onTaskChanged("h", task.copy(id = "b", archivedAt = 1.0))
        notices.tasks.onTaskChanged("other", task.copy(archivedAt = 1.0))
        assertEquals(1, posted.size)
        notices.tasks.onTaskChanged("h", task.copy(needsYou = true))
        assertEquals(1, posted.size)
        notices.tasks.onTaskChanged("h", task.copy(unread = true))
        assertTrue(posted.isEmpty())

        post(ended, current = task)
        assertEquals(1, posted.size)
        notices.tasks.onTaskChanged("h", task.copy(unread = true))
        notices.tasks.onTaskChanged("h", task.copy(needsYou = true))
        assertTrue(posted.isEmpty())

        post(current = task.copy(needsYou = true))
        notices.tasks.onTaskChanged("h", task)
        assertTrue(posted.isEmpty())
    }

    @Test
    fun aReadCancellationWithdrawsTheNoticeInEitherDeliveryOrder() {
        val cancelled = task.copy(status = TaskStatus.CANCELLED, unread = false)
        post(ended, current = cancelled)
        assertTrue(posted.isEmpty())
        post(ended, current = task.copy(status = TaskStatus.RUNNING))
        assertEquals(1, posted.size)
        notices.tasks.onTaskChanged("h", cancelled)
        assertTrue(posted.isEmpty())
        post(ended, current = cancelled.copy(unread = true))
        assertEquals(1, posted.size)
    }

    @Test
    fun aReopenedTaskCanAskBeforeItsNewSummaryArrives() {
        val cancelled = task.copy(status = TaskStatus.CANCELLED, endedAt = 1.0)
        post(waiting, current = cancelled)
        val reopened = task.copy(status = TaskStatus.RUNNING, needsYou = true)
        notices.tasks.onTaskChanged("h", reopened)
        assertEquals(1, posted.size)
        notices.tasks.onTaskChanged("h", reopened.copy(needsYou = false))
        assertTrue(posted.isEmpty())

        post(waiting, current = cancelled)
        notices.tasks.onTaskChanged("h", cancelled.copy(endedAt = 2.0))
        assertTrue(posted.isEmpty())
    }

    @Test
    fun aReopenedTaskCanFinishBeforeItsNewSummaryArrives() {
        val cancelled = task.copy(status = TaskStatus.CANCELLED, endedAt = 1.0)
        for (status in listOf(TaskStatus.DONE, TaskStatus.DROPPED, TaskStatus.CANCELLED)) {
            val notice = requireNotNull(TaskAttention.fromEvent(YuyuJson.parseToJsonElement(
                """{"type":"attention","attention":{"kind":"task-ended","taskId":"a","title":"Release",
                "titleTemplate":{"key":"tasks.${status.rawValue}","params":{"title":"Release"}},"body":"Build"}}""",
            )))
            post(notice, current = cancelled)
            if (status == TaskStatus.CANCELLED) {
                assertTrue(posted.isEmpty())
                continue
            }
            val finished = task.copy(status = status, unread = true, endedAt = 2.0)
            notices.tasks.onTaskChanged("h", finished)
            assertEquals(1, posted.size)
            notices.tasks.onTaskChanged("h", finished.copy(unread = false))
            assertTrue(posted.isEmpty())
        }
    }

    @Test
    fun changesDuringThePreferencesReadCannotResurrectANotice() = runBlocking {
        notices.tasks.receive("h", "Studio", waiting, { task }, { false }, { false }) {
            notices.tasks.onTaskChanged("h", task.copy(needsYou = true))
            notices.tasks.onTaskChanged("h", task)
            NotificationChoices()
        }
        notices.tasks.receive("h", "Studio", ended, { null }, { false }, { false }) {
            notices.tasks.onTaskRemoved("h", "a")
            NotificationChoices()
        }
        assertTrue(posted.isEmpty())
    }

    @Test
    fun archivedDeletedAndUnpairedTasksLeaveEvenAcrossRestarts() {
        post()
        notices.tasks.onTaskChanged("h", task.copy(archivedAt = 1.0))
        assertTrue(posted.isEmpty())
        post()
        notices.tasks.onTaskRemoved("h", "a")
        assertTrue(posted.isEmpty())

        post()
        post(ended.copy(taskId = "b"))
        post(waiting.copy(taskId = "c"))
        post(ended, host = "other")
        val restarted = YuyuNotificationManager(app).tasks
        restarted.reconcileHostTasks("h", mapOf(
            "a" to task,
            "b" to task.copy(id = "b", unread = true, archivedAt = 1.0),
        ))
        assertEquals("task:other:a", posted.single().tag)
        restarted.removeHost("other")
        assertTrue(posted.isEmpty())
    }

    @Test
    fun tapsStayBoundToTheirOwnWorkflowAndLeaveSessionNoticesAlone() {
        notices.showSessionNotification("h", "Studio", "a", "Chat", "Reply", HostAttention.Kind.TURN_ENDED)
        post()
        post(waiting.copy(taskId = "b"))
        post(host = "other")
        post(ended)
        assertEquals(4, posted.size)
        fun tap(host: String, id: String) = posted.single { it.tag == "task:$host:$id" }.let {
            assertEquals(0, it.id)
            val pending = requireNotNull(it.notification.contentIntent)
            val intent = shadowOf(pending).savedIntent
            assertTrue(InternalIntentAuth.verify(app, intent))
            assertNull(intent.data)
            assertEquals(host, intent.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID))
            assertEquals(id, intent.getStringExtra(MainActivity.EXTRA_TASK_ID))
            pending
        }
        assertNotEquals(tap("h", "a"), tap("h", "b"))
        assertNotEquals(tap("h", "a"), tap("other", "a"))
        notices.tasks.removeHost("h")
        notices.tasks.removeHost("other")
        assertNull(posted.single().tag)
    }

    @Test
    fun publicAndRedactedNoticesContainOnlyTheComputerAndNoActions() {
        fun checkHidden(notification: Notification) {
            assertEquals("Studio", notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString())
            assertEquals(YuyuStrings.t("Activity on your computer"), notification.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString())
            assertTrue(notification.actions.isNullOrEmpty())
        }
        post()
        checkHidden(requireNotNull(posted.single().notification.publicVersion))
        assertTrue(posted.single().notification.actions.isNullOrEmpty())
        post(choices = NotificationChoices(details = false))
        checkHidden(posted.single().notification)
        checkHidden(requireNotNull(posted.single().notification.publicVersion))
        notices.showLockScreenDetails = false
        post(ended)
        checkHidden(posted.single().notification)
    }
}
