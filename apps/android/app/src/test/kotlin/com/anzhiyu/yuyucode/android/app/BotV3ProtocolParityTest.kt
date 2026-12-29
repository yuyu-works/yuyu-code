package com.anzhiyu.yuyucode.android.app

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import com.anzhiyu.yuyucode.android.ui.bots.BotSettingsTab
import com.anzhiyu.yuyucode.android.ui.bots.BotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.botTargetAccessLineStatus
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkApprovalRoute
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkExecutionLevel
import com.anzhiyu.yuyucode.android.ui.bots.resolveBotWorkMainAnswerSession
import com.anzhiyu.yuyucode.android.ui.bots.shouldFallbackFromBotWorkDirectError
import com.anzhiyu.yuyucode.kit.model.BotSessionRef
import com.anzhiyu.yuyucode.kit.model.BotView
import com.anzhiyu.yuyucode.kit.model.SessionAttention
import com.anzhiyu.yuyucode.kit.model.SessionOrigin
import com.anzhiyu.yuyucode.kit.model.SessionStatus
import com.anzhiyu.yuyucode.kit.model.SessionSummary
import com.anzhiyu.yuyucode.kit.remote.ChannelMessage
import com.anzhiyu.yuyucode.kit.model.PairedDevice
import com.anzhiyu.yuyucode.kit.model.RemoteAccessStatus
import com.anzhiyu.yuyucode.kit.remote.ClosingReason
import com.anzhiyu.yuyucode.kit.remote.KnownHost
import org.junit.jupiter.api.Assertions.assertNull
import com.anzhiyu.yuyucode.kit.client.FixtureChannel
import com.anzhiyu.yuyucode.kit.client.HostClient
import com.anzhiyu.yuyucode.kit.core.HostRpcException
import com.anzhiyu.yuyucode.kit.model.BotGrantLevel
import com.anzhiyu.yuyucode.kit.model.BotRequest
import com.anzhiyu.yuyucode.kit.model.BotRequestStatus
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessEntry
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessOutcome
import com.anzhiyu.yuyucode.kit.model.BotTargetAccessReceipt
import com.anzhiyu.yuyucode.kit.model.ThreadEntry
import com.anzhiyu.yuyucode.kit.model.botTargetAccessReceipt
import com.anzhiyu.yuyucode.kit.model.ConfigOption
import com.anzhiyu.yuyucode.kit.model.ConfigValue
import com.anzhiyu.yuyucode.kit.model.KETTU_ALLOW_BOT_MCP_OPTION_ID
import com.anzhiyu.yuyucode.kit.model.PendingPermission
import com.anzhiyu.yuyucode.kit.model.PermissionKind
import com.anzhiyu.yuyucode.kit.model.PermissionScope
import com.anzhiyu.yuyucode.kit.model.ThreadRequest
import com.anzhiyu.yuyucode.kit.model.ToolEntry

class BotV3ProtocolParityTest {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
    private lateinit var savedLocale: String

    private val mcpOptions = listOf(
        PendingPermission.Option(id = "allow-once", name = "Allow", kind = PermissionKind.ALLOW_ONCE),
        PendingPermission.Option(id = KETTU_ALLOW_BOT_MCP_OPTION_ID, name = "Always allow for this Bot", kind = PermissionKind.ALLOW_ALWAYS),
        PendingPermission.Option(id = "reject-once", name = "Deny", kind = PermissionKind.REJECT_ONCE),
    )
    private val permission = PendingPermission(requestId = "perm-work-1", options = mcpOptions)
    private val workPermissionRequest = ThreadRequest.Permission(
        tool = ToolEntry(id = "tool-mcp-1", title = "github.create_issue", permission = permission),
        permission = permission,
    )

    @BeforeEach
    fun setUp() {
        savedLocale = YuyuStrings.currentLocale
        YuyuStrings.currentLocale = "en"
    }

