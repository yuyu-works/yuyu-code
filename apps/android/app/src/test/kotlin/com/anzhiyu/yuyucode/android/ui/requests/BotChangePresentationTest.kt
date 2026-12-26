package com.anzhiyu.yuyucode.android.ui.requests

import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.SshAccessEntry
import com.anzhiyu.yuyucode.android.ui.session.accessLabel
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.testing.withComposition
import com.anzhiyu.yuyucode.android.ui.common.ANSWER_PAUSE_MS
import com.anzhiyu.yuyucode.kit.model.BotChangeEntry
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.kit.model.BotGrant
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotHostProject
import com.anzhiyu.yuyucode.kit.model.BotHostTarget
import com.anzhiyu.yuyucode.kit.model.BotLimits
import com.anzhiyu.yuyucode.kit.model.BotSshGrantLevel
import com.anzhiyu.yuyucode.kit.model.ManagedSshServer
import com.anzhiyu.yuyucode.kit.model.SshVaultServer
import com.anzhiyu.yuyucode.android.ui.hosts.displayLabel
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.BotToolItem
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import java.io.File
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test

class BotChangePresentationTest {

    private lateinit var savedLocale: String

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
    }

    @Test
    fun sshRequestsKeepNamedEndpoints() {
        YuyuStrings.currentLocale = "zh-CN"
        val request = YuyuJson.decodeFromString<SshAccessEntry>(
            """{"id":"req","targets":[{"id":"one","alias":"db","name":"生产库","endpoint":"ops@10.0.1.10"},{"id":"two","alias":"app","name":"ops@example.org\n\u202E","endpoint":"ops@10.0.1.11"},{"id":"old","alias":"backup","endpoint":"ops@10.0.1.12"}]}""",
        )
        val titles = request.targets.map { target ->
            requestHeadline(ThreadRequest.SshAccess(request.copy(targets = listOf(target))))
        }
        assertEquals("SSH 访问 · 生产库（ops@10.0.1.10）", titles[0])
        assertTrue("ops@example.org ↵ [U+202E]（ops@10.0.1.11）" in titles[1])
        assertEquals("SSH 访问 · backup", titles[2])
        val labels = request.targets.map { it.accessLabel(includeAliasEndpoint = true) }
        assertEquals(
            listOf("生产库（ops@10.0.1.10）", "ops@example.org ↵ [U+202E]（ops@10.0.1.11）", "backup (ops@10.0.1.12)"),
            labels,
        )
        val longName = "ops@" + "a".repeat(80) + ".example.org"
        val target = request.targets.first().copy(name = longName)
        assertEquals("$longName（ops@10.0.1.10）", target.accessLabel(includeAliasEndpoint = true))
    }

    @Test
    fun `update lists added and removed skills and MCPs with uninstall notice and installedTools toggle`() {
        YuyuStrings.currentLocale = "zh-CN"
        val entry = BotChangeEntry(
            id = "chg-1",
            action = BotChangeEntry.Action.UPDATE,
            botId = "b1",
            before = BotChangeEntry.CardFields(
                name = "Dev",
                handle = "dev",
                agentId = "claude-code",
                ownTools = listOf(
                    BotToolItem(kind = BotToolItem.Kind.MCP, id = "m1", name = "legacy-db", title = "Legacy DB"),
                ),
                installedTools = true,
            ),
            bot = BotChangeEntry.CardFields(
                name = "Dev",
                handle = "dev",
                agentId = "claude-code",
                ownTools = listOf(
                    BotToolItem(kind = BotToolItem.Kind.SKILL, id = "s1", name = "deploy", title = "Deploy Skill"),
                ),
                installedTools = false,
            ),
        )

        val p = buildBotChangePresentation(entry)
        assertFalse(p.incompleteOnPhone)
        assertEquals(2, p.toolRows.size)

        val added = p.toolRows.first { it.added }
        assertEquals("Deploy Skill", added.label)
        assertEquals("Skill", added.kindLabel)

        val removed = p.toolRows.first { !it.added }
        assertEquals("Legacy DB", removed.label)
        assertEquals("MCP", removed.kindLabel)
        assertEquals("会从电脑上卸载", removed.note)

        val installedRow = p.diffRows.firstOrNull { it.label == "电脑上已装的" }
        assertNotNull(installedRow)
        assertEquals("使用电脑上已装的", installedRow!!.beforeText)
        assertEquals("不使用电脑上已装的", installedRow.afterText)
    }

    @Test
    fun `update lists before and after for agent, model, limits, and roleMarkdown together`() {
        YuyuStrings.currentLocale = "en"
        val entry = BotChangeEntry(
            id = "chg-2",
            action = BotChangeEntry.Action.UPDATE,
            botId = "b1",
            before = BotChangeEntry.CardFields(
                name = "Ops",
                handle = "ops",
                agentId = "claude-code",
                model = "claude-sonnet",
                effort = "low",
                limits = BotLimits(maxConcurrent = 1, maxDaily = 5),
                roleMarkdown = "Old role line 1",
            ),
            bot = BotChangeEntry.CardFields(
                name = "Ops",
                handle = "ops",
                agentId = "codex",
                model = "gpt-5",
                effort = "high",
                limits = BotLimits(maxConcurrent = 3, maxDaily = 20, timeLimitMinutes = 30),
                roleMarkdown = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6",
            ),
        )

        val p = buildBotChangePresentation(entry)
        assertFalse(p.incompleteOnPhone)

        val byLabel = p.diffRows.associateBy { it.label }
        assertEquals("Claude Code", byLabel["Agent"]?.beforeText)
        assertEquals("Codex", byLabel["Agent"]?.afterText)
        assertEquals("claude-sonnet", byLabel["Model"]?.beforeText)
        assertEquals("gpt-5", byLabel["Model"]?.afterText)
        assertEquals("low", byLabel["Effort"]?.beforeText)
        assertEquals("high", byLabel["Effort"]?.afterText)
        assertTrue(byLabel["Limits"]?.beforeText?.contains("1 at once") == true)
        assertTrue(byLabel["Limits"]?.afterText?.contains("30 min each") == true)

        assertNotNull(p.roleChange)
        assertEquals("Old role line 1", p.roleChange!!.beforeMarkdown)
        assertTrue(p.roleChange!!.afterMarkdown.contains("Line 6"))
    }

    @Test
    fun `unshown or unknown field differences mark incompleteOnPhone and hide Apply`() {
        val unknownEntry = BotChangeEntry(
            id = "chg-3",
            action = BotChangeEntry.Action.UPDATE,
            botId = "b1",
            before = BotChangeEntry.CardFields(name = "Dev", handle = "dev"),
            bot = BotChangeEntry.CardFields(name = "Dev", handle = "dev"),
            hasUnknownFieldDiff = true,
        )
        assertTrue(buildBotChangePresentation(unknownEntry).incompleteOnPhone)

        val scopeChanged = BotChangeEntry(
            id = "chg-4",
            action = BotChangeEntry.Action.UPDATE,
            botId = "b1",
            before = BotChangeEntry.CardFields(name = "Dev", handle = "dev", scope = PermissionScope.STANDARD),
            bot = BotChangeEntry.CardFields(name = "Dev", handle = "dev", scope = PermissionScope(PermissionScope.Level.COMMANDS, web = true)),
        )
        assertTrue(buildBotChangePresentation(scopeChanged).incompleteOnPhone)

        val src = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val body = src
            .substringAfter("private fun BotChangeRequestBody(")
            .substringBefore("private fun GenUiRequestBody(")
        assertTrue("if (!presentation.incompleteOnPhone)" in body, "Confirm button must be gated behind !incompleteOnPhone")
        assertTrue("Some changes cannot be fully shown on this phone" in body)
        assertTrue("ExpandableRequestText(" in body, "Role markdown must render inside ExpandableRequestText")
        assertFalse("RequestReasonQuote(" in body, "BotChangeRequestBody must not use non-folding RequestReasonQuote for role")
    }

    @Test
    fun `roleMarkdown longer than 4 lines folds and blocks Apply until expanded`() = runTest {
        val longRole = (1..8).joinToString("\n") { "Role instruction line $it" }
        assertTrue(shouldOfferPreviewExpansion(longRole, collapsedMaxLines = 4, charsPerLine = 34))

        var now = 1_000L
        val folds = RequestFolds(clockMs = { now })
        var expanded by mutableStateOf(false)
        withComposition(
            content = {
                RequestFoldsScope(folds) {
                    RegisterRequestFold(
                        folded = shouldOfferPreviewExpansion(longRole, collapsedMaxLines = 4, charsPerLine = 34) && !expanded,
                    ) { expanded = true }
                }
            },
        ) { pumpFrame ->
            assertTrue(folds.any)
            assertFalse(folds.interceptAllow(allows = false))
            assertTrue(folds.interceptAllow(allows = true))
            pumpFrame()
            assertTrue(expanded)
            assertFalse(folds.any)
            now += ANSWER_PAUSE_MS
            assertFalse(folds.interceptAllow(allows = true))
        }
    }

    private fun decodeBotChange(rawJson: String): BotChangeEntry {
        val obj = YuyuJson.parseToJsonElement(rawJson) as JsonObject
        return (ThreadEntry.fromJson(obj) as ThreadEntry.BotChange).entry
    }

    @Test
    fun `adding a project grant with host-derived legacy fields allows Apply and lists the project`() {
        YuyuStrings.currentLocale = "zh-CN"
        val entry = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-real-add-project",
              "action": "update",
              "botId": "bot-1",
              "before": {
                "name": "Dev",
                "handle": "dev",
                "agentId": "claude-code",
                "grants": [],
                "authorizedHosts": [],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [],
                "scope": {"level": "read", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null}
              },
              "bot": {
                "name": "Dev",
                "handle": "dev",
                "agentId": "claude-code",
                "grants": [
                  {"kind": "project", "hostId": null, "hostName": "MacBook", "path": "/work/yuyu-app", "name": "yuyu-app", "level": "commands"}
                ],
                "authorizedHosts": [
                  {"hostId": null, "hostName": "MacBook", "projectMode": "selected_projects", "projects": [{"path": "/work/yuyu-app", "name": "yuyu-app"}]}
                ],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [
                  {"hostId": null, "projectPath": "/work/yuyu-app", "projectName": "yuyu-app"}
                ],
                "scope": {"level": "commands", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null}
              },
              "outcome": null
            }
            """.trimIndent(),
        )

        val p = buildBotChangePresentation(entry)
        assertFalse(p.incompleteOnPhone)
        assertEquals(1, p.grantDiffRows.size)
        val row = p.grantDiffRows.single()
        assertEquals(BotChangeGrantRow.Kind.ADDED, row.kind)
        assertEquals("yuyu-app", row.title)
        assertEquals("/work/yuyu-app", row.detail)
        assertEquals(BotGrantLevel.COMMANDS, (row.grant as BotGrant.Project).level)
    }

    @Test
    fun `upgrading a folder grant from read to full access allows Apply and shows before and after levels`() {
        YuyuStrings.currentLocale = "zh-CN"
        val entry = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-real-folder-full",
              "action": "update",
              "botId": "bot-1",
              "before": {
                "name": "Docs",
                "handle": "docs",
                "agentId": "claude-code",
                "grants": [
                  {"kind": "folder", "hostId": null, "path": "/Users/dev/notes", "name": "notes", "level": "read"}
                ],
                "authorizedHosts": [
                  {"hostId": null, "projectMode": "selected_projects", "projects": [], "extraFolders": [{"path": "/Users/dev/notes", "name": "notes", "access": "read"}]}
                ],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [],
                "scope": {"level": "read", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null}
              },
              "bot": {
                "name": "Docs",
                "handle": "docs",
                "agentId": "claude-code",
                "grants": [
                  {"kind": "folder", "hostId": null, "path": "/Users/dev/notes", "name": "notes", "level": "full"}
                ],
                "authorizedHosts": [
                  {"hostId": null, "projectMode": "selected_projects", "projects": [], "extraFolders": [{"path": "/Users/dev/notes", "name": "notes", "access": "write"}]}
                ],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [],
                "scope": {"level": "commands", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null}
              },
              "outcome": null
            }
            """.trimIndent(),
        )

        val p = buildBotChangePresentation(entry)
        assertFalse(p.incompleteOnPhone)
        assertEquals(1, p.grantDiffRows.size)
        val row = p.grantDiffRows.single()
        assertEquals(BotChangeGrantRow.Kind.CHANGED, row.kind)
        assertEquals("notes", row.title)
        assertEquals("/Users/dev/notes", row.detail)
        assertEquals(BotGrantLevel.READ, (row.previousGrant as BotGrant.Folder).level)
        assertEquals(BotGrantLevel.FULL, (row.grant as BotGrant.Folder).level)
    }

    @Test
    fun `creating a Bot with grants and derived legacy fields allows Create and shows grants`() {
        YuyuStrings.currentLocale = "zh-CN"
        val entry = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-real-create-grants",
              "action": "create",
              "botId": null,
              "bot": {
                "name": "Release Helper",
                "handle": "release",
                "description": "Checks releases",
                "agentId": "codex",
                "grants": [
                  {"kind": "project", "hostId": null, "path": "/work/yuyu-app", "name": "yuyu-app", "level": "write"}
                ],
                "authorizedHosts": [
                  {"hostId": null, "projectMode": "selected_projects", "projects": [{"path": "/work/yuyu-app", "name": "yuyu-app"}]}
                ],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [
                  {"hostId": null, "projectPath": "/work/yuyu-app", "projectName": "yuyu-app"}
                ],
                "scope": {"level": "edit", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null}
              },
              "before": null,
              "outcome": null
            }
            """.trimIndent(),
        )

        val p = buildBotChangePresentation(entry)
        assertFalse(p.incompleteOnPhone)
        assertTrue(p.showCreateGrantsList)
    }

    @Test
    fun `legacy-only payload without grants still blocks Apply when legacy fields change`() {
        val entry = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-legacy-no-grants",
              "action": "update",
              "botId": "bot-1",
              "before": {
                "name": "Dev",
                "handle": "dev",
                "agentId": "claude-code",
                "authorizedHosts": [],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [],
                "scope": {"level": "read", "web": false}
              },
              "bot": {
                "name": "Dev",
                "handle": "dev",
                "agentId": "claude-code",
                "authorizedHosts": [
                  {"hostId": null, "projectMode": "selected_projects", "projects": [{"path": "/work/yuyu-app", "name": "yuyu-app"}]}
                ],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [
                  {"hostId": null, "projectPath": "/work/yuyu-app", "projectName": "yuyu-app"}
                ],
                "scope": {"level": "commands", "web": true}
              },
              "outcome": null
            }
            """.trimIndent(),
        )

        val p = buildBotChangePresentation(entry)
        assertTrue(p.incompleteOnPhone)
    }

    @Test
    fun unknownGrantFieldBlocksAnOtherwiseVisibleEdit() {
        for (value in listOf("true", "null")) {
            val changed = decodeBotChange(
                """
                {
                  "kind":"bot_change", "id":"grant-edit", "action":"update", "botId":"bot",
                  "before":{"name":"Demo","handle":"demo","grants":[{"kind":"computer","level":"read"}]},
                  "bot":{"name":"Edited","handle":"demo","grants":[{"kind":"computer","level":"read","extra":$value}]}
                }
                """.trimIndent(),
            )
            assertTrue(buildBotChangePresentation(changed).incompleteOnPhone, value)
        }
    }

    @Test
    fun `unknown field diff with grants still blocks, inactivityLimitMinutes and clearing role are shown, and empty update blocks`() {
        YuyuStrings.currentLocale = "zh-CN"

        // Unknown field changed alongside grants must still block Apply.
        val unknownField = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-unknown-with-grants",
              "action": "update",
              "botId": "bot-1",
              "before": {"name": "Dev", "handle": "dev", "grants": [], "futureFlag": false},
              "bot": {"name": "Dev", "handle": "dev", "grants": [], "futureFlag": true},
              "outcome": null
            }
            """.trimIndent(),
        )
        assertTrue(buildBotChangePresentation(unknownField).incompleteOnPhone)

        // Changing only inactivityLimitMinutes is surfaced in the Limits diff row.
        val inactivityChanged = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-inactivity-only",
              "action": "update",
              "botId": "bot-1",
              "before": {
                "name": "Dev",
                "handle": "dev",
                "agentId": "claude-code",
                "grants": [],
                "authorizedHosts": [],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [],
                "scope": {"level": "read", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null}
              },
              "bot": {
                "name": "Dev",
                "handle": "dev",
                "agentId": "claude-code",
                "grants": [],
                "authorizedHosts": [],
                "unassignedTargetPolicy": "ask",
                "targetMode": "selected",
                "targets": [],
                "scope": {"level": "read", "web": true},
                "limits": {"maxConcurrent": null, "maxDaily": null, "timeLimitMinutes": null, "maxUnattendedRounds": null, "inactivityLimitMinutes": 15}
              },
              "outcome": null
            }
            """.trimIndent(),
        )
        val inactivityPres = buildBotChangePresentation(inactivityChanged)
        assertFalse(inactivityPres.incompleteOnPhone)
        val limitsRow = inactivityPres.diffRows.firstOrNull { it.label == YuyuStrings.t("Limits") }
        assertNotNull(limitsRow)
        assertEquals(YuyuStrings.t("Unlimited"), limitsRow!!.beforeText)
        assertTrue(limitsRow.afterText.contains("15"))

        // Clearing roleMarkdown lists the role removal explicitly.
        val clearedRole = decodeBotChange(
            """
            {
              "kind": "bot_change",
              "id": "chg-clear-role",
              "action": "role_edit",
              "botId": "bot-1",
              "before": {"name": "Dev", "handle": "dev", "grants": [], "roleMarkdown": "Always run tests."},
              "bot": {"name": "Dev", "handle": "dev", "grants": [], "roleMarkdown": ""},
              "outcome": null
            }
            """.trimIndent(),
        )
        val clearedPres = buildBotChangePresentation(clearedRole)
        assertFalse(clearedPres.incompleteOnPhone)
        assertNotNull(clearedPres.roleChange)
        assertEquals("Always run tests.", clearedPres.roleChange!!.beforeMarkdown)
        assertEquals("", clearedPres.roleChange!!.afterMarkdown)

        // An update card that cannot display a single change must block Apply.
        val noVisibleChange = BotChangeEntry(
            id = "chg-empty-update",
            action = BotChangeEntry.Action.UPDATE,
            botId = "bot-1",
            before = BotChangeEntry.CardFields(name = "Dev", handle = "dev", grants = emptyList()),
            bot = BotChangeEntry.CardFields(name = "Dev", handle = "dev", grants = emptyList()),
        )
        assertTrue(buildBotChangePresentation(noVisibleChange).incompleteOnPhone)
    }

    @Test
    fun sshGrantIncreasesNeedATrustedNameAndEndpoint() {
        val read = BotGrant.Ssh("one", "proposed")
        val exec = read.copy(level = BotSshGrantLevel.EXEC)
        val before = BotChangeEntry.CardFields(name = "Dev", grants = listOf(read))
        val entry = BotChangeEntry(
            id = "change", action = BotChangeEntry.Action.UPDATE, before = before,
            bot = before.copy(grants = listOf(exec)),
        )
        val server = ManagedSshServer("one", alias = "Gateway", username = "ops", host = "first.example")
        fun lookup(vararg servers: ManagedSshServer) = BotGrantLookup.from(
            HostUiState(id = "home", name = "Home", sshServers = servers.toList()),
        )
        for (change in listOf(entry, entry.copy(action = BotChangeEntry.Action.CREATE, before = null))) {
            assertTrue(buildBotChangePresentation(change).incompleteOnPhone)
            assertTrue(buildBotChangePresentation(change, lookup(server.copy(host = ""))).incompleteOnPhone)
            assertTrue(buildBotChangePresentation(change, lookup(server.copy(alias = ""))).incompleteOnPhone)
            assertTrue(buildBotChangePresentation(change, lookup(server.copy(deletedAt = 1.0))).incompleteOnPhone)
            assertFalse(buildBotChangePresentation(change, lookup(server)).incompleteOnPhone)
        }
        assertFalse(buildBotChangePresentation(entry.copy(before = entry.bot, bot = before)).incompleteOnPhone)
        assertFalse(buildBotChangePresentation(entry.copy(bot = before.copy(grants = emptyList()))).incompleteOnPhone)
    }

    @Test
    fun namedSshGrantShowsVerifiedEndpoint() {
        val server = YuyuJson.decodeFromString<ManagedSshServer>(
            """{"id":"db","alias":"db-1","name":"生产库","username":"ops","host":"10.0.1.10"}""",
        )
        val old = YuyuJson.decodeFromString<ManagedSshServer>(
            """{"id":"old","alias":"backup","username":"ops","host":"10.0.1.11"}""",
        )
        val hidden = YuyuJson.decodeFromString<ManagedSshServer>(
            """{"id":"other","alias":"db-2","name":"test\n\u202Eprod","username":"ops","host":"example.org","port":2222}""",
        )
        val state = HostUiState(id = "host", name = "Host", sshServers = listOf(server, old, hidden))
        val lookup = BotGrantLookup.from(state)
        fun title(id: String) = resolveBotGrantDisplay(BotGrant.Ssh(id, "untrusted"), lookup).title
        YuyuStrings.currentLocale = "zh-CN"
        assertEquals("生产库（ops@10.0.1.10）", title("db"))
        assertEquals("backup", title("old"))
        assertEquals("test ↵ [U+202E]prod（ops@example.org:2222）", title("other"))
        YuyuStrings.currentLocale = "en"
        assertEquals("生产库 (ops@10.0.1.10)", title("db"))
        val detailed = YuyuJson.decodeFromString<SshVaultServer>(
            """{"id":"db","alias":"db-1","name":"生产库","username":"ops","host":"10.0.1.10"}""",
        )
        assertEquals(title("db"), detailed.displayLabel())
        assertEquals("db-1", detailed.copy(name = null).displayLabel())
        val twin = server.copy(id = "second")
        val shared = BotGrantLookup.from(state.copy(sshServers = listOf(server, twin)))
        assertEquals("生产库 (ops@10.0.1.10, db)", shared.resolveSshName("db"))
        assertEquals("生产库 (ops@10.0.1.10, second)", shared.resolveSshName("second"))
    }

    @Test
    fun `grant rows look up true computer, project, and SSH names by ID, sanitize newlines, and render separate level pills`() {
        YuyuStrings.currentLocale = "zh-CN"

        val hostState = HostUiState(
            id = "host-self",
            name = "我的 MacBook",
            projects = listOf(Project(path = "/work/local-repo", name = "本地仓库真名")),
            botTargets = listOf(
                BotHostTarget(hostId = null, name = "我的 MacBook", isSelf = true),
                BotHostTarget(
                    hostId = "host-prod",
                    name = "生产构建机",
                    projects = listOf(BotHostProject(path = "/srv/prod-api", name = "生产接口")),
                ),
            ),
            sshServers = listOf(
                ManagedSshServer(id = "srv-prod", alias = "生产数据库", host = "10.0.0.5", username = "ops"),
            ),
        )
        val lookup = BotGrantLookup.from(hostState)

        // 1. Agent-spoofed hostName with newline + "读取" and fake row: lookup ignores hostName,
        //    no newline can split the row, and the grant's real FULL level stays on its own pill.
        val spoofedComputer = BotGrant.Computer(
            hostId = "host-prod",
            hostName = "我的 MacBook · 读取\n+ notes · /Users/me/notes",
            level = BotGrantLevel.FULL,
        )
        val spoofedDisplay = resolveBotGrantDisplay(spoofedComputer, lookup)
        assertEquals("整台电脑", spoofedDisplay.title)
        assertEquals("生产构建机", spoofedDisplay.detail)
        assertFalse('\n' in spoofedDisplay.title)
        assertFalse('\n' in spoofedDisplay.detail.orEmpty())
        assertFalse("读取" in spoofedDisplay.detail.orEmpty())

        // Even when a path itself contains a newline and "读取", it renders on one line with ↵,
        // and the real FULL access level stays separate on the grant pill.
        val newlineFolder = BotGrant.Folder(
            hostId = "host-prod",
            hostName = "假电脑名",
            path = "/Users/me/notes\n读取",
            name = "安全只读\n假名字",
            level = BotGrantLevel.FULL,
        )
        val folderDisplay = resolveBotGrantDisplay(newlineFolder, lookup)
        assertFalse('\n' in folderDisplay.title, folderDisplay.title)
        assertFalse('\n' in folderDisplay.detail.orEmpty(), folderDisplay.detail.orEmpty())
        assertTrue("\u21B5" in folderDisplay.title, folderDisplay.title)
        assertTrue("生产构建机 · /Users/me/notes \u21B5 读取" == folderDisplay.detail, folderDisplay.detail.orEmpty())

        // 2. Unknown remote computer ID without a name (or with a spoofed name) shows its ID,
        //    never the current computer's name or "这台电脑".
        val unknownRemoteNoName = BotGrant.Computer(hostId = "host-unlisted-9", hostName = null, level = BotGrantLevel.FULL)
        val unknownRemoteSpoofed = BotGrant.Computer(hostId = "host-unlisted-9", hostName = "我的 MacBook", level = BotGrantLevel.FULL)
        for (grant in listOf(unknownRemoteNoName, unknownRemoteSpoofed)) {
            val d = resolveBotGrantDisplay(grant, lookup)
            assertEquals("host-unlisted-9", d.detail)
            assertFalse(d.detail!!.contains("我的 MacBook"), d.detail)
            assertFalse(d.detail!!.contains("这台电脑"), d.detail)
        }

        // 3. Local computer (hostId == null) always uses true local name, ignoring spoofed hostName.
        val localSpoofed = BotGrant.Computer(hostId = null, hostName = "假电脑", level = BotGrantLevel.READ)
        assertEquals("我的 MacBook", resolveBotGrantDisplay(localSpoofed, lookup).detail)
        // Without a known local host name, falls back to "这台电脑".
        assertEquals("这台电脑", resolveBotGrantDisplay(localSpoofed, BotGrantLookup.EMPTY).detail)

        // 4. Project uses registered true name + full path; unregistered project uses last path segment + full path.
        val registeredProj = BotGrant.Project(
            hostId = "host-prod",
            hostName = "假电脑",
            path = "/srv/prod-api",
            name = "假项目名",
            level = BotGrantLevel.COMMANDS,
        )
        val regDisp = resolveBotGrantDisplay(registeredProj, lookup)
        assertEquals("生产接口", regDisp.title)
        assertEquals("生产构建机 · /srv/prod-api", regDisp.detail)

        val unregisteredProj = BotGrant.Project(
            hostId = "host-unlisted-9",
            hostName = "我的 MacBook",
            path = "/opt/secret-repo",
            name = "无害名字",
            level = BotGrantLevel.WRITE,
        )
        val unregDisp = resolveBotGrantDisplay(unregisteredProj, lookup)
        assertEquals("secret-repo", unregDisp.title)
        assertEquals("host-unlisted-9 · /opt/secret-repo", unregDisp.detail)

        // 5. SSH uses true server alias by serverId, or serverId when unlisted (never agent-supplied name).
        val knownSsh = BotGrant.Ssh(serverId = "srv-prod", name = "测试机\n读取", level = BotSshGrantLevel.EXEC)
        assertEquals("生产数据库", resolveBotGrantDisplay(knownSsh, lookup).title)
        val unknownSsh = BotGrant.Ssh(serverId = "srv-unknown-7", name = "测试机", level = BotSshGrantLevel.EXEC)
        assertEquals("srv-unknown-7", resolveBotGrantDisplay(unknownSsh, lookup).title)

        // 6. Duplicate computer names are disambiguated with ID / This computer.
        val dupLookup = BotGrantLookup(
            selfHostId = "host-1",
            selfHostName = "MacBook",
            hostNamesById = mapOf("host-2" to "MacBook"),
        )
        assertEquals("MacBook (这台电脑)", resolveBotGrantDisplay(BotGrant.Computer(hostId = null, level = BotGrantLevel.READ), dupLookup).detail)
        assertEquals("MacBook (host-2)", resolveBotGrantDisplay(BotGrant.Computer(hostId = "host-2", level = BotGrantLevel.FULL), dupLookup).detail)

        // 7. Update card add / remove / level-change rows and create card list carry trusted names, full paths, and separate grants.
        val updateEntry = BotChangeEntry(
            id = "chg-trusted-grants",
            action = BotChangeEntry.Action.UPDATE,
            botId = "bot-1",
            before = BotChangeEntry.CardFields(
                name = "Ops",
                handle = "ops",
                grants = listOf(
                    registeredProj.copy(level = BotGrantLevel.READ),
                    localSpoofed,
                ),
            ),
            bot = BotChangeEntry.CardFields(
                name = "Ops",
                handle = "ops",
                grants = listOf(
                    registeredProj.copy(level = BotGrantLevel.FULL),
                    spoofedComputer,
                    unknownRemoteNoName,
                    knownSsh,
                ),
            ),
        )
        val pres = buildBotChangePresentation(updateEntry, lookup)
        assertFalse(pres.incompleteOnPhone)

        val changedProj = pres.grantDiffRows.first { it.kind == BotChangeGrantRow.Kind.CHANGED }
        assertEquals("生产接口", changedProj.title)
        assertEquals("生产构建机 · /srv/prod-api", changedProj.detail)
        assertEquals(BotGrantLevel.READ, (changedProj.previousGrant as BotGrant.Project).level)
        assertEquals(BotGrantLevel.FULL, (changedProj.grant as BotGrant.Project).level)

        val addedProd = pres.grantDiffRows.first { it.kind == BotChangeGrantRow.Kind.ADDED && it.detail == "生产构建机" }
        assertEquals("整台电脑", addedProd.title)
        assertEquals(BotGrantLevel.FULL, (addedProd.grant as BotGrant.Computer).level)

        val addedUnknown = pres.grantDiffRows.first { it.kind == BotChangeGrantRow.Kind.ADDED && it.detail == "host-unlisted-9" }
        assertEquals("整台电脑", addedUnknown.title)

        val addedSsh = pres.grantDiffRows.first { it.kind == BotChangeGrantRow.Kind.ADDED && it.grant is BotGrant.Ssh }
        assertEquals("生产数据库", addedSsh.title)

        val removedLocal = pres.grantDiffRows.first { it.kind == BotChangeGrantRow.Kind.REMOVED }
        assertEquals("我的 MacBook", removedLocal.detail)

        // Source guard: RequestDockAndCards renders BotGrantLevelBadge separately for both update and create grant lists.
        val dockSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val body = dockSrc
            .substringAfter("private fun BotChangeRequestBody(")
            .substringBefore("private fun GenUiRequestBody(")
        assertTrue("BotGrantLookup.from(" in body)
        assertTrue("FlowRow(" in body, "Level-change badges must wrap via FlowRow on narrow/large-font screens")
        assertTrue("grant = row.previousGrant" in body)
        assertTrue("BotGrantLevelBadge(row.grant)" in body || "grant = row.grant" in body)
        assertTrue("presentation.createGrantRows" in body)
    }

    @Test
    fun `new Bot and Bot settings grant displays follow home computer switches, ignore spoofed names, and name computer in Full access dialog`() {
        YuyuStrings.currentLocale = "zh-CN"

        val hostA = HostUiState(
            id = "host-a",
            name = "办公室 Mac",
            projects = listOf(Project(path = "/work/a-repo", name = "A 项目")),
            botTargets = listOf(
                BotHostTarget(hostId = null, name = "办公室 Mac", isSelf = true),
                BotHostTarget(hostId = "host-b", name = "家里 Mac mini"),
            ),
            sshServers = listOf(ManagedSshServer(id = "srv-1", alias = "生产机", host = "10.0.0.1", username = "ops")),
        )
        val hostB = HostUiState(
            id = "host-b",
            name = "家里 Mac mini",
            projects = listOf(Project(path = "/work/b-repo", name = "B 项目")),
            botTargets = listOf(
                BotHostTarget(hostId = null, name = "家里 Mac mini", isSelf = true),
                BotHostTarget(hostId = "host-a", name = "办公室 Mac"),
            ),
        )
        val lookupA = BotGrantLookup.from(hostA)
        val lookupB = BotGrantLookup.from(hostB)

        // Spoofed hostName vs real ID: always shows real computer name; missing name for unknown ID shows ID, never current computer.
        val spoofed = BotGrant.Computer(hostId = "host-b", hostName = "办公室 Mac", level = BotGrantLevel.FULL)
        assertEquals("家里 Mac mini", resolveBotGrantDisplay(spoofed, lookupA).detail)
        assertEquals("整台电脑 · 家里 Mac mini", formatBotGrantDialogTarget(spoofed, lookupA))

        val unlisted = BotGrant.Computer(hostId = "host-ghost-7", hostName = null, level = BotGrantLevel.FULL)
        val unlistedDisp = resolveBotGrantDisplay(unlisted, lookupA)
        assertEquals("host-ghost-7", unlistedDisp.detail)
        assertFalse(unlistedDisp.detail!!.contains("办公室 Mac"))
        assertEquals("整台电脑 · host-ghost-7", formatBotGrantDialogTarget(unlisted, lookupA))

        // Switching Home computer on NewBotScreen from A to B updates hostId == null grants to B (matching submit target).
        val localComputer = BotGrant.Computer(hostId = null, hostName = "假名字", level = BotGrantLevel.FULL)
        val localProject = BotGrant.Project(hostId = null, hostName = "假名字", path = "/work/b-repo", name = "假项目", level = BotGrantLevel.FULL)
        assertEquals("办公室 Mac", resolveBotGrantDisplay(localComputer, lookupA).detail)
        assertEquals("家里 Mac mini", resolveBotGrantDisplay(localComputer, lookupB).detail)
        assertEquals("家里 Mac mini · /work/b-repo", resolveBotGrantDisplay(localProject, lookupB).detail)
        assertEquals("B 项目 (家里 Mac mini · /work/b-repo)", formatBotGrantDialogTarget(localProject, lookupB))
        assertEquals("整台电脑 · 家里 Mac mini", formatBotGrantDialogTarget(localComputer, lookupB))

        // Source guard: NewBotScreen and BotSettingsScreen use resolveBotGrantDisplay + BotGrantLookup.from,
        // wrap full paths (no grantTitle/grantSubtitle), and BotV2Common removed the unused legacy helpers.
        val newBotSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/NewBotScreen.kt").readText()
        assertTrue("BotGrantLookup.from(hostState, appState.hosts)" in newBotSrc)
        assertTrue("resolveBotGrantDisplay(grant, grantLookup)" in newBotSrc)
        assertTrue("BotGrantLookup.from(promptHostState, appState.hosts)" in newBotSrc)
        assertTrue("formatBotGrantDialogTarget(target, promptLookup)" in newBotSrc)
        assertFalse("BotV2Labels.grantTitle(" in newBotSrc)
        assertFalse("BotV2Labels.grantSubtitle(" in newBotSrc)

        val settingsSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotSettingsScreen.kt").readText()
        assertTrue("BotGrantLookup.from(" in settingsSrc)
        assertTrue("resolveBotGrantDisplay(grant, grantLookup)" in settingsSrc)
        assertTrue("formatBotGrantDialogTarget(target, dialogLookup)" in settingsSrc)
        assertFalse("BotV2Labels.grantTitle(" in settingsSrc)
        assertFalse("BotV2Labels.grantSubtitle(" in settingsSrc)

        val commonSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/bots/BotV2Common.kt").readText()
        assertFalse("fun grantTitle(" in commonSrc)
        assertFalse("fun grantSubtitle(" in commonSrc)
    }

    @Test
    fun `missing lookup detection triggers one-shot refresh for unknown computer or SSH IDs and stays quiet once known`() {
        val initialLookup = BotGrantLookup(
            selfHostId = "host-self",
            selfHostName = "MacBook",
            hostNamesById = mapOf("host-known" to "Build Box"),
            projectNamesByHostAndPath = mapOf(("host-known" to "/srv/app") to "App"),
            sshNamesById = mapOf("srv-known" to "prod-db"),
        )

        val knownOnly = listOf(
            BotGrant.Computer(hostId = "host-known", level = BotGrantLevel.READ),
            BotGrant.Project(hostId = "host-known", path = "/srv/app", level = BotGrantLevel.COMMANDS),
            BotGrant.Ssh(serverId = "srv-known", level = BotSshGrantLevel.READ),
        )
        assertEquals(BotGrantMissingLookup(needsBotTargets = false, needsSshServers = false), botGrantsMissingLookup(knownOnly, initialLookup))

        val unknownHost = listOf(BotGrant.Computer(hostId = "host-new", level = BotGrantLevel.FULL))
        assertEquals(BotGrantMissingLookup(needsBotTargets = true, needsSshServers = false), botGrantsMissingLookup(unknownHost, initialLookup))

        val unknownSsh = listOf(BotGrant.Ssh(serverId = "srv-new", level = BotSshGrantLevel.EXEC))
        assertEquals(BotGrantMissingLookup(needsBotTargets = false, needsSshServers = true), botGrantsMissingLookup(unknownSsh, initialLookup))

        // After refresh populates the directory, the same grant resolves to its true name and needs no more refresh.
        val refreshedLookup = initialLookup.copy(
            hostNamesById = initialLookup.hostNamesById + ("host-new" to "新配对构建机"),
            sshNamesById = initialLookup.sshNamesById + ("srv-new" to "新生产库"),
        )
        assertEquals("新配对构建机", resolveBotGrantDisplay(unknownHost.single(), refreshedLookup).detail)
        assertEquals("新生产库", resolveBotGrantDisplay(unknownSsh.single(), refreshedLookup).title)
        assertFalse(botGrantsMissingLookup(unknownHost + unknownSsh, refreshedLookup).any)

        // Source guard: BotChangeRequestBody refreshes at most once per card and never loops.
        val dockSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val body = dockSrc
            .substringAfter("private fun BotChangeRequestBody(")
            .substringBefore("private fun GenUiRequestBody(")
        assertTrue("botGrantsMissingLookup(" in body)
        assertTrue("BotGrantLookupRefresher(" in body)
        assertTrue("refreshBotTargets()" in body)
        assertTrue("refreshSshServers()" in body)
    }

    @Test
    fun `Bot name, handle, and proposer with embedded line breaks stay single-line with return mark`() {
        YuyuStrings.currentLocale = "zh-CN"
        val entry = BotChangeEntry(
            id = "chg-nl-name",
            action = BotChangeEntry.Action.UPDATE,
            botId = "bot-1",
            before = BotChangeEntry.CardFields(name = "Dev", handle = "dev"),
            bot = BotChangeEntry.CardFields(name = "Dev\n只读", handle = "dev\nfake"),
        )
        val pres = buildBotChangePresentation(entry)
        val nameRow = pres.diffRows.first { it.label == YuyuStrings.t("Name") }
        assertFalse('\n' in nameRow.afterText, nameRow.afterText)
        assertEquals("Dev \u21B5 只读", nameRow.afterText)
        val handleRow = pres.diffRows.first { it.label == YuyuStrings.t("Handle") }
        assertFalse('\n' in handleRow.afterText, handleRow.afterText)
        assertTrue("\u21B5" in handleRow.afterText, handleRow.afterText)

        val dockSrc = File("src/main/kotlin/com/anzhiyu/yuyucode/android/ui/requests/RequestDockAndCards.kt").readText()
        val body = dockSrc
            .substringAfter("private fun BotChangeRequestBody(")
            .substringBefore("private fun GenUiRequestBody(")
        assertTrue("visibleRequestSingleLine(fields.name" in body)
        assertTrue("visibleRequestSingleLine(proposer)" in body)
    }

    @Test
    fun `duplicate SSH server aliases append username and address to distinguish servers`() {
        YuyuStrings.currentLocale = "zh-CN"

        val hostState = HostUiState(
            id = "host-self",
            name = "MacBook",
            sshServers = listOf(
                ManagedSshServer(id = "srv-prod-a", alias = "生产库", host = "10.0.1.10", port = 22, username = "ops"),
                ManagedSshServer(id = "srv-prod-b", alias = "生产库", host = "10.0.2.20", port = 2222, username = "root"),
                ManagedSshServer(id = "srv-unique", alias = "测试机", host = "10.0.3.30", port = 22, username = "dev"),
                ManagedSshServer(id = "srv-same-1", alias = "跳板机", host = "10.0.9.1", port = 22, username = "jump"),
                ManagedSshServer(id = "srv-same-2", alias = "跳板机", host = "10.0.9.1", port = 22, username = "jump"),
                ManagedSshServer(id = "srv-nouser-1", alias = "网关", host = "gw1.internal", port = 22, username = ""),
                ManagedSshServer(id = "srv-nouser-2", alias = "网关", host = "gw2.internal", port = 2200, username = ""),
            ),
        )
        val lookup = BotGrantLookup.from(hostState)

        // Two servers sharing alias "生产库" show user@host and user@host:port respectively.
        val grantA = BotGrant.Ssh(serverId = "srv-prod-a", name = "假名字", level = BotSshGrantLevel.READ)
        val grantB = BotGrant.Ssh(serverId = "srv-prod-b", name = "假名字", level = BotSshGrantLevel.EXEC)
        assertEquals("生产库 (ops@10.0.1.10)", resolveBotGrantDisplay(grantA, lookup).title)
        assertEquals("生产库 (root@10.0.2.20:2222)", resolveBotGrantDisplay(grantB, lookup).title)
        assertEquals("生产库 (root@10.0.2.20:2222)", formatBotGrantDialogTarget(grantB, lookup))

        // Unique alias stays clean without redundant address suffix.
        val uniqueGrant = BotGrant.Ssh(serverId = "srv-unique", level = BotSshGrantLevel.READ)
        assertEquals("测试机", resolveBotGrantDisplay(uniqueGrant, lookup).title)

        // Two servers with identical alias AND identical user@host still disambiguate with ID.
        val same1 = BotGrant.Ssh(serverId = "srv-same-1", level = BotSshGrantLevel.READ)
        val same2 = BotGrant.Ssh(serverId = "srv-same-2", level = BotSshGrantLevel.EXEC)
        assertEquals("跳板机 (jump@10.0.9.1, srv-same-1)", resolveBotGrantDisplay(same1, lookup).title)
        assertEquals("跳板机 (jump@10.0.9.1, srv-same-2)", resolveBotGrantDisplay(same2, lookup).title)

        // Missing username formats cleanly as host / host:port without a stray leading '@'.
        assertEquals("网关 (gw1.internal)", resolveBotGrantDisplay(BotGrant.Ssh(serverId = "srv-nouser-1", level = BotSshGrantLevel.READ), lookup).title)
        assertEquals("网关 (gw2.internal:2200)", resolveBotGrantDisplay(BotGrant.Ssh(serverId = "srv-nouser-2", level = BotSshGrantLevel.READ), lookup).title)
    }
}