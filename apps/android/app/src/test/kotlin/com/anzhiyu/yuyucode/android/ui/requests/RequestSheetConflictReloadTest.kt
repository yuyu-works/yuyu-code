package com.anzhiyu.yuyucode.android.ui.requests

import android.app.Application
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.anzhiyu.yuyucode.android.app.AgentInboxStore
import com.anzhiyu.yuyucode.android.app.ConflictReloadStatus
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.RequestAnswerer
import com.anzhiyu.yuyucode.android.app.RequestStore
import com.anzhiyu.yuyucode.android.app.SessionAnswers
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.app.answerKey
import com.anzhiyu.yuyucode.android.app.blockingRequestDraftKey
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RequestSheetConflictReloadTest {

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
    fun failedConflictAutoRefreshShowsReadAgainGatesConfirmAndPreservesDraftUntilReloaded() {
        val savedLocale = YuyuStrings.currentLocale
        val storeScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        var revision = 1L
        var failReads = false
        var failFirstAnswer = true
        val channel = FixtureChannel()
            .handle("sessions.requests") {
                if (failReads) throw HostRpcException("timeout", "Refresh timed out")
                targetAccessResponse(revision)
            }
            .handle("sessions.answerBotTargetAccess") {
                if (failFirstAnswer) {
                    failFirstAnswer = false
                    revision = 2L
                    throw HostRpcException("conflict", "Access changed elsewhere")
                }
                null
            }
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 0x44 }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        val store = RequestStore(storeScope, hostById = { id -> if (id == host.id) host else null })
        val inbox = AgentInboxStore(storeScope)
        val answerer = RequestAnswerer(
            client = host.client,
            scope = storeScope,
            mayAuthorize = { _, _ -> true },
            computerName = { "Studio" },
            currentRequest = { sid, key ->
                store.state.value.waitingRequestsFor(host.id, sid).singleOrNull { it.answerKey == key }
            },
            refreshRequestsResult = { sid -> store.rereadSessionForConflict(host, sid) },
        )
        try {
            YuyuStrings.currentLocale = "en"
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
            store.rereadSession(host, "s1")

            val initial = store.state.value.waitingRequestsFor(host.id, "s1").single() as ThreadRequest.BotTargetAccess
            assertEquals(1L, initial.entry.grantRevision)

            // Persist a typed note draft tied to this request to confirm it survives conflict + reload.
            val noteKey = blockingRequestDraftKey(host.id, "s1", initial.answerKey)
            inbox.editDraft(host.id, noteKey, blocking = true) { it.copy(text = "Keep my review note") }

            var answeredCount = 0
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                val snap by store.state.collectAsState()
                val answersMap by answerer.state.collectAsState()
                val answers = answersMap["s1"] ?: SessionAnswers()
                val req = snap.waitingRequestsFor(host.id, "s1").single()
                val scope = rememberCoroutineScope()
                Column {
                    SheetThreadRequestBody(
                        request = req,
                        host = host,
                        failure = answers.failure(req),
                        hostState = host.state.value,
                        sessionId = "s1",
                        connected = true,
                        reloadStatus = answers.conflictReloadStatus(req),
                        onReload = {
                            scope.launch {
                                answerer.reloadAfterConflict("s1", req) {
                                    store.rereadSessionForConflict(host, "s1")
                                }
                            }
                        },
                        onAnswer = { decision, payload ->
                            answerer.answerWithFallback(
                                trackingSessionId = "s1",
                                targetSessionId = "s1",
                                request = req,
                                decision = decision,
                                payload = payload,
                                onAnswered = { answeredCount += 1 },
                            )
                        },
                        onOpenSession = {},
                        onOpenRoutine = {},
                    )
                }
            }) {
                settle { hasText("Always allow") }

                fun tabNodes(label: String): Pair<androidx.compose.ui.semantics.SemanticsNode, androidx.compose.ui.semantics.SemanticsNode> {
                    for ((node, layout) in textNodes()) {
                        if (layout.layoutInput.text.text != label) continue
                        var cur: androidx.compose.ui.semantics.SemanticsNode? = node
                        var clickNode: androidx.compose.ui.semantics.SemanticsNode? = null
                        var selectedNode: androidx.compose.ui.semantics.SemanticsNode? = null
                        while (cur != null) {
                            if (clickNode == null && cur.config.getOrNull(SemanticsActions.OnClick) != null) {
                                clickNode = cur
                            }
                            if (selectedNode == null && cur.config.getOrNull(SemanticsProperties.Selected) != null) {
                                selectedNode = cur
                            }
                            cur = cur.parent
                        }
                        if (clickNode != null && selectedNode != null) return clickNode to selectedNode
                    }
                    error("Segment tab '$label' not found")
                }

                // User selects a custom level ("Read") before submitting.
                assertTrue(tabNodes("Read").first.config[SemanticsActions.OnClick].action!!.invoke())
                settle { tabNodes("Read").second.config.getOrNull(SemanticsProperties.Selected) == true }

                // Make the automatic post-conflict refresh fail.
                failReads = true
                val allowBtn = clickableAncestor(findTextNode("Always allow").first)
                assertTrue(allowBtn.config[SemanticsActions.OnClick].action!!.invoke())

                settle { hasText("Read again") }
                val stale = store.state.value.waitingRequestsFor(host.id, "s1").single() as ThreadRequest.BotTargetAccess
                assertEquals(1L, stale.entry.grantRevision)
                assertEquals(ConflictReloadStatus.FAILED, answerer.of("s1").conflictReloadStatus(stale))
                assertTrue(answerer.of("s1").blocksConfirmUntilReload(stale))
                assertNotNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))
                assertNotNull(clickableAncestor(findTextNode("Allow once").first).config.getOrNull(SemanticsProperties.Disabled))
                assertEquals(1, channel.recorded.count { it.method == "sessions.answerBotTargetAccess" })

                // Even direct re-submission is rejected locally without sending another doomed RPC.
                assertFalse(
                    answerer.answerWithFallback(
                        trackingSessionId = "s1",
                        targetSessionId = "s1",
                        request = stale,
                        decision = "allow_permanent",
                        payload = mapOf("level" to BotGrantLevel.READ),
                    ),
                )
                assertEquals(1, channel.recorded.count { it.method == "sessions.answerBotTargetAccess" })
                // Both the user's selected grant level and typed note draft stay intact.
                assertEquals(true, tabNodes("Read").second.config.getOrNull(SemanticsProperties.Selected))
                assertEquals("Keep my review note", inbox.draft(host.id, noteKey, blocking = true).text)

                // Manual "Read again" while network still fails keeps the button and gate active.
                assertTrue(clickableAncestor(findTextNode("Read again").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { hasText("Read again") }
                assertTrue(answerer.of("s1").blocksConfirmUntilReload(stale))
                assertNotNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))
                assertEquals(true, tabNodes("Read").second.config.getOrNull(SemanticsProperties.Selected))
                assertEquals("Keep my review note", inbox.draft(host.id, noteKey, blocking = true).text)

                // Once the host responds with revision 2, "Read again" loads it and re-enables confirm.
                failReads = false
                assertTrue(clickableAncestor(findTextNode("Read again").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { !hasText("Read again") }

                val fresh = store.state.value.waitingRequestsFor(host.id, "s1").single() as ThreadRequest.BotTargetAccess
                assertEquals(2L, fresh.entry.grantRevision)
                assertNull(answerer.of("s1").conflictReloadStatus(fresh))
                assertNull(clickableAncestor(findTextNode("Always allow").first).config.getOrNull(SemanticsProperties.Disabled))
                assertEquals("Keep my review note", inbox.draft(host.id, noteKey, blocking = true).text)

                // Confirming now sends revision 2 and succeeds.
                assertTrue(clickableAncestor(findTextNode("Always allow").first).config[SemanticsActions.OnClick].action!!.invoke())
                settle { answeredCount == 1 }
                val sentRevisions = channel.recorded
                    .filter { it.method == "sessions.answerBotTargetAccess" }
                    .map { it.params["grantRevision"] }
                assertEquals(listOf(JsonPrimitive(1L), JsonPrimitive(2L)), sentRevisions)
            }
        } finally {
            host.stop()
            storeScope.cancel()
            YuyuStrings.currentLocale = savedLocale
        }
    }
}
