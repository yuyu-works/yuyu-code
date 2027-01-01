package com.anzhiyu.yuyucode.android.ui.newsession

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.joinAll
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import com.anzhiyu.yuyucode.android.app.AppRoute
import com.anzhiyu.yuyucode.android.app.HostModel
import com.anzhiyu.yuyucode.android.app.HostUiState
import com.anzhiyu.yuyucode.android.app.NewSessionTarget
import com.anzhiyu.yuyucode.android.app.SessionRef
import com.anzhiyu.yuyucode.android.app.ShareLogin
import com.anzhiyu.yuyucode.android.app.SharedFile
import com.anzhiyu.yuyucode.android.app.YuyuStrings
import com.anzhiyu.yuyucode.android.theme.agentColorValue
import com.anzhiyu.yuyucode.android.ui.composer.modelMenuSwitches
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.core.YuyuJson
import com.anzhiyu.yuyucode.kit.core.str
import com.anzhiyu.yuyucode.kit.model.AgentAccount
import com.anzhiyu.yuyucode.kit.model.AgentOptions
import com.anzhiyu.yuyucode.kit.model.AgentStatus
import com.anzhiyu.yuyucode.kit.model.Attachment
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.GitStatus
import com.anzhiyu.yuyucode.kit.model.NewSessionDraft
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftDocument
import com.anzhiyu.yuyucode.kit.model.NewSessionDraftStore
import com.anzhiyu.yuyucode.kit.model.NewSessionMode
import com.anzhiyu.yuyucode.kit.model.NewSessionPlace
import com.anzhiyu.yuyucode.kit.model.PluginMentionRef
import com.anzhiyu.yuyucode.kit.model.PreparedInfo
import com.anzhiyu.yuyucode.kit.model.Project
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.model.TaskSummary
import com.anzhiyu.yuyucode.kit.model.WorkflowEntry
import com.anzhiyu.yuyucode.kit.model.menuAgents
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.ConnectionState
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import java.io.File
import java.util.Calendar

class NewSessionLogicTest {
    private lateinit var savedLocale: String

