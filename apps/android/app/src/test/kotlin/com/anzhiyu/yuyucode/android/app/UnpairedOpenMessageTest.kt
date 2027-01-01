package com.anzhiyu.yuyucode.android.app

import android.app.Application
import androidx.compose.runtime.mutableStateOf
import com.anzhiyu.yuyucode.android.ui.common.ThreadRefComputer
import com.anzhiyu.yuyucode.android.ui.common.ThreadRefDetails
import com.anzhiyu.yuyucode.android.ui.common.ThreadRefs
import com.anzhiyu.yuyucode.android.ui.common.threadRefComputer
import com.anzhiyu.yuyucode.android.ui.common.threadRefMissingMessage
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.model.ThreadRefHost
import com.anzhiyu.yuyucode.kit.model.ThreadRefTarget
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    @Test
    fun threadRefsOpenReportsNotPairedWhenComputerRemovedThisDevice() {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val prevLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
        val dispatcher = StandardTestDispatcher()
        Dispatchers.setMain(dispatcher)
        try {
            val model = AppModel(RuntimeEnvironment.getApplication())
            val extraHosts = mutableListOf<HostModel>()
            try {
                val pairedHost = HostModel(
                    knownHost = KnownHost(
                        name = "Studio",
                        publicKey = ByteArray(32) { 0x11 },
                    ),
                    channel = FixtureChannel(),
                    deviceCache = null,
                    dispatcher = dispatcher,
                ).also(extraHosts::add)
                val removedHost = HostModel(
                    knownHost = KnownHost(
                        name = "Removed Mac",
                        publicKey = ByteArray(32) { 0x22 },
                        wasRemoved = true,
                    ),
                    channel = FixtureChannel(),
                    deviceCache = null,
                    dispatcher = dispatcher,
                ).also(extraHosts::add)
                val closingRemovedHost = HostModel(
                    knownHost = KnownHost(
                        name = "Just Removed Mac",
                        publicKey = ByteArray(32) { 0x33 },
                        wasRemoved = false,
                    ),
                    channel = FixtureChannel(),
                    deviceCache = null,
                    dispatcher = dispatcher,
                ).also(extraHosts::add)
                dispatcher.scheduler.runCurrent()

                val pairedComputer = threadRefComputer(pairedHost, pairedHost.state.value)
                val removedComputer = threadRefComputer(removedHost, removedHost.state.value)
                val closingRemovedComputer = threadRefComputer(
                    closingRemovedHost,
                    closingRemovedHost.state.value.copy(closingReason = ClosingReason.REMOVED),
                )
                assertTrue(pairedComputer.paired)
                assertFalse(removedComputer.paired)
                assertFalse(closingRemovedComputer.paired)

                val routes = mutableListOf<AppRoute>()
                val refs = ThreadRefs(
                    app = model,
                    threadHostId = pairedHost.id,
                    computers = mutableStateOf(
                        listOf(pairedComputer, removedComputer, closingRemovedComputer),
                    ),
                    navigate = mutableStateOf<(AppRoute) -> Unit>({ route -> routes.add(route) }),
                    details = mutableStateOf<ThreadRefDetails?>(null),
                )

                refs.open(ThreadRefTarget(ThreadRefTarget.Kind.SESSION, "sess-removed", hostId = removedHost.id))
                assertTrue(routes.isEmpty())
                assertEquals(
                    "Target computer is not paired on this device.",
                    model.state.value.toast?.message,
                )

                refs.open(ThreadRefTarget(ThreadRefTarget.Kind.SESSION, "sess-just-removed", hostId = closingRemovedHost.id))
                assertTrue(routes.isEmpty())
                assertEquals(
                    "Target computer is not paired on this device.",
                    model.state.value.toast?.message,
                )

                refs.open(ThreadRefTarget(ThreadRefTarget.Kind.SESSION, "sess-missing", hostId = pairedHost.id))
                assertTrue(routes.isEmpty())
                assertEquals(
                    "Not in this app’s list. It may be archived or deleted.",
                    model.state.value.toast?.message,
                )
            } finally {
                extraHosts.forEach { it.stop() }
                model.state.value.hosts.forEach { it.stop() }
            }
        } finally {
            YuyuStrings.currentLocale = prevLocale
            Thread.setDefaultUncaughtExceptionHandler(handler)
            Dispatchers.resetMain()
        }
    }
}
