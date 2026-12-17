package com.anzhiyu.yuyucode.kit.model

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.kit.core.YuyuJson

class RewindTest {

    private fun agent(
        id: String,
        rewind: Boolean? = null,
        rewindFiles: Boolean? = null,
        omitCapabilities: Boolean = false,
        account: AgentAccount? = null,
    ): AgentStatus = AgentStatus(
        id = id,
        name = id,
        state = "ready",
        account = account,
        capabilities = if (omitCapabilities) {
            null
        } else {
            AgentStatus.Capabilities(
                rewind = rewind,
                rewindFiles = rewindFiles,
            )
        },
    )

    private fun session(
        agentId: String = "claude-code",
        status: SessionStatus = SessionStatus.READY,
        origin: SessionOrigin = SessionOrigin.USER,
        noRewind: Boolean? = null,
        rewound: RewoundView? = null,
        background: List<BackgroundTask>? = null,
        usage: SessionUsage? = null,
        config: List<ConfigOption> = emptyList(),
    ): SessionView = SessionView(
        id = "s-1",
        agentId = agentId,
        projectPath = "/repo",
        status = status,
        origin = origin,
        noRewind = noRewind,
        rewound = rewound,
        background = background,
        usage = usage,
        config = config,
    )

    private fun userEntry(
        id: String,
        text: String = "hello",
        steered: Boolean? = null,
        from: FromSession? = null,
        approval: Boolean? = null,
        kettu: Boolean? = null,
    ): ThreadEntry.User = ThreadEntry.User(
        UserEntry(
            id = id,
            content = listOf(UserContent.Text(text)),
            steered = steered,
            from = from,
            approval = approval,
            kettu = kettu,
        ),
    )

    @Test
    fun `decodes capabilities, rewound, noRewind, and turn_end used with legacy host defaults`() {
        val modernAgent = ModelJson.decodeFromString<AgentStatus>(
            """
            {
              "id": "opencode",
              "name": "OpenCode",
              "state": "ready",
              "capabilities": { "rewind": true, "rewindFiles": true }
            }
            """.trimIndent(),
        )
        assertEquals(true, modernAgent.capabilities?.rewind)
        assertEquals(true, modernAgent.capabilities?.rewindFiles)

        val legacyAgent = ModelJson.decodeFromString<AgentStatus>(
            """{ "id": "claude-code", "name": "Claude Code", "state": "ready" }""",
        )
        assertNull(legacyAgent.capabilities)

        val snapshot = SessionSnapshot(
            session = YuyuJson.parseToJsonElement(
                """
                {
                  "id": "s-1",
                  "agentId": "codex",
                  "projectPath": "/repo",
                  "status": "ready",
                  "rewound": { "turns": 2 },
                  "noRewind": true
                }
                """.trimIndent(),
            ) as kotlinx.serialization.json.JsonObject,
            entries = listOf(
                YuyuJson.parseToJsonElement(
                    """{ "kind": "turn_end", "id": "te-1", "stopReason": "end_turn", "durationMs": 1200, "used": 18500 }""",
                ) as kotlinx.serialization.json.JsonObject,
                YuyuJson.parseToJsonElement(
                    """{ "kind": "turn_end", "id": "te-legacy", "stopReason": "end_turn", "durationMs": 800 }""",
                ) as kotlinx.serialization.json.JsonObject,
            ),
            seq = 1,
        )
        val thread = ThreadState.fromSnapshot(snapshot)
        assertEquals(RewoundView(turns = 2), thread.session.rewound)
        assertEquals(true, thread.session.noRewind)
        assertEquals(18500, (thread.entries[0] as ThreadEntry.TurnEnd).entry.used)
        assertNull((thread.entries[1] as ThreadEntry.TurnEnd).entry.used)

        // Applying session.update with explicit rewound: null clears the pending rewind banner.
        thread.applyPatch(
            Patch.SessionUpdate(buildJsonObject { put("rewound", JsonNull) }),
        )
        assertNull(thread.session.rewound)

        // Legacy session JSON omitting rewound and noRewind decodes cleanly to nulls.
        val legacySession = ModelJson.decodeFromJsonElement<SessionView>(
            YuyuJson.parseToJsonElement(
                """{ "id": "s-old", "agentId": "claude-code", "projectPath": "/repo", "status": "ready" }""",
            ),
        )
        assertNull(legacySession.rewound)
        assertNull(legacySession.noRewind)
    }

