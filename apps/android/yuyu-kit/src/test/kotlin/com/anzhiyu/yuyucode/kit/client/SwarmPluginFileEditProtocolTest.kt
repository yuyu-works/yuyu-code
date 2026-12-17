package com.anzhiyu.yuyucode.kit.client

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.bool
import com.anzhiyu.yuyucode.kit.core.int
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.BrowserPageSizePreset
import com.anzhiyu.yuyucode.kit.model.BrowserViewportFit
import com.anzhiyu.yuyucode.kit.model.CodeChanges
import com.anzhiyu.yuyucode.kit.model.EditorFindEngine
import com.anzhiyu.yuyucode.kit.model.EditorFindOptions
import com.anzhiyu.yuyucode.kit.model.FileWriteLimits
import com.anzhiyu.yuyucode.kit.model.LineDiff
import com.anzhiyu.yuyucode.kit.model.ModelJson
import com.anzhiyu.yuyucode.kit.model.PluginFormValue
import com.anzhiyu.yuyucode.kit.model.PluginPanelId
import com.anzhiyu.yuyucode.kit.model.PluginViewActionResult
import com.anzhiyu.yuyucode.kit.model.PluginViewContent
import com.anzhiyu.yuyucode.kit.model.PluginViewErrorCode
import com.anzhiyu.yuyucode.kit.model.PluginViewResult
import com.anzhiyu.yuyucode.kit.model.PluginViewTone
import com.anzhiyu.yuyucode.kit.model.SessionBrowserTab
import com.anzhiyu.yuyucode.kit.model.SwarmMember
import com.anzhiyu.yuyucode.kit.model.SwarmMemberRole
import com.anzhiyu.yuyucode.kit.model.SwarmMemberState
import com.anzhiyu.yuyucode.kit.model.SwarmPost
import com.anzhiyu.yuyucode.kit.model.SwarmPostToken
import com.anzhiyu.yuyucode.kit.model.SwarmSnapshot
import com.anzhiyu.yuyucode.kit.model.SwarmStatus
import com.anzhiyu.yuyucode.kit.model.SwarmWorkspaceMode
import com.anzhiyu.yuyucode.kit.model.answerSurfaceAsk
import com.anzhiyu.yuyucode.kit.model.browserHandBack
import com.anzhiyu.yuyucode.kit.model.browserSetPageSize
import com.anzhiyu.yuyucode.kit.model.browserTakeOver
import com.anzhiyu.yuyucode.kit.model.collectPluginPanels
import com.anzhiyu.yuyucode.kit.model.parsedCode
import com.anzhiyu.yuyucode.kit.model.parsedTone
import com.anzhiyu.yuyucode.kit.model.setComputerUseEnabled
import com.anzhiyu.yuyucode.kit.model.takeOverComputer

/**
 * Core protocol tests for Workstream A3:
 * - Project file editing (`files.write`), conflict detection, size caps, diff gutter marks, find/replace.
 * - Swarm wire decoding, live patch events, graph aggregation, tokenizer, and RPC helpers.
 * - Plugin panel types, tone/error mapping, and `plugins.viewData` / `plugins.viewAction` RPCs.
 * - Live browser tab protocol (`by`, `control`, `asks`, `viewport`) and computer-use RPCs.
 */
class SwarmPluginFileEditProtocolTest {

    @Test
    fun `files write encodes version or null and detects conflict and trash unavailable errors`() = runTest {
        var attempt = 0
        val channel = FixtureChannel()
            .handle("files.write") { params ->
                attempt += 1
                if (attempt == 1) {
                    throw HostRpcException("conflict", "File changed on disk")
                }
                buildJsonObject {
                    put("version", "sha256-new-version")
                    put("size", params.str("text")?.toByteArray()?.size ?: 0)
                }
            }
            .handle("files.delete") {
                throw HostRpcException("unavailable", "Trash is unavailable on this volume")
            }
        val client = HostClient(channel)

        val conflictErr = runCatching {
            client.writeFile("/repo", "src/App.kt", "hello", version = "sha256-old")
        }.exceptionOrNull() as? HostRpcException
        assertNotNull(conflictErr)
        assertTrue(conflictErr!!.isFileConflict)
        assertFalse(conflictErr.isTrashUnavailable)
        assertEquals("files.write", channel.lastRequest?.method)
        assertEquals("sha256-old", channel.lastRequest?.params?.str("version"))

        val written = client.writeFile("/repo", "src/App.kt", "hello world", version = null)
        assertEquals(JsonNull, channel.lastRequest?.params?.get("version"))
        assertEquals("sha256-new-version", written.version)
        assertEquals(11, written.size)

        val trashErr = runCatching {
            client.deleteFiles("/repo", listOf("tmp.txt"), permanently = false)
        }.exceptionOrNull() as? HostRpcException
        assertNotNull(trashErr)
        assertTrue(trashErr!!.isTrashUnavailable)
        assertFalse(trashErr.isFileConflict)

        assertEquals(FileWriteLimits.HTML_BYTES, FileWriteLimits.limitForPath("web/index.HTML"))
        assertEquals(FileWriteLimits.TEXT_BYTES, FileWriteLimits.limitForPath("src/main.kt"))
    }