    @AfterEach
    fun tearDown() {
        YuyuStrings.currentLocale = savedLocale
        scope.cancel()
    }

    private fun makeAnswerer(
        channel: FixtureChannel,
        answered: MutableList<String> = mutableListOf(),
    ) = RequestAnswerer(
        client = HostClient(channel),
        scope = scope,
        mayAllow = { true },
        computerName = { "Studio" },
        answered = { answered += it },
        changed = { _, _ -> },
    )

    @Test
    fun `BotSettingsTab round-trips Bot v3 tabs, maps legacy 5-tab names, and localizes System cleanly`() {
        assertEquals(BotSettingsTab.Brain, Json.decodeFromString<BotSettingsTab>(""""Role""""))
        assertEquals(BotSettingsTab.Access, Json.decodeFromString<BotSettingsTab>(""""Resources""""))
        assertEquals(BotSettingsTab.Triggers, Json.decodeFromString<BotSettingsTab>(""""Collab""""))
        assertEquals(BotSettingsTab.Triggers, Json.decodeFromString<BotSettingsTab>(""""Entries""""))
        assertEquals(BotSettingsTab.System, Json.decodeFromString<BotSettingsTab>(""""Advanced""""))

        for (tab in BotSettingsTab.entries) {
            val encoded = Json.encodeToString(tab)
            assertEquals(tab, Json.decodeFromString<BotSettingsTab>(encoded))
        }

        YuyuStrings.currentLocale = "en"
        assertEquals(listOf("Brain", "Access", "Triggers", "System"), BotSettingsTab.entries.map { it.localizedTitle() })

        YuyuStrings.currentLocale = "zh-CN"
        assertEquals(listOf("大脑", "授权", "入口", "系统"), BotSettingsTab.entries.map { it.localizedTitle() })
    }

    @Test
    fun `bot_work direct approval routing handles local direct, cross-host escalation, restricted fallback, and execution level`() {
        val workReq = BotRequest(
            id = "req-1",
            botId = "b1",
            sessionId = "s-work",
            status = BotRequestStatus.WaitingUser,
            level = BotGrantLevel.COMMANDS,
            escalatedSessionId = "s-main",
        )

        // Same-host bot_work approves directly on s-work with s-main fallback for older hosts.
        val localRoute = resolveBotWorkApprovalRoute(
            isBotWorkSession = true,
            request = workPermissionRequest,
            workHostId = "h-mac",
            workSessionId = "s-work",
            workRequest = workReq,
            botHomeHostId = "h-mac",
            botHomeHostOnline = true,
            botMainSessionId = "s-main",
        )
        assertEquals(
            BotWorkApprovalRoute.Direct(
                targetHostId = "h-mac",
                targetSessionId = "s-work",
                fallbackHostId = "h-mac",
                fallbackSessionId = "s-main",
            ),
            localRoute,
        )

        // Older host that rejected direct approval switches to FallbackBanner.
        val fallbackRoute = resolveBotWorkApprovalRoute(
            isBotWorkSession = true,
            request = workPermissionRequest,
            workHostId = "h-mac",
            workSessionId = "s-work",
            workRequest = workReq,
            botHomeHostId = "h-mac",
            botHomeHostOnline = true,
            botMainSessionId = "s-main",
            directRestrictedByHost = true,
        )
        assertEquals(BotWorkApprovalRoute.FallbackBanner, fallbackRoute)

        // Cross-host escalation with online Bot home host routes to escalatedSessionId on home host.
        val crossHostRoute = resolveBotWorkApprovalRoute(
            isBotWorkSession = true,
            request = workPermissionRequest,
            workHostId = "h-linux",
            workSessionId = "s-work",
            workRequest = workReq,
            botHomeHostId = "h-mac",
            botHomeHostOnline = true,
            botMainSessionId = "s-main",
        )
        assertEquals(
            BotWorkApprovalRoute.Direct(
                targetHostId = "h-mac",
                targetSessionId = "s-main",
            ),
            crossHostRoute,
        )

        assertTrue(shouldFallbackFromBotWorkDirectError(HostRpcException("restricted", "bot_work is read-only")))
        assertFalse(shouldFallbackFromBotWorkDirectError(HostRpcException("offline", "disconnected")))

        // Execution level resolves from request.level -> request.scope.level -> mode config.
        assertEquals(BotGrantLevel.COMMANDS, resolveBotWorkExecutionLevel("claude-code", workReq))
        assertEquals(
            BotGrantLevel.WRITE,
            resolveBotWorkExecutionLevel(
                agentId = "claude-code",
                request = workReq.copy(level = null, scope = PermissionScope(level = PermissionScope.Level.EDIT)),
            ),
        )
        assertEquals(
            BotGrantLevel.FULL,
            resolveBotWorkExecutionLevel(
                agentId = "antigravity",
                request = null,
                config = listOf(
                    ConfigOption(
                        id = "mode",
                        name = "Mode",
                        category = ConfigOption.Category.MODE,
                        type = "select",
                        value = ConfigValue.Text("full-access"),
                    ),
                ),
            ),
        )
    }

    @Test
    fun `RequestAnswerer answerWithFallback approves directly on modern host and falls back on older host restricted error`() = runBlocking {
        // 1. Modern host (#4795): direct approval succeeds on s-work (including __kettu_allow_bot_mcp__ option).
        val modernPrimary = FixtureChannel().respondOk("permissions.respond")
        val unusedFallback = FixtureChannel().respondOk("permissions.respond")
        val answered = mutableListOf<String>()
        val modernAnswerer = makeAnswerer(modernPrimary, answered)

        var directCallbacks = 0
        assertTrue(
            modernAnswerer.answerWithFallback(
                trackingSessionId = "s-work",
                targetSessionId = "s-work",
                request = workPermissionRequest,
                decision = "option",
                payload = mapOf("optionId" to KETTU_ALLOW_BOT_MCP_OPTION_ID),
                fallbackClient = HostClient(unusedFallback),
                fallbackSessionId = "s-main",
                onAnswered = { directCallbacks += 1 },
            ),
        )
        assertEquals(1, directCallbacks)
        assertEquals(1, modernPrimary.recorded.size)
        assertEquals("s-work", modernPrimary.lastRequest!!.params["sessionId"]!!.jsonPrimitive.content)
        assertEquals(KETTU_ALLOW_BOT_MCP_OPTION_ID, modernPrimary.lastRequest!!.params["optionId"]!!.jsonPrimitive.content)
        assertTrue(unusedFallback.recorded.isEmpty())

        // 2. Older host: primary s-work fails with `restricted`, transparently retries on s-main.
        val legacyPrimary = FixtureChannel().fail("permissions.respond", "restricted", "bot_work is read-only")
        val legacyMain = FixtureChannel().respondOk("permissions.respond")
        val legacyAnswerer = makeAnswerer(legacyPrimary)
        var fallbackSucceeded = 0
        var restrictedBannerShown = 0

        assertTrue(
            legacyAnswerer.answerWithFallback(
                trackingSessionId = "s-work",
                targetSessionId = "s-work",
                request = workPermissionRequest,
                decision = "allow_once",
                fallbackClient = HostClient(legacyMain),
                fallbackSessionId = "s-main",
                onAnswered = { fallbackSucceeded += 1 },
                onRestrictedFailure = { restrictedBannerShown += 1 },
            ),
        )
        assertEquals(1, legacyPrimary.recorded.size)
        assertEquals(1, legacyMain.recorded.size)
        assertEquals("s-main", legacyMain.lastRequest!!.params["sessionId"]!!.jsonPrimitive.content)
        assertEquals(1, fallbackSucceeded)
        assertEquals(0, restrictedBannerShown)

        // 3. Older host without fallback target: surfaces restricted callback so UI shows fallback banner.
        val legacyNoFallback = FixtureChannel().fail("permissions.respond", "restricted", "bot_work is read-only")
        val noFallbackAnswerer = makeAnswerer(legacyNoFallback)
        assertTrue(
            noFallbackAnswerer.answerWithFallback(
                trackingSessionId = "s-work",
                targetSessionId = "s-work",
                request = workPermissionRequest,
                decision = "allow_once",
                fallbackClient = null,
                fallbackSessionId = null,
                onRestrictedFailure = { restrictedBannerShown += 1 },
            ),
        )
        assertEquals(1, restrictedBannerShown)
        assertFalse(noFallbackAnswerer.of("s-work").hides(workPermissionRequest))
    }

    @Test
    fun `RequestAnswerer forwards registerProject true on BotTargetAccess approval`() = runBlocking {
        val channel = FixtureChannel().respondOk("sessions.answerBotTargetAccess")
        val answerer = makeAnswerer(channel)
        val ask = ThreadRequest.BotTargetAccess(
            BotTargetAccessEntry(
                id = "e-folder-1",
                botId = "b1",
                botName = "Dev",
                hostId = null,
                hostName = "Studio",
                requestedProjectPath = "/Users/me/notes",
                requestedProjectName = "notes",
                requestedFolder = true,
                registerProjectOnly = true,
                level = BotGrantLevel.COMMANDS,
            ),
        )

        assertTrue(
            answerer.answer(
                sessionId = "s-bot",
                request = ask,
                decision = "allow_permanent",
                payload = mapOf(
                    "level" to BotGrantLevel.COMMANDS,
                    "registerProject" to true,
                ),
            ),
        )
        val sent = channel.lastRequest!!
        assertEquals("sessions.answerBotTargetAccess", sent.method)
        assertEquals("allow_permanent", sent.params["decision"]!!.jsonPrimitive.content)
        assertEquals(true, sent.params["registerProject"]!!.jsonPrimitive.booleanOrNull)
        assertTrue(answerer.of("s-bot").hides(ask))
    }

    @Test
    fun `cross-host bot_work resolves home host in NeedItem, external context, and approval routing without misrouting unknown senders`() {
        val hostAId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        val hostBKnown = KnownHost(name = "Laptop B", publicKey = ByteArray(32) { 7 })
        val hostBId = hostBKnown.id
        val deviceA = "11111111111111111111111111111111"
        val deviceUnknown = "99999999999999999999999999999999"
        val sharedBotId = "bot-shared"

        val alphaBot = BotView(id = sharedBotId, name = "Alpha Bot", mainSessionId = "s-main-a")
        val betaBot = BotView(id = sharedBotId, name = "Beta Bot", mainSessionId = "s-main-b")
        val fromA = SessionSummary(
            id = "s-work-a",
            agentId = "claude-code",
            projectPath = "/repo",
            title = "Run checks",
            status = SessionStatus.AWAITING_PERMISSION,
            permissionCount = 1,
            attention = SessionAttention.PERMISSION,
            createdAt = 1_000.0,
            updatedAt = 2_000.0,
            origin = SessionOrigin.BOT_WORK,
            bot = BotSessionRef(
                botId = sharedBotId,
                role = BotSessionRef.Role.WORK,
                homeHostId = deviceA,
                requestId = "req-a",
                botName = "Snapshot A",
            ),
        )
        val fromUnknown = fromA.copy(
            id = "s-work-unknown",
            bot = BotSessionRef(
                botId = sharedBotId,
                role = BotSessionRef.Role.WORK,
                homeHostId = deviceUnknown,
                requestId = "req-unknown",
                botName = "Third Bot",
            ),
        )

        val stateA = HostUiState(
            id = hostAId,
            name = "Studio A",
            bots = listOf(alphaBot),
            botRequests = listOf(
                BotRequest(
                    id = "req-a",
                    botId = sharedBotId,
                    sessionId = "s-work-a",
                    status = BotRequestStatus.WaitingUser,
                    escalatedSessionId = "s-main-a",
                ),
            ),
        )
        val stateB = HostUiState(
            id = hostBId,
            name = "Laptop B",
            bots = listOf(betaBot),
            sessions = listOf(fromA, fromUnknown),
            pairedDeviceHostIds = mapOf(deviceA to hostAId),
        )
        val hostStatesById = mapOf(hostAId to stateA, hostBId to stateB)

        val hostBModel = HostModel(
            knownHost = hostBKnown,
            channel = FixtureChannel(),
            deviceCache = null,
            dispatcher = Dispatchers.Unconfined,
        )
        try {
            // 1. NeedItem.bot & openRoute resolve deviceA -> hostA (Alpha Bot), never hostB's Beta Bot.
            val itemA = NeedItem(
                host = hostBModel,
                hostState = stateB,
                node = null,
                kind = NeedItem.Kind.Session(fromA),
                parentTitle = null,
                askedAt = 2_000.0,
            )
            val needBotA = itemA.bot(hostStatesById)
            assertEquals(hostAId, needBotA?.hostId)
            assertEquals("Alpha Bot", needBotA?.name)
            assertEquals(AppRoute.BotPage(hostAId, sharedBotId), itemA.openRoute(hostStatesById))

            // 2. Unrecognized sender stays as deviceUnknown, bot is null, openRoute falls back to session,
            //    and approval routing never targets or falls back to hostB's duplicate Beta Bot.
            val itemUnknown = NeedItem(
                host = hostBModel,
                hostState = stateB,
                node = null,
                kind = NeedItem.Kind.Session(fromUnknown),
                parentTitle = null,
                askedAt = 2_000.0,
            )
            val needBotUnknown = itemUnknown.bot(hostStatesById)
            assertEquals(deviceUnknown, needBotUnknown?.hostId)
            assertNull(needBotUnknown?.bot)
            assertEquals("Third Bot", needBotUnknown?.name)
            assertEquals(AppRoute.Session(SessionRef(hostBId, "s-work-unknown")), itemUnknown.openRoute(hostStatesById))
            assertNull(
                resolveBotWorkMainAnswerSession(
                    isBotWorkSession = true,
                    request = workPermissionRequest,
                    needBot = needBotUnknown,
                ),
            )
            assertEquals(
                BotWorkApprovalRoute.Direct(
                    targetHostId = hostBId,
                    targetSessionId = "s-work-unknown",
                    fallbackHostId = null,
                    fallbackSessionId = null,
                ),
                resolveBotWorkApprovalRoute(
                    isBotWorkSession = true,
                    request = workPermissionRequest,
                    workHostId = hostBId,
                    workSessionId = "s-work-unknown",
                    workRequest = null,
                    botHomeHostId = needBotUnknown?.hostId,
                    botHomeHostOnline = false,
                    botMainSessionId = needBotUnknown?.bot?.mainSessionId,
                ),
            )

            // 3. External session context resolves deviceA -> hostA and does not claim Beta Bot for unknown.
            val ctxA = resolveExternalSessionContext(hostBId, "s-work-a", hostStatesById)
            assertEquals(hostAId, ctxA?.botHomeHostId)
            assertEquals(true, ctxA?.botKnown)

            val ctxUnknown = resolveExternalSessionContext(hostBId, "s-work-unknown", hostStatesById)
            assertEquals(deviceUnknown, ctxUnknown?.botHomeHostId)
            assertEquals(false, ctxUnknown?.botKnown)

            // 4. Ordinary offline closing keeps hostA recognized, while REMOVED/REJECTED/OTHER_ACCOUNT
            //    excludes hostA from snapshots, NeedItem, and external context.
            val offlineStates = mapOf(
                hostAId to stateA.copy(closingReason = ClosingReason.STOPPING),
                hostBId to stateB,
            )
            assertEquals(hostAId, itemA.bot(offlineStates)?.hostId)
            assertEquals("Alpha Bot", itemA.bot(offlineStates)?.name)
            assertEquals(AppRoute.BotPage(hostAId, sharedBotId), itemA.openRoute(offlineStates))

            for (reason in listOf(ClosingReason.REMOVED, ClosingReason.REJECTED, ClosingReason.OTHER_ACCOUNT)) {
                val unpairedStates = mapOf(
                    hostAId to stateA.copy(closingReason = reason),
                    hostBId to stateB,
                )
                assertTrue(buildBotHomeHostSnapshots(unpairedStates).none { it.hostId == hostAId })
                val unpairedNeedBot = itemA.bot(unpairedStates)
                assertEquals(deviceA, unpairedNeedBot?.hostId)
                assertNull(unpairedNeedBot?.bot)
                assertEquals(AppRoute.Session(SessionRef(hostBId, "s-work-a")), itemA.openRoute(unpairedStates))
                val unpairedCtx = resolveExternalSessionContext(hostBId, "s-work-a", unpairedStates)
                assertEquals(deviceA, unpairedCtx?.botHomeHostId)
                assertEquals(false, unpairedCtx?.botKnown)
            }

            // 5. HostModel clears pairedDeviceHostIds when closed with REMOVED/REJECTED/OTHER_ACCOUNT,
            //    and preserves them on ordinary STOPPING disconnect.
            val sampleStatus = RemoteAccessStatus(
                state = "on",
                hostName = "Laptop B",
                systemName = "Laptop B",
                devices = listOf(
                    PairedDevice(
                        id = deviceA,
                        name = "Studio A",
                        kind = "desktop",
                        platform = "macOS",
                        twoWayHostId = hostAId,
                    ),
                ),
            )
            hostBModel.applyRemoteStatus(sampleStatus)
            assertEquals(mapOf(deviceA to hostAId), hostBModel.state.value.pairedDeviceHostIds)
            hostBModel.handleChannelMessage(ChannelMessage.Closing(ClosingReason.STOPPING))
            assertEquals(mapOf(deviceA to hostAId), hostBModel.state.value.pairedDeviceHostIds)
            for (reason in listOf(ClosingReason.OTHER_ACCOUNT, ClosingReason.REJECTED, ClosingReason.REMOVED)) {
                hostBModel.applyRemoteStatus(sampleStatus)
                assertEquals(mapOf(deviceA to hostAId), hostBModel.state.value.pairedDeviceHostIds)
                hostBModel.handleChannelMessage(ChannelMessage.Closing(reason))
                assertTrue(hostBModel.state.value.pairedDeviceHostIds.isEmpty())
            }
        } finally {
            hostBModel.stop()
        }
    }

    @Test
    fun `legacy unchecked project access receipts stay unknown while checked and covered receipts resolve exact levels`() {
        fun decode(
            extraFields: String = "",
            cardLevel: String = "read",
            outcomeJson: String = """{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"],"level":"read"}""",
        ): Pair<BotTargetAccessEntry, BotTargetAccessOutcome.Allowed> {
            val extra = if (extraFields.isEmpty()) "" else ",$extraFields"
            val raw = """{"kind":"bot_target_access","id":"ta-legacy","botId":"b1","botName":"Dev","botHandle":"dev","hostName":"Mac","requestedProjectPath":"/project","requestedProjectName":"project","level":"$cardLevel"$extra,"outcome":$outcomeJson}"""
            val entry = (ThreadEntry.fromJson(Json.parseToJsonElement(raw) as JsonObject) as ThreadEntry.BotTargetAccess).entry
            return entry to (entry.outcome as BotTargetAccessOutcome.Allowed)
        }

        for (register in listOf(true, false)) {
            val regField = if (register) "\"registerProjectOnly\":true," else ""

            val (unchecked, uncheckedOut) = decode("${regField}\"existingFolderGrantLevel\":\"write\"")
            assertFalse(unchecked.grantsChecked)
            assertEquals(BotGrantLevel.WRITE, unchecked.existingFolderGrantLevel)
            assertNull(unchecked.existingComputerGrantLevel)
            assertEquals(
                BotTargetAccessReceipt(registered = register, migrated = !register, level = null),
                botTargetAccessReceipt(unchecked, uncheckedOut),
            )
            YuyuStrings.currentLocale = "en"
            assertEquals("Allowed", botTargetAccessLineStatus(unchecked, uncheckedOut))
            YuyuStrings.currentLocale = "zh-CN"
            assertEquals("已允许", botTargetAccessLineStatus(unchecked, uncheckedOut))

            val (checked, checkedOut) = decode("${regField}\"grantsChecked\":true,\"existingFolderGrantLevel\":\"write\"")
            assertTrue(checked.grantsChecked)
            assertEquals(
                BotTargetAccessReceipt(registered = register, migrated = !register, level = BotGrantLevel.READ),
                botTargetAccessReceipt(checked, checkedOut),
            )
            YuyuStrings.currentLocale = "en"
            assertTrue(botTargetAccessLineStatus(checked, checkedOut).endsWith(" · Read"))
            YuyuStrings.currentLocale = "zh-CN"
            assertTrue(botTargetAccessLineStatus(checked, checkedOut).endsWith(" · 读取"))

            val (full, fullOut) = decode("${regField}\"existingFolderGrantLevel\":\"full\"")
            assertEquals(BotGrantLevel.FULL, botTargetAccessReceipt(full, fullOut).level)

            val (withComputer, computerOut) = decode("${regField}\"existingFolderGrantLevel\":\"write\",\"existingComputerGrantLevel\":\"commands\"")
            assertEquals(BotGrantLevel.COMMANDS, withComputer.existingComputerGrantLevel)
            assertEquals(BotGrantLevel.COMMANDS, botTargetAccessReceipt(withComputer, computerOut).level)
        }

        val (folderOnly, folderOut) = decode("\"requestedFolder\":true,\"existingFolderGrantLevel\":\"write\"")
        assertEquals(BotGrantLevel.READ, botTargetAccessReceipt(folderOnly, folderOut).level)

        val (promoted, promotedOut) = decode(
            extraFields = "\"requestedFolder\":true,\"existingFolderGrantLevel\":\"write\"",
            outcomeJson = """{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"],"level":"read","promotedProject":true}""",
        )
        assertEquals(
            BotTargetAccessReceipt(registered = true, migrated = false, level = null),
            botTargetAccessReceipt(promoted, promotedOut),
        )

        val (missingLower, missingLowerOut) = decode(
            extraFields = "\"registerProjectOnly\":true,\"existingComputerGrantLevel\":\"write\"",
            cardLevel = "commands",
            outcomeJson = """{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"]}""",
        )
        assertNull(botTargetAccessReceipt(missingLower, missingLowerOut).level)

        val (missingCovered, missingCoveredOut) = decode(
            extraFields = "\"registerProjectOnly\":true,\"existingComputerGrantLevel\":\"commands\"",
            cardLevel = "commands",
            outcomeJson = """{"decision":"allow_permanent","projectMode":"selected_projects","projectPaths":["/project"]}""",
        )
        assertEquals(BotGrantLevel.COMMANDS, botTargetAccessReceipt(missingCovered, missingCoveredOut).level)

        val (malformed, malformedOut) = decode(
            "\"registerProjectOnly\":true,\"grantsChecked\":\"true\",\"existingFolderGrantLevel\":\"admin\",\"existingComputerGrantLevel\":\"admin\"",
        )
        assertFalse(malformed.grantsChecked)
        assertNull(malformed.existingFolderGrantLevel)
        assertNull(malformed.existingComputerGrantLevel)
        assertNull(botTargetAccessReceipt(malformed, malformedOut).level)
    }
}