    @BeforeEach
    fun setUpLocale() {
        savedLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDownLocale() {
        YuyuStrings.currentLocale = savedLocale
    }

    private fun project(path: String, name: String, lastOpenedAt: Double = 1.0): Project = Project(
        path = path,
        name = name,
        lastOpenedAt = lastOpenedAt,
    )

    private fun agent(id: String, name: String, isDefault: Boolean? = true, state: String = "ready"): AgentStatus =
        AgentStatus(
            id = id,
            name = name,
            state = state,
            isDefault = isDefault,
        )

    @Test
    fun newSessionProjectsPutHostPinsBeforeRecents() {
        val projects = listOf(
            project("/second", "Second", 2.0).copy(pinnedAt = 1.0),
            project("/older", "Older", 3.0),
            project("/first", "First", 1.0).copy(pinnedAt = 2.0),
            project("/recent", "Recent", 4.0),
            project("/archived", "Archived").copy(archivedAt = 1.0, pinnedAt = 0.0),
        )
        val rows = newSessionProjects(projects, listOf("/first", "/second"))
        assertEquals(listOf("/first", "/second", "/recent", "/older"), rows.map { it.path })
    }

    @Test
    fun newSessionAgentsFollowHostOrderWithinInstallGroups() {
        val agents = listOf(
            agent("pi", "Pi"),
            agent("codex", "Codex"),
            agent("amp", "Amp", state = "not-installed"),
            agent("codex~work", "Work", isDefault = false),
            agent("cline", "Cline"),
            agent("gemini", "Gemini", state = "not-installed"),
        )
        val order = listOf("gemini", "codex~work", "codex", "codex~work")
        val rows = NewSessionAgentGroups(agents, order)
        assertEquals(listOf("codex~work", "codex", "pi", "cline", "gemini", "amp"), rows.all.map { it.id })
        assertEquals(agents.menuAgents(), NewSessionAgentGroups(agents, emptyList()).usable)
        assertEquals("pi", resolveNewSessionAgentId(agents.menuAgents()))
    }

    @Test
    fun crossComputerSwitch_preservesMatchingProjectByFolderNameAndAgentByHarness() {
        val result = resolveCrossComputerSwitch(
            prevNoProject = false,
            prevProjectPath = "/Users/me/work/kettu",
            prevProjectName = "kettu",
            prevAgentId = "claude-code~work",
            prevAgentName = "Claude Code · Work",
            targetHostName = "Linux Box",
            targetProjects = listOf(project("/home/dev/repos/kettu", "kettu")),
            targetUsableAgents = listOf(agent("claude-code", "Claude Code")),
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )

        assertEquals("/home/dev/repos/kettu", result.projectPath)
        assertFalse(result.noProject)
        assertFalse(result.projectNeedsChoice)
        assertNull(result.projectSwitchNote)
        assertEquals("claude-code", result.agentId)
        assertFalse(result.agentNeedsChoice)
        assertNull(result.agentSwitchNote)
    }

    @Test
    fun crossComputerSwitch_flagsMissingProjectAndAgentWithNotice() {
        val result = resolveCrossComputerSwitch(
            prevNoProject = false,
            prevProjectPath = "/Users/me/work/ios-app",
            prevProjectName = "ios-app",
            prevAgentId = "codex",
            prevAgentName = "Codex",
            targetHostName = "Mac mini",
            targetProjects = listOf(project("/Users/mini/server", "server")),
            targetUsableAgents = listOf(agent("claude-code", "Claude Code")),
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )

        assertNull(result.projectPath)
        assertFalse(result.noProject)
        assertTrue(result.projectNeedsChoice)
        assertEquals("ios-app missing on Mac mini", result.projectSwitchNote)
        assertNull(result.agentId)
        assertTrue(result.agentNeedsChoice)
        assertEquals("Codex missing on Mac mini", result.agentSwitchNote)
    }

    @Test
    fun crossComputerSwitch_preservesNoProjectAcrossHosts() {
        val result = resolveCrossComputerSwitch(
            prevNoProject = true,
            prevProjectPath = null,
            prevProjectName = null,
            prevAgentId = "claude-code",
            prevAgentName = "Claude Code",
            targetHostName = "Mac mini",
            targetProjects = listOf(project("/Users/mini/server", "server")),
            targetUsableAgents = listOf(agent("claude-code", "Claude Code")),
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )

        assertNull(result.projectPath)
        assertTrue(result.noProject)
        assertFalse(result.projectNeedsChoice)
        assertNull(result.projectSwitchNote)
    }

    @Test
    fun findActiveAtTrigger_matchesBoundaryAndIgnoresEmails() {
        val startMention = findActiveAtTrigger(TextFieldValue("@src/App", TextRange(8)))
        assertNotNull(startMention)
        assertEquals(0, startMention!!.start)
        assertEquals("src/App", startMention.query)

        val midMention = findActiveAtTrigger(TextFieldValue("Check @main.kt please", TextRange(14)))
        assertNotNull(midMention)
        assertEquals(6, midMention!!.start)
        assertEquals(14, midMention.end)
        assertEquals("main.kt", midMention.query)

        // Email address should NOT trigger mention
        assertNull(findActiveAtTrigger(TextFieldValue("user@example.com", TextRange(16))))
        // Non-ASCII boundary SHOULD trigger mention
        val cjkMention = findActiveAtTrigger(TextFieldValue("查看＠foo", TextRange(6)))
        assertNotNull(cjkMention)
        assertEquals("foo", cjkMention!!.query)
    }

    @Test
    fun applyAtMentionSelection_replacesTriggerAndPreservesRestOfDraft() {
        val current = TextFieldValue("Fix @app/M in login", TextRange(10))
        val updated = applyAtMentionSelection(current, "app/Main.kt")
        assertEquals("Fix @app/Main.kt in login", updated.text)
        assertEquals(TextRange(17), updated.selection)
    }

    @Test
    fun greetingMoment_resolvesFirstBackWeekdayAndWeekend() {
        val now = 1_700_000_000_000L
        assertEquals(
            NewSessionGreetingLogic.Moment.FIRST,
            NewSessionGreetingLogic.resolveMoment(9, Calendar.TUESDAY, now, null).moment,
        )
        assertEquals(
            NewSessionGreetingLogic.Moment.BACK,
            NewSessionGreetingLogic.resolveMoment(9, Calendar.TUESDAY, now, (now - 8L * 86_400_000L).toDouble()).moment,
        )
        assertEquals(
            NewSessionGreetingLogic.Moment.MONDAY,
            NewSessionGreetingLogic.resolveMoment(9, Calendar.MONDAY, now, (now - 3_600_000L).toDouble()).moment,
        )
        assertEquals(
            NewSessionGreetingLogic.Moment.FRIDAY,
            NewSessionGreetingLogic.resolveMoment(15, Calendar.FRIDAY, now, (now - 3_600_000L).toDouble()).moment,
        )
        assertEquals(
            NewSessionGreetingLogic.Moment.WEEKEND,
            NewSessionGreetingLogic.resolveMoment(14, Calendar.SATURDAY, now, (now - 3_600_000L).toDouble()).moment,
        )
        assertEquals(
            NewSessionGreetingLogic.Moment.LATE,
            NewSessionGreetingLogic.resolveMoment(1, Calendar.SATURDAY, now, (now - 3_600_000L).toDouble()).moment,
        )
    }

    @Test
    fun agentFormat_titlePrioritizesCustomAliasWithoutLongHarnessPrefix() {
        val defaultAntigravity = AgentStatus(
            id = "antigravity",
            name = "Google Antigravity",
            state = "ready",
            harnessId = "antigravity",
            harnessName = "Google Antigravity",
            isDefault = true,
        )
        val customAlias = AgentStatus(
            id = "antigravity~only",
            name = "only",
            state = "ready",
            harnessId = "antigravity",
            harnessName = "Google Antigravity",
            isDefault = false,
            color = "teal",
        )
        val customBlankName = AgentStatus(
            id = "codex~work",
            name = "   ",
            state = "ready",
            harnessId = "codex",
            harnessName = null,
            isDefault = false,
        )
        val customContainingHarness = AgentStatus(
            id = "claude-code~pro",
            name = "Claude Code Pro",
            state = "ready",
            harnessId = "claude-code",
            harnessName = "Claude Code",
            isDefault = false,
        )

        assertEquals("Google Antigravity", NewSessionAgentFormat.title(defaultAntigravity))
        assertEquals("only", NewSessionAgentFormat.title(customAlias, fallbackHarnessName = "Google Antigravity"))
        assertEquals("Codex", NewSessionAgentFormat.title(customBlankName, fallbackHarnessName = "Codex"))
        assertEquals("codex~work", NewSessionAgentFormat.title(customBlankName, fallbackHarnessName = null))
        assertEquals("Claude Code Pro", NewSessionAgentFormat.title(customContainingHarness))

        assertNull(NewSessionAgentFormat.harnessLabel(defaultAntigravity))
        assertEquals("Google Antigravity", NewSessionAgentFormat.harnessLabel(customAlias))
        assertNull(NewSessionAgentFormat.harnessLabel(customContainingHarness))
    }

    @Test
    fun agentFormat_subtitlesKeepCardConciseAndAddHarnessContextInSheet() {
        val customWithTier = AgentStatus(
            id = "antigravity~only",
            name = "only",
            state = "ready",
            harnessId = "antigravity",
            harnessName = "Google Antigravity",
            isDefault = false,
            account = AgentAccount(kind = "oauth", label = "only", tier = "20x", email = "only@example.com"),
        )
        val customWithoutAccount = AgentStatus(
            id = "antigravity~bare",
            name = "bare",
            state = "ready",
            harnessId = "antigravity",
            harnessName = "Google Antigravity",
            isDefault = false,
        )
        val defaultWithTier = AgentStatus(
            id = "antigravity",
            name = "Google Antigravity",
            state = "ready",
            harnessId = "antigravity",
            harnessName = "Google Antigravity",
            isDefault = true,
            account = AgentAccount(kind = "oauth", label = "main", tier = "20x", email = "main@example.com"),
        )

        assertEquals("20x", NewSessionAgentFormat.cardSubtitle(customWithTier).text)
        assertEquals("Google Antigravity", NewSessionAgentFormat.cardSubtitle(customWithoutAccount).text)
        assertEquals(
            "Google Antigravity · 20x · only@example.com",
            NewSessionAgentFormat.sheetSubtitle(customWithTier).text,
        )
        assertEquals(
            "Google Antigravity",
            NewSessionAgentFormat.sheetSubtitle(customWithoutAccount).text,
        )
        assertEquals(
            "20x · main@example.com",
            NewSessionAgentFormat.sheetSubtitle(defaultWithTier).text,
        )
    }

    @Test
    fun agentColorValue_resolvesAllCanonicalPaletteTokensAndRejectsUnknown() {
        listOf("teal", "violet", "amber", "rose", "green", "slate", " TEAL ", "Violet").forEach { token ->
            assertNotNull(agentColorValue(token), "Expected valid color for $token")
        }
        assertNull(agentColorValue(null))
        assertNull(agentColorValue(""))
        assertNull(agentColorValue("unknown"))
    }

    @Test
    fun resolveNewSessionAgentId_respectsConfiguredDefaultAgentOverFirstDefaultHarness() {
        val agents = listOf(
            agent("claude-code", "Claude Code", isDefault = true),
            agent("codex", "Codex", isDefault = true),
            agent("antigravity", "Google Antigravity", isDefault = true),
            agent("antigravity~skauto", "skauto", isDefault = false),
        )

        assertEquals(
            "antigravity",
            resolveNewSessionAgentId(
                usableAgents = agents,
                configuredDefaultAgentId = "antigravity",
            ),
        )
        assertEquals(
            "antigravity~skauto",
            resolveNewSessionAgentId(
                usableAgents = agents,
                configuredDefaultAgentId = "  antigravity~skauto  ",
            ),
        )
        assertEquals(
            "antigravity~skauto",
            resolveConfiguredDefaultAgentId(
                usableAgents = agents,
                configuredDefaultAgentId = "antigravity~skauto",
            ),
        )
        // An unavailable explicit target cannot be replaced by a default.
        assertEquals(
            "codex",
            resolveNewSessionAgentId(
                usableAgents = agents,
                configuredDefaultAgentId = "antigravity",
                explicitAgentId = "codex",
            ),
        )
        assertNull(
            resolveNewSessionAgentId(
                usableAgents = agents,
                configuredDefaultAgentId = "antigravity",
                explicitAgentId = "missing-agent",
            ),
        )
    }

    @Test
    fun resolveNewSessionAgentId_safelyFallsBackWhenDefaultAgentIsUnavailableOrDisabled() {
        val rawAgents = listOf(
            AgentStatus(id = "antigravity", name = "Google Antigravity", state = "not-installed", isDefault = true),
            AgentStatus(id = "opencode", name = "OpenCode", state = "ready", isDefault = true, disabled = true),
            AgentStatus(id = "pi", name = "Pi", state = "ready", isDefault = true, hidden = true),
            agent("codex", "Codex", isDefault = true),
            agent("claude-code", "Claude Code", isDefault = true),
        )
        val usable = rawAgents.menuAgents()

        // Uninstalled default falls back to first usable agent.
        assertEquals(
            "codex",
            resolveNewSessionAgentId(usableAgents = usable, configuredDefaultAgentId = "antigravity"),
        )
        assertNull(resolveConfiguredDefaultAgentId(usableAgents = usable, configuredDefaultAgentId = "antigravity"))

        // Disabled / hidden default falls back to first usable agent.
        assertEquals(
            "codex",
            resolveNewSessionAgentId(usableAgents = usable, configuredDefaultAgentId = "opencode"),
        )
        assertEquals(
            "codex",
            resolveNewSessionAgentId(usableAgents = usable, configuredDefaultAgentId = "pi"),
        )

        // Default listed in settings.disabledAgents (ahead of agent.status) is skipped safely.
        assertEquals(
            "claude-code",
            resolveNewSessionAgentId(
                usableAgents = usable,
                configuredDefaultAgentId = "codex",
                disabledAgentIds = setOf("codex"),
            ),
        )
        assertNull(
            resolveConfiguredDefaultAgentId(
                usableAgents = usable,
                configuredDefaultAgentId = "codex",
                disabledAgentIds = setOf("codex"),
            ),
        )

        // Unset ("Ask each time") safely falls back to first usable agent; empty list returns null.
        assertEquals("codex", resolveNewSessionAgentId(usableAgents = usable, configuredDefaultAgentId = null))
        assertNull(
            resolveNewSessionAgentId(
                usableAgents = usable,
                configuredDefaultAgentId = "codex",
                disabledAgentIds = setOf("codex", "claude-code"),
            ),
        )
        assertNull(resolveNewSessionAgentId(usableAgents = emptyList(), configuredDefaultAgentId = "antigravity"))
    }

    @Test
    fun automaticSubmissionChecksTheLoginAfterPreparationAndUpload() {
        val first = agent("codex", "Work").copy(account = AgentAccount("account", "Work", id = "first"))
        val other = agent("other", "Personal")
        val host = HostUiState("host", "Computer", agents = listOf(first, other), settingsReadFinished = true)
        val replacement = first.copy(account = first.account!!.copy(id = "second"))
        val changed = host.copy(agents = listOf(replacement, other))
        val automatic = SessionSubmission(first, null)
        assertTrue(automatic.matches(host))
        assertTrue(automatic.matches(host.copy(agents = listOf(first.copy(state = "starting"), other))))
        assertEquals(first.id, sessionStartAgent(changed, null))
        assertFalse(automatic.matches(changed))
        assertFalse(automatic.matches(host.copy(agents = listOf(first.copy(account = null), other))))
        assertFalse(automatic.matches(host.copy(defaultAgentId = other.id)))
        assertTrue(SessionSubmission(replacement, null).matches(changed))
        assertFalse(SessionSubmission(replacement, SessionAccountChoice(first)).matches(changed))
    }

    @Test
    fun restoredDraftChecksTheLoginBehindTheSameRegistration() {
        val first = agent("codex~work", "Work").copy(account = AgentAccount("account", "Work", id = "first"))
        val second = first.copy(account = first.account!!.copy(id = "second"))
        val draft = NewSessionPlace("host", agentId = first.id, accountId = first.account?.id)
        val host = HostUiState("host", "Computer", agents = listOf(first), settingsReadFinished = true)
        val changed = host.copy(agents = listOf(second))
        assertEquals(first.id, sessionStartAgent(host, draft.agentId, SessionAccountChoice(draft.accountId)))
        assertNull(sessionStartAgent(changed, draft.agentId, SessionAccountChoice(draft.accountId)))
        assertNull(sessionStartAgent(changed, first.id, SessionAccountChoice(first)))
        assertNull(sessionStartAgent(host, draft.agentId, SessionAccountChoice(null)))
        assertEquals(second.id, sessionStartAgent(changed, second.id, SessionAccountChoice(second)))
        assertTrue(newSessionStartKey("host", first.id, null, "first") != newSessionStartKey("host", second.id, null, "second"))
    }

    @Test
    fun unavailableDraftAccountRequiresReselection() {
        val a = agent("codex", "Work")
        val b = agent("codex~b", "Work").copy(account = AgentAccount("account", "Work", id = "login"))
        val place = NewSessionPlace("host", agentId = b.id, accountId = b.account?.id)
        val choice = SessionAccountChoice(place.accountId)
        val draft = NewSessionDraft("draft", place, text = "Keep this")
        val chosen = draft.place?.agentId
        val host = HostUiState("host", "Computer", agents = listOf(a, b), defaultAgentId = a.id)
        assertNull(sessionStartAgent(host, chosen, choice))
        assertNull(sessionStartAgent(host.copy(settingsReadFinished = true, changingAccount = true), chosen, choice))
        for (agents in listOf(listOf(a, b), listOf(a), emptyList())) {
            val disabled = if (b in agents) setOf(b.id) else emptySet()
            val state = host.copy(agents = agents, disabledAgentIds = disabled, settingsReadFinished = true)
            val restored = reconcileNewSessionAgent(null, false, false, agents, a.id, disabled, chosen)
            assertEquals(b.id, restored.agentId)
            assertTrue(restored.agentUserSelected)
            assertNull(sessionStartAgent(state, restored.agentId, choice))
            assertEquals(agents.firstOrNull()?.id, sessionStartAgent(state, null))
            val kept = draft.copy(place = draft.place?.copy(agentId = restored.agentId))
            assertEquals(draft, kept)
            val updated = reconcileNewSessionAgent(b.id, false, true, agents, a.id, disabled)
            assertEquals(b.id, updated.agentId)
            assertTrue(updated.agentUserSelected)
            assertNull(sessionStartAgent(state, updated.agentId, choice))
        }
    }

    @Test
    fun unavailableDraftCannotMigrateToAnotherComputersDefault() {
        val a = agent("codex", "Work")
        val switched = resolveCrossComputerSwitch(
            prevNoProject = true,
            prevProjectPath = null,
            prevProjectName = null,
            prevAgentId = "codex~b",
            prevAgentName = "Work",
            targetHostName = "Other",
            targetProjects = emptyList(),
            targetUsableAgents = listOf(a),
            targetDefaultAgentId = a.id,
            requireAccountChoice = true,
        )
        assertNull(switched.agentId)
        assertTrue(switched.agentNeedsChoice)
        val late = reconcileNewSessionAgent(null, switched.agentNeedsChoice, false, listOf(a), a.id)
        assertNull(late.agentId)
    }

    @Test
    fun reconcileNewSessionAgent_appliesLateDefaultAndLiveChangesWithoutOverridingUserChoice() {
        val agents = listOf(
            agent("claude-code", "Claude Code", isDefault = true),
            agent("codex", "Codex", isDefault = true),
            agent("antigravity", "Google Antigravity", isDefault = true),
        )

        // Before settings.get finishes, New Session falls back to claude-code; once settings arrive
        // with defaultAgent = antigravity, auto-selected agent updates to antigravity.
        val lateDefault = reconcileNewSessionAgent(
            currentAgentId = "claude-code",
            agentNeedsChoice = false,
            agentUserSelected = false,
            usableAgents = agents,
            configuredDefaultAgentId = "antigravity",
        )
        assertEquals("antigravity", lateDefault.agentId)
        assertFalse(lateDefault.agentUserSelected)
        assertTrue(lateDefault.agentChanged)

        // If the user explicitly selected codex, arriving or changed defaultAgent must not override it.
        val preservedUserPick = reconcileNewSessionAgent(
            currentAgentId = "codex",
            agentNeedsChoice = false,
            agentUserSelected = true,
            usableAgents = agents,
            configuredDefaultAgentId = "antigravity",
        )
        assertEquals("codex", preservedUserPick.agentId)
        assertTrue(preservedUserPick.agentUserSelected)
        assertFalse(preservedUserPick.agentChanged)

        val keptAfterDisable = reconcileNewSessionAgent(
            currentAgentId = "codex",
            agentNeedsChoice = false,
            agentUserSelected = true,
            usableAgents = agents,
            configuredDefaultAgentId = "antigravity",
            disabledAgentIds = setOf("codex"),
        )
        assertEquals("codex", keptAfterDisable.agentId)
        assertTrue(keptAfterDisable.agentUserSelected)
        assertFalse(keptAfterDisable.agentChanged)

        // Pending explicit target.agentId is applied once agents load and marked explicit.
        val pendingTarget = reconcileNewSessionAgent(
            currentAgentId = null,
            agentNeedsChoice = false,
            agentUserSelected = false,
            usableAgents = agents,
            configuredDefaultAgentId = "antigravity",
            explicitTargetAgentId = "codex",
        )
        assertEquals("codex", pendingTarget.agentId)
        assertTrue(pendingTarget.agentUserSelected)
        assertTrue(pendingTarget.agentChanged)

        // While waiting for user choice after a host switch, reconciliation keeps selection cleared.
        val waitingChoice = reconcileNewSessionAgent(
            currentAgentId = null,
            agentNeedsChoice = true,
            agentUserSelected = false,
            usableAgents = agents,
            configuredDefaultAgentId = "antigravity",
        )
        assertNull(waitingChoice.agentId)
        assertFalse(waitingChoice.agentChanged)
    }

    @Test
    fun crossComputerSwitch_autoSelectedAgentSwitchesToTargetHostDefaultAcrossProjectStates() {
        val targetAgents = listOf(
            agent("claude-code", "Claude Code", isDefault = true),
            agent("antigravity", "Google Antigravity", isDefault = true),
            agent("codex", "Codex", isDefault = true),
        )

        // Switching host with matching project and non-explicit agent applies target host's defaultAgent.
        val matchingProject = resolveCrossComputerSwitch(
            prevNoProject = false,
            prevProjectPath = "/Users/me/work/kettu",
            prevProjectName = "kettu",
            prevAgentId = "claude-code",
            prevAgentName = "Claude Code",
            targetHostName = "Mac Studio",
            targetProjects = listOf(project("/Volumes/Dev/kettu", "kettu")),
            targetUsableAgents = targetAgents,
            prevAgentExplicit = false,
            targetDefaultAgentId = "antigravity",
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )
        assertEquals("/Volumes/Dev/kettu", matchingProject.projectPath)
        assertFalse(matchingProject.projectNeedsChoice)
        assertEquals("antigravity", matchingProject.agentId)
        assertFalse(matchingProject.agentNeedsChoice)
        assertFalse(matchingProject.agentUserSelected)
        assertNull(matchingProject.agentSwitchNote)

        // Switching host when the previous project is missing flags projectNeedsChoice while still
        // applying target host's defaultAgent (so picking a project on target host keeps its default).
        val missingProject = resolveCrossComputerSwitch(
            prevNoProject = false,
            prevProjectPath = "/Users/me/work/only-on-host-a",
            prevProjectName = "only-on-host-a",
            prevAgentId = "claude-code",
            prevAgentName = "Claude Code",
            targetHostName = "Mac Studio",
            targetProjects = listOf(project("/Volumes/Dev/other", "other")),
            targetUsableAgents = targetAgents,
            prevAgentExplicit = false,
            targetDefaultAgentId = "antigravity",
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )
        assertNull(missingProject.projectPath)
        assertTrue(missingProject.projectNeedsChoice)
        assertEquals("only-on-host-a missing on Mac Studio", missingProject.projectSwitchNote)
        assertEquals("antigravity", missingProject.agentId)
        assertFalse(missingProject.agentNeedsChoice)
        assertFalse(missingProject.agentUserSelected)

        // Switching host with No project preserves No project and applies target host's defaultAgent,
        // falling back safely when target host's defaultAgent is disabled/unavailable.
        val fallbackOnTarget = resolveCrossComputerSwitch(
            prevNoProject = true,
            prevProjectPath = null,
            prevProjectName = null,
            prevAgentId = "claude-code",
            prevAgentName = "Claude Code",
            targetHostName = "Mac Studio",
            targetProjects = listOf(project("/Volumes/Dev/other", "other")),
            targetUsableAgents = targetAgents,
            prevAgentExplicit = false,
            targetDefaultAgentId = "antigravity",
            targetDisabledAgentIds = setOf("antigravity"),
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )
        assertTrue(fallbackOnTarget.noProject)
        assertNull(fallbackOnTarget.projectPath)
        assertEquals("claude-code", fallbackOnTarget.agentId)
        assertFalse(fallbackOnTarget.agentNeedsChoice)
        assertFalse(fallbackOnTarget.agentUserSelected)
    }

    @Test
    fun crossComputerSwitch_explicitHarnessMatchPrefersTargetHostDefaultAndRecoversFromClearedAgent() {
        val targetAgents = listOf(
            agent("antigravity", "Google Antigravity", isDefault = true),
            agent("antigravity~skauto", "skauto", isDefault = false),
            agent("claude-code", "Claude Code", isDefault = true),
        )

        // Explicit custom profile from same harness matches target's configured default in that harness.
        val matchedHarnessDefault = resolveCrossComputerSwitch(
            prevNoProject = false,
            prevProjectPath = "/Users/me/work/kettu",
            prevProjectName = "kettu",
            prevAgentId = "antigravity~work",
            prevAgentName = "Work Antigravity",
            targetHostName = "Mac Studio",
            targetProjects = listOf(project("/Volumes/Dev/kettu", "kettu")),
            targetUsableAgents = targetAgents,
            prevAgentExplicit = true,
            targetDefaultAgentId = "antigravity~skauto",
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )
        assertEquals("antigravity~skauto", matchedHarnessDefault.agentId)
        assertTrue(matchedHarnessDefault.agentUserSelected)
        assertFalse(matchedHarnessDefault.agentNeedsChoice)

        // Switching from a host with no selected agent (e.g., agentNeedsChoice) adopts target default.
        val fromClearedAgent = resolveCrossComputerSwitch(
            prevNoProject = false,
            prevProjectPath = null,
            prevProjectName = null,
            prevAgentId = null,
            prevAgentName = null,
            targetHostName = "Mac Studio",
            targetProjects = listOf(project("/Volumes/Dev/kettu", "kettu", lastOpenedAt = 10.0)),
            targetUsableAgents = targetAgents,
            prevAgentExplicit = false,
            targetDefaultAgentId = "antigravity~skauto",
            formatProjectMissing = { p, h -> "$p missing on $h" },
            formatAgentMissing = { a, h -> "$a missing on $h" },
        )
        assertEquals("/Volumes/Dev/kettu", fromClearedAgent.projectPath)
        assertEquals("antigravity~skauto", fromClearedAgent.agentId)
        assertFalse(fromClearedAgent.agentNeedsChoice)
        assertFalse(fromClearedAgent.agentUserSelected)
    }

    @Test
    fun shareChoiceCannotRebindToTheNextLogin() {
        val original = agent("codex", "Work").copy(account = AgentAccount("account", "Work", id = "one"))
        val replacement = original.copy(account = original.account!!.copy(id = "two"))
        val target = com.anzhiyu.yuyucode.android.app.NewSessionTarget(
            agentId = original.id, draftIsTyped = true,
            shareLogin = com.anzhiyu.yuyucode.android.app.ShareLogin(SessionAccountChoice(original).accountId),
        )
        val display = listOf(original, agent("codex~another", "Another"))
        assertNull(resolveConfiguredDefaultAgentId(display, null))
        assertEquals("codex~another", resolveConfiguredDefaultAgentId(display, "codex~another"))
        val choice = target.initialAccountChoice(replacement)
        assertTrue(choice.matches(original))
        assertFalse(choice.matches(replacement))
        assertFalse(target.copy(shareLogin = null).initialAccountChoice(replacement).matches(replacement))
    }

    @Test
    fun legacyDraftMatchesOnlyTheSameEmailOrLabel() {
        for (email in listOf(null, "a@example.invalid")) {
            val original = agent("codex", "Work").copy(account = AgentAccount("account", "One", email = email))
            val choice = SessionAccountChoice(SessionAccountChoice(original).accountId)
            assertTrue(choice.matches(original))
            val next = original.copy(account = original.account!!.copy(label = "Two", email = email?.let { "b@example.invalid" }))
            assertFalse(choice.matches(next))
        }
    }

    private class SubmitTestAttachmentStorage : NewSessionAttachmentStorage {
        private val files = LinkedHashMap<String, ByteArray>()

        override fun readShared(file: SharedFile): Pair<ByteArray, String> =
            file.name.toByteArray() to "text/plain"

        override fun discardShared(file: SharedFile) = Unit

        override fun saveTemp(
            bytes: ByteArray,
            mimeType: String,
            name: String,
        ): NewSessionPendingAttachment.LocalFile {
            val path = "mem/${files.size}/$name"
            files[path] = bytes
            return NewSessionPendingAttachment.LocalFile(path = path, mimeType = mimeType, name = name)
        }

        override fun readTemp(source: NewSessionPendingAttachment.LocalFile): ByteArray =
            files.getValue(source.path)

        override fun discardTemp(source: NewSessionPendingAttachment.LocalFile) {
            files.remove(source.path)
        }

        override fun createThumbnail(bytes: ByteArray, mimeType: String): String? = null

        fun stage(id: String, name: String): NewSessionPendingAttachment {
            val bytes = byteArrayOf(1, 2, 3)
            val saved = saveTemp(bytes, "image/png", name)
            return NewSessionPendingAttachment(
                id = id,
                preview = Attachment(
                    id = id,
                    type = "image",
                    name = name,
                    mimeType = "image/png",
                    size = bytes.size.toLong(),
                ),
                source = saved,
            )
        }
    }

    private fun submitModelOption(current: String): ConfigOption = ConfigOption(
        id = "model",
        name = "Model",
        category = ConfigOption.Category.MODEL,
        type = "select",
        value = ConfigValue.Text(current),
        choices = listOf(
            ConfigOption.Choice(value = "sonnet", name = "Sonnet"),
            ConfigOption.Choice(value = "opus", name = "Opus"),
        ),
    )

    private fun submitHostRig(
        agents: List<AgentStatus>,
        hostKey: Byte = 0x2A,
        onSetConfigOption: suspend (JsonObject) -> Unit = {},
        onGitStatus: suspend (JsonObject) -> GitStatus? = { null },
        onUpload: suspend (name: String) -> Unit = {},
        onCreate: suspend (JsonObject) -> Unit = {},
    ): SubmitHostRig = SubmitHostRig(
        agents = agents,
        hostKey = hostKey,
        onSetConfigOption = onSetConfigOption,
        onGitStatus = onGitStatus,
        onUpload = onUpload,
        onCreate = onCreate,
    )

    private inner class SubmitHostRig(
        private val agents: List<AgentStatus>,
        hostKey: Byte,
        private val onSetConfigOption: suspend (JsonObject) -> Unit,
        private val onGitStatus: suspend (JsonObject) -> GitStatus?,
        private val onUpload: suspend (name: String) -> Unit,
        private val onCreate: suspend (JsonObject) -> Unit,
    ) {
        val createCalls = mutableListOf<JsonObject>()
        val startTaskCalls = mutableListOf<JsonObject>()
        val uploadedNames = mutableListOf<String>()
        val removedAttachments = mutableListOf<String>()
        var setOptionCalls: Int = 0
            private set
        private var attachmentSeq: Int = 0

        val channel = FixtureChannel(fallback = ::answer)
        val host = HostModel(
            knownHost = KnownHost(name = "Studio", publicKey = ByteArray(32) { hostKey }),
            channel = channel,
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )

        private suspend fun answer(method: String, params: JsonObject): JsonElement? = when (method) {
            "agents.list" -> YuyuJson.encodeToJsonElement(agents)
            "agents.options" -> YuyuJson.encodeToJsonElement(
                agents.map { AgentOptions(agentId = it.id, config = listOf(submitModelOption("sonnet"))) },
            )
            "projects.list" -> YuyuJson.encodeToJsonElement(listOf(project("/work/repo", "repo")))
            "sessions.list" -> YuyuJson.encodeToJsonElement(emptyList<SessionSummary>())
            "tasks.list" -> YuyuJson.encodeToJsonElement(emptyList<TaskSummary>())
            "settings.get" -> YuyuJson.parseToJsonElement("{}")
            "sessions.prepare" -> YuyuJson.encodeToJsonElement(
                SessionSummary(
                    id = "prep-1",
                    agentId = params.str("agentId") ?: "codex",
                    projectPath = params.str("projectPath").orEmpty(),
                    title = "",
                    status = SessionStatus.READY,
                    prepared = PreparedInfo(
                        config = listOf(submitModelOption("sonnet")),
                        openedAt = 1_000.0,
                    ),
                ),
            )
            "sessions.setConfigOption" -> {
                setOptionCalls += 1
                onSetConfigOption(params)
                JsonNull
            }
            "sessions.discard" -> JsonNull
            "git.status" -> onGitStatus(params)?.let { YuyuJson.encodeToJsonElement(it) }
            "attachments.add" -> {
                attachmentSeq += 1
                val name = params["source"]?.jsonObject?.str("name") ?: "file-$attachmentSeq.png"
                uploadedNames += name
                onUpload(name)
                YuyuJson.encodeToJsonElement(
                    Attachment(
                        id = "att-$attachmentSeq",
                        type = "image",
                        name = name,
                        mimeType = "image/png",
                        size = 3,
                    ),
                )
            }
            "attachments.remove" -> {
                params.str("id")?.let { removedAttachments += it }
                JsonNull
            }
            "sessions.create" -> {
                createCalls += params
                onCreate(params)
                YuyuJson.encodeToJsonElement(
                    SessionSummary(
                        id = "session-${createCalls.size}",
                        agentId = params.str("agentId") ?: "codex",
                        projectPath = params.str("projectPath").orEmpty(),
                        title = "Created",
                        status = SessionStatus.READY,
                    ),
                )
            }
            "tasks.start" -> {
                startTaskCalls += params
                throw IllegalStateException("tasks.start should not run")
            }
            else -> null
        }

        suspend fun loadInitial() {
            host.refreshAll()
            host.refreshHostSettings()
        }

        fun goOffline() {
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Offline(sinceMs = 1L)))
        }

