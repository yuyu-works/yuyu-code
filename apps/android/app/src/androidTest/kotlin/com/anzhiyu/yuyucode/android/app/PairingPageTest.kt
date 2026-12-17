package com.anzhiyu.yuyucode.android.app

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.view.KeyEvent
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import com.anzhiyu.yuyucode.kit.remote.DirectAddress
import com.anzhiyu.yuyucode.kit.remote.PairingCode
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/** Run only on a disposable emulator with -e isolatedPairing true: it opens the app for real. */
class PairingPageTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val links
        get() = (instrumentation.targetContext.applicationContext as YuyuApplication).appModel.externalPairing
    private val code = PairingCode.create(
        ByteArray(32) { it.toByte() },
        ByteArray(32) { (it + 32).toByte() },
        // Discard, on this device: nothing listens there.
        listOf(DirectAddress("127.0.0.1", 9)),
    )

    @Before
    fun open() {
        assumeTrue(InstrumentationRegistry.getArguments().getString("isolatedPairing") == "true")
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(code.toLink()))
            .setClass(instrumentation.targetContext, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        instrumentation.startActivitySync(intent)
        until { links.state.value is ExternalPairing.Prompt && focused() }
    }

    @After
    fun close() {
        val activity = onMain {
            links.clear()
            resumed()?.apply { finish() }
        }
        // A finishing activity drops whatever is pending once it is destroyed, the next test's too.
        until { activity?.isDestroyed != false }
    }

    @Test
    fun backIsCancel() {
        instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        until { links.state.value == null }
        // The page took the press: the app behind it is still there.
        assertTrue(onMain { resumed() } != null)
    }

    @Test
    fun aRebuiltPageNeverGoesOn() {
        val prompt = links.state.value as ExternalPairing.Prompt
        assertEquals("630d cd29 66c4 3366", prompt.fingerprint)
        val seen = CopyOnWriteArrayList<ExternalPairing.State?>()
        val watch = CoroutineScope(Dispatchers.Unconfined).launch { links.state.collect { seen += it } }
        val before = onMain { resumed() }!!
        instrumentation.runOnMainSync { before.recreate() }
        until { resumed().let { it != null && it !== before } }
        SystemClock.sleep(1_500)
        watch.cancel()
        // Leaving the front cancels the question, and the link is not read a second time.
        assertEquals(listOf(prompt, null), seen.toList())
    }

    private fun resumed(): Activity? =
        ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).firstOrNull()

    /** The page is a window of its own, so the activity's loses the focus to it. */
    private fun focused(): Boolean = resumed()?.hasWindowFocus() == false

    private fun <T> onMain(read: () -> T): T {
        var value: T? = null
        instrumentation.runOnMainSync { value = read() }
        @Suppress("UNCHECKED_CAST")
        return value as T
    }

    private fun until(ready: () -> Boolean) {
        val end = SystemClock.uptimeMillis() + 10_000
        while (!onMain(ready)) {
            check(SystemClock.uptimeMillis() < end) { "Timed out at ${links.state.value}" }
            SystemClock.sleep(50)
        }
    }
}
