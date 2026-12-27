package com.anzhiyu.yuyucode.android.ui.hosts

import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.kit.model.HostAdminEvent
import com.anzhiyu.yuyucode.kit.model.HostConfigSyncState
import com.anzhiyu.yuyucode.kit.model.HostSyncConflict
import com.anzhiyu.yuyucode.kit.model.HostSyncIssue
import com.anzhiyu.yuyucode.kit.yuyu.HostMessage

/**
 * What the Cloud sync page makes of the state a computer sends. The sample is held against the
 * computer's own types, so a field or a value that changes there fails here.
 */
class HostSyncTextTest {
    private val localeBefore = YuyuStrings.currentLocale
    private val languageBefore = HostMessage.showsChinese

    @BeforeEach
    fun showEnglish() {
        YuyuStrings.currentLocale = "en"
        HostMessage.showsChinese = YuyuStrings::isChinese
    }

    @AfterEach
    fun restoreLanguage() {
        YuyuStrings.currentLocale = localeBefore
        HostMessage.showsChinese = languageBefore
    }

    private fun json(text: String): JsonObject = Json.parseToJsonElement(text).jsonObject

    private operator fun JsonObject.plus(changes: String): JsonObject = JsonObject(toMap() + json(changes))

    // Nobody knows the other computer's name in the conflict, and its item has none.
    private val sample = json(
        """
        {
          "enabled": true, "status": "idle", "plan": "pro", "cloudOff": false, "keyInitialized": true,
          "keyFingerprint": "9f2c41aa07be63d1", "lastKeyVerifiedAt": 1000, "lastSyncAt": 2000,
          "vaultGeneration": 2, "objectCount": 40, "syncedDomainCount": 12, "usedBytes": 1024, "quotaBytes": 4096,
          "coreDomains": {
            "settings": true, "themes": false, "skills": true, "mcp": true, "workflows": true,
            "commands-roles": true, "plugins": true, "memory": true, "secrets": true, "hosts-network": true,
            "tasks-board": true, "client-prefs": true
          },
          "optionalDomains": {"botPersonas": true, "routines": false, "sshBookmarks": true, "modelProviders": false},
          "backendId": "own-relay:home",
          "availableBackends": [{"id": "own-relay:home", "name": "Home", "kind": "own-relay"}],
          "relayPushEnabled": true, "autoTrustPairedKeyHandoff": false, "requireExecutableGate": true,
          "pendingApprovals": [{
            "id": "gate_1", "kind": "mcp_stdio", "domain": "mcp", "itemId": "server:s1", "sourceDevice": null,
            "summary": "postgres", "command": "npx", "args": ["-y", "server-postgres"], "checksum": "abc",
            "status": "pending", "createdAt": 1000, "updatedAt": 1000
          }],
          "conflicts": [{
            "id": "conf_1", "domain": "themes", "itemId": "nordic-frost", "title": "nordic-frost",
            "detectedAt": 1000, "localUpdatedAt": 1000, "remoteUpdatedAt": 1001,
            "localDeviceName": "Mac Studio", "remoteDeviceName": "", "localPreview": "a", "remotePreview": "b"
          }],
          "snapshots": [], "maxSnapshots": 10,
          "handoff": {
            "requestId": "handoff-in-1", "direction": "incoming", "peerDeviceId": "dev_2",
            "peerDeviceName": "MacBook Air", "viaLabel": "noise", "sasCode": "482 917", "createdAt": 1000,
            "expiresAt": 9999, "status": "pending"
          },
          "onlinePeers": [{"hostId": "dev_2", "name": "MacBook Air", "platform": "darwin"}],
          "managePlanUrl": "https://example.com/account/",
          "issues": [
            {"domain": "skills", "itemId": "custom:s1", "title": "pdf-tools", "reason": "too_large"},
            {"domain": "commands-roles", "itemId": "role:r1", "title": "Reviewer", "reason": "quota"}
          ],
          "error": null, "errorCode": null
        }
        """,
    )

    private fun state(changes: String = "{}"): HostConfigSyncState = received(sample + changes)

    private fun received(state: JsonObject): HostConfigSyncState {
        val event = JsonObject(mapOf("type" to JsonPrimitive("sync.changed"), "state" to state))
        return (HostAdminEvent.fromJson(event) as HostAdminEvent.SyncChanged).state
    }

    /** The object, or the first of the list, under [field] in the sample. */
    private fun entry(field: String, changes: String = "{}"): JsonObject {
        val value = sample.getValue(field)
        return ((value as? JsonArray)?.first() ?: value).jsonObject + changes
    }

