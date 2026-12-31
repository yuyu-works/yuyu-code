package com.anzhiyu.yuyucode.android.system

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import com.anzhiyu.yuyucode.android.app.MainActivity
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.push.AgentAttention
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
class AgentNotificationsTest {
    private val app = RuntimeEnvironment.getApplication()
    private val manager = app.getSystemService(NotificationManager::class.java)
    private val notices = YuyuNotificationManager(app)
    private val limit = AgentAttention.fromEvent(YuyuJson.parseToJsonElement(
        """{"type":"attention","attention":{"kind":"plan-limit","level":"reached","agentId":"a",
        "key":"a:5h","usedPercent":100,"title":"Limit","body":"Details"}}""",
    )) as AgentAttention.PlanLimit
    private val paused = AgentAttention.RoutinePaused("a", "Paused", "Details")
    private val limitsOnly = NotificationChoices(planLimits = true, errors = false, turnEnded = false)

    @Before
    fun setup() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun tap(tag: String): Intent {
        val posted = manager.activeNotifications.single { it.tag == tag }
        assertEquals(0, posted.id)
        val intent = shadowOf(requireNotNull(posted.notification.contentIntent)).savedIntent
        assertTrue(InternalIntentAuth.verify(app, intent))
        assertNull(intent.data)
        return intent
    }

    @Test
    fun separateOptInsOpenTheComputersUsageAndRoutines() {
        notices.showAgentNotification("h", "Studio", limit, NotificationChoices())
        notices.showAgentNotification("h", "Studio", limit, NotificationChoices(planLimits = false, routines = true))
        notices.showAgentNotification("h", "Studio", paused, limitsOnly)
        assertTrue(manager.activeNotifications.isEmpty())

        notices.showAgentNotification("h", "Studio", limit, limitsOnly)
        val routinesOnly = NotificationChoices(routines = true, errors = false)
        notices.showAgentNotification("h", "Studio", paused, routinesOnly)
        notices.showAgentNotification("h", "Studio", paused.copy(title = "Still paused"), routinesOnly)
        assertEquals(2, manager.activeNotifications.size)
        val usage = tap("limit:h:a:5h")
        assertEquals("h", usage.getStringExtra(MainActivity.EXTRA_OPEN_USAGE_HOST_ID))
        assertTrue(usage.getBooleanExtra(MainActivity.EXTRA_USAGE_QUOTA, false))
        val routines = tap("routine-paused:h:a")
        assertEquals("h", routines.getStringExtra(MainActivity.EXTRA_OPEN_ROUTINES_HOST_ID))
        val notice = manager.activeNotifications.single { it.tag == routines.action }.notification
        assertEquals("Still paused", notice.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString())
    }

    @Test
    fun mutedSessionsDoNotAnnounceTheirLimitResetButAccountAlertsStillWork() {
        val choices = limitsOnly.copy(muted = listOf("s"))
        notices.showAgentNotification("h", "Studio", limit.copy(sessionId = "s", level = "reset"), choices)
        assertTrue(manager.activeNotifications.isEmpty())
        notices.showAgentNotification("h", "Studio", limit, choices)
        assertTrue(tap("limit:h:a:5h").getBooleanExtra(MainActivity.EXTRA_USAGE_QUOTA, false))
    }

    @Test
    fun removingAComputerWithdrawsOnlyItsAgentNotices() {
        val choices = limitsOnly.copy(routines = true)
        for (host in listOf("h", "h2")) {
            notices.showAgentNotification(host, "Studio", limit, choices)
            notices.showAgentNotification(host, "Studio", paused, choices)
        }
        YuyuNotificationManager(app).removeHost("h")
        assertEquals(setOf("limit:h2:a:5h", "routine-paused:h2:a"), manager.activeNotifications.map { it.tag }.toSet())
    }

    @Test
    fun theLatestLimitInEachWindowOpensItsOwnSessionOrUsage() {
        notices.showAgentNotification("h", "Studio", limit, limitsOnly)
        val original = tap("limit:h:a:5h")
        notices.showAgentNotification("h", "Studio", limit.copy(sessionId = "s"), limitsOnly)
        notices.showAgentNotification("h", "Studio", limit.copy(key = "a:week"), limitsOnly)
        assertEquals(2, manager.activeNotifications.size)
        val session = tap("limit:h:a:5h")
        assertFalse(original.filterEquals(session))
        assertEquals("h", session.getStringExtra(YuyuNotificationManager.EXTRA_HOST_ID))
        assertEquals("s", session.getStringExtra(YuyuNotificationManager.EXTRA_SESSION_ID))
        assertTrue(session.getBooleanExtra(MainActivity.EXTRA_OPEN_LIMIT_SESSION, false))
        assertFalse(session.hasExtra(MainActivity.EXTRA_OPEN_USAGE_HOST_ID))
        val changed = Intent(session).putExtra(MainActivity.EXTRA_OPEN_LIMIT_SESSION, false)
        assertFalse(InternalIntentAuth.verify(app, changed))
        assertEquals("h", tap("limit:h:a:week").getStringExtra(MainActivity.EXTRA_OPEN_USAGE_HOST_ID))

        notices.showAgentNotification("h", "Studio", limit.copy(level = "reset"), limitsOnly)
        val usage = tap("limit:h:a:5h")
        assertFalse(usage.hasExtra(YuyuNotificationManager.EXTRA_SESSION_ID))
        assertEquals("h", usage.getStringExtra(MainActivity.EXTRA_OPEN_USAGE_HOST_ID))
    }
}