    @Test
    fun `EditorFindEngine and CodeChanges handle match options regex errors and gutter marks`() {
        val sample = "val foo = 1\nval FooBar = foo + 2\nval bar = 3"

        val insensitive = EditorFindEngine.findAll(sample, "foo", EditorFindOptions()).getOrThrow()
        assertEquals(3, insensitive.size)

        val caseSensitiveWholeWord = EditorFindEngine.findAll(
            sample,
            "foo",
            EditorFindOptions(matchCase = true, wholeWord = true),
        ).getOrThrow()
        assertEquals(2, caseSensitiveWholeWord.size)

        val regexFailure = EditorFindEngine.findAll(sample, "[unclosed", EditorFindOptions(regex = true))
        assertTrue(regexFailure.isFailure)

        val (replaced, count) = EditorFindEngine.replaceAll(
            sample,
            "foo",
            "baz",
            EditorFindOptions(matchCase = true, wholeWord = true),
        ).getOrThrow()
        assertEquals(2, count)
        assertEquals("val baz = 1\nval FooBar = baz + 2\nval bar = 3", replaced)

        val diff = LineDiff.compute("a\nb\nc\nd", "a\nc\ne\nf")
        val gutter = CodeChanges.from(diff)
        assertTrue(3 in gutter.changed)
        assertTrue(4 in gutter.changed)
        assertTrue(2 in gutter.removedBefore)
    }

    @Test
    fun `Swarm snapshot decoding aliases patch events graph edges and tokenizer match protocol`() {
        val rawJson = """
            {
              "swarmId": "sw-42",
              "title": "Speed up sync job",
              "status": "active",
              "source": "native",
              "coordinatorSessionId": "sess-coord",
              "channels": ["general", "perf"],
              "overview": {
                "goal": "Cut p99 sync latency in half",
                "progress": 60,
                "streams": [
                  {"id": "ws-1", "title": "Profile SQL", "status": "done", "owners": ["atlas"]},
                  {"id": "ws-2", "title": "Parallel batching", "status": "running", "owners": ["fable"]}
                ]
              },
              "members": [
                {"name": "coordinator", "role": "coordinator", "state": "working", "model": "claude-opus-4-6", "sessionId": "sess-coord"},
                {"name": "atlas", "role": "worker", "state": "working", "model": "claude-sonnet-4-6", "workspaceMode": "share", "sessionId": "sess-atlas"},
                {"name": "fable", "role": "worker", "state": "waiting", "model": "gpt-5.4", "workspace": "inherit", "sessionId": "sess-fable"},
                {"name": "old", "role": "worker", "state": "killed", "sessionId": "sess-old"}
              ],
              "posts": [
                {"seq": 1, "from": "coordinator", "text": "Kickoff @all see `email@example.com` and #1", "channel": "general", "kind": "brief", "at": 1700000000000},
                {"seq": 2, "from": "atlas", "text": "@fable please verify #1 after profiling", "channel": "perf", "kind": "finding", "mentions": ["fable"], "at": 1700000005000}
              ]
            }
        """.trimIndent()

        val snap = ModelJson.decodeFromString(SwarmSnapshot.serializer(), rawJson)
        assertEquals("sw-42", snap.id)
        assertEquals(SwarmStatus.ACTIVE, snap.status)
        assertEquals(60, snap.overview?.progressPercent)
        assertEquals(2, snap.overview?.workstreams?.size)
        assertEquals(SwarmWorkspaceMode.SHARE, snap.member("atlas")?.workspace)
        assertEquals(2, snap.activeCount)
        assertEquals(1, snap.standbyCount)
        assertEquals(1, snap.removedCount)
        assertEquals(3, snap.aliveCount)
        assertEquals(listOf("general", "perf"), snap.effectiveChannels)

        // Patch event decoding
        val patchEvent = YuyuJson.parseToJsonElement(
            """{"type":"session.patch","sessionId":"sess-coord","patch":{"swarm":$rawJson}}""",
        )
        assertEquals("sw-42", SwarmSnapshot.fromEvent(patchEvent, "sess-coord")?.id)
        assertNull(SwarmSnapshot.fromEvent(patchEvent, "sess-other"))

        // Tokenizer ignores code spans and email addresses, parses @mention & #seq
        val tokens = SwarmPostToken.tokenize("Hi @atlas check `foo @bar` and user@test.io on #12")
        assertTrue(tokens.contains(SwarmPostToken.Mention("atlas")))
        assertTrue(tokens.contains(SwarmPostToken.Code("foo @bar")))
        assertTrue(tokens.contains(SwarmPostToken.SeqRef(12)))
        assertFalse(tokens.any { it is SwarmPostToken.Mention && (it.name == "bar" || it.name == "test") })
    }