    @Test
    fun `allows Edit from here only for native rewind drivers and blocks legacy, subagent, archived, and starting sessions`() {
        val nativeDrivers = listOf(
            agent("claude-code", rewind = true),
            agent("codex", rewind = true),
            agent("opencode", rewind = true, rewindFiles = true),
            agent("pi", rewind = true),
            agent("cline", rewind = true),
        )
        for (driver in nativeDrivers) {
            assertTrue(
                canEditFromSession(session(agentId = driver.id), driver, archived = false),
                "Expected native driver ${driver.id} to allow Edit from here",
            )
        }

        // Drivers without native rewind stay hidden (ACP, DeepSeek Harness, older hosts without capabilities).
        assertFalse(canEditFromSession(session(agentId = "antigravity"), agent("antigravity"), archived = false))
        assertFalse(canEditFromSession(session(agentId = "deepseek"), agent("deepseek", rewind = false), archived = false))
        assertFalse(canEditFromSession(session(agentId = "claude-code"), agent("claude-code", omitCapabilities = true), archived = false))
        assertFalse(canEditFromSession(session(agentId = "claude-code"), agent = null, archived = false))

        // Session-level blocks match desktop useEditable.
        val claude = agent("claude-code", rewind = true)
        assertFalse(canEditFromSession(session(noRewind = true), claude, archived = false))
        assertFalse(canEditFromSession(session(origin = SessionOrigin.SUBAGENT), claude, archived = false))
        assertFalse(canEditFromSession(session(status = SessionStatus.STARTING), claude, archived = false))
        assertFalse(canEditFromSession(session(), claude, archived = true))
        assertFalse(canEditFromSession(session = null, agent = claude, archived = false))
    }

    @Test
    fun `filters editable user entries by takeover boundary, steered, approval, from, kettu, and optimistic ids`() {
        val entries: List<ThreadEntry> = listOf(
            userEntry("u-before-switch"),
            ThreadEntry.Takeover(TakeoverEntry(id = "tk-1", agentId = "pi", turns = 1)),
            userEntry("u-own-1"),
            userEntry("u-steered", steered = true),
            userEntry("u-from", from = FromSession(sessionId = "other", title = "Other")),
            userEntry("u-approval", approval = true),
            userEntry("u-kettu", kettu = true),
            userEntry("${OPTIMISTIC_ENTRY_PREFIX}1"),
            userEntry("started:prompt"),
            userEntry("u-own-2"),
        )
        val pi = agent("pi", rewind = true)
        val editable = editableUserEntryIds(entries, session(agentId = "pi"), pi, archived = false)

        assertEquals(setOf("u-own-1", "u-own-2"), editable)
        assertEquals("u-own-2", lastUserEntryId(entries))
    }

