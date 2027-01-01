package com.anzhiyu.yuyucode.android.testing

import android.os.Looper
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.platform.createLifecycleAwareWindowRecomposer
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import org.robolectric.Shadows.shadowOf

/** Give each Robolectric activity its own Compose frames, on the same clock as its input events. */
internal class ActivityFrames(activity: ComponentActivity, content: @Composable () -> Unit) {
    private val main = shadowOf(Looper.getMainLooper())
    private val frames = BroadcastFrameClock()

    init {
        val parent = activity.window.decorView.createLifecycleAwareWindowRecomposer(
            Dispatchers.Main.immediate + frames, activity.lifecycle,
        )
        activity.setContent(parent, content)
    }

    fun advance(ms: Long) {
        val end = SystemClock.uptimeMillis() + ms
        do {
            val remaining = end - SystemClock.uptimeMillis()
            main.idleFor(remaining.coerceIn(0L, 16L), TimeUnit.MILLISECONDS)
            Snapshot.sendApplyNotifications()
            frames.sendFrame(SystemClock.uptimeMillis() * 1_000_000L)
            main.idle()
        } while (SystemClock.uptimeMillis() < end)
    }
}