    @Test
    fun `Swarm RPC helpers load worker fallback badges and send direct messages`() = runTest {
        val channel = FixtureChannel()
            .handle("sessions.snapshot") { params ->
                when (params.str("sessionId")) {
                    "sess-worker" -> YuyuJson.parseToJsonElement(
                        """
                        {
                          "session": {
                            "id": "sess-worker",
                            "parentId": "sess-coord",
                            "subagent": {
                              "swarmMember": {
                                "swarmId": "sw-1",
                                "coordinatorSessionId": "sess-coord",
                                "name": "atlas",
                                "role": "worker",
                                "model": "claude-sonnet-4-6"
                              }
                            }
                          }
                        }
                        """.trimIndent(),
                    )
                    else -> YuyuJson.parseToJsonElement(
                        """
                        {
                          "session": {
                            "id": "sess-coord",
                            "swarm": {
                              "id": "sw-1",
                              "title": "Refactor API",
                              "status": "active",
                              "members": [
                                {"name": "coordinator", "role": "coordinator", "state": "working", "sessionId": "sess-coord"},
                                {"name": "atlas", "role": "worker", "state": "working", "sessionId": "sess-worker"}
                              ],
                              "posts": []
                            }
                          }
                        }
                        """.trimIndent(),
                    )
                }
            }
            .respondJson(
                "sessions.list",
                """{"revision":5,"full":true,"changed":[{"id":"sess-coord","swarm":{"active":2,"total":3,"title":"Refactor API"}}]}""",
            )
            .respondOk("sessions.send")

        val client = HostClient(channel)

        val workerState = client.sessionSwarmState("sess-worker")
        assertTrue(workerState.hasSwarm)
        assertEquals("sw-1", workerState.swarm?.id)
        assertEquals("atlas", workerState.memberInfo?.name)
        assertEquals("sess-coord", workerState.resolvedCoordinatorSessionId)

        val badges = client.sessionSwarmBadges()
        assertEquals(2, badges["sess-coord"]?.active)
        assertEquals(3, badges["sess-coord"]?.total)

        client.sendSwarmDirectMessage("sess-worker", "Check the retry path")
        assertEquals("sessions.send", channel.lastRequest?.method)
        assertEquals("sess-worker", channel.lastRequest?.params?.str("sessionId"))
        assertEquals(
            "Check the retry path",
            channel.lastRequest?.params?.get("content")?.jsonArray?.get(0)?.jsonObject?.str("text"),
        )
    }