        fun reconnect() {
            host.handleChannelMessage(ChannelMessage.State(ConnectionState.Online))
        }

        fun stop() {
            host.stop()
        }
    }

    private fun newForm(
        hostId: String,
        selectedAgent: AgentStatus,
        draft: String = "Ship it",
        projectPath: String? = "/work/repo",
        initialMode: NewSessionMode? = null,
    ): NewSessionFormState = NewSessionFormState(
        initialHostId = hostId,
        initialProjectPath = projectPath,
        initialNoProject = projectPath == null,
        initialAgentId = selectedAgent.id,
        initialAccountChoice = SessionAccountChoice(selectedAgent),
        initialDraft = draft,
        initialPluginMentions = emptyList(),
        initialDocuments = emptyList(),
        initialMode = initialMode,
    )

    @Test
    fun permissionWarningStillOpensTheRightSheetAfterChangingLanguage() {
        val codex = agent("codex", "Codex")
        val form = newForm("h", codex)
        val state = HostUiState("h", "Home", agents = listOf(codex), settingsReadFinished = true)
        val modes = resolveNewSessionComposerPills(emptyList(), codex.id, codex.name)
        form.showUnavailableMode(modes)
        val english = requireNotNull(form.errorText)

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(NewSessionSheetKind.Mode, form.errorSheet(modes))
        assertEquals(YuyuStrings.t(english), form.errorText)
        assertTrue(form.selectMode(state, codex, "__mode", ConfigValue.Text("read-only")))
        assertNull(form.errorText)
        assertNull(form.errorSheet(modes))

        val toggle = ConfigOption(
            id = "__mode", name = "Read only", type = "boolean", category = ConfigOption.Category.MODE,
            value = ConfigValue.Bool(false),
        )
        val switches = resolveNewSessionComposerPills(listOf(toggle), codex.id, codex.name)
        form.showUnavailableMode(switches)
        YuyuStrings.currentLocale = "en"
        assertEquals(NewSessionSheetKind.Model, form.errorSheet(switches))
        form.selectAgent(agent("other", "Other"))
        assertNull(form.errorText)
    }

    @Test
    fun aPlainErrorWithTheSameWordsCannotOpenPermissions() {
        val form = newForm("h", agent("codex", "Codex"))
        val pills = resolveNewSessionComposerPills(emptyList(), "codex", "Codex")
        form.showUnavailableMode(pills)
        val message = requireNotNull(form.errorText)
        form.errorText = message
        assertNull(form.errorSheet(pills))
        form.selectAgent(agent("other", "Other"))
        assertEquals(message, form.errorText)
    }

    @Test
    fun permissionChoicePinsTheAccountButAnUnboundRoleCanFollowTheLastAgent() {
        val codex = agent("codex", "Codex")
        val other = agent("other", "Other")
        val agents = listOf(codex, other)
        fun automatic() = NewSessionFormState("h", null, true, codex.id, null, "", emptyList(), emptyList())
        val state = HostUiState("h", "Home", agents = agents, settingsReadFinished = true)
        val fixed = automatic()
        fun pick(on: HostUiState) = fixed.selectMode(on, codex, "autonomy_level", ConfigValue.Text("read-only"))
        assertFalse(pick(state.copy(id = "away")))
        assertFalse(pick(state.copy(agents = listOf(codex.copy(name = "Changed")))))
        assertTrue(pick(state))
        fixed.applyReconciledAgent(reconcileNewSessionAgent(codex.id, false, fixed.agentUserSelected, agents, other.id))
        assertEquals(codex.id, fixed.effectiveAgentId)
        fixed.selectAgent(codex)
        assertNotNull(fixed.manualMode)
        val write = ConfigValue.Text("workspace-write")
        assertTrue(fixed.selectMode(state, codex, "__mode", write))
        assertEquals("__mode" to write, fixed.manualMode)
        fixed.selectAgent(other)
        assertNull(fixed.manualMode)
        val following = automatic()
        val role = com.anzhiyu.yuyucode.kit.model.YuyuRole(
            "review", "Review", origin = com.anzhiyu.yuyucode.kit.model.CommandOrigin.User,
        )
        following.selectRole(role, agents, emptyList())
        following.applyReconciledAgent(reconcileNewSessionAgent(codex.id, false, following.agentUserSelected, agents, other.id))
        assertEquals(other.id, following.effectiveAgentId)
        assertEquals(role, following.activeRole)
        assertEquals(role.suggests, following.roleHints)
    }

    private fun emptyForm() = NewSessionFormState(null, "/repo", false, null, null, "", emptyList(), emptyList())

    @Test
    fun losingTheFirstComputerKeepsBranchPinsAndRole() {
        val form = emptyForm()
        form.settleHost(newSessionHostId(NewSessionTarget(), setOf("a", "b"), true, "a"))
        form.worktree = WorktreeChoice(customSlug = "my-branch")
        val pin = com.anzhiyu.yuyucode.kit.model.StepPick("codex")
        form.stepPins["review"] = pin
        val role = com.anzhiyu.yuyucode.kit.model.YuyuRole(
            "review", "Review", origin = com.anzhiyu.yuyucode.kit.model.CommandOrigin.User,
        )
        form.selectRole(role, emptyList(), emptyList())
        form.settleHost(newSessionHostId(NewSessionTarget(), setOf("a", "b"), true, "b"))
        assertEquals("a", form.selectedHostId)
        assertEquals("my-branch", form.worktree.customSlug)
        assertEquals(pin, form.stepPins["review"])
        assertEquals(role, form.activeRole)
    }

    @Test
    fun aRemovedSelectionFallsBackEvenWhenTheFirstOnlineComputerHasNotChanged() {
        val rig = submitHostRig(emptyList())
        try {
            val form = emptyForm()
            val first = rig.host
            val remaining = setOf(first.id, "offline")
            form.settleHost("removed")
            form.worktree = WorktreeChoice(customSlug = "old-branch")
            form.settleHost(first.id, remaining + "removed", first)
            assertEquals("removed", form.selectedHostId)
            form.settleHost(first.id, null, first)
            assertEquals("removed", form.selectedHostId)
            form.settleHost(null, remaining, null)
            form.submitting = true
            form.settleHost(first.id, remaining, first)
            assertEquals("removed", form.selectedHostId)
            form.submitting = false
            form.settleHost("offline", remaining, first)
            assertEquals(first.id, form.selectedHostId)
            assertEquals(WorktreeChoice(), form.worktree)
        } finally {
            rig.stop()
        }
    }

    @Test
    fun aMissingDraftOwnerIsNotReplacedWithAnOnlineComputer() {
        val rig = submitHostRig(emptyList())
        try {
            val paired = setOf(rig.host.id)
            val draft = NewSessionDraft("saved", NewSessionPlace("a"), text = "Private draft")
            val candidate = newSessionHostId(NewSessionTarget(), paired, true, rig.host.id, draft)
            val form = emptyForm()
            form.settleHost(candidate)
            form.settleHost(candidate, paired, rig.host)
            assertEquals("a", form.selectedHostId)
        } finally {
            rig.stop()
        }
    }

    @Test
    fun wordsTypedOnTheOpenPageWaitForAManualComputerChoice(@TempDir folder: File) =
        checkRemovedDraftHost(folder, restore = false)

    @Test
    fun editingAfterAManualSwitchDoesNotMoveTheDraftBackToItsOriginalComputer(@TempDir folder: File) =
        checkRemovedDraftHost(folder, restore = true)

    private fun checkRemovedDraftHost(folder: File, restore: Boolean) = runBlocking {
        val agents = listOf(agent("codex", "Work"))
        val a = submitHostRig(agents)
        val b = submitHostRig(agents, hostKey = 0x2B)
        val store = NewSessionDraftStore(folder)
        val drafts = NewSessionDrafts(store, SubmitTestAttachmentStorage(), this)
        val target = NewSessionTarget()
        try {
            a.loadInitial()
            b.loadInitial()
            val both = setOf(a.host.id, b.host.id)
            if (restore) {
                drafts.keep(
                    "saved", target, "Earlier", emptyList(), emptyList(),
                    NewSessionPlace(a.host.id, noProject = true), adding = false,
                )
            }
            val opened = drafts.open(null, target)
            assertEquals(restore, opened.restored)
            val draft = opened.draft
            val form = NewSessionFormState(
                newSessionHostId(target, both, true, a.host.id, draft), null, true, agents.single().id, null,
                draft.text, draft.pluginMentions, draft.documents,
            )
            if (restore) form.switchHost(b.host, a.host.id, a.host.state.value, b.host.state.value)
            val owner = if (restore) b.host else a.host
            val other = if (restore) a.host else b.host
            val documents = if (restore) listOf(NewSessionDraftDocument("doc", "Notes")) else emptyList()
            val text = if (restore) "Earlier and more" else "New words"
            form.draftFieldValue = TextFieldValue(text)
            form.documents = documents
            fun save(paired: Set<String>): NewSessionDraft {
                drafts.keep(
                    draft.id, target, form.draftFieldValue.text, form.pendingPluginMentions, form.documents,
                    form.draftPlace(paired), adding = false,
                )
                return requireNotNull(store.read(draft.id))
            }
            assertEquals(owner.id, save(both).place?.hostId)
            store.removeHost(owner.id)
            val remaining = setOf(other.id)
            val candidate = newSessionHostId(target, remaining, true, other.id, draft)
            assertEquals(other.id, candidate)
            form.settleHost(candidate, remaining, other)
            val kept = save(remaining)
            assertNull(kept.place)
            assertEquals(owner.id, form.selectedHostId)
            assertEquals(documents, form.documents)
            assertEquals(documents, kept.documents)
            assertEquals(text, kept.text)

            form.switchHost(other, null, null, other.state.value)
            val moved = save(remaining)
            assertEquals(other.id, moved.place?.hostId)
            assertEquals(text, moved.text)
        } finally {
            store.stopWriting()
            a.stop()
            b.stop()
        }
    }

    @Test
    fun aRemovedComputerKeepsNonTextContentAndTargetedEntriesUntilAnExplicitSwitch() {
        val rig = submitHostRig(emptyList())
        try {
            val host = rig.host
            fun check(
                target: NewSessionTarget = NewSessionTarget(),
                attachments: NewSessionAttachmentsState = NewSessionAttachmentsState(),
                edit: NewSessionFormState.() -> Unit = {},
            ) {
                val form = emptyForm()
                form.settleHost("removed")
                form.edit()
                val paired = setOf(host.id)
                form.settleHost(newSessionHostId(target, paired, true, host.id), paired, host, target, attachments)
                assertEquals("removed", form.selectedHostId)
            }
            check { documents = listOf(NewSessionDraftDocument("doc", "Notes")) }
            check { pendingPluginMentions = listOf(PluginMentionRef("plugin", "source", "id", "ref", "Item")) }
            check(attachments = NewSessionAttachmentsState(processing = 1))
            val image = SubmitTestAttachmentStorage().stage("image", "notes.png")
            check(attachments = NewSessionAttachmentsState(items = listOf(image)))
            check(NewSessionTarget(draftIsTyped = true))
            check(NewSessionTarget(draft = "Shared note"))
            check(NewSessionTarget(sharedFiles = listOf(SharedFile("/tmp/a", "a"))))
            check(NewSessionTarget(shareLogin = ShareLogin(null)))
            check(NewSessionTarget(carried = listOf(NewSessionDraftDocument("doc", "Notes"))))
            check(NewSessionTarget(agentId = "codex"))
            check(NewSessionTarget(projectPath = "/work/repo"))
        } finally {
            rig.stop()
        }
    }

    @Test
    fun onlyRetryNewSessionConnectionsThatCanRecover() {
        val offline = HostUiState("a", "A")
        assertTrue(offline.canRetryNewSession)
        assertFalse(offline.copy(closingReason = ClosingReason.REMOVED).canRetryNewSession)
        assertFalse(offline.copy(closingReason = ClosingReason.REJECTED).canRetryNewSession)
        assertFalse(offline.copy(closingReason = ClosingReason.UPDATE_HOST).canRetryNewSession)
    }

    @Test
    fun onlyFallBackForARemovedComputerAfterPairingLoads() {
        val form = emptyForm()
        form.settleHost(newSessionHostId(NewSessionTarget(hostId = "a"), setOf("b"), false, "b"))
        assertNull(form.selectedHostId)
        form.settleHost(newSessionHostId(NewSessionTarget(hostId = "a"), setOf("b"), true, "b"))
        assertEquals("b", form.selectedHostId)
        assertEquals("a", newSessionHostId(NewSessionTarget(hostId = "a"), setOf("a", "b"), true, "b"))
    }

    @Test
    fun sharesOwnedDraftsAndAgentTargetsKeepAMissingComputer() {
        val target = NewSessionTarget(hostId = "a")
        fun settle(entry: NewSessionTarget, draft: NewSessionDraft? = null) =
            newSessionHostId(entry, setOf("b"), true, "b", draft)
        assertEquals("b", settle(target))
        assertEquals("a", settle(target.copy(draft = "From A")))
        assertEquals("a", settle(target.copy(sharedFiles = listOf(SharedFile("/tmp/a", "a")))))
        assertEquals("a", settle(target.copy(agentId = "codex")))
        assertEquals("a", settle(target.copy(projectPath = "/work/repo")))
        assertEquals("a", settle(NewSessionTarget(hostId = "b"), NewSessionDraft("saved", NewSessionPlace("a"))))
        assertEquals("b", settle(NewSessionTarget(), NewSessionDraft("unassigned", text = "kept")))
    }

    @Test
    fun choosingAnotherComputerClearsThePermissionAndKeepsText() {
        val codex = agent("codex", "Work")
        val rig = submitHostRig(listOf(codex))
        try {
            val state = HostUiState("a", "A", agents = listOf(codex), settingsReadFinished = true)
            val form = newForm("a", codex, "Text from A", projectPath = null)
            assertTrue(form.selectMode(state, codex, "__mode", ConfigValue.Text("read-only")))
            form.switchHost(rig.host, null, null, rig.host.state.value)
            assertEquals(rig.host.id, form.selectedHostId)
            assertNull(form.manualMode)
            assertEquals("Text from A", form.draftFieldValue.text)
        } finally {
            rig.stop()
        }
    }

    @Test
    fun waitForTheFirstConnectionAndKeepIt() {
        val form = emptyForm()
        val paired = setOf("a", "b")
        form.settleHost(newSessionHostId(NewSessionTarget(), paired, true, null))
        assertNull(form.selectedHostId)
        form.settleHost(newSessionHostId(NewSessionTarget(), paired, true, "b"))
        form.settleHost(newSessionHostId(NewSessionTarget(), paired, true, "a"))
        assertEquals("b", form.selectedHostId)
    }

    @Test
    fun automaticAgentCannotSubmitToAnotherComputer() {
        val codex = agent("codex", "Codex")
        val b = HostUiState("b", "B", agents = listOf(codex), settingsReadFinished = true)
        val submission = SessionSubmission(codex, null)
        assertTrue(submission.matches(b))
        assertEquals(NewSessionSubmitStop.SelectionChanged, newSessionSubmitStop(
            true, b, b.connectionEpoch, b.id, "a", "a", null, null, codex.id, codex.id, submission,
        ))
    }

    @Test
    fun fullReconnectRestoresAcknowledgedReadOnlyForTheSameLogin() = checkModeAfterReconnect(false)

    @Test
    fun fullReconnectDropsReadOnlyForADifferentLogin() = checkModeAfterReconnect(true)

    private fun checkModeAfterReconnect(changeLogin: Boolean) = runBlocking {
        val agent = agent("codex", "Work").copy(account = AgentAccount("account", "Work", id = "one"))
        val rig = submitHostRig(listOf(agent))
        val host = rig.host
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        val settings = CompletableDeferred<Unit>()
        val mode = "autonomy_level"
        val readOnly = ConfigValue.Text("read-only")
        val form = newForm(host.id, agent, "Check this")
        fun sync(online: Boolean = host.isOnline) {
            val state = host.state.value
            val id = form.startAgent(state)
            val login = state.agents.firstOrNull { it.id == id }?.sessionLoginId()
            controller.syncTarget(
                host, id, form.effectiveProjectPath, online, state.connectionEpoch,
                login, form.accountChoice, state.settingsReadFinished,
            )
        }
        fun prepared(value: ConfigValue) = SessionSummary(
            id = "prep-${host.state.value.connectionEpoch}", agentId = agent.id,
            projectPath = "/work/repo", status = SessionStatus.READY,
            prepared = PreparedInfo(config = listOf(ConfigOption(
                id = mode, name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
                value = value, choices = listOf(
                    ConfigOption.Choice("read-only", "Read only"), ConfigOption.Choice("workspace-write", "Write"),
                ),
            )), openedAt = 1_000.0),
        )
        try {
            rig.loadInitial()
            rig.channel.handle("sessions.prepare") { params ->
                val picked = params["options"]?.jsonObject?.str(mode) ?: "workspace-write"
                YuyuJson.encodeToJsonElement(prepared(ConfigValue.Text(picked)))
            }
            rig.channel.handle("sessions.setConfigOption") {
                host.holdPrepared(prepared(readOnly), requireNotNull(controller.state.value.targetKey))
                JsonNull
            }
            sync()
            assertTrue(form.selectMode(host.state.value, agent, mode, readOnly))
            controller.pickOption(host, agent.id, mode, readOnly)
            controller.awaitSettled()
            assertTrue(controller.state.value.optionPicks.isEmpty())
            assertEquals(readOnly, controller.state.value.manualPicks[mode])
            // Let the screen see the disconnect before the prepared-session observer sees eviction.
            sync(online = false)
            rig.goOffline()
            assertTrue(controller.state.value.optionPicks.isEmpty())
            rig.channel.handle("settings.get") { settings.await(); YuyuJson.parseToJsonElement("{}") }
            val next = if (changeLogin) agent.copy(account = agent.account!!.copy(id = "two")) else agent
            rig.channel.respond("agents.list", YuyuJson.encodeToJsonElement(listOf(next)))
            rig.reconnect()
            assertFalse(host.state.value.settingsReadFinished)
            assertNull(form.startAgent(host.state.value))
            sync()
            assertEquals(readOnly, controller.state.value.manualPicks[mode])
            assertEquals(1, rig.channel.recorded.count { it.method == "sessions.prepare" })
            settings.complete(Unit)
            rig.loadInitial()
            assertTrue(host.state.value.settingsReadFinished)
            sync()
            if (changeLogin) {
                assertTrue(controller.state.value.manualPicks.isEmpty())
                assertTrue(controller.state.value.optionPicks.isEmpty())
                assertNotNull(form.manualMode)
                form.selectAgent(next)
                assertNull(form.manualMode)
                sync()
            }
            val requests = rig.channel.recorded.filter { it.method == "sessions.prepare" }
            assertEquals(2, requests.size)
            val request = requests.last()
            assertEquals(if (changeLogin) null else "read-only", request.params["options"]?.jsonObject?.str(mode))
            submitNewSession(
                scope = this, host = host, selectedAgent = next, isOnline = true, form = form,
                inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                preparedController = controller,
                attachmentsController = NewSessionAttachmentsController(scope, SubmitTestAttachmentStorage()),
                onSent = {}, onNavigate = {},
            )
            coroutineContext.job.children.toList().joinAll()
            val sent = rig.createCalls.single()
            assertEquals(if (changeLogin) "workspace-write" else "read-only", sent["options"]?.jsonObject?.str(mode))
            assertTrue(sent["prompt"].toString().contains("Check this"))
        } finally {
            settings.complete(Unit)
            controller.dispose()
            scope.cancel()
            rig.stop()
        }
    }

    @Test
    fun readOnlyRemovedBlocksUploadsUntilTheUserPicksAgain() = checkPermissionAtCreate()

    @Test
    fun missingPermissionOptionKeepsTheDraft() = checkPermissionAtCreate(missing = true)

    @Test
    fun restoredLoginCannotSilentlyUseWriteAccess() = checkPermissionAtCreate(unavailable = true)

    @Test
    fun noManualPermissionDoesNotRequireAMode() = checkPermissionAtCreate(manual = false, missing = true)

    @Test
    fun draftPermissionBeforeRestoreBlocksRepeatSendsUntilRepicked() = runBlocking {
        val codex = agent("codex", "Work")
        val full = ConfigValue.Text("danger-full-access")
        val read = ConfigValue.Text("read-only")
        val fullOnly = ConfigOption(
            id = "mode", name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
            value = full, choices = listOf(ConfigOption.Choice(full.value, "Full access")),
        )
        val rig = submitHostRig(listOf(codex))
        val host = rig.host
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        val files = NewSessionAttachmentsController(scope, SubmitTestAttachmentStorage(), Dispatchers.Unconfined)
        val form = newForm(
            hostId = host.id,
            selectedAgent = codex,
            draft = "Check before restore",
            initialMode = NewSessionMode(host.id, codex.id, "mode", read),
        )
        suspend fun send() {
            submitNewSession(
                scope = this, host = host, selectedAgent = codex, isOnline = true, form = form,
                inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                preparedController = controller, attachmentsController = files,
                verifyFullAccess = true, onSent = {}, onNavigate = {},
            )
            coroutineContext.job.children.toList().joinAll()
            assertFalse(form.submitting)
        }
        try {
            rig.channel.handle("sessions.prepare") {
                YuyuJson.encodeToJsonElement(
                    SessionSummary(
                        id = "prep-full-only",
                        agentId = codex.id,
                        projectPath = "/work/repo",
                        title = "",
                        status = SessionStatus.READY,
                        prepared = PreparedInfo(config = listOf(fullOnly), openedAt = 1_000.0),
                    ),
                )
            }
            rig.loadInitial()
            controller.syncTarget(
                host, codex.id, form.effectiveProjectPath, true, host.state.value.connectionEpoch,
                codex.sessionLoginId(), form.accountChoice, host.state.value.settingsReadFinished,
            )

            // First and second send without restoring or repicking stay blocked.
            repeat(2) {
                send()
                assertTrue(rig.createCalls.isEmpty())
                assertTrue(form.modeNeedsChoice(fullOnly))
                assertNull(form.confirmedModeValue(fullOnly))
                assertEquals("The permission mode you chose is unavailable. Choose again.", form.errorText)
            }

            // Picking by hand clears the block and lets the next send create the session.
            assertTrue(form.selectMode(host.state.value, codex, "mode", full))
            assertFalse(form.modeNeedsChoice(fullOnly))
            assertEquals(full.value, form.confirmedModeValue(fullOnly))
            controller.pickOption(host, codex.id, "mode", full)
            controller.awaitSettled()
            send()
            assertEquals(1, rig.createCalls.size)
            assertEquals(full.value, rig.createCalls.single().getValue("options").jsonObject.str("mode"))
        } finally {
            controller.dispose()
            scope.cancel()
            rig.stop()
        }
    }

    @Test
    fun draftFullAccessBeforeRestoreBlocksOnlyWhenVerifyFullAccessIsEnabled() = runBlocking {
        val codex = agent("codex", "Work")
        val full = ConfigValue.Text("danger-full-access")
        val fullDefault = ConfigOption(
            id = "mode", name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
            value = full, choices = listOf(
                ConfigOption.Choice("read-only", "Read only"),
                ConfigOption.Choice(full.value, "Full access"),
            ),
        )
        val rig = submitHostRig(listOf(codex))
        val host = rig.host
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        val files = NewSessionAttachmentsController(scope, SubmitTestAttachmentStorage(), Dispatchers.Unconfined)
        try {
            rig.channel.handle("sessions.prepare") {
                YuyuJson.encodeToJsonElement(
                    SessionSummary(
                        id = "prep-full-default",
                        agentId = codex.id,
                        projectPath = "/work/repo",
                        title = "",
                        status = SessionStatus.READY,
                        prepared = PreparedInfo(config = listOf(fullDefault), openedAt = 1_000.0),
                    ),
                )
            }
            rig.loadInitial()

            val verifiedForm = newForm(
                hostId = host.id,
                selectedAgent = codex,
                draft = "Needs verification",
                initialMode = NewSessionMode(host.id, codex.id, "mode", full),
            )
            controller.syncTarget(
                host, codex.id, verifiedForm.effectiveProjectPath, true, host.state.value.connectionEpoch,
                codex.sessionLoginId(), verifiedForm.accountChoice, host.state.value.settingsReadFinished,
            )
            repeat(2) {
                submitNewSession(
                    scope = this, host = host, selectedAgent = codex, isOnline = true, form = verifiedForm,
                    inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                    preparedController = controller, attachmentsController = files,
                    verifyFullAccess = true, onSent = {}, onNavigate = {},
                )
                coroutineContext.job.children.toList().joinAll()
                assertFalse(verifiedForm.submitting)
                assertTrue(rig.createCalls.isEmpty())
                assertTrue(verifiedForm.modeNeedsChoice(fullDefault))
                assertNull(verifiedForm.confirmedModeValue(fullDefault))
            }

            val unverifiedForm = newForm(
                hostId = host.id,
                selectedAgent = codex,
                draft = "Allowed without verification",
                initialMode = NewSessionMode(host.id, codex.id, "mode", full),
            )
            submitNewSession(
                scope = this, host = host, selectedAgent = codex, isOnline = true, form = unverifiedForm,
                inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                preparedController = controller, attachmentsController = files,
                verifyFullAccess = false, onSent = {}, onNavigate = {},
            )
            coroutineContext.job.children.toList().joinAll()
            assertFalse(unverifiedForm.submitting)
            assertEquals(1, rig.createCalls.size)
            assertEquals(full.value, rig.createCalls.single().getValue("options").jsonObject.str("mode"))
        } finally {
            controller.dispose()
            scope.cancel()
            rig.stop()
        }
    }

    @Test
    fun draftPermissionFromAnotherHostDoesNotBlockAndMissingHostModeWarnsOnce() = runBlocking {
        val codex = agent("codex", "Work")
        val full = ConfigValue.Text("danger-full-access")
        val read = ConfigValue.Text("read-only")
        val fullDefault = ConfigOption(
            id = "mode", name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
            value = full, choices = listOf(ConfigOption.Choice(full.value, "Full access")),
        )

        // 1. Draft permission belongs to another hostId -> not blocked, uses this host's default.
        run {
            val rig = submitHostRig(listOf(codex))
            val host = rig.host
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val controller = NewSessionPreparedSessionController(scope)
            val files = NewSessionAttachmentsController(scope, SubmitTestAttachmentStorage(), Dispatchers.Unconfined)
            try {
                rig.channel.handle("sessions.prepare") {
                    YuyuJson.encodeToJsonElement(
                        SessionSummary(
                            id = "prep-other-host",
                            agentId = codex.id,
                            projectPath = "/work/repo",
                            title = "",
                            status = SessionStatus.READY,
                            prepared = PreparedInfo(config = listOf(fullDefault), openedAt = 1_000.0),
                        ),
                    )
                }
                rig.loadInitial()
                val otherHostForm = newForm(
                    hostId = host.id,
                    selectedAgent = codex,
                    draft = "Other host draft",
                    initialMode = NewSessionMode("other-host", codex.id, "mode", read),
                )
                controller.syncTarget(
                    host, codex.id, otherHostForm.effectiveProjectPath, true, host.state.value.connectionEpoch,
                    codex.sessionLoginId(), otherHostForm.accountChoice, host.state.value.settingsReadFinished,
                )
                submitNewSession(
                    scope = this, host = host, selectedAgent = codex, isOnline = true, form = otherHostForm,
                    inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                    preparedController = controller, attachmentsController = files,
                    verifyFullAccess = true, onSent = {}, onNavigate = {},
                )
                coroutineContext.job.children.toList().joinAll()
                assertFalse(otherHostForm.submitting)
                assertEquals(1, rig.createCalls.size)
                assertEquals(full.value, rig.createCalls.single().getValue("options").jsonObject.str("mode"))
            } finally {
                controller.dispose()
                scope.cancel()
                rig.stop()
            }
        }

        // 2. Computer offers no permission option at all -> warns once, second send goes through.
        run {
            val rig = submitHostRig(listOf(codex))
            val host = rig.host
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            val controller = NewSessionPreparedSessionController(scope)
            val files = NewSessionAttachmentsController(scope, SubmitTestAttachmentStorage(), Dispatchers.Unconfined)
            try {
                rig.loadInitial()
                val noModeForm = newForm(
                    hostId = host.id,
                    selectedAgent = codex,
                    draft = "No mode offered",
                    initialMode = NewSessionMode(host.id, codex.id, "mode", read),
                )
                controller.syncTarget(
                    host, codex.id, noModeForm.effectiveProjectPath, true, host.state.value.connectionEpoch,
                    codex.sessionLoginId(), noModeForm.accountChoice, host.state.value.settingsReadFinished,
                )
                suspend fun send() {
                    submitNewSession(
                        scope = this, host = host, selectedAgent = codex, isOnline = true, form = noModeForm,
                        inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                        preparedController = controller, attachmentsController = files,
                        verifyFullAccess = true, onSent = {}, onNavigate = {},
                    )
                    coroutineContext.job.children.toList().joinAll()
                    assertFalse(noModeForm.submitting)
                }

                send()
                assertTrue(rig.createCalls.isEmpty())
                assertEquals("The permission mode you chose is unavailable. Choose again.", noModeForm.errorText)
                assertNull(noModeForm.draftMode())

                send()
                assertEquals(1, rig.createCalls.size)
            } finally {
                controller.dispose()
                scope.cancel()
                rig.stop()
            }
        }
    }

    private fun checkPermissionAtCreate(
        manual: Boolean = true,
        missing: Boolean = false,
        unavailable: Boolean = false,
    ) = runBlocking {
        val codex = agent("codex", "Work")
        val rig = submitHostRig(listOf(codex))
        val host = rig.host
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        val storage = SubmitTestAttachmentStorage()
        val items = listOf(storage.stage("a", "draft.png"))
        val files = NewSessionAttachmentsController(scope, storage, Dispatchers.Unconfined, initial = items)
        val form = newForm(host.id, codex, "Review this")
        val key = requireNotNull(newSessionStartKey(host.id, codex.id, form.effectiveProjectPath, codex.sessionLoginId()))
        val optionId = "autonomy_level"
        val write = ConfigValue.Text("workspace-write")
        val read = ConfigValue.Text("read-only")
        fun sync(state: HostUiState) {
            val id = form.startAgent(state)
            controller.syncTarget(
                host, id, form.effectiveProjectPath, true, state.connectionEpoch,
                id?.let { codex.sessionLoginId() }, form.accountChoice, state.settingsReadFinished,
            )
        }
        suspend fun send() {
            submitNewSession(
                scope = this, host = host, selectedAgent = codex, isOnline = true, form = form,
                inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                preparedController = controller, attachmentsController = files, onSent = {}, onNavigate = {},
            )
            coroutineContext.job.children.toList().joinAll()
            assertFalse(form.submitting)
        }
        try {
            rig.loadInitial()
            sync(host.state.value)
            val writable = ConfigOption(
                id = optionId, name = "Permissions", type = "select", category = ConfigOption.Category.MODE,
                value = write, choices = listOf(ConfigOption.Choice(write.value, "Write")),
            )
            fun show(option: ConfigOption) {
                val held = requireNotNull(host.state.value.prepared)
                host.holdPrepared(held.copy(prepared = PreparedInfo(config = listOf(option), openedAt = 2_000.0)), key)
            }
            if (manual) {
                show(writable.copy(value = read, choices = writable.choices.orEmpty() + ConfigOption.Choice(read.value, "Read only")))
                assertTrue(form.selectMode(host.state.value, codex, optionId, read))
                controller.pickOption(host, codex.id, optionId, read)
                controller.awaitSettled()
            }
            if (unavailable) {
                sync(host.state.value.copy(agents = emptyList()))
                assertTrue(controller.state.value.manualPicks.isEmpty())
                sync(host.state.value)
            }
            show(if (missing) submitModelOption("sonnet") else writable)
            if (manual) {
                repeat(2) {
                    send()
                    assertTrue(rig.createCalls.isEmpty())
                    assertTrue(rig.uploadedNames.isEmpty())
                    assertEquals("Review this", form.draftFieldValue.text)
                    assertEquals(items, files.state.value.items)
                    assertEquals("The permission mode you chose is unavailable. Choose again.", form.errorText)
                    assertEquals(optionId to read, form.manualMode)
                }
                if (missing) return@runBlocking
                assertTrue(form.selectMode(host.state.value, codex, optionId, write))
                controller.pickOption(host, codex.id, optionId, write)
            }
            send()
            assertEquals(listOf("draft.png"), rig.uploadedNames)
            val options = rig.createCalls.single().getValue("options").jsonObject
            assertEquals(if (manual) write.value else null, options.str(optionId))
        } finally {
            controller.dispose()
            scope.cancel()
            rig.stop()
        }
    }

    @Test
    fun permissionSwitchReplacesRemovedTextModeAtCreate() = checkPermissionSwitch(rejected = false)

    @Test
    fun rejectedPermissionSwitchStopsBeforeUploadAndKeepsDraft() = checkPermissionSwitch(rejected = true)

    @Test
    fun removedTextModeAllowsCurrentSwitchOnSecondSend() =
        checkPermissionSwitch(rejected = false, keepCurrent = true)

    @Test
    fun blockedPermissionOpensTheModeListOrTheSwitchItWasPickedIn() =
        checkPermissionSwitch(rejected = true, withModes = true)

    @Test
    fun permissionSwitchStaysInTheModelMenuWithoutModelSources() {
        fun switch(id: String, category: ConfigOption.Category) =
            ConfigOption(id = id, name = id, type = "boolean", category = category, value = ConfigValue.Bool(false))
        val permission = switch("__mode", ConfigOption.Category.MODE)
        val fast = switch("fast", ConfigOption.Category.MODEL_CONFIG)
        val options = listOf(submitModelOption("sonnet"), permission, fast)
        assertEquals(listOf(permission, fast), modelMenuSwitches(options, noModelSources = false))
        assertEquals(listOf(permission), modelMenuSwitches(options, noModelSources = true))
        assertTrue(modelMenuSwitches(listOf(fast), noModelSources = true).isEmpty())
    }

    private fun checkPermissionSwitch(
        rejected: Boolean,
        keepCurrent: Boolean = false,
        withModes: Boolean = false,
    ) = runBlocking {
        val codex = agent("codex", "Work")
        val rig = submitHostRig(listOf(codex), onSetConfigOption = {
            if (rejected) error("Permission change refused")
        })
        val host = rig.host
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val controller = NewSessionPreparedSessionController(scope)
        val storage = SubmitTestAttachmentStorage()
        val items = listOf(storage.stage("a", "draft.png"))
        val files = NewSessionAttachmentsController(scope, storage, Dispatchers.Unconfined, initial = items)
        val form = newForm(host.id, codex, "Review this")
        val key = requireNotNull(newSessionStartKey(host.id, codex.id, form.effectiveProjectPath, codex.sessionLoginId()))
        val toggle = ConfigOption(
            id = "__mode", name = "Read only", type = "boolean", category = ConfigOption.Category.MODE,
            value = ConfigValue.Bool(false),
        )
        fun show(vararg options: ConfigOption): NewSessionComposerPillsState {
            val config = listOf(submitModelOption("sonnet"), *options)
            val held = requireNotNull(host.state.value.prepared)
            host.holdPrepared(held.copy(prepared = PreparedInfo(config = config, openedAt = 2_000.0)), key)
            return resolveNewSessionComposerPills(config, codex.id, codex.name)
        }
        suspend fun send() {
            submitNewSession(
                scope = this, host = host, selectedAgent = codex, isOnline = true, form = form,
                inWorktree = false, selectedWorkflow = null, customFullBranch = null, branchError = null,
                preparedController = controller, attachmentsController = files, onSent = {}, onNavigate = {},
            )
            coroutineContext.job.children.toList().joinAll()
            assertFalse(form.submitting)
        }
        suspend fun blockedOnce() {
            send()
            assertTrue(rig.createCalls.isEmpty())
            assertTrue(rig.uploadedNames.isEmpty())
            assertEquals("Review this", form.draftFieldValue.text)
            assertEquals(items, files.state.value.items)
            assertEquals("The permission mode you chose is unavailable. Choose again.", form.errorText)
            assertNull(form.manualMode)
        }
        suspend fun sendWithSwitch(enabled: Boolean) {
            send()
            assertEquals(listOf("draft.png"), rig.uploadedNames)
            val options = rig.createCalls.single().getValue("options").jsonObject
            assertEquals(JsonPrimitive(enabled), options[toggle.id])
            assertFalse("autonomy_level" in options)
        }
        try {
            rig.loadInitial()
            controller.syncTarget(
                host, codex.id, form.effectiveProjectPath, true, host.state.value.connectionEpoch,
                codex.sessionLoginId(), form.accountChoice,
            )
            if (withModes) {
                val read = ConfigValue.Text("read-only")
                val modes = toggle.copy(
                    id = "autonomy_level", type = "select", value = ConfigValue.Text("ask"),
                    choices = listOf(ConfigOption.Choice("ask", "Ask"), ConfigOption.Choice(read.value, "Read only")),
                )
                val both = show(modes, toggle)
                assertTrue(form.selectMode(host.state.value, codex, modes.id, read))
                controller.pickOption(host, codex.id, modes.id, read)
                controller.awaitSettled()
                send()
                assertTrue(rig.createCalls.isEmpty())
                assertEquals(NewSessionSheetKind.Mode, form.errorSheet(both))

                form.pickModelOption(host, codex, toggle, ConfigValue.Bool(true), controller)
                controller.awaitSettled()
                blockedOnce()
                assertEquals(NewSessionSheetKind.Model, form.errorSheet(both))
                return@runBlocking
            }
            if (!rejected) {
                val read = ConfigValue.Text("read-only")
                val mode = toggle.copy(
                    id = "autonomy_level", type = "select", value = read,
                    choices = listOf(ConfigOption.Choice(read.value, "Read only")),
                )
                assertEquals(NewSessionSheetKind.Mode, show(mode).permissionSheet())
                assertTrue(form.selectMode(host.state.value, codex, mode.id, read))
                controller.pickOption(host, codex.id, mode.id, read)
                controller.awaitSettled()
                if (keepCurrent) {
                    show(toggle)
                    blockedOnce()
                    sendWithSwitch(false)
                    assertEquals(1, rig.setOptionCalls)
                    return@runBlocking
                }
                for (other in listOf(
                    toggle.copy(id = "fast", category = ConfigOption.Category.MODEL_CONFIG),
                    toggle.copy(id = "reasoning", category = ConfigOption.Category.THOUGHT_LEVEL),
                )) {
                    assertEquals(NewSessionSheetKind.Mode, show(other).permissionSheet())
                    form.pickModelOption(host, codex, other, ConfigValue.Bool(true), controller)
                    controller.awaitSettled()
                    assertEquals(mode.id to read, form.manualMode)
                }
                show(toggle)
                blockedOnce()
            }
            val pills = show(toggle)
            assertEquals(NewSessionSheetKind.Model, pills.permissionSheet())
            val option = pills.modelSheetOptions.single { it.id == toggle.id }
            val picked = ConfigValue.Bool(true)
            form.pickModelOption(host, codex, option, picked, controller)
            controller.awaitSettled()
            val request = rig.channel.recorded.last { it.method == "sessions.setConfigOption" }
            assertEquals(toggle.id, request.params.str("optionId"))
            assertEquals(JsonPrimitive(true), request.params["value"])
            assertEquals(toggle.id to picked, form.manualMode)
            assertNull(form.errorText)
            if (rejected) {
                assertTrue(controller.state.value.optionPicks.isEmpty())
                blockedOnce()
                sendWithSwitch(false)
                assertEquals(1, rig.setOptionCalls)
            } else {
                show(toggle.copy(value = picked))
                sendWithSwitch(true)
            }
        } finally {
            controller.dispose()
            scope.cancel()
            rig.stop()
        }
    }

    @Test
    fun submitNewSession_disconnectDuringPrepareShowsOfflineAndKeepsDraft() = runBlocking {
        val codex = agent("codex", "Codex")
        val setOptionGate = CompletableDeferred<Unit>()
        val rig = submitHostRig(
            agents = listOf(codex),
            onSetConfigOption = { setOptionGate.await() },
        )
        val controllerScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val submitScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val preparedController = NewSessionPreparedSessionController(controllerScope)
        val storage = SubmitTestAttachmentStorage()
        val attachmentsController = NewSessionAttachmentsController(
            scope = controllerScope,
            storage = storage,
            ioDispatcher = Dispatchers.Unconfined,
            initial = listOf(storage.stage("a1", "first.png")),
        )
        try {
            rig.loadInitial()
            val form = newForm(rig.host.id, codex, draft = "Ship it")
            preparedController.syncTarget(
                host = rig.host,
                agentId = codex.id,
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = rig.host.state.value.connectionEpoch,
                loginId = codex.sessionLoginId(),
                choice = form.accountChoice,
            )
            preparedController.pickOption(rig.host, codex.id, "model", ConfigValue.Text("opus"))
            assertEquals(1, rig.setOptionCalls)

            var sentCount = 0
            val navigated = mutableListOf<AppRoute>()
            submitNewSession(
                scope = submitScope,
                host = rig.host,
                selectedAgent = codex,
                isOnline = true,
                form = form,
                inWorktree = false,
                selectedWorkflow = null,
                customFullBranch = null,
                branchError = null,
                preparedController = preparedController,
                attachmentsController = attachmentsController,
                onSent = { sentCount += 1 },
                onNavigate = { navigated += it },
            )
            assertTrue(form.submitting)

            rig.goOffline()
            setOptionGate.complete(Unit)
            submitScope.coroutineContext.job.children.toList().joinAll()

            assertEquals(codex.id, form.effectiveAgentId)
            assertEquals(YuyuStrings.t("This computer is offline."), form.errorText)
            assertFalse(form.submitting)
            assertEquals("Ship it", form.draftFieldValue.text)
            assertEquals(0, sentCount)
            assertTrue(rig.createCalls.isEmpty())
            assertTrue(rig.uploadedNames.isEmpty())
            assertTrue(navigated.isEmpty())
        } finally {
            preparedController.dispose()
            submitScope.cancel()
            controllerScope.cancel()
            rig.stop()
        }
    }

    @Test
    fun submitNewSession_disconnectDuringWorktreeReadShowsOffline() = runBlocking {
        val codex = agent("codex", "Codex")
        val gitGate = CompletableDeferred<Unit>()
        val rig = submitHostRig(
            agents = listOf(codex),
            onGitStatus = {
                gitGate.await()
                GitStatus(
                    projectPath = "/work/repo",
                    repo = GitStatus.Repository(root = "/work/repo", gitDir = "/work/repo/.git"),
                    head = GitStatus.Head(branch = "main", oid = "1111111"),
                    defaultBranch = "main",
                )
            },
        )
        val controllerScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val submitScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val preparedController = NewSessionPreparedSessionController(controllerScope)
        val attachmentsController = NewSessionAttachmentsController(
            scope = controllerScope,
            storage = SubmitTestAttachmentStorage(),
            ioDispatcher = Dispatchers.Unconfined,
        )
        try {
            rig.loadInitial()
            val form = newForm(rig.host.id, codex, draft = "Worktree task")
            var sentCount = 0
            submitNewSession(
                scope = submitScope,
                host = rig.host,
                selectedAgent = codex,
                isOnline = true,
                form = form,
                inWorktree = true,
                selectedWorkflow = null,
                customFullBranch = null,
                branchError = null,
                preparedController = preparedController,
                attachmentsController = attachmentsController,
                onSent = { sentCount += 1 },
                onNavigate = {},
            )
            assertTrue(form.submitting)

            rig.goOffline()
            gitGate.complete(Unit)
            submitScope.coroutineContext.job.children.toList().joinAll()

            assertEquals(codex.id, form.effectiveAgentId)
            assertEquals(YuyuStrings.t("This computer is offline."), form.errorText)
            assertFalse(form.submitting)
            assertEquals("Worktree task", form.draftFieldValue.text)
            assertEquals(0, sentCount)
            assertTrue(rig.createCalls.isEmpty())
        } finally {
            preparedController.dispose()
            submitScope.cancel()
            controllerScope.cancel()
            rig.stop()
        }
    }

    @Test
    fun submitNewSession_offlineBeforeNextAttachmentAndReconnectBeforeWorkflowReportAccurateReasons() = runBlocking {
        val codex = agent("codex", "Codex")

        // 1. Offline before uploading the second attachment stops with offline notice and skips the next upload.
        lateinit var attachmentRig: SubmitHostRig
        attachmentRig = submitHostRig(
            agents = listOf(codex),
            onUpload = { name ->
                if (name == "first.png") attachmentRig.goOffline()
            },
        )
        val attachControllerScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val attachSubmitScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val attachPrepared = NewSessionPreparedSessionController(attachControllerScope)
        val storage = SubmitTestAttachmentStorage()
        val attachmentsController = NewSessionAttachmentsController(
            scope = attachControllerScope,
            storage = storage,
            ioDispatcher = Dispatchers.Unconfined,
            initial = listOf(storage.stage("a1", "first.png"), storage.stage("a2", "second.png")),
        )
        try {
            attachmentRig.loadInitial()
            val form = newForm(attachmentRig.host.id, codex, draft = "With two images")
            var sentCount = 0
            submitNewSession(
                scope = attachSubmitScope,
                host = attachmentRig.host,
                selectedAgent = codex,
                isOnline = true,
                form = form,
                inWorktree = false,
                selectedWorkflow = null,
                customFullBranch = null,
                branchError = null,
                preparedController = attachPrepared,
                attachmentsController = attachmentsController,
                onSent = { sentCount += 1 },
                onNavigate = {},
            )
            attachSubmitScope.coroutineContext.job.children.toList().joinAll()

            assertEquals(listOf("first.png"), attachmentRig.uploadedNames)
            assertEquals(YuyuStrings.t("This computer is offline."), form.errorText)
            assertFalse(form.submitting)
            assertEquals("With two images", form.draftFieldValue.text)
            assertEquals(0, sentCount)
            assertTrue(attachmentRig.createCalls.isEmpty())
        } finally {
            attachPrepared.dispose()
            attachSubmitScope.cancel()
            attachControllerScope.cancel()
            attachmentRig.stop()
        }

        // 2. Disconnect and reconnect (new connectionEpoch) before starting a workflow asks to try again.
        val workflowGate = CompletableDeferred<Unit>()
        val workflowRig = submitHostRig(
            agents = listOf(codex),
            onSetConfigOption = { workflowGate.await() },
        )
        val wfControllerScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val wfSubmitScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val wfPrepared = NewSessionPreparedSessionController(wfControllerScope)
        val wfAttachments = NewSessionAttachmentsController(
            scope = wfControllerScope,
            storage = SubmitTestAttachmentStorage(),
            ioDispatcher = Dispatchers.Unconfined,
        )
        try {
            workflowRig.loadInitial()
            val form = newForm(workflowRig.host.id, codex, draft = "Run review").apply {
                composeKind = ComposeKind.Workflow
            }
            wfPrepared.syncTarget(
                host = workflowRig.host,
                agentId = codex.id,
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = workflowRig.host.state.value.connectionEpoch,
                loginId = codex.sessionLoginId(),
                choice = form.accountChoice,
            )
            wfPrepared.pickOption(workflowRig.host, codex.id, "model", ConfigValue.Text("opus"))

            var sentCount = 0
            submitNewSession(
                scope = wfSubmitScope,
                host = workflowRig.host,
                selectedAgent = codex,
                isOnline = true,
                form = form,
                inWorktree = false,
                selectedWorkflow = WorkflowEntry(id = "wf-1", name = "Review"),
                customFullBranch = null,
                branchError = null,
                preparedController = wfPrepared,
                attachmentsController = wfAttachments,
                onSent = { sentCount += 1 },
                onNavigate = {},
            )
            assertTrue(form.submitting)

            workflowRig.goOffline()
            workflowRig.reconnect()
            workflowGate.complete(Unit)
            wfSubmitScope.coroutineContext.job.children.toList().joinAll()

            assertEquals(YuyuStrings.t("The connection changed. Try again."), form.errorText)
            assertFalse(form.submitting)
            assertEquals("Run review", form.draftFieldValue.text)
            assertEquals(0, sentCount)
            assertTrue(workflowRig.startTaskCalls.isEmpty())
        } finally {
            wfPrepared.dispose()
            wfSubmitScope.cancel()
            wfControllerScope.cancel()
            workflowRig.stop()
        }
    }

    @Test
    fun submitNewSession_agentSwitchWhileOnlineStillAsksToChooseAndValidSubmitCreatesOnce() = runBlocking {
        val codex = agent("codex", "Codex")
        val claude = agent("claude-code", "Claude Code")

        // 1. Staying online on the same connection while switching the agent still asks to choose an agent.
        val switchGate = CompletableDeferred<Unit>()
        val switchRig = submitHostRig(
            agents = listOf(codex, claude),
            onSetConfigOption = { switchGate.await() },
        )
        val switchControllerScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val switchSubmitScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val switchPrepared = NewSessionPreparedSessionController(switchControllerScope)
        val switchAttachments = NewSessionAttachmentsController(
            scope = switchControllerScope,
            storage = SubmitTestAttachmentStorage(),
            ioDispatcher = Dispatchers.Unconfined,
        )
        try {
            switchRig.loadInitial()
            val form = newForm(switchRig.host.id, codex, draft = "Keep this")
            switchPrepared.syncTarget(
                host = switchRig.host,
                agentId = codex.id,
                projectPath = "/work/repo",
                isOnline = true,
                connectionEpoch = switchRig.host.state.value.connectionEpoch,
                loginId = codex.sessionLoginId(),
                choice = form.accountChoice,
            )
            switchPrepared.pickOption(switchRig.host, codex.id, "model", ConfigValue.Text("opus"))

            var sentCount = 0
            submitNewSession(
                scope = switchSubmitScope,
                host = switchRig.host,
                selectedAgent = codex,
                isOnline = true,
                form = form,
                inWorktree = false,
                selectedWorkflow = null,
                customFullBranch = null,
                branchError = null,
                preparedController = switchPrepared,
                attachmentsController = switchAttachments,
                onSent = { sentCount += 1 },
                onNavigate = {},
            )
            assertTrue(form.submitting)

            form.selectedAgentId = claude.id
            switchGate.complete(Unit)
            switchSubmitScope.coroutineContext.job.children.toList().joinAll()

            assertEquals(YuyuStrings.t("Choose an agent first."), form.errorText)
            assertFalse(form.submitting)
            assertEquals("Keep this", form.draftFieldValue.text)
            assertEquals(0, sentCount)
            assertTrue(switchRig.createCalls.isEmpty())
        } finally {
            switchPrepared.dispose()
            switchSubmitScope.cancel()
            switchControllerScope.cancel()
            switchRig.stop()
        }

        // 2. Complete online input creates exactly one session, even if tapped again while submitting.
        val createGate = CompletableDeferred<Unit>()
        val okRig = submitHostRig(
            agents = listOf(codex),
            onCreate = { createGate.await() },
        )
        val okControllerScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val okSubmitScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        val okPrepared = NewSessionPreparedSessionController(okControllerScope)
        val storage = SubmitTestAttachmentStorage()
        val okAttachments = NewSessionAttachmentsController(
            scope = okControllerScope,
            storage = storage,
            ioDispatcher = Dispatchers.Unconfined,
            initial = listOf(storage.stage("a1", "shot.png")),
        )
        try {
            okRig.loadInitial()
            val form = newForm(okRig.host.id, codex, draft = "Ship once")
            var sentCount = 0
            val navigated = mutableListOf<AppRoute>()
            fun trigger() {
                submitNewSession(
                    scope = okSubmitScope,
                    host = okRig.host,
                    selectedAgent = codex,
                    isOnline = true,
                    form = form,
                    inWorktree = false,
                    selectedWorkflow = null,
                    customFullBranch = null,
                    branchError = null,
                    preparedController = okPrepared,
                    attachmentsController = okAttachments,
                    onSent = { sentCount += 1 },
                    onNavigate = { navigated += it },
                )
            }
            trigger()
            assertTrue(form.submitting)
            trigger()
            createGate.complete(Unit)
            okSubmitScope.coroutineContext.job.children.toList().joinAll()

            assertEquals(1, okRig.createCalls.size)
            assertEquals(listOf("shot.png"), okRig.uploadedNames)
            assertEquals(1, sentCount)
            assertNull(form.errorText)
            assertFalse(form.submitting)
            assertEquals(listOf<AppRoute>(AppRoute.Session(SessionRef(okRig.host.id, "session-1"))), navigated)
        } finally {
            okPrepared.dispose()
            okSubmitScope.cancel()
            okControllerScope.cancel()
            okRig.stop()
        }
    }
}
