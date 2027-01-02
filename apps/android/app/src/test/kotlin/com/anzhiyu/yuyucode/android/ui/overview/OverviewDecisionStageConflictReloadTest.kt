package com.anzhiyu.yuyucode.android.ui.overview

import android.app.Application
import android.os.Looper
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.CONFLICT_RELOAD_TIMEOUT_MS
import com.anzhiyu.yuyucode.android.app.ConflictReloadStatus
import com.anzhiyu.yuyucode.android.app.NeedItem
import com.anzhiyu.yuyucode.android.app.WaitingRequestEntry
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.InboxDetailReadTracker
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import java.time.Duration
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class OverviewDecisionStageConflictReloadTest {

    private fun targetAccessResponse(revision: Long, requestedLevel: String = "commands") = buildJsonObject {
        put("entries", buildJsonArray {
            add(buildJsonObject {
                put("kind", "bot_target_access")
                put("id", "target-1")
                put("requestedProjectPath", "/repo")
                put("requestedFolder", false)
                put("grantsChecked", true)
                put("level", requestedLevel)
                put("existingFolderGrantLevel", "write")
                put("grantRevision", revision)
            })
        })
    }

    @Test
    fun conflictWithFailedReloadDisablesAllowShowsReadAgainAndAllowsOnceAfterReload() {
        val savedLocale = YuyuStrings.currentLocale
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        try {
            YuyuStrings.currentLocale = "en"
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            var revision = 1L
            var failReads = false
            var failFirstAnswer = true
            channel.handle("sessions.requests") {
                if (failReads) throw HostRpcException("timeout", "Refresh timed out")
                targetAccessResponse(revision)
            }
            channel.handle("sessions.answerBotTargetAccess") {
                if (failFirstAnswer) {
                    failFirstAnswer = false
                    revision = 2L
                    throw HostRpcException("conflict", "Access changed elsewhere")
                }
                null
            }

            val sessionId = "s-bot-main"
            val summary = SessionSummary(
                id = sessionId,
                agentId = "claude",
                projectPath = "/repo",
                title = "Ops Bot",
                status = SessionStatus.AWAITING_PERMISSION,
                permissionCount = 1,
                attention = SessionAttention.PERMISSION,
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
                origin = SessionOrigin.BOT_MAIN,
            )
            app.requests.rereadSession(host, sessionId)

            var lastRequest: ThreadRequest? = null
            var backCount = 0
            val toasts = mutableListOf<String>()

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val hostState by host.state.collectAsState()
                val answersMap by host.answers.state.collectAsState()
                val requestSnapshot by app.requests.state.collectAsState()
                val req = requestSnapshot.waitingRequestsFor(host.id, sessionId).singleOrNull() ?: lastRequest
                if (req != null) {
                    lastRequest = req
                    val needItem = NeedItem(
                        host = host,
                        hostState = hostState,
                        node = null,
                        kind = NeedItem.Kind.Session(summary),
                        parentTitle = null,
                        askedAt = 2_000.0,
                    )
                    val entry = WaitingRequestEntry(
                        id = "${needItem.id}::${req.id}",
                        needItem = needItem,
                        request = req,
                        suggestion = null,
                        askedAt = 2_000.0,
                    )
                    val blocking = OverviewReviewItem.Blocking(
                        key = "blocking:${entry.id}",
                        entry = entry,
                        host = host,
                        hostState = hostState,
                        timestampMs = 2_000L,
                        deferred = false,
                    )
                    OverviewDecisionStage(
                        app = app,
                        item = blocking,
                        currentIndex = 0,
                        totalCount = 1,
                        embeddedInSplit = false,
                        allHostStates = mapOf(host.id to hostState),
                        outputsByHost = emptyMap(),
                        answersByHost = mapOf(host.id to answersMap),
                        requestSnapshot = requestSnapshot,
                        nowMs = 3_000L,
                        onBack = { backCount += 1 },
                        onStep = {},
                        onNavigate = {},
                        onShowToast = { msg, _, _ -> toasts.add(msg) },
                        thread = null,
                        onSelectMessage = {},
                        tracker = InboxDetailReadTracker(),
                    )
                }
            }) {
                settle {
                    hasText("Always allow") &&
                        app.requests.isCurrent(host, sessionId, host.state.value.connectionEpoch)
                }

                // Trigger conflict while automatic post-conflict refresh fails.
                failReads = true
                assertTrue(clickableAncestor(findTextNode("Always allow").first).config[SemanticsActions.OnClick].action!!.invoke())

                settle { hasText("Read again") }
                val stale = app.requests.state.value.waitingRequestsFor(host.id, sessionId).single() as ThreadRequest.BotTargetAccess
                assertEquals(1L, stale.entry.grantRevision)
                assertEquals(ConflictReloadStatus.FAILED, host.answers.of(sessionId).conflictReloadStatus(stale))
                assertNotNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))
                assertNotNull(clickableAncestor(findTextNode("Allow once").first).config.getOrNull(SemanticsProperties.Disabled))
                assertEquals(1, channel.recorded.count { it.method == "sessions.answerBotTargetAccess" })

                // Manual reload while still failing keeps Allow disabled and Read again visible.
                assertTrue(clickableAncestor(findTextNode("Read again").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("Read again") }
                assertNotNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))
                assertEquals(1, channel.recorded.count { it.method == "sessions.answerBotTargetAccess" })

                // Manual reload succeeds -> loads revision 2, clears Read again, and re-enables Allow.
                failReads = false
                assertTrue(clickableAncestor(findTextNode("Read again").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { !hasText("Read again") }

                val fresh = app.requests.state.value.waitingRequestsFor(host.id, sessionId).single() as ThreadRequest.BotTargetAccess
                assertEquals(2L, fresh.entry.grantRevision)
                assertNull(host.answers.of(sessionId).conflictReloadStatus(fresh))
                assertNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))

                // Confirming now sends revision 2 once and resolves the inbox detail.
                assertTrue(clickableAncestor(findTextNode("Always allow").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { backCount == 1 }
                val sentRevisions = channel.recorded
                    .filter { it.method == "sessions.answerBotTargetAccess" }
                    .map { it.params["grantRevision"] }
                assertEquals(listOf(JsonPrimitive(1L), JsonPrimitive(2L)), sentRevisions)
                assertTrue(toasts.isNotEmpty())
            }
        } finally {
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            YuyuStrings.currentLocale = savedLocale
        }
    }

    @Test
    fun decliningWhileQueuedReadHangsSendsImmediatelyWithoutWaiting() {
        val savedLocale = YuyuStrings.currentLocale
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val hangingRead = CompletableDeferred<JsonObject>()
        try {
            YuyuStrings.currentLocale = "en"
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            var hangNextRead = false
            val readStarted = CompletableDeferred<Unit>()
            channel.handle("sessions.requests") {
                if (hangNextRead) {
                    readStarted.complete(Unit)
                    hangingRead.await()
                } else {
                    targetAccessResponse(1L)
                }
            }
            channel.handle("sessions.answerBotTargetAccess") { null }

            val sessionId = "s-bot-main"
            val summary = SessionSummary(
                id = sessionId,
                agentId = "claude",
                projectPath = "/repo",
                title = "Ops Bot",
                status = SessionStatus.AWAITING_PERMISSION,
                permissionCount = 1,
                attention = SessionAttention.PERMISSION,
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
                origin = SessionOrigin.BOT_MAIN,
            )
            app.requests.rereadSession(host, sessionId)

            var lastRequest: ThreadRequest? = null
            var backCount = 0
            val toasts = mutableListOf<String>()

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val hostState by host.state.collectAsState()
                val answersMap by host.answers.state.collectAsState()
                val requestSnapshot by app.requests.state.collectAsState()
                val req = requestSnapshot.waitingRequestsFor(host.id, sessionId).singleOrNull() ?: lastRequest
                if (req != null) {
                    lastRequest = req
                    val needItem = NeedItem(
                        host = host,
                        hostState = hostState,
                        node = null,
                        kind = NeedItem.Kind.Session(summary),
                        parentTitle = null,
                        askedAt = 2_000.0,
                    )
                    val entry = WaitingRequestEntry(
                        id = "${needItem.id}::${req.id}",
                        needItem = needItem,
                        request = req,
                        suggestion = null,
                        askedAt = 2_000.0,
                    )
                    val blocking = OverviewReviewItem.Blocking(
                        key = "blocking:${entry.id}",
                        entry = entry,
                        host = host,
                        hostState = hostState,
                        timestampMs = 2_000L,
                        deferred = false,
                    )
                    OverviewDecisionStage(
                        app = app,
                        item = blocking,
                        currentIndex = 0,
                        totalCount = 1,
                        embeddedInSplit = false,
                        allHostStates = mapOf(host.id to hostState),
                        outputsByHost = emptyMap(),
                        answersByHost = mapOf(host.id to answersMap),
                        requestSnapshot = requestSnapshot,
                        nowMs = 3_000L,
                        onBack = { backCount += 1 },
                        onStep = {},
                        onNavigate = {},
                        onShowToast = { msg, _, _ -> toasts.add(msg) },
                        thread = null,
                        onSelectMessage = {},
                        tracker = InboxDetailReadTracker(),
                    )
                }
            }) {
                settle {
                    hasText("Decline") &&
                        app.requests.isCurrent(host, sessionId, host.state.value.connectionEpoch)
                }

                // Start a queued refresh that never returns.
                hangNextRead = true
                app.requests.rereadSession(host, sessionId)
                settle { readStarted.isCompleted }
                assertFalse(app.requests.isCurrent(host, sessionId, host.state.value.connectionEpoch))

                // Tapping Decline sends immediately once without waiting for the hanging read.
                assertTrue(clickableAncestor(findTextNode("Decline").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { backCount == 1 }

                assertFalse(hangingRead.isCompleted)
                val sent = channel.recorded.filter { it.method == "sessions.answerBotTargetAccess" }
                assertEquals(1, sent.size)
                assertEquals("decline", sent.single().params["decision"]?.jsonPrimitive?.content)
                assertTrue(toasts.isNotEmpty())
            }
        } finally {
            hangingRead.cancel()
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            YuyuStrings.currentLocale = savedLocale
        }
    }

    @Test
    fun allowingWhileQueuedReadHangsTimesOutAfter15sShowsFailureAndCanRetryOnceReadArrives() {
        val savedLocale = YuyuStrings.currentLocale
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val app = AppModel(RuntimeEnvironment.getApplication())
        val hangingRead = CompletableDeferred<JsonObject>()
        try {
            YuyuStrings.currentLocale = "en"
            app.loadDemoHostIfEmpty(bench = true)
            val host = app.state.value.hosts.single()
            val channel = host.channel as FixtureChannel

            var hangNextRead = false
            val readStarted = CompletableDeferred<Unit>()
            channel.handle("sessions.requests") {
                if (hangNextRead) {
                    hangNextRead = false
                    readStarted.complete(Unit)
                    hangingRead.await()
                } else {
                    targetAccessResponse(1L)
                }
            }
            channel.handle("sessions.answerBotTargetAccess") { null }

            val sessionId = "s-bot-main"
            val summary = SessionSummary(
                id = sessionId,
                agentId = "claude",
                projectPath = "/repo",
                title = "Ops Bot",
                status = SessionStatus.AWAITING_PERMISSION,
                permissionCount = 1,
                attention = SessionAttention.PERMISSION,
                createdAt = 1_000.0,
                updatedAt = 2_000.0,
                origin = SessionOrigin.BOT_MAIN,
            )
            app.requests.rereadSession(host, sessionId)

            var lastRequest: ThreadRequest? = null
            var backCount = 0
            val toasts = mutableListOf<String>()

            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val hostState by host.state.collectAsState()
                val answersMap by host.answers.state.collectAsState()
                val requestSnapshot by app.requests.state.collectAsState()
                val req = requestSnapshot.waitingRequestsFor(host.id, sessionId).singleOrNull() ?: lastRequest
                if (req != null) {
                    lastRequest = req
                    val needItem = NeedItem(
                        host = host,
                        hostState = hostState,
                        node = null,
                        kind = NeedItem.Kind.Session(summary),
                        parentTitle = null,
                        askedAt = 2_000.0,
                    )
                    val entry = WaitingRequestEntry(
                        id = "${needItem.id}::${req.id}",
                        needItem = needItem,
                        request = req,
                        suggestion = null,
                        askedAt = 2_000.0,
                    )
                    val blocking = OverviewReviewItem.Blocking(
                        key = "blocking:${entry.id}",
                        entry = entry,
                        host = host,
                        hostState = hostState,
                        timestampMs = 2_000L,
                        deferred = false,
                    )
                    OverviewDecisionStage(
                        app = app,
                        item = blocking,
                        currentIndex = 0,
                        totalCount = 1,
                        embeddedInSplit = false,
                        allHostStates = mapOf(host.id to hostState),
                        outputsByHost = emptyMap(),
                        answersByHost = mapOf(host.id to answersMap),
                        requestSnapshot = requestSnapshot,
                        nowMs = 3_000L,
                        onBack = { backCount += 1 },
                        onStep = {},
                        onNavigate = {},
                        onShowToast = { msg, _, _ -> toasts.add(msg) },
                        thread = null,
                        onSelectMessage = {},
                        tracker = InboxDetailReadTracker(),
                    )
                }
            }) {
                settle {
                    hasText("Always allow") &&
                        app.requests.isCurrent(host, sessionId, host.state.value.connectionEpoch)
                }
                val initialReq = requireNotNull(lastRequest)

                // Start a queued refresh that hangs.
                hangNextRead = true
                app.requests.rereadSession(host, sessionId)
                settle { readStarted.isCompleted }
                assertFalse(app.requests.isCurrent(host, sessionId, host.state.value.connectionEpoch))

                // Tapping Always allow waits for the queued read without sending yet.
                assertTrue(clickableAncestor(findTextNode("Always allow").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { host.answers.isSending(sessionId, initialReq.answerKey) }
                assertTrue(channel.recorded.none { it.method == "sessions.answerBotTargetAccess" })
                assertFalse(hasText("Couldn't send your answer"))

                // After 15 seconds (CONFLICT_RELOAD_TIMEOUT_MS), the wait times out with failure and releases the button.
                shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(CONFLICT_RELOAD_TIMEOUT_MS))
                settle { hasText("Couldn't send your answer") }
                assertFalse(host.answers.isSending(sessionId, initialReq.answerKey))
                assertTrue(channel.recorded.none { it.method == "sessions.answerBotTargetAccess" })
                assertNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))

                // Once the queued read arrives, tapping Always allow again succeeds and sends once.
                hangingRead.complete(targetAccessResponse(1L))
                settle { app.requests.isCurrent(host, sessionId, host.state.value.connectionEpoch) }
                assertTrue(clickableAncestor(findTextNode("Always allow").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { backCount == 1 }

                val sent = channel.recorded.filter { it.method == "sessions.answerBotTargetAccess" }
                assertEquals(1, sent.size)
                assertEquals(JsonPrimitive(1L), sent.single().params["grantRevision"])
                assertTrue(toasts.isNotEmpty())
            }
        } finally {
            hangingRead.cancel()
            app.state.value.hosts.forEach { it.stop() }
            Thread.setDefaultUncaughtExceptionHandler(handler)
            YuyuStrings.currentLocale = savedLocale
        }
    }
}
