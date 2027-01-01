package com.anzhiyu.yuyucode.android.app

import android.app.Application
import androidx.compose.runtime.mutableStateOf
import com.anzhiyu.yuyucode.android.ui.common.ThreadRefComputer
import com.anzhiyu.yuyucode.android.ui.common.ThreadRefDetails
import com.anzhiyu.yuyucode.android.ui.common.ThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.threadRefMissingMessage
import com.anzhiyu.yuyucode.kit.model.ThreadRefHost
import com.anzhiyu.yuyucode.kit.model.ThreadRefTarget
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@OptIn(ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class, manifest = Config.NONE)
class UnpairedOpenMessageTest {
    @Test
    fun openInboxForUnpairedHostReportsNotPaired() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        try {
            val model = AppModel(RuntimeEnvironment.getApplication())
            try {
                dispatcher.scheduler.runCurrent()
                model.openInbox(hostId = "unpaired-host", target = "request:r1", sessionId = "s1")
                dispatcher.scheduler.runCurrent()

                assertNull(model.pendingExternalNav.value)
                assertEquals(
                    "Target computer is not paired on this device.",
                    model.state.value.toast?.message,
                )
            } finally {
                model.state.value.hosts.forEach { it.stop() }
            }
        } finally {
            YuyuStrings.currentLocale = prevLocale
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }

    @Test
    fun threadRefsOpenDistinguishesUnpairedNamedHostFromMissingRecord() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        try {
            val model = AppModel(RuntimeEnvironment.getApplication())
            try {
                dispatcher.scheduler.runCurrent()
                val routes = mutableListOf<AppRoute>()
                var dismissedBeforeToast = false
                var dismissCount = 0
                val refs = ThreadRefs(
                    app = model,
                    threadHostId = "host-a",
                    computers = mutableStateOf(
                        listOf(
                            ThreadRefComputer(
                                records = ThreadRefHost("host-a", emptyList(), emptyList()),
                                name = "Studio",
                                online = true,
                            ),
                        ),
                    ),
                    navigate = mutableStateOf<(AppRoute) -> Unit>({ route -> routes.add(route) }),
                    details = mutableStateOf<ThreadRefDetails?>(null),
                ).opening {
                    if (dismissCount == 0) {
                        dismissedBeforeToast = model.state.value.toast == null
                    }
                    dismissCount++
                }

                val unpairedTarget = ThreadRefTarget(ThreadRefTarget.Kind.SESSION, "sess-1", hostId = "unpaired-host")
                refs.open(unpairedTarget)
                assertTrue(routes.isEmpty())
                assertEquals(1, dismissCount)
                assertTrue(dismissedBeforeToast)
                assertEquals(
                    "Target computer is not paired on this device.",
                    model.state.value.toast?.message,
                )

                val pairedMissingTarget = ThreadRefTarget(ThreadRefTarget.Kind.SESSION, "sess-1", hostId = "host-a")
                refs.open(pairedMissingTarget)
                assertTrue(routes.isEmpty())
                assertEquals(
                    "Not in this app’s list. It may be archived or deleted.",
                    model.state.value.toast?.message,
                )

                val unnamedMissingTarget = ThreadRefTarget(ThreadRefTarget.Kind.SESSION, "sess-1", hostId = null)
                assertEquals(
                    "Not in this app’s list. It may be archived or deleted.",
                    threadRefMissingMessage(unnamedMissingTarget, setOf("host-a")),
                )
            } finally {
                model.state.value.hosts.forEach { it.stop() }
            }
        } finally {
            YuyuStrings.currentLocale = prevLocale
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }
}