    @Test
    fun `computes EditFromFacts accurately for conversation-only drivers and file-reverting drivers`() {
        val entries: List<ThreadEntry> = listOf(
            userEntry("u-1", "first"),
            ThreadEntry.TurnEnd(TurnEndEntry(id = "te-1", stopReason = StopReason.END_TURN, durationMs = 900.0, used = 12_400)),
            userEntry("u-2", "edit files"),
            userEntry("u-2-steered", "extra hint", steered = true),
            ThreadEntry.Tool(
                ToolEntry(
                    id = "t-read",
                    title = "Read a.kt",
                    toolKind = ToolEntry.Kind.READ,
                    status = ToolEntry.Status.COMPLETED,
                    locations = listOf(ToolEntry.Location("/repo/a.kt")),
                ),
            ),
            ThreadEntry.Tool(
                ToolEntry(
                    id = "t-edit-1",
                    title = "Edit a.kt",
                    toolKind = ToolEntry.Kind.EDIT,
                    status = ToolEntry.Status.COMPLETED,
                    locations = listOf(ToolEntry.Location("/repo/a.kt")),
                    content = listOf(
                        ToolContent.Diff(path = "/repo/a.kt", oldText = "a", newText = "b"),
                        ToolContent.Digest(ContentDigest(of = ContentDigest.Of.DIFF, size = 100, path = "/repo/b.kt")),
                    ),
                ),
            ),
            ThreadEntry.Tool(
                ToolEntry(
                    id = "t-edit-failed",
                    title = "Failed edit c.kt",
                    toolKind = ToolEntry.Kind.EDIT,
                    status = ToolEntry.Status.FAILED,
                    locations = listOf(ToolEntry.Location("/repo/c.kt")),
                ),
            ),
            ThreadEntry.Tool(
                ToolEntry(
                    id = "t-exec",
                    title = "Run gradle",
                    toolKind = ToolEntry.Kind.EXECUTE,
                    status = ToolEntry.Status.COMPLETED,
                ),
            ),
            userEntry("u-3", "follow up"),
        )
        val runningSession = session(
            agentId = "opencode",
            status = SessionStatus.AWAITING_PERMISSION,
            background = listOf(
                BackgroundTask(id = "bg-1", kind = "shell", title = "dev server", status = BackgroundTask.Status.RUNNING),
                BackgroundTask(id = "bg-2", kind = "shell", title = "old build", status = BackgroundTask.Status.COMPLETED),
            ),
        )

        val openCodeFacts = computeEditFromFacts(
            entries = entries,
            session = runningSession,
            agent = agent("opencode", rewind = true, rewindFiles = true),
            entryId = "u-2",
        )
        assertNotNull(openCodeFacts)
        assertEquals(2, openCodeFacts!!.turns) // u-2 and u-3; steered excluded
        assertEquals(2, openCodeFacts.files) // a.kt (deduped) + b.kt (from diff digest); failed/read excluded
        assertTrue(openCodeFacts.filesBack)
        assertTrue(openCodeFacts.commands)
        assertTrue(openCodeFacts.running)
        assertEquals(1, openCodeFacts.tasks)
        assertEquals(12_400, openCodeFacts.keptTokens)
        assertTrue(openCodeFacts.needsConfirmation)

        val piFacts = computeEditFromFacts(
            entries = entries,
            session = session(agentId = "pi"),
            agent = agent("pi", rewind = true),
            entryId = "u-3",
        )
        assertNotNull(piFacts)
        assertEquals(1, piFacts!!.turns)
        assertEquals(0, piFacts.files)
        assertFalse(piFacts.filesBack)
        assertFalse(piFacts.commands)
        assertFalse(piFacts.running)
        assertEquals(0, piFacts.tasks)
        assertFalse(piFacts.needsConfirmation)
    }

    @Test
    fun `resolves prompt cache expiry for explicit ttl and documented provider retention`() {
        val baseTime = 1_000_000.0
        val explicitSession = session(
            agentId = "claude-code",
            usage = SessionUsage(used = 10_000, size = 200_000, cache = PromptCache(lastRequestAt = baseTime, ttl = 3_600_000.0)),
        )
        val explicit = knownPromptCacheExpiry(explicitSession, account = null)
        assertNotNull(explicit)
        assertFalse(explicit!!.estimate)
        assertEquals(3_600_000L, explicit.ttlMs)
        assertEquals(PromptCachePhase.WARM, explicit.phaseAt(baseTime.toLong() + 10_000L))
        assertEquals(PromptCachePhase.ENDING, explicit.phaseAt(explicit.expiresAtMs - 120_000L))
        assertEquals(PromptCachePhase.EXPIRED, explicit.phaseAt(explicit.expiresAtMs))

        val codexGpt56 = session(
            agentId = "codex~work",
            usage = SessionUsage(used = 10_000, size = 200_000, cache = PromptCache(lastRequestAt = baseTime, ttl = null)),
            config = listOf(
                ConfigOption(
                    id = "model",
                    name = "Model",
                    category = ConfigOption.Category.MODEL,
                    type = "select",
                    value = ConfigValue.Text("gpt-5.6-codex"),
                ),
            ),
        )
        val codexExpiry = knownPromptCacheExpiry(
            codexGpt56,
            account = AgentAccount(kind = "account", label = "ChatGPT Pro"),
        )
        assertNotNull(codexExpiry)
        assertTrue(codexExpiry!!.estimate)
        assertEquals(30L * 60_000L, codexExpiry.ttlMs)

        // External gateway account for Codex does not assume OpenAI prompt cache TTL.
        assertNull(
            knownPromptCacheExpiry(
                codexGpt56,
                account = AgentAccount(kind = "gateway", label = "Custom Gateway"),
            ),
        )
    }
}
