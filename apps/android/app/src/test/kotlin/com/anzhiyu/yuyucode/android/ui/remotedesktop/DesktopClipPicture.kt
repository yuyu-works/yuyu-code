package com.anzhiyu.yuyucode.android.ui.remotedesktop

import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.activity.compose.setContent
import androidx.compose.animation.core.FloatExponentialDecaySpec
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.fragment.app.FragmentActivity
import com.anzhiyu.yuyucode.kit.model.StickyModifierState
import com.anzhiyu.yuyucode.kit.model.TrackpadViewportState
import java.util.concurrent.TimeUnit
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf

/** Dispatch touches to the picture with the same input object that forwards keys to the mux. */
internal class DesktopClipPicture(
    input: RemoteDesktopInput,
    sticky: () -> StickyModifierState,
    setSticky: (StickyModifierState) -> Unit,
) : AutoCloseable {
    private val owner = Robolectric.buildActivity(FragmentActivity::class.java).setup()
    private val activity = owner.get()
    private var origin = Offset.Zero
    private var view = TrackpadViewportState()

    init {
        activity.setContent {
            val scope = rememberCoroutineScope()
            val scroll = remember { RemoteDesktopScroll(FloatExponentialDecaySpec()) }
            Box(Modifier.fillMaxSize().onGloballyPositioned { origin = it.positionInWindow() }
                .pointerInput(input) {
                    detectRemoteDesktopGestures(
                        scope, input, scroll, { RemoteDesktopTouchMode.DIRECT }, { true }, { 2f },
                        { view }, { view = it }, { VideoCanvasRect(0f, 0f, 200f, 200f) },
                        { null }, { false }, { sticky().activeModifiers() },
                        { used -> setSticky(sticky().consumeOneShot(used)) }, {}, {}, {},
                    )
                })
        }
        advance(200)
        owner.windowFocusChanged(true)
    }

    fun advance(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(ms, TimeUnit.MILLISECONDS)

    fun tap() {
        val down = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val point = MotionEvent.PointerCoords().apply { x = origin.x + 100f; y = origin.y + 100f }
            val finger = MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }
            val event = MotionEvent.obtain(
                down, SystemClock.uptimeMillis(), action, 1, arrayOf(finger), arrayOf(point),
                0, 0, 1f, 1f, 2, 0, InputDevice.SOURCE_TOUCHSCREEN, 0,
            )
            try {
                activity.dispatchTouchEvent(event)
            } finally {
                event.recycle()
            }
            advance(10)
        }
    }

    override fun close() = owner.close()
}
