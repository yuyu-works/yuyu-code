package com.anzhiyu.yuyucode.android.ui.board

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.text.AnnotatedString
import com.anzhiyu.yuyucode.android.app.AppModel
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.ui.requests.LargeTextAndNarrowLayoutTest
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.DraftStore
import com.anzhiyu.yuyucode.kit.model.SessionDraft
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-mdpi", application = Application::class, manifest = Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NewSubSessionDraftTest {

    private fun summary(id: String, parentId: String? = null) = SessionSummary(
        id = id,
        agentId = "claude-code",
        projectPath = "/work/demo",
        title = "Session $id",
        status = SessionStatus.READY,
        parentId = parentId,
        createdAt = 1_000.0,
        updatedAt = 1_000.0,
    )

    private fun baseChannel(sessions: List<SessionSummary>): FixtureChannel = FixtureChannel()
        .handle("sessions.list") { YuyuJson.encodeToJsonElement(sessions) }
        .handle("projects.list") { buildJsonArray {} }
        .handle("projects.noProject") { JsonNull }
        .handle("agents.list") {
            YuyuJson.encodeToJsonElement(
                listOf(AgentStatus(id = "claude-code", name = "Claude Code", state = "ready")),
            )
        }
        .handle("agents.options") { buildJsonArray {} }
        .handle("tasks.list") { buildJsonArray {} }
        .handle("bots.list") { buildJsonArray {} }
        .handle("providers.list") { buildJsonArray {} }
        .handle("agentProviders.listAll") { buildJsonObject {} }
        .handle("sessions.delete") { JsonNull }

    private fun withSubSessionHost(
        channel: FixtureChannel,
        block: (AppModel, HostModel, DraftStore, File) -> Unit,
    ) {
        val handler = Thread.getDefaultUncaughtExceptionHandler()
        val tempDir = Files.createTempDirectory("sub-session-draft").toFile()
        val drafts = DraftStore(tempDir, delayMillis = 0L)
        var app: AppModel? = null
        var host: HostModel? = null
        try {
            val createdApp = AppModel(RuntimeEnvironment.getApplication())
            app = createdApp
            createdApp.setRelayEnabled(false)
            val createdHost = HostModel(
                knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { 0x31 }),
                channel = channel,
                deviceCache = null,
                dispatcher = Dispatchers.Unconfined,
                drafts = drafts,
            )
            host = createdHost
            runBlocking { createdHost.refreshAll() }
            block(createdApp, createdHost, drafts, tempDir)
        } finally {
            host?.stop()
            app?.let { createdApp ->
                createdApp.state.value.hosts.forEach { it.stop() }
                runCatching {
                    val scopeField = AppModel::class.java.getDeclaredField("scope").apply { isAccessible = true }
                    (scopeField.get(createdApp) as CoroutineScope).cancel()
                }
            }
            drafts.flushNow()
            drafts.stopWriting()
            tempDir.deleteRecursively()
            Thread.setDefaultUncaughtExceptionHandler(handler)
        }
    }

    @Test
    fun draftSurvivesLeavingAndReenteringStaysOnFailureAndClearsOnSuccess() {
        val channel = baseChannel(listOf(summary("parent-1")))
        withSubSessionHost(channel) { app, host, drafts, tempDir ->
            val key = host.subSessionDraftKey("parent-1")
            assertEquals("sub-session:parent-1", key)

            var shown by mutableStateOf(true)
            val navigated = mutableListOf<AppRoute>()
            LargeTextAndNarrowLayoutTest().withScene(411, 891, 1f, content = {
                if (shown) {
                    NewSubSessionScreen(
                        app = app,
                        host = host,
                        parentRef = SessionRef(host.id, "parent-1"),
                        onBack = { shown = false },
                        onNavigate = { navigated += it },
                    )
                }
            }) {
                fun text() = editor().config[SemanticsProperties.EditableText].text
                fun type(value: String) {
                    assertTrue(editor().config[SemanticsActions.SetText].action!!.invoke(AnnotatedString(value)))
                    settle { text() == value }
                }
                fun submit() {
                    assertTrue(
                        clickableAncestor(findTextNode("Start sub-session").first)
                            .config[SemanticsActions.OnClick].action!!.invoke(),
                    )
                }

                // 1. Typed draft survives leaving and re-entering the screen (and persists on disk).
                type("Investigate flaky test")
                assertEquals("Investigate flaky test", host.readDraft(key)?.text)
                drafts.flushNow()
                val cold = DraftStore(tempDir, delayMillis = 0L)
                try {
                    assertEquals("Investigate flaky test", cold.read(host.id, key)?.text)
                } finally {
                    cold.stopWriting()
                }

                shown = false
                settle()
                shown = true
                settle()
                assertEquals("Investigate flaky test", text())

                // 2. Failed creation and offline failure both keep the draft in the field and DraftStore.
                channel.fail("sessions.create", "invalid_params", "Refused")
                submit()
                settle { hasText("Refused") }
                assertEquals("Investigate flaky test", text())
                assertEquals("Investigate flaky test", host.readDraft(key)?.text)
                assertTrue(navigated.isEmpty())

                channel.fail("sessions.create", "offline", "Computer is offline")
                submit()
                settle { hasText("Computer is offline") }
                assertEquals("Investigate flaky test", text())
                assertEquals("Investigate flaky test", host.readDraft(key)?.text)
                assertTrue(navigated.isEmpty())

                // 3. Successful creation clears the draft when the text has not changed since submit.
                channel.handle("sessions.create") {
                    YuyuJson.encodeToJsonElement(summary("child-1", parentId = "parent-1"))
                }
                submit()
                settle { navigated.isNotEmpty() }
                assertEquals(listOf(AppRoute.Session(SessionRef(host.id, "child-1"))), navigated)
                assertNull(host.readDraft(key))

                shown = false
                settle()
                shown = true
                settle()
                assertEquals("", text())

                // 4. Editing while creation is in flight preserves the newer text after success.
                val gate = CompletableDeferred<Unit>()
                val started = CompletableDeferred<Unit>()
                channel.handle("sessions.create") {
                    started.complete(Unit)
                    gate.await()
                    YuyuJson.encodeToJsonElement(summary("child-2", parentId = "parent-1"))
                }
                try {
                    type("Original prompt")
                    submit()
                    settle { started.isCompleted }
                    type("Edited after submit")
                    gate.complete(Unit)
                    settle { navigated.size == 2 }
                    assertEquals("Edited after submit", text())
                    assertEquals("Edited after submit", host.readDraft(key)?.text)
                } finally {
                    gate.complete(Unit)
                }
            }
        }
    }

    @Test
    fun deletingParentSessionDiscardsItsSubSessionDraft() {
        val channel = baseChannel(listOf(summary("parent-1"), summary("other-1")))
        withSubSessionHost(channel) { _, host, drafts, tempDir ->
            val parentKey = host.subSessionDraftKey("parent-1")
            val otherKey = host.subSessionDraftKey("other-1")
            host.saveDraft(parentKey, SessionDraft(text = "Follow up on logs"))
            host.saveDraft(otherKey, SessionDraft(text = "Keep unrelated draft"))
            drafts.flushNow()
            assertEquals("Follow up on logs", host.readDraft(parentKey)?.text)

            host.deleteSession("parent-1")
            drafts.flushNow()

            assertNull(host.readDraft(parentKey))
            assertEquals("Keep unrelated draft", host.readDraft(otherKey)?.text)
            val cold = DraftStore(tempDir, delayMillis = 0L)
            try {
                assertNull(cold.read(host.id, parentKey))
                assertEquals("Keep unrelated draft", cold.read(host.id, otherKey)?.text)
            } finally {
                cold.stopWriting()
            }
        }
    }
}