    // The computer's own types

    private val types: String by lazy {
        generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "src/shared/config-sync.ts") }.first { it.isFile }.readText()
    }

    private fun declared(start: String, end: String): String {
        assertTrue(start in types, start)
        return types.substringAfter(start).substringBefore(end)
    }

    /** The fields of a type, each with whether every computer sends it. */
    private fun fields(type: String): Map<String, Boolean> =
        Regex("""^  (\w+)(\??): """, RegexOption.MULTILINE)
            .findAll(declared("export interface $type {\n", "\n}"))
            .associate { it.groupValues[1] to it.groupValues[2].isEmpty() }

    /** The texts that a type or a list of them allows. */
    private fun choices(start: String): Set<String> =
        Regex("""'([\w-]+)'""").findAll(declared(start, "\n\n")).map { it.groupValues[1] }.toSet()

    @Test
    fun `the sample is what a computer sends`() {
        val parts = mapOf(
            "ConfigSyncState" to sample,
            "SyncOptionalDomains" to entry("optionalDomains"),
            "ConfigSyncBackendOption" to entry("availableBackends"),
            "PendingExecutableApproval" to entry("pendingApprovals"),
            "ConfigSyncConflictItem" to entry("conflicts"),
            "ConfigSyncKeyHandoffRequest" to entry("handoff"),
            "ConfigSyncOnlinePeer" to entry("onlinePeers"),
            "SyncIssue" to entry("issues"),
        )
        for ((type, sent) in parts) {
            val fields = fields(type)
            assertEquals(emptySet<String>(), sent.keys - fields.keys, "$type has no such fields")
            assertEquals(emptySet<String>(), fields.filterValues { it }.keys - sent.keys, "$type has these too")
        }
        // The page has a row for each.
        val core = choices("export const CONFIG_SYNC_CORE_DOMAINS = [")
        assertEquals(core, entry("coreDomains").keys)
        assertEquals(core, SYNC_CORE_DOMAINS.toSet())
        assertEquals(fields("SyncOptionalDomains").keys, SYNC_OPTIONAL_DOMAINS.toSet())
    }

    @Test
    fun `reads an older computer's state without the lists that came later`() {
        val later = setOf("pendingApprovals", "conflicts", "handoff", "onlinePeers", "issues", "availableBackends")
        val older = received(JsonObject(sample - later))
        assertEquals(HostSyncStanding.SYNCED, older.standing)
        assertEquals(0, older.pendingAttentionCount)
        assertNull(older.issuesTitle)
    }

    // Where sync stands

    @TestFactory
    fun `reads each sync status`(): List<DynamicTest> {
        val texts = mapOf(
            "idle" to "Synced · Live push active",
            "syncing" to "Syncing…",
            "account_confirm" to "Waiting for you",
            "generation_mismatch" to "Waiting for you",
            "locked" to "Waiting for you",
            "pro_required" to "Not synced",
            "disabled" to "Off",
            "error" to "Sync error",
        )
        assertEquals(choices("export type SyncStateKind ="), texts.keys)
        return texts.map { (status, text) ->
            DynamicTest.dynamicTest(status) {
                assertEquals(text, state("""{"status": "$status"}""").standingText)
            }
        }
    }

    @Test
    fun `an unrecognized status is unknown even after a successful sync`() {
        val future = state("""{"status": "a_status_from_a_later_version", "error": "internal_code"}""")
        assertEquals(HostSyncStanding.UNKNOWN, future.standing)
        assertEquals("Unknown", future.standingText)
        assertNull(future.standingDetail)
        assertEquals("Unknown", state("""{"status": "a_status_from_a_later_version"}""").standingText)
    }

    @Test
    fun `only a finished sync reads as synced`() {
        assertEquals("Synced", state("""{"relayPushEnabled": false}""").standingText)
        assertEquals("Not synced", state("""{"lastSyncAt": null}""").standingText)
        assertEquals("Sync error", state("""{"error": "No network"}""").standingText)
        for (status in listOf("locked", "disabled")) {
            val sent = state("""{"status": "$status", "keyInitialized": false}""")
            assertEquals(HostSyncStanding.NO_KEY, sent.standing, status)
        }
    }

    @Test
    fun `says what to do on the computer instead of its internal words`() {
        // The status, the computer's own words with it, and what the page says.
        val cases = listOf(
            Triple(
                "account_confirm", null,
                "The content on this computer was synced with another account. " +
                    "Confirm on the computer whether to merge it.",
            ),
            Triple(
                "generation_mismatch", "Vault generation mismatch: local=3, remote=4",
                "The synced content in the cloud was reset. Confirm on the computer to go on syncing.",
            ),
            Triple(
                "locked", "The vault is encrypted with another key",
                "The cloud content has a new recovery code. Enter it on the computer.",
            ),
            Triple("pro_required", "pro_required", "The current account plan does not include cloud sync."),
            Triple("error", "No network [network]", "see why on the Cloud sync page of the computer"),
            Triple("idle", "No network [network]", "see why on the Cloud sync page of the computer"),
            Triple("idle", null, null),
            // The last failure, sent again while the computer retries and once sync is off.
            Triple("syncing", "No network", null),
            Triple("disabled", "No network", null),
        )
        for ((status, error, words) in cases) {
            val sent = state("""{"status": "$status", "error": ${JsonPrimitive(error)}}""")
            assertEquals(words, sent.standingDetail, status)
        }
    }

    // What syncs

    @Test
    fun `a kind of content the computer did not send is unknown`() {
        val some = state(
            """{"coreDomains": {"settings": true, "themes": false}, "optionalDomains": {"routines": false}}""",
        )
        assertEquals(true, some.syncs("settings"))
        assertEquals(false, some.syncs("themes"))
        assertEquals(false, some.syncs("routines"))
        assertNull(some.syncs("memory"))
        assertNull(some.syncs("botPersonas"))

        val domains = SYNC_CORE_DOMAINS + SYNC_OPTIONAL_DOMAINS + "optional" + "a_kind_from_a_later_version"
        val names = domains.map { syncDomainName(it) }
        assertEquals(domains.size, names.toSet().size)
        assertEquals("Other content", names.last())
    }

    @Test
    fun `each pending approval has its kind and summary instead of a code`() {
        val kinds = mapOf("mcp_stdio" to "MCP server", "plugin_code" to "Plugin", "workflow" to "Workflow")
        assertEquals(choices("export type PendingExecutableKind ="), kinds.keys)
        fun approval(changes: String) = state(
            """{"pendingApprovals": [${entry("pendingApprovals", changes)}]}""",
        ).activePendingApprovals.single()

        for ((kind, label) in kinds) {
            val item = approval("""{"kind": "$kind"}""")
            assertEquals("$label · postgres", item.shownName)
        }
        assertEquals("MCP server · No name", approval("""{"summary": " "}""").shownName)
        assertEquals("MCP servers · postgres", approval("""{"kind": "a_future_kind"}""").shownName)
    }

    @Test
    fun `counts what waits for the user`() {
        val kinds = choices("export type PendingExecutableKind =")
        val approvals = JsonArray(kinds.map { entry("pendingApprovals", """{"kind": "$it"}""") })
        val waiting = state("""{"pendingApprovals": $approvals}""")
        assertEquals(kinds.toList(), waiting.activePendingApprovals.map { it.kind })
        assertEquals(kinds.size + 2, waiting.pendingAttentionCount)

        val approved = entry("pendingApprovals", """{"status": "approved"}""")
        val completed = entry("handoff", """{"status": "completed"}""")
        val done = state("""{"pendingApprovals": [$approved], "handoff": $completed, "conflicts": []}""")
        assertEquals(0, done.pendingAttentionCount)
    }

    @Test
    fun `nothing without a name is named by an id or a code`() {
        fun conflict(domain: String, itemId: String, title: String): String =
            HostSyncConflict(id = "conf_1", domain = domain, itemId = itemId, title = title).shownName

        val sent = state().conflicts.single()
        assertEquals("Themes · No name", sent.shownName)
        assertEquals("Mac Studio vs the other computer", sent.shownDevices)
        assertEquals("Slash commands & roles · /deploy.md", conflict("commands-roles", "command:deploy", "/deploy.md"))
        assertEquals("Credentials vault (E2EE) · No name", conflict("secrets", "provider-key:p1", "p1"))
        // These always have a name, which may be the same as the id.
        assertEquals("Workflows · review", conflict("workflows", "review", "review"))
        assertEquals("Plugins · notes", conflict("plugins", "notes", "notes"))

        // A computer that is online, or a storage backend.
        assertEquals("Home", syncName("Home"))
        assertEquals("No name", syncName(""))
    }

    // The key

    @Test
    fun `a key transfer says who asks whom and where to confirm`() {
        fun handoff(changes: String = "{}") = state("""{"handoff": ${entry("handoff", changes)}}""").activeHandoff!!

        val asked = handoff("""{"viaLabel": "direct"}""")
        assertEquals("MacBook Air asks Mac Studio for the sync key", asked.requestText("Mac Studio"))
        assertEquals(
            "Security code 482 917. Check that MacBook Air shows the same one, " +
                "and confirm on Mac Studio in Settings › Cloud sync.",
            asked.confirmText("Mac Studio", "482 917"),
        )
        val asks = handoff("""{"direction": "outgoing"}""")
        assertEquals("Mac Studio asks MacBook Air for the sync key", asks.requestText("Mac Studio"))
        assertEquals(
            "Security code 482 917. Check that MacBook Air shows the same one, " +
                "and confirm there in Settings › Cloud sync.",
            asks.confirmText("Mac Studio", "482 917"),
        )
        val unnamed = handoff("""{"peerDeviceName": ""}""")
        assertEquals("The other computer asks Mac Studio for the sync key", unnamed.requestText("Mac Studio"))

        // How the key travels comes as a code. The app does not keep it, so no page can show it.
        assertEquals(asked, handoff("""{"viaLabel": "noise"}"""))
    }

    // What did not sync

    @Test
    fun `says how many items did not sync`() {
        assertEquals("2 items did not sync", state().issuesTitle)
        assertEquals("1 item did not sync", state("""{"issues": [${entry("issues")}]}""").issuesTitle)
        assertEquals("Everything else keeps syncing.", state().issuesDetail)
        val offline = state("""{"status": "error", "error": "No network"}""")
        assertEquals("2 items did not sync", offline.issuesTitle)
        assertEquals("", offline.issuesDetail)

        // Once sync is off, the list says nothing about now.
        assertNull(state("""{"issues": []}""").issuesTitle)
        assertNull(state("""{"status": "disabled", "enabled": false}""").issuesTitle)
        assertNull(state("""{"status": "locked", "keyInitialized": false}""").issuesTitle)
    }

    @Test
    fun `each reason has its words and no item is named by an id`() {
        fun issue(domain: String, itemId: String, title: String, reason: String = "quota") =
            HostSyncIssue(domain, itemId, title, reason)

        val reasons = choices("export type SyncIssueReason =") + "a_reason_from_a_later_version"
        val issues = reasons.map { issue("mcp", "server:s1", "github", it) } +
            listOf("commands-roles", "workflows", "skills").map { issue(it, "x:1", "x", "too_large") } +
            issue("workflows", "", "", "read_failed")
        val words = issues.map { it.shownReason }
        assertEquals(issues.size, words.toSet().size)
        for ((sent, text) in issues.zip(words)) assertFalse(text.isEmpty() || sent.reason in text, sent.reason)

        assertEquals("MCP servers · github", issue("mcp", "server:s1", "github").shownName)
        assertEquals("MCP servers", issue("mcp", "server:s1", "").shownName)
        assertEquals("Slash commands & roles", issue("commands-roles", "", "").shownName)
        assertEquals("Credentials vault (E2EE)", issue("secrets", "provider-key:p1", "p1").shownName)
        val notice = issue("settings", "conflict-notice-0a1b", "conflict-notice")
        assertEquals("Sync conflict notice", notice.shownName)
    }

    @Test
    fun `says the same in Chinese`() {
        YuyuStrings.currentLocale = "zh-CN"
        val waiting = state("""{"status": "locked", "error": "The vault is encrypted with another key"}""")
        assertEquals("等你处理", waiting.standingText)
        assertEquals("云端内容的恢复码换过了。请在电脑上输入新的恢复码。", waiting.standingDetail)
        assertEquals("主题 · 没有名称", waiting.conflicts.single().shownName)
        assertEquals("MCP 服务器 · postgres", waiting.activePendingApprovals.single().shownName)
        assertEquals("未知", state("""{"status": "a_status_from_a_later_version"}""").standingText)
        assertEquals("原因请到电脑的云同步页查看", state("""{"status": "error", "error": "No network"}""").standingDetail)
        assertEquals("2 项没有同步", waiting.issuesTitle)

        val asked = waiting.activeHandoff!!
        assertEquals("MacBook Air 向 Mac Studio 请求同步密钥", asked.requestText("Mac Studio"))
        assertEquals(
            "安全码 482 917。请核对 MacBook Air 上是同一个安全码，再到 Mac Studio 的「设置 › 云同步」确认。",
            asked.confirmText("Mac Studio", "482 917"),
        )
    }
}
