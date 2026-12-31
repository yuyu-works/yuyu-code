package com.anzhiyu.yuyucode.android.app

import android.Manifest
import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationChannelGroup
import android.app.NotificationManager
import com.anzhiyu.yuyucode.android.system.YuyuNotificationManager
import com.anzhiyu.yuyucode.kit.core.jsonObj
import com.anzhiyu.yuyucode.kit.push.NotificationChoices
import com.anzhiyu.yuyucode.kit.push.PushHosts
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.util.ReflectionHelpers

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class SubscriptionNotificationChannelTest {
    private val app = RuntimeEnvironment.getApplication()
    private val system = app.getSystemService(NotificationManager::class.java)
    private val notices = YuyuNotificationManager(app)
    private val host = KnownHost("Studio", ByteArray(32) { 1 }, signingKey = ByteArray(32) { 2 })
    private val paired = PushHosts.fromKnownHosts(listOf(host))
    private var receipts: String? = null
    private val alerts = SubscriptionAlerts(save = { receipts = it.receipts }, update = notices::updateSubscription)

    @Before
    fun setup() {
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        assertTrue(notices.hasPermission())
        assertTrue(system.areNotificationsEnabled())
        alerts.syncLogin(SubscriptionLogin("server", "owner", 1))
    }

    private fun receive(level: String) = runBlocking {
        val key = "7c6e5cc62ff684467c03506d3bfa1951"
        val notice = jsonObj(
            "kind" to "subscription-expiry", "level" to level, "away" to true, "key" to key,
            "title" to "Expiry", "body" to "Check this subscription", "agentId" to "codex",
            "items" to listOf(jsonObj("key" to key, "agentId" to "codex")),
        )
        val event = jsonObj("type" to "attention", "attention" to notice)
        alerts.receive(host.id, event, { NotificationChoices(subscriptionExpiry = true) }) { paired }
    }

    @Test
    fun disabledUpdatesCannotConsumeAnExpiry() {
        val id = YuyuNotificationManager.CHANNEL_UPDATES
        system.createNotificationChannel(NotificationChannel(id, "Updates", NotificationManager.IMPORTANCE_NONE))
        receive("soon")
        assertNull(receipts)
        assertTrue(system.activeNotifications.isEmpty())
    }

    @Test
    fun unblockingTheGroupAllowsTheSameStopEvenWhenSilentAndInDoNotDisturb() {
        val id = YuyuNotificationManager.CHANNEL_ATTENTION
        val plans = NotificationChannelGroup("plans", "Plans")
        // Only the system can block a group.
        ReflectionHelpers.setField(plans, "mBlocked", true)
        system.createNotificationChannelGroup(plans)
        system.createNotificationChannel(NotificationChannel(id, "Attention", NotificationManager.IMPORTANCE_LOW).apply {
            group = plans.id
            setSound(null, null)
        })
        receive("stopped")
        assertNull(receipts)
        assertTrue(system.activeNotifications.isEmpty())

        system.createNotificationChannelGroup(NotificationChannelGroup(plans.id, "Plans"))
        shadowOf(system).setNotificationPolicyAccessGranted(true)
        system.setInterruptionFilter(NotificationManager.INTERRUPTION_FILTER_NONE)
        receive("stopped")
        assertNotNull(receipts)
        assertEquals(id, system.activeNotifications.single().notification.channelId)
    }
}