    @Test
    fun `Plugin panel IDs viewData viewAction and unknown_method fallback decode properly`() = runTest {
        val parsed = PluginPanelId.parse("linear/issues")
        assertEquals(PluginPanelId("linear", "issues"), parsed)
        assertEquals("linear/issues", parsed?.rawValue)
        assertNull(PluginPanelId.parse("invalid-no-slash"))

        val channel = FixtureChannel()
            .handle("plugins.list") {
                throw HostRpcException("unknown_method", "unsupported")
            }
            .respondJson(
                "plugins.viewData",
                """
                {
                  "ok": true,
                  "view": {
                    "kind": "list",
                    "scope": ["All issues"],
                    "rows": [
                      {
                        "id": "LIN-42",
                        "title": "Fix sync retry",
                        "subtitle": "In Progress",
                        "badges": [{"text": "High", "tone": "warn"}],
                        "end": "2h"
                      }
                    ],
                    "actions": [{"id": "refresh", "label": "Refresh"}]
                  }
                }
                """.trimIndent(),
            )
            .respondJson(
                "plugins.viewAction",
                """{"ok": true, "notice": "Updated", "open": {"view": "detail", "params": {"id": "LIN-42"}}}""",
            )

        val client = HostClient(channel)
        assertTrue(client.installedPanelPlugins().isEmpty())

        val data = client.pluginPanelViewData(parsed!!, sessionId = "s1", projectPath = "/repo")
        assertTrue(data is PluginViewResult.Ready)
        val list = (data as PluginViewResult.Ready).view as PluginViewContent.ListContent
        assertEquals(1, list.rows.size)
        assertEquals(PluginViewTone.WARN, list.rows[0].badges[0].parsedTone)

        val actionRes = client.pluginPanelViewAction(
            panelId = parsed,
            action = "assign",
            row = "LIN-42",
            values = mapOf("urgent" to PluginFormValue.BoolVal(true), "note" to PluginFormValue.TextVal("Now")),
        )
        assertTrue(actionRes is PluginViewActionResult.Ok)
        val ok = actionRes as PluginViewActionResult.Ok
        assertEquals("Updated", ok.notice)
        assertEquals("detail", ok.open?.view)
        assertEquals(true, channel.lastRequest?.params?.get("values")?.jsonObject?.bool("urgent"))
        assertEquals("Now", channel.lastRequest?.params?.get("values")?.jsonObject?.str("note"))

        assertEquals(
            PluginViewErrorCode.NEEDS_SETUP,
            com.anzhiyu.yuyucode.kit.model.PluginViewError("needs_setup", null).parsedCode,
        )
        assertTrue(collectPluginPanels(emptyList()).isEmpty())
    }

    @Test
    fun `SessionBrowserTab decodes live fields and browser or computer RPCs encode accurately`() = runTest {
        val tabJson = """
            {
              "id": "tab:abc123456",
              "url": "https://localhost:5173/signup",
              "title": "Sign up",
              "active": true,
              "by": "agent",
              "allowed": true,
              "released": false,
              "control": "asks",
              "asks": {"entryId": "ask-1", "title": "Sign in to Stripe", "reason": "Needs 2FA"},
              "viewport": {"name": "phone", "width": 390, "height": 844, "mobile": true},
              "canGoBack": true,
              "canGoForward": false,
              "loading": false
            }
        """.trimIndent()
        val tab = ModelJson.decodeFromString(SessionBrowserTab.serializer(), tabJson)
        assertEquals(SessionBrowserTab.Opener.AGENT, tab.by)
        assertEquals(SessionBrowserTab.Opener.AGENT, tab.opener)
        assertEquals(SessionBrowserTab.Control.ASKS, tab.control)
        assertEquals("Sign in to Stripe", tab.asks?.title)
        assertEquals(BrowserPageSizePreset.PHONE, BrowserPageSizePreset.fromViewport(tab.viewport))
        assertEquals("@page:abc12345", tab.mentionToken)

        val fit = BrowserViewportFit.fit(390.0, 844.0, 320.0, 500.0)
        assertEquals(59, fit.percent)

        val channel = FixtureChannel()
            .respondOk("browser.takeOver")
            .respondOk("browser.handedBack")
            .respondOk("browser.resize")
            .respondOk("computer.takeOver")
            .respondOk("control.answerAsk")
            .respondJson(
                "settings.update",
                """{"general":{},"remote":{},"computerUse":{"enabled":true}}""",
            )

        val client = HostClient(channel)
        client.browserTakeOver("s1", "tab-1")
        assertEquals("browser.takeOver", channel.lastRequest?.method)

        client.browserHandBack("s1", durationMs = 4200)
        assertEquals("browser.handedBack", channel.lastRequest?.method)
        assertEquals(4200, channel.lastRequest?.params?.int("durationMs"))

        client.browserSetPageSize("s1", "tab-1", BrowserPageSizePreset.TABLET)
        assertEquals("tablet", channel.lastRequest?.params?.str("size"))

        client.takeOverComputer("s1")
        assertEquals("computer.takeOver", channel.lastRequest?.method)

        client.answerSurfaceAsk("s1", "ask-1", done = true)
        assertEquals("done", channel.lastRequest?.params?.str("outcome"))

        client.setComputerUseEnabled(true)
        assertEquals(
            true,
            channel.lastRequest?.params?.get("patch")?.jsonObject?.get("computerUse")?.jsonObject?.bool("enabled"),
        )
    }
}
